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
import { useLanguage, useT } from '../i18n';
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
  const t = useT();
  const language = useLanguage();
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
        setCheckFeedback(t('settings.app.updateAvailable', { version: res.version ?? '' }));
      } else if (res.status === 'up-to-date') {
        setCheckFeedback(
          res.currentVersion
            ? t('settings.app.upToDateWithVersion', { version: res.currentVersion })
            : t('settings.app.upToDate'),
        );
      } else if (res.status === 'disabled') {
        setCheckFeedback(t('settings.app.updateDisabled'));
      } else {
        setCheckFeedback(
          t('settings.app.updateFailed', { message: res.message || t('settings.app.networkError') }),
        );
      }
    } catch (err) {
      setCheckFeedback(
        t('settings.app.updateFailed', {
          message: err instanceof Error ? err.message : t('settings.app.networkError'),
        }),
      );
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
      ].sort((a, b) => a.localeCompare(b, language)),
    [installedFonts, draft.terminalFont, draft.terminalFallbackFont, language],
  );

  const navItems: Array<{ id: SettingsTabId; icon: React.ReactNode; label: string; keywords: string }> = [
    { id: 'app', icon: <AppWindow className="h-3.5 w-3.5" />, label: t('settings.tabs.app'), keywords: t('settings.tabs.app.keywords') },
    { id: 'terminal', icon: <Terminal className="h-3.5 w-3.5" />, label: t('settings.tabs.terminal'), keywords: t('settings.tabs.terminal.keywords') },
    { id: 'sftp', icon: <Folder className="h-3.5 w-3.5" />, label: t('settings.tabs.sftp'), keywords: t('settings.tabs.sftp.keywords') },
    { id: 'mcp', icon: <Activity className="h-3.5 w-3.5" />, label: t('settings.tabs.mcp'), keywords: t('settings.tabs.mcp.keywords') },
    { id: 'network', icon: <Globe className="h-3.5 w-3.5" />, label: t('settings.tabs.network'), keywords: t('settings.tabs.network.keywords') },
    { id: 'system', icon: <Settings className="h-3.5 w-3.5" />, label: t('settings.tabs.system'), keywords: t('settings.tabs.system.keywords') },
  ];

  const visibleTabs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return navItems;
    return navItems.filter(
      (item) => item.label.toLowerCase().includes(q) || item.keywords.includes(q),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery, language]);

  const mcp = telemetry.mcp;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-canvas text-text-primary">
      {/* Frameless macOS/desktop header matched to Netcatty Settings window */}
      <header className="app-drag shrink-0 border-b border-[#252c38] bg-[#151920] px-4 pb-2.5 pt-3">
        <div className="flex items-center justify-between">
          <div className={`text-sm font-semibold tracking-tight ${isMacDesktop ? 'pl-[64px]' : ''}`}>
            {t('settings.title')}
          </div>
          {!isMacDesktop && (
            <button
              type="button"
              onClick={() => void bridge.closeWindow()}
              aria-label={t('settings.closeWindow')}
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
              placeholder={t('settings.search.placeholder')}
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
              <div className="px-2.5 py-3 text-xs text-text-muted">{t('settings.search.noResults')}</div>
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
                    {appVersion || t('settings.app.subtitle')}
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-text-secondary">
                  {t('settings.app.language')}
                </label>
                <Select
                  value={draft.language}
                  onChange={(value) =>
                    patchDraft({ language: value as AppSettings['language'] })
                  }
                  options={[
                    { value: 'system', label: t('settings.app.language.system') },
                    { value: 'zh-CN', label: t('settings.app.language.zhCN') },
                    { value: 'en-US', label: t('settings.app.language.enUS') },
                  ]}
                />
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
                  {t('settings.app.checkUpdate')}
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
                    <div className="text-sm font-medium text-text-primary">{t('settings.app.feedback')}</div>
                    <div className="mt-0.5 text-xs text-text-muted">{t('settings.app.feedbackHint')}</div>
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
                    <div className="mt-0.5 text-xs text-text-muted">{t('settings.app.githubHint')}</div>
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
                    <div className="text-sm font-medium text-text-primary">{t('settings.app.changelog')}</div>
                    <div className="mt-0.5 text-xs text-text-muted">{t('settings.app.changelogHint')}</div>
                  </span>
                </button>
              </div>
            </div>
          )}

          {activeTab === 'terminal' && (
            <div className="max-w-lg space-y-4">
              <h2 className="text-base font-semibold">{t('settings.terminal.title')}</h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-text-secondary">{t('settings.terminal.defaultShell')}</label>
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
                    {t('settings.terminal.locale')}
                  </label>
                  <input
                    type="text"
                    value={draft.terminalLocale}
                    onChange={(e) => patchDraft({ terminalLocale: e.target.value })}
                    className="h-9 w-full rounded-md bg-panel px-3 font-mono text-xs text-text-primary focus:bg-raised focus:outline-none"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-text-secondary">{t('settings.terminal.font')}</label>
                  <Select
                    value={draft.terminalFont}
                    onChange={(value) => patchDraft({ terminalFont: value })}
                    options={availableFonts.map((font) => ({ value: font, label: font }))}
                    filterable
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-text-secondary">{t('settings.terminal.fallbackFont')}</label>
                  <Select
                    value={draft.terminalFallbackFont}
                    onChange={(value) => patchDraft({ terminalFallbackFont: value })}
                    options={[
                      { value: '', label: t('settings.terminal.noFallback') },
                      ...availableFonts.map((font) => ({ value: font, label: font })),
                    ]}
                    filterable
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-text-secondary">
                    {t('settings.terminal.fontSize')}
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
                    <div className="font-medium text-text-primary">{t('settings.terminal.autoInstallZsh')}</div>
                    <div className="mt-0.5 text-[11px] text-text-muted">
                      {t('settings.terminal.autoInstallZshHint')}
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
                    <div className="font-medium text-text-primary">{t('settings.terminal.autoInstallOhMyZsh')}</div>
                    <div className="mt-0.5 text-[11px] text-text-muted">
                      {t('settings.terminal.autoInstallOhMyZshHint')}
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
                      {t('settings.terminal.zshSyntaxHighlightingHint')}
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
                      {t('settings.terminal.zshAutosuggestionsHint')}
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
                    <div className="font-medium text-text-primary">{t('settings.terminal.robbyrussell')}</div>
                    <div className="mt-0.5 text-[11px] text-text-muted">
                      {t('settings.terminal.robbyrussellHint')}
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
              <h2 className="text-base font-semibold">{t('settings.sftp.title')}</h2>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-text-secondary">
                  {t('settings.sftp.defaultMountPath')}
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
              <h2 className="text-base font-semibold">{t('settings.mcp.title')}</h2>
              <div className="flex items-center justify-between">
                <span className="text-text-secondary">{t('settings.mcp.localEndpoint')}</span>
                <span
                  className={`rounded px-2 py-0.5 font-medium ${
                    mcp?.enabled ? 'bg-teal-soft text-teal-accent' : 'bg-panel text-text-muted'
                  }`}
                >
                  {mcp?.enabled ? t('settings.mcp.running') : t('settings.mcp.disabled')}
                </span>
              </div>
              <div className="truncate rounded-lg bg-panel px-3 py-2 font-mono text-text-secondary">
                {mcp?.endpoint ?? '/mcp'}
              </div>
              <div className="text-text-muted">
                {mcp?.discoveryReady ? t('settings.mcp.discoveryReady', { file: mcp.discoveryFile ?? '' }) : t('settings.mcp.discoveryPending')}
              </div>
              <button
                type="button"
                onClick={() => setMcpWizardOpen(true)}
                className="rounded-lg bg-amber-soft px-3.5 py-2 font-medium text-amber-accent hover:bg-amber-accent/25"
              >
                {t('settings.mcp.openWizard')}
              </button>
            </div>
          )}

          {activeTab === 'network' && (
            <div className="max-w-lg space-y-4">
              <h2 className="text-base font-semibold">{t('settings.network.title')}</h2>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-text-secondary">
                  {t('settings.network.proxyLabel')}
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
                  <div className="font-medium text-text-primary">{t('settings.network.autoForward')}</div>
                  <div className="mt-0.5 text-[11px] text-text-muted">
                    {t('settings.network.autoForwardHint')}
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
              <h2 className="text-base font-semibold">{t('settings.system.title')}</h2>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-text-secondary">
                  {t('settings.system.colabBinaryPath')}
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
                  {t('settings.system.authBrowserPolicy')}
                </label>
                <Select
                  value={draft.authBrowserMode}
                  onChange={(value) =>
                    patchDraft({ authBrowserMode: value as 'electron' | 'chrome' })
                  }
                  options={[
                    { value: 'electron', label: t('settings.system.authBrowserElectron') },
                    { value: 'chrome', label: t('settings.system.authBrowserChrome') },
                  ]}
                />
              </div>
              <label className="flex cursor-pointer items-center justify-between gap-4 border-t border-[#252c38] pt-3 text-xs">
                <div>
                  <div className="font-medium text-text-primary">{t('settings.system.showWelcome')}</div>
                  <div className="mt-0.5 text-[11px] text-text-muted">
                    {t('settings.system.showWelcomeHint')}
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
          <span className="mr-auto text-xs text-amber-accent">{t('settings.footer.unsaved')}</span>
          <button
            type="button"
            onClick={() => {
              setDraft(settings);
              setDirty(false);
            }}
            className="h-8 rounded-md px-3 text-xs text-text-secondary hover:bg-hover hover:text-text-primary"
          >
            {t('settings.footer.discard')}
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="h-8 rounded-md bg-amber-accent px-4 text-xs font-semibold text-[#111419] hover:opacity-90"
          >
            {t('settings.footer.save')}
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
