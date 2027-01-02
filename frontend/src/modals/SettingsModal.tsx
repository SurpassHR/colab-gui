import { useEffect, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import type { UpdateCheckResult } from '../api/types';
import { ModalDialog } from '../components/ModalDialog';
import { Select } from '../components/Select';
import { useDemo } from '../demo/mockStore';
import { getPlatformBridge } from '../platform/bridge';

const TERMINAL_FONTS = [
  'JetBrains Mono',
  'SF Mono',
  'Menlo',
  'Monaco',
  'Fira Code',
  'Hack',
  'Source Code Pro',
  'IBM Plex Mono',
  'Cascadia Code',
  'Cascadia Mono',
  'Roboto Mono',
  'Ubuntu Mono',
  'DejaVu Sans Mono',
  'Liberation Mono',
  'Noto Sans Mono',
  'Inconsolata',
  'Anonymous Pro',
  'Overpass Mono',
  'Space Mono',
  'Iosevka',
  'Courier New',
  'Consolas',
  'Andale Mono',
  'PT Mono',
  'Sarasa Mono SC',
  'LXGW WenKai Mono',
  'PingFang SC',
  'Noto Sans CJK SC',
];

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
  const [terminalShell, setTerminalShell] = useState(settings.terminalShell);
  const [terminalAutoInstallZsh, setTerminalAutoInstallZsh] = useState(settings.terminalAutoInstallZsh);
  const [terminalAutoInstallOhMyZsh, setTerminalAutoInstallOhMyZsh] = useState(
    settings.terminalAutoInstallOhMyZsh,
  );
  const [terminalZshSyntaxHighlighting, setTerminalZshSyntaxHighlighting] = useState(
    settings.terminalZshSyntaxHighlighting,
  );
  const [terminalZshAutosuggestions, setTerminalZshAutosuggestions] = useState(
    settings.terminalZshAutosuggestions,
  );
  const [terminalZshRobbyrussellTheme, setTerminalZshRobbyrussellTheme] = useState(
    settings.terminalZshRobbyrussellTheme,
  );
  const [terminalLocale, setTerminalLocale] = useState(settings.terminalLocale);
  const [terminalFont, setTerminalFont] = useState(settings.terminalFont);
  const [terminalFallbackFont, setTerminalFallbackFont] = useState(settings.terminalFallbackFont);
  const [installedFonts, setInstalledFonts] = useState<string[]>([]);
  const [terminalFontSize, setTerminalFontSize] = useState(settings.terminalFontSize);
  const [showWelcomePage, setShowWelcomePage] = useState(settings.showWelcomePage);
  const [appVersion, setAppVersion] = useState('');
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [checkFeedback, setCheckFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setProxyUrl(settings.proxyUrl);
    setColabBinaryPath(settings.colabBinaryPath);
    setDefaultMountPath(settings.defaultMountPath);
    setAutoForwardPorts(settings.autoForwardPorts);
    setAuthBrowserMode(settings.authBrowserMode);
    setTerminalShell(settings.terminalShell);
    setTerminalAutoInstallZsh(settings.terminalAutoInstallZsh);
    setTerminalAutoInstallOhMyZsh(settings.terminalAutoInstallOhMyZsh);
    setTerminalZshSyntaxHighlighting(settings.terminalZshSyntaxHighlighting);
    setTerminalZshAutosuggestions(settings.terminalZshAutosuggestions);
    setTerminalZshRobbyrussellTheme(settings.terminalZshRobbyrussellTheme);
    setTerminalLocale(settings.terminalLocale);
    setTerminalFont(settings.terminalFont);
    setTerminalFallbackFont(settings.terminalFallbackFont);
    setTerminalFontSize(settings.terminalFontSize);
    setShowWelcomePage(settings.showWelcomePage);
  }, [open, settings]);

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

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void bridge
      .listLocalFonts()
      .then((fonts) => {
        if (!cancelled) setInstalledFonts(fonts);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const availableFonts = [
    ...new Set(
      [...installedFonts, ...TERMINAL_FONTS, terminalFont, terminalFallbackFont].filter(Boolean),
    ),
  ].sort((a, b) => a.localeCompare(b));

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
    updateSettings({
      proxyUrl,
      colabBinaryPath,
      defaultMountPath,
      autoForwardPorts,
      authBrowserMode,
      terminalShell,
      terminalAutoInstallZsh,
      terminalAutoInstallOhMyZsh,
      terminalZshSyntaxHighlighting,
      terminalZshAutosuggestions,
      terminalZshRobbyrussellTheme,
      terminalLocale,
      terminalFont,
      terminalFallbackFont,
      terminalFontSize,
      showWelcomePage,
    });
    onClose();
  };

  return (
    <ModalDialog
      open={open}
      title="工作台设置"
      subtitle="配置代理、Colab CLI 路径、默认挂载点、授权浏览器与 SSH 终端环境。"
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
          <Select
            value={authBrowserMode}
            onChange={(value) => setAuthBrowserMode(value as 'electron' | 'chrome')}
            options={[
              { value: 'electron', label: 'Electron 内置隔离分区（默认，清理 Electron UA）' },
              { value: 'chrome', label: '独立外部 Chrome / Chromium 配置目录（遇风控或 Passkey 时回退）' },
            ]}
          />
        </div>

        <div className="space-y-3 rounded-md border border-white/5 bg-canvas/50 p-3">
          <div className="text-xs font-medium text-text-primary">SSH 终端环境</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-text-secondary">默认 Shell</label>
              <Select
                value={terminalShell}
                onChange={(value) => setTerminalShell(value as 'zsh' | 'bash')}
                options={[
                  { value: 'zsh', label: 'zsh' },
                  { value: 'bash', label: 'bash' },
                ]}
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-text-secondary">Locale（LANG / LC_ALL）</label>
              <input
                type="text"
                value={terminalLocale}
                onChange={(e) => setTerminalLocale(e.target.value)}
                placeholder="C.UTF-8"
                className="h-9 w-full rounded-md bg-canvas px-3 font-mono text-xs text-text-primary focus:bg-raised focus:outline-none"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-text-secondary">终端字体</label>
              <Select
                value={terminalFont}
                onChange={setTerminalFont}
                options={availableFonts.map((font) => ({ value: font, label: font }))}
                filterable
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-text-secondary">
                Fallback 字体（中文等缺字回退）
              </label>
              <Select
                value={terminalFallbackFont}
                onChange={setTerminalFallbackFont}
                options={[
                  { value: '', label: '无（不指定）' },
                  ...availableFonts.map((font) => ({ value: font, label: font })),
                ]}
                filterable
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-text-secondary">终端字号（8–40 px）</label>
              <input
                type="number"
                min={8}
                max={40}
                step={0.5}
                value={terminalFontSize}
                onChange={(e) => setTerminalFontSize(Number(e.target.value) || 12.5)}
                className="h-9 w-full rounded-md bg-canvas px-3 font-mono text-xs text-text-primary focus:bg-raised focus:outline-none"
              />
            </div>
          </div>
          <label className="flex cursor-pointer items-center justify-between rounded-md bg-canvas/70 px-3 py-2.5 text-xs">
            <div>
              <div className="font-medium text-text-primary">缺少 zsh 时静默安装</div>
              <div className="text-[11px] text-text-muted">在远端 Colab VM 上通过 apt-get 自动安装 zsh</div>
            </div>
            <input
              type="checkbox"
              checked={terminalAutoInstallZsh}
              onChange={(e) => setTerminalAutoInstallZsh(e.target.checked)}
              className="h-4 w-4 accent-amber-accent"
            />
          </label>
          <label className="flex cursor-pointer items-center justify-between rounded-md bg-canvas/70 px-3 py-2.5 text-xs">
            <div>
              <div className="font-medium text-text-primary">缺少 Oh My Zsh 时静默安装</div>
              <div className="text-[11px] text-text-muted">无人值守安装到远端 ~/.oh-my-zsh，不覆盖已有 .zshrc</div>
            </div>
            <input
              type="checkbox"
              checked={terminalAutoInstallOhMyZsh}
              onChange={(e) => setTerminalAutoInstallOhMyZsh(e.target.checked)}
              className="h-4 w-4 accent-amber-accent"
            />
          </label>
          <label className="flex cursor-pointer items-center justify-between rounded-md bg-canvas/70 px-3 py-2.5 text-xs">
            <div>
              <div className="font-medium text-text-primary">zsh-syntax-highlighting</div>
              <div className="text-[11px] text-text-muted">开启 zsh 命令语法高亮（自动安装插件到远端 ~/.oh-my-zsh/custom/plugins）</div>
            </div>
            <input
              type="checkbox"
              checked={terminalZshSyntaxHighlighting}
              onChange={(e) => setTerminalZshSyntaxHighlighting(e.target.checked)}
              className="h-4 w-4 accent-amber-accent"
            />
          </label>
          <label className="flex cursor-pointer items-center justify-between rounded-md bg-canvas/70 px-3 py-2.5 text-xs">
            <div>
              <div className="font-medium text-text-primary">zsh-autosuggestions</div>
              <div className="text-[11px] text-text-muted">根据历史命令显示灰色自动建议</div>
            </div>
            <input
              type="checkbox"
              checked={terminalZshAutosuggestions}
              onChange={(e) => setTerminalZshAutosuggestions(e.target.checked)}
              className="h-4 w-4 accent-amber-accent"
            />
          </label>
          <label className="flex cursor-pointer items-center justify-between rounded-md bg-canvas/70 px-3 py-2.5 text-xs">
            <div>
              <div className="font-medium text-text-primary">robbyrussell 主题</div>
              <div className="text-[11px] text-text-muted">设置 ZSH_THEME=&quot;robbyrussell&quot;</div>
            </div>
            <input
              type="checkbox"
              checked={terminalZshRobbyrussellTheme}
              onChange={(e) => setTerminalZshRobbyrussellTheme(e.target.checked)}
              className="h-4 w-4 accent-amber-accent"
            />
          </label>
        </div>

        <label className="flex cursor-pointer items-center justify-between rounded-md bg-canvas/70 px-3 py-2.5 text-xs">
          <div>
            <div className="font-medium text-text-primary">启动时显示欢迎页</div>
            <div className="text-[11px] text-text-muted">
              开启：启动不恢复上次终端标签，在欢迎页选择活动会话打开；关闭：恢复上次未关闭的终端标签
            </div>
          </div>
          <input
            type="checkbox"
            checked={showWelcomePage}
            onChange={(e) => setShowWelcomePage(e.target.checked)}
            className="h-4 w-4 accent-amber-accent"
          />
        </label>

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
