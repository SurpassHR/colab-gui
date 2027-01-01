import { useEffect, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import type { UpdateCheckResult } from '../api/types';
import { ModalDialog } from '../components/ModalDialog';
import { useDemo } from '../demo/mockStore';
import { getPlatformBridge } from '../platform/bridge';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  onCheckUpdates?: () => Promise<UpdateCheckResult>;
}

export function SettingsModal({ open, onClose, onCheckUpdates }: SettingsModalProps) {
  const { settings, updateSettings } = useDemo();
  const bridge = getPlatformBridge();
  const [proxyUrl, setProxyUrl] = useState(settings.proxyUrl);
  const [colabBinaryPath, setColabBinaryPath] = useState(settings.colabBinaryPath);
  const [defaultMountPath, setDefaultMountPath] = useState(settings.defaultMountPath);
  const [autoForwardPorts, setAutoForwardPorts] = useState(settings.autoForwardPorts);
  const [authBrowserMode, setAuthBrowserMode] = useState(settings.authBrowserMode);
  const [appVersion, setAppVersion] = useState('');
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [checkFeedback, setCheckFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !bridge.isDesktop) return;
    let cancelled = false;
    setCheckFeedback(null);
    void bridge
      .getAppVersion()
      .then((version) => {
        if (!cancelled) setAppVersion(version);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, bridge.isDesktop]);

  const handleCheckUpdates = async () => {
    setCheckingUpdate(true);
    setCheckFeedback(null);
    try {
      const checkFn = onCheckUpdates ?? bridge.checkForUpdates;
      const res = await checkFn();
      if (res.status === 'available') {
        onClose();
        return;
      }
      if (res.status === 'up-to-date') {
        setCheckFeedback(`已是最新版本${res.currentVersion ? ` (v${res.currentVersion})` : ''}`);
      } else if (res.status === 'disabled') {
        setCheckFeedback('开发模式下未启用自动更新');
      } else {
        setCheckFeedback(`检查失败：${res.message || '网络异常'}`);
      }
    } catch (err) {
      setCheckFeedback(`检查失败：${err instanceof Error ? err.message : '网络异常'}`);
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    updateSettings({ proxyUrl, colabBinaryPath, defaultMountPath, autoForwardPorts, authBrowserMode });
    onClose();
  };

  return (
    <ModalDialog
      open={open}
      title="工作台设置"
      subtitle="配置代理、Colab CLI 路径、默认挂载点与账号隔离授权浏览器。"
      onClose={onClose}
    >
      <form onSubmit={handleSave} className="space-y-4">
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-text-secondary">应用内代理覆盖（留空则继承系统环境变量）</label>
          <input
            type="text"
            value={proxyUrl}
            onChange={(e) => setProxyUrl(e.target.value)}
            placeholder="http://127.0.0.1:7890"
            className="h-9 w-full rounded-md bg-canvas px-3 font-mono text-xs text-text-primary focus:bg-raised focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-text-secondary">colab 可执行文件路径</label>
            <input
              type="text"
              value={colabBinaryPath}
              onChange={(e) => setColabBinaryPath(e.target.value)}
              className="h-9 w-full rounded-md bg-canvas px-3 font-mono text-xs text-text-primary focus:bg-raised focus:outline-none"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-text-secondary">默认 Drive 挂载路径</label>
            <input
              type="text"
              value={defaultMountPath}
              onChange={(e) => setDefaultMountPath(e.target.value)}
              className="h-9 w-full rounded-md bg-canvas px-3 font-mono text-xs text-text-primary focus:bg-raised focus:outline-none"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-text-secondary">Google 授权浏览器策略</label>
          <select
            value={authBrowserMode}
            onChange={(e) => setAuthBrowserMode(e.target.value as 'electron' | 'chrome')}
            className="h-9 w-full rounded-md bg-canvas px-2.5 text-xs text-text-primary focus:bg-raised focus:outline-none"
          >
            <option value="electron">Electron 内置隔离分区（默认，清理 Electron UA）</option>
            <option value="chrome">独立外部 Chrome / Chromium 配置目录（遇风控或 Passkey 时回退）</option>
          </select>
        </div>

        <label className="flex cursor-pointer items-center justify-between rounded-md bg-canvas/70 px-3 py-2.5 text-xs">
          <div>
            <div className="font-medium text-text-primary">自动转发新发现的远端端口</div>
            <div className="text-[11px] text-text-muted">默认关闭；开启后检测到新监听端口时自动映射至 127.0.0.1</div>
          </div>
          <input
            type="checkbox"
            checked={autoForwardPorts}
            onChange={(e) => setAutoForwardPorts(e.target.checked)}
            className="h-4 w-4 accent-amber-accent"
          />
        </label>

        {bridge.isDesktop && (
          <div className="flex items-center justify-between gap-3 rounded-md bg-canvas/70 px-3 py-2.5 text-xs">
            <div className="min-w-0">
              <div className="font-medium text-text-primary">应用版本与更新</div>
              <div className="text-[11px] text-text-muted">
                {appVersion ? `当前版本 v${appVersion}` : '桌面端应用'}
                {checkFeedback ? ` · ${checkFeedback}` : ''}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleCheckUpdates()}
              disabled={checkingUpdate}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-raised px-3 text-xs font-medium text-text-primary transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-60"
            >
              {checkingUpdate ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-accent" />
                  检查中…
                </>
              ) : (
                <>
                  <RefreshCw className="h-3.5 w-3.5" />
                  检查更新
                </>
              )}
            </button>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="h-8 rounded-md px-3 text-xs text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          >
            取消
          </button>
          <button
            type="submit"
            className="h-8 rounded-md bg-amber-accent px-3.5 text-xs font-semibold text-[#111419] transition-opacity hover:opacity-90"
          >
            保存设置
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
