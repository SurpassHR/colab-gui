import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, ExternalLink, Globe, Shield } from 'lucide-react';
import { ModalDialog } from '../components/ModalDialog';
import { useDemo } from '../demo/mockStore';
import { getPlatformBridge } from '../platform/bridge';

interface AddAccountModalProps {
  open: boolean;
  onClose: () => void;
}

const ISOLATED_VALUE = '__isolated__';

export function AddAccountModal({ open, onClose }: AddAccountModalProps) {
  const { isLiveMode, apiClient, browserProfiles, addAccount, reloadLiveState, pushToast } = useDemo();
  const chromiumProfiles = browserProfiles.filter((p) => p.browser !== 'firefox');

  const [selectedProfileId, setSelectedProfileId] = useState<string>(
    chromiumProfiles[0]?.id ?? ISOLATED_VALUE,
  );
  const [emailInput, setEmailInput] = useState('charlie.lab@gmail.com');
  const [authCode, setAuthCode] = useState('');
  const [draftId, setDraftId] = useState<string | null>(null);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    if (
      chromiumProfiles.length > 0 &&
      selectedProfileId !== ISOLATED_VALUE &&
      !chromiumProfiles.some((p) => p.id === selectedProfileId)
    ) {
      setSelectedProfileId(chromiumProfiles[0].id);
    }
  }, [chromiumProfiles, selectedProfileId]);

  const selectedProfile =
    selectedProfileId === ISOLATED_VALUE
      ? undefined
      : chromiumProfiles.find((p) => p.id === selectedProfileId) ?? chromiumProfiles[0];

  const resetState = () => {
    setDraftId(null);
    setAuthUrl(null);
    setAuthCode('');
    setAuthError(null);
    setBusy(false);
  };

  const handleClose = () => {
    resetState();
    onClose();
  };

  const launchBrowserAuth = async (targetDraftId: string, url: string) => {
    await getPlatformBridge().openAuthWindow({
      accountId: targetDraftId,
      url,
      mode: 'chrome',
      browser: selectedProfile?.browser,
      profileDirectory: selectedProfile?.profileDirectory,
    });
  };

  const handleOpenChromeAuth = async () => {
    setAuthError(null);
    if (!isLiveMode || !apiClient) {
      addAccount(
        selectedProfile?.emailHint || emailInput,
        selectedProfile ? `${selectedProfile.browser} · ${selectedProfile.profileName}` : '独立 Chrome',
      );
      handleClose();
      return;
    }

    setBusy(true);
    try {
      const started = await apiClient.startAccountAuth();
      setDraftId(started.draftId);
      setAuthUrl(started.authUrl);
      await launchBrowserAuth(started.draftId, started.authUrl);
      pushToast({
        title: selectedProfile
          ? `已在 ${selectedProfile.profileName} 中打开 Google 授权页`
          : '已在独立隔离 Chrome 中打开 Google 授权页',
        detail: '批准后复制页面显示的授权码并粘贴回此窗口',
        tone: 'info',
      });
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteAuth = async () => {
    setAuthError(null);
    if (!isLiveMode || !apiClient || !draftId) return;
    const code = authCode.trim();
    if (!code) {
      setAuthError('请先粘贴 Google 授权页面显示的授权码');
      return;
    }
    setBusy(true);
    try {
      await apiClient.completeAccountAuth(draftId, code, {
        browser: selectedProfile?.browser,
        browserProfileDirectory: selectedProfile?.profileDirectory,
      });
      await reloadLiveState();
      pushToast({
        title: 'Google 账号已接入',
        detail: selectedProfile
          ? `已绑定 Chrome Profile「${selectedProfile.profileName}」，后续挂载 Drive 将自动使用该账号`
          : '已保存 0600 权限独立 adc.json',
        tone: 'success',
      });
      handleClose();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      title="添加 Google 账号"
      subtitle="使用原生 Chrome 按 Profile 隔离授权，避免 Google 拦截内置浏览器登录。"
      onClose={handleClose}
    >
      <div className="space-y-4">
        <div className="rounded-lg border border-border-subtle bg-canvas/70 p-3.5">
          <div className="flex items-center gap-2 text-xs font-medium text-text-primary">
            <Globe className="h-4 w-4 text-amber-accent" />
            <span>选择用于授权与挂载 Drive 的 Chrome 配置</span>
          </div>
          <p className="mt-1 text-[11.5px] leading-relaxed text-text-secondary">
            直接选择已登录目标账号的 Chrome Profile（无需重复输密码或读取钥匙串），后续该账号挂载 Google Drive 时会自动在同一个 Profile 中打开，彻底避免串号。
          </p>

          <div className="mt-3 space-y-2">
            <select
              value={selectedProfile ? selectedProfile.id : ISOLATED_VALUE}
              onChange={(e) => {
                setSelectedProfileId(e.target.value);
                setAuthError(null);
              }}
              className="h-9 w-full rounded-md border border-border-strong bg-panel px-2.5 text-xs text-text-primary focus:border-amber-accent focus:outline-none"
            >
              {chromiumProfiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.browser.toUpperCase()} · {p.profileName}
                  {p.emailHint ? ` (${p.emailHint})` : ''}
                  {p.profileDirectory ? ` [${p.profileDirectory}]` : ''}
                </option>
              ))}
              <option value={ISOLATED_VALUE}>独立新建隔离 Chrome 环境（不复用现有 Profile）</option>
            </select>
          </div>
        </div>

        {isLiveMode && draftId ? (
          <div className="space-y-2.5 rounded-lg border border-teal-accent/35 bg-teal-soft/40 p-3.5">
            <div className="flex items-center justify-between gap-2 text-xs font-medium text-teal-accent">
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5" />
                已在原生 Chrome 中打开授权页
              </span>
              {authUrl && (
                <button
                  type="button"
                  onClick={() => void launchBrowserAuth(draftId, authUrl)}
                  className="inline-flex items-center gap-1 text-[11px] text-amber-accent hover:underline"
                >
                  <ExternalLink className="h-3 w-3" />
                  重新打开
                </button>
              )}
            </div>
            <label className="block text-[11.5px] text-text-secondary">
              在 Chrome 中点「允许」后，复制页面显示的授权码粘贴到下方：
            </label>
            <input
              type="text"
              value={authCode}
              onChange={(e) => {
                setAuthCode(e.target.value);
                setAuthError(null);
              }}
              placeholder="4/0A..."
              autoFocus
              className="h-9 w-full rounded-md border border-border-strong bg-canvas px-3 font-mono text-xs text-text-primary focus:border-amber-accent focus:outline-none"
            />
          </div>
        ) : !isLiveMode ? (
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-text-secondary">
              模拟账号邮箱（Demo 模式）
            </label>
            <input
              type="email"
              value={emailInput}
              onChange={(e) => setEmailInput(e.target.value)}
              className="h-9 w-full rounded-md border border-border-strong bg-canvas px-3 text-xs text-text-primary focus:border-amber-accent focus:outline-none"
            />
          </div>
        ) : null}

        <div className="flex items-start gap-2 rounded-md border border-border-subtle bg-raised/50 px-3 py-2 text-[11.5px] text-text-secondary">
          <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0 text-teal-accent" />
          <span>
            授权凭证以独立 <code className="font-mono text-text-primary">0600</code> 权限的{' '}
            <code className="font-mono text-text-primary">adc.json</code> 保存，不修改系统钥匙串或默认浏览器状态。
          </span>
        </div>

        {authError && (
          <div className="flex items-start gap-2 rounded-md bg-danger-soft px-3 py-2 text-[11.5px] text-danger">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="break-all">{authError}</span>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-border-subtle pt-3">
          <button
            type="button"
            onClick={handleClose}
            className="h-8 rounded-md px-3 text-xs text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          >
            取消
          </button>
          {isLiveMode && draftId ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleCompleteAuth()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-teal-accent px-3.5 text-xs font-semibold text-[#0d1514] transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              {busy ? '正在校验…' : '完成账号接入'}
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleOpenChromeAuth()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-amber-accent px-3.5 text-xs font-semibold text-[#111419] transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              <Globe className="h-3.5 w-3.5" />
              {busy ? '正在打开…' : '打开 Chrome 获取授权码'}
            </button>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
