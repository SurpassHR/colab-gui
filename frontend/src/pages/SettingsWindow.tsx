import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AppWindow,
  Bug,
  ExternalLink,
  FileText,
  Folder,
  Globe,
  Loader2,
  RefreshCw,
  Search,
  Settings,
  Terminal,
  X,
} from 'lucide-react';
import type { AppSettings } from '../api/types';
import { BrandIcon } from '../components/BrandIcon';
import { Select } from '../components/Select';
import { DemoProvider, useDemo } from '../demo/mockStore';
import { McpConfigModal } from '../modals/McpConfigModal';
import { getPlatformBridge } from '../platform/bridge';

type SettingsTabId = 'app' | 'terminal' | 'sftp' | 'mcp' | 'network' | 'system';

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
  'Roboto Mono',
  'Ubuntu Mono',
  'Sarasa Mono SC',
  'LXGW WenKai Mono',
  'PingFang SC',
  'Noto Sans CJK SC',
];

function SettingsWindowContent() {
  const { settings, telemetry, updateSettings, toasts, dismissToast } = useDemo();
  const bridge = getPlatformBridge();
  const isMacDesktop = bridge.isDesktop && bridge.platform === 'darwin';

  const [activeTab, setActiveTab] = useState<SettingsTabId>('app');
  const [searchQuery, setSearchQuery] = useState('');
  const [appVersion, setAppVersion] = useState('');
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [checkFeedback, setCheckFeedback] = useState<string | null>(null);
  const [installedFonts, setInstalledFonts] = useState<string[]>([]);
  const [mcpWizardOpen, setMcpWizardOpen] = useState(false);

  const [draft, setDraft] = useState<AppSettings>(settings);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!dirty) {
      setDraft(settings);
    }
  }, [settings, dirty]);

  useEffect(() => {
    let cancelled = false;
    void bridge
      .getAppVersion()
      .then((version) => {
        if (!cancelled) setAppVersion(version);
      })
      .catch(() => {});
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
  }, []);

  const patchDraft = (partial: Partial<AppSettings>) => {
    setDraft((prev) => ({ ...prev, ...partial }));
    setDirty(true);
  };

  const handleSave = () => {
    updateSettings(draft);
    void bridge.notifySettingsUpdated(draft as unknown as Record<string, unknown>);
    setDirty(false);
  };

  useEffect(() => {
    if (!dirty) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        updateSettings(draft);
        void bridge.notifySettingsUpdated(draft as unknown as Record<string, unknown>);
        setDirty(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [bridge, dirty, draft, updateSettings]);

  const handleCheckUpdates = async () => {
    setCheckingUpdate(true);
    setCheckFeedback(null);
    try {
      const res = await bridge.checkForUpdates();
      if (res.status === 'available') {
        setCheckFeedback(`发现新版本 v${res.version ?? ''}`);
      } else if (res.status === 'up-to-date') {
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

  const availableFonts = useMemo(
    () =>
      [
        ...new Set(
          [...installedFonts, ...TERMINAL_FONTS, draft.terminalFont, draft.terminalFallbackFont].filter(
            Boolean,
          ),
        ),
      ].sort((a, b) => a.localeCompare(b)),
    [installedFonts, draft.terminalFont, draft.terminalFallbackFont],
  );

  const navItems: Array<{ id: SettingsTabId; icon: React.ReactNode; label: string; keywords: string }> = [
    { id: 'app', icon: <AppWindow className="h-3.5 w-3.5" />, label: '应用', keywords: 'app version update 版本 更新 关于' },
    { id: 'terminal', icon: <Terminal className="h-3.5 w-3.5" />, label: '终端', keywords: 'shell zsh bash font locale 字体 字号 终端' },
    { id: 'sftp', icon: <Folder className="h-3.5 w-3.5" />, label: 'SFTP', keywords: 'drive mount path 挂载 路径 文件' },
    { id: 'mcp', icon: <Activity className="h-3.5 w-3.5" />, label: 'MCP 服务', keywords: 'mcp agent http endpoint 工具' },
    { id: 'network', icon: <Globe className="h-3.5 w-3.5" />, label: '代理与网络', keywords: 'proxy port forward 代理 转发 端口' },
    { id: 'system', icon: <Settings className="h-3.5 w-3.5" />, label: '系统', keywords: 'welcome browser cli 启动 浏览器' },
  ];

  const visibleTabs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return navItems;
    return navItems.filter(
      (item) => item.label.toLowerCase().includes(q) || item.keywords.includes(q),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery]);

  const mcp = telemetry.mcp;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-canvas text-text-primary">
      {/* Frameless macOS/desktop header matched to Netcatty Settings window */}
      <header className="app-drag shrink-0 border-b border-[#252c38] bg-[#151920] px-4 pb-2.5 pt-3">
        <div className="flex items-center justify-between">
          <div className={`text-sm font-semibold tracking-tight ${isMacDesktop ? 'pl-[64px]' : ''}`}>
            设置
          </div>
          {!isMacDesktop && (
            <button
              type="button"
              onClick={() => void bridge.closeWindow()}
              aria-label="关闭设置窗口"
              className="app-no-drag flex h-6 w-6 items-center justify-center rounded text-text-secondary hover:bg-hover hover:text-text-primary"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </header>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left slim category rail with search */}
        <aside className="flex w-48 shrink-0 flex-col gap-2 border-r border-[#252c38] bg-[#151920] p-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-muted" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索设置"
              className="h-8 w-full rounded-lg bg-transparent pl-8 pr-2 text-xs text-text-primary placeholder:text-text-muted focus:bg-panel focus:outline-none"
            />
          </div>
          <nav className="workbench-scroll space-y-0.5 overflow-y-auto">
            {visibleTabs.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`flex h-8 w-full items-center gap-2.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                    active
                      ? 'border-[#323c4c] bg-raised text-text-primary'
                      : 'border-transparent text-text-secondary hover:bg-hover/70 hover:text-text-primary'
                  }`}
                >
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
            {visibleTabs.length === 0 && (
              <div className="px-2.5 py-3 text-xs text-text-muted">没有匹配的设置项</div>
            )}
          </nav>
        </aside>

        {/* Right spacious content pane */}
        <main className="workbench-scroll flex-1 overflow-y-auto px-7 py-6">
          {activeTab === 'app' && (
            <div className="max-w-md space-y-6 pt-1">
              <div className="flex items-center gap-4">
                <BrandIcon className="h-16 w-16 shrink-0" />
                <div>
                  <div className="text-2xl font-bold tracking-tight text-text-primary">
                    Colab GUI
                  </div>
                  <div className="mt-0.5 font-mono text-sm tabular-nums text-text-muted">
                    {appVersion || '桌面工作台'}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => void handleCheckUpdates()}
                  disabled={checkingUpdate}
                  className="inline-flex h-9 items-center gap-2 rounded-lg border border-[#323c4c] bg-raised px-4 text-xs font-medium text-text-primary transition-colors hover:bg-hover disabled:opacity-60"
                >
                  {checkingUpdate ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-accent" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  检查更新
                </button>
                {checkFeedback && (
                  <span className="text-xs text-text-secondary">{checkFeedback}</span>
                )}
              </div>

              <div className="space-y-1 pt-2">
                <button
                  type="button"
                  onClick={() =>
                    void bridge.openExternalUrl('https://github.com/xmsthc/colab-gui/issues/new')
                  }
                  className="flex w-full items-center gap-3.5 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-hover/70"
                >
                  <Bug className="h-4 w-4 shrink-0 text-text-secondary" />
                  <span>
                    <div className="text-sm font-medium text-text-primary">反馈问题</div>
                    <div className="mt-0.5 text-xs text-text-muted">生成 GitHub issue</div>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void bridge.openExternalUrl('https://github.com/xmsthc/colab-gui')}
                  className="flex w-full items-center gap-3.5 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-hover/70"
                >
                  <ExternalLink className="h-4 w-4 shrink-0 text-text-secondary" />
                  <span>
                    <div className="text-sm font-medium text-text-primary">GitHub</div>
                    <div className="mt-0.5 text-xs text-text-muted">源代码与发布包</div>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void bridge.openExternalUrl('https://github.com/xmsthc/colab-gui/releases')
                  }
                  className="flex w-full items-center gap-3.5 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-hover/70"
                >
                  <FileText className="h-4 w-4 shrink-0 text-text-secondary" />
                  <span>
                    <div className="text-sm font-medium text-text-primary">更新内容</div>
                    <div className="mt-0.5 text-xs text-text-muted">查看发布说明</div>
                  </span>
                </button>
              </div>
            </div>
          )}

          {activeTab === 'terminal' && (
            <div className="max-w-lg space-y-4">
              <h2 className="text-base font-semibold">终端</h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-text-secondary">默认 Shell</label>
                  <Select
                    value={draft.terminalShell}
                    onChange={(value) => patchDraft({ terminalShell: value as 'zsh' | 'bash' })}
                    options={[
                      { value: 'zsh', label: 'zsh' },
                      { value: 'bash', label: 'bash' },
                    ]}
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-text-secondary">
                    Locale（LANG / LC_ALL）
                  </label>
                  <input
                    type="text"
                    value={draft.terminalLocale}
                    onChange={(e) => patchDraft({ terminalLocale: e.target.value })}
                    className="h-9 w-full rounded-md bg-panel px-3 font-mono text-xs text-text-primary focus:bg-raised focus:outline-none"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-text-secondary">终端字体</label>
                  <Select
                    value={draft.terminalFont}
                    onChange={(value) => patchDraft({ terminalFont: value })}
                    options={availableFonts.map((font) => ({ value: font, label: font }))}
                    filterable
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-text-secondary">Fallback 字体</label>
                  <Select
                    value={draft.terminalFallbackFont}
                    onChange={(value) => patchDraft({ terminalFallbackFont: value })}
                    options={[
                      { value: '', label: '无（不指定）' },
                      ...availableFonts.map((font) => ({ value: font, label: font })),
                    ]}
                    filterable
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-text-secondary">
                    终端字号（8–40 px）
                  </label>
                  <input
                    type="number"
                    min={8}
                    max={40}
                    step={0.5}
                    value={draft.terminalFontSize}
                    onChange={(e) =>
                      patchDraft({ terminalFontSize: Number(e.target.value) || 12.5 })
                    }
                    className="h-9 w-full rounded-md bg-panel px-3 font-mono text-xs text-text-primary focus:bg-raised focus:outline-none"
                  />
                </div>
              </div>
              <div className="divide-y divide-[#252c38] pt-2 text-xs">
                <label className="flex cursor-pointer items-center justify-between gap-4 py-3">
                  <div>
                    <div className="font-medium text-text-primary">缺少 zsh 时静默安装</div>
                    <div className="mt-0.5 text-[11px] text-text-muted">
                      在远端 Colab VM 上通过 apt-get 自动安装 zsh
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={draft.terminalAutoInstallZsh}
                    onChange={(e) => patchDraft({ terminalAutoInstallZsh: e.target.checked })}
                    className="h-4 w-4 accent-amber-accent"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-4 py-3">
                  <div>
                    <div className="font-medium text-text-primary">缺少 Oh My Zsh 时静默安装</div>
                    <div className="mt-0.5 text-[11px] text-text-muted">
                      无人值守安装到 ~/.oh-my-zsh，不覆盖已有 .zshrc
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={draft.terminalAutoInstallOhMyZsh}
                    onChange={(e) => patchDraft({ terminalAutoInstallOhMyZsh: e.target.checked })}
                    className="h-4 w-4 accent-amber-accent"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-4 py-3">
                  <div>
                    <div className="font-medium text-text-primary">zsh-syntax-highlighting</div>
                    <div className="mt-0.5 text-[11px] text-text-muted">
                      开启 zsh 命令语法高亮（自动安装插件到 ~/.oh-my-zsh/custom/plugins）
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={draft.terminalZshSyntaxHighlighting}
                    onChange={(e) =>
                      patchDraft({ terminalZshSyntaxHighlighting: e.target.checked })
                    }
                    className="h-4 w-4 accent-amber-accent"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-4 py-3">
                  <div>
                    <div className="font-medium text-text-primary">zsh-autosuggestions</div>
                    <div className="mt-0.5 text-[11px] text-text-muted">
                      根据历史命令显示灰色自动建议
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={draft.terminalZshAutosuggestions}
                    onChange={(e) => patchDraft({ terminalZshAutosuggestions: e.target.checked })}
                    className="h-4 w-4 accent-amber-accent"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-4 py-3">
                  <div>
                    <div className="font-medium text-text-primary">robbyrussell 主题</div>
                    <div className="mt-0.5 text-[11px] text-text-muted">
                      设置 ZSH_THEME=&quot;robbyrussell&quot;
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={draft.terminalZshRobbyrussellTheme}
                    onChange={(e) =>
                      patchDraft({ terminalZshRobbyrussellTheme: e.target.checked })
                    }
                    className="h-4 w-4 accent-amber-accent"
                  />
                </label>
              </div>
            </div>
          )}

          {activeTab === 'sftp' && (
            <div className="max-w-lg space-y-4">
              <h2 className="text-base font-semibold">SFTP</h2>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-text-secondary">
                  默认 Google Drive 挂载路径
                </label>
                <input
                  type="text"
                  value={draft.defaultMountPath}
                  onChange={(e) => patchDraft({ defaultMountPath: e.target.value })}
                  className="h-9 w-full rounded-md bg-panel px-3 font-mono text-xs text-text-primary focus:bg-raised focus:outline-none"
                />
              </div>
            </div>
          )}

          {activeTab === 'mcp' && (
            <div className="max-w-lg space-y-4 text-xs">
              <h2 className="text-base font-semibold">MCP 服务</h2>
              <div className="flex items-center justify-between">
                <span className="text-text-secondary">本地 Streamable HTTP 端点</span>
                <span
                  className={`rounded px-2 py-0.5 font-medium ${
                    mcp?.enabled ? 'bg-teal-soft text-teal-accent' : 'bg-panel text-text-muted'
                  }`}
                >
                  {mcp?.enabled ? '运行中' : '未启用'}
                </span>
              </div>
              <div className="truncate rounded-lg bg-panel px-3 py-2 font-mono text-text-secondary">
                {mcp?.endpoint ?? '/mcp'}
              </div>
              <div className="text-text-muted">
                {mcp?.discoveryReady ? `发现文件已就绪：${mcp.discoveryFile}` : '发现文件尚未写入'}
              </div>
              <button
                type="button"
                onClick={() => setMcpWizardOpen(true)}
                className="rounded-lg bg-amber-soft px-3.5 py-2 font-medium text-amber-accent hover:bg-amber-accent/25"
              >
                打开 MCP 配置向导
              </button>
            </div>
          )}

          {activeTab === 'network' && (
            <div className="max-w-lg space-y-4">
              <h2 className="text-base font-semibold">代理与网络</h2>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-text-secondary">
                  应用内代理覆盖（留空则继承系统环境变量）
                </label>
                <input
                  type="text"
                  value={draft.proxyUrl}
                  onChange={(e) => patchDraft({ proxyUrl: e.target.value })}
                  placeholder="http://127.0.0.1:7890"
                  className="h-9 w-full rounded-md bg-panel px-3 font-mono text-xs text-text-primary focus:bg-raised focus:outline-none"
                />
              </div>
              <label className="flex cursor-pointer items-center justify-between gap-4 border-t border-[#252c38] pt-3 text-xs">
                <div>
                  <div className="font-medium text-text-primary">自动转发新发现的远端端口</div>
                  <div className="mt-0.5 text-[11px] text-text-muted">
                    默认关闭；开启后检测到新监听端口时自动映射至 127.0.0.1
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={draft.autoForwardPorts}
                  onChange={(e) => patchDraft({ autoForwardPorts: e.target.checked })}
                  className="h-4 w-4 accent-amber-accent"
                />
              </label>
            </div>
          )}

          {activeTab === 'system' && (
            <div className="max-w-lg space-y-4">
              <h2 className="text-base font-semibold">系统</h2>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-text-secondary">
                  colab 可执行文件路径
                </label>
                <input
                  type="text"
                  value={draft.colabBinaryPath}
                  onChange={(e) => patchDraft({ colabBinaryPath: e.target.value })}
                  className="h-9 w-full rounded-md bg-panel px-3 font-mono text-xs text-text-primary focus:bg-raised focus:outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-text-secondary">
                  Google 授权浏览器策略
                </label>
                <Select
                  value={draft.authBrowserMode}
                  onChange={(value) =>
                    patchDraft({ authBrowserMode: value as 'electron' | 'chrome' })
                  }
                  options={[
                    { value: 'electron', label: 'Electron 内置隔离分区（默认，清理 Electron UA）' },
                    { value: 'chrome', label: '独立外部 Chrome / Chromium 配置目录' },
                  ]}
                />
              </div>
              <label className="flex cursor-pointer items-center justify-between gap-4 border-t border-[#252c38] pt-3 text-xs">
                <div>
                  <div className="font-medium text-text-primary">启动时打开资源中心</div>
                  <div className="mt-0.5 text-[11px] text-text-muted">
                    开启：启动不自动恢复终端标签；关闭：恢复上次未关闭的终端会话
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={draft.showWelcomePage}
                  onChange={(e) => patchDraft({ showWelcomePage: e.target.checked })}
                  className="h-4 w-4 accent-amber-accent"
                />
              </label>
            </div>
          )}
        </main>
      </div>

      {/* Show save bar only when user modifies a setting */}
      {dirty && (
        <footer className="flex h-12 shrink-0 items-center justify-end gap-2 border-t border-[#252c38] bg-[#151920] px-5">
          <span className="mr-auto text-xs text-amber-accent">有未保存的更改</span>
          <button
            type="button"
            onClick={() => {
              setDraft(settings);
              setDirty(false);
            }}
            className="h-8 rounded-md px-3 text-xs text-text-secondary hover:bg-hover hover:text-text-primary"
          >
            放弃
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="h-8 rounded-md bg-amber-accent px-4 text-xs font-semibold text-[#111419] hover:opacity-90"
          >
            保存设置
          </button>
        </footer>
      )}

      <McpConfigModal
        open={mcpWizardOpen}
        onClose={() => setMcpWizardOpen(false)}
        mcp={telemetry.mcp}
      />

      {toasts.length > 0 && (
        <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-72 flex-col gap-2">
          {toasts.map((t) => (
            <div
              key={t.id}
              className="pointer-events-auto flex items-start justify-between gap-2 rounded-lg bg-raised px-3 py-2 text-xs shadow-xl"
            >
              <span className="min-w-0 truncate">{t.title}</span>
              <button
                type="button"
                onClick={() => dismissToast(t.id)}
                className="text-text-muted hover:text-text-primary"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function SettingsWindow() {
  return (
    <DemoProvider>
      <SettingsWindowContent />
    </DemoProvider>
  );
}
