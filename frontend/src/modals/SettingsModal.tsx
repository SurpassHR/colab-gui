import { useEffect, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import type { UpdateCheckResult } from '../api/types';
import { ModalDialog } from '../components/ModalDialog';
import { Select } from '../components/Select';
import { useDemo } from '../demo/mockStore';
import { getPlatformBridge } from '../platform/bridge';
import { useLanguage, useT } from '../i18n';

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
  const t = useT();
  const language = useLanguage();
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
  ].sort((a, b) => a.localeCompare(b, language));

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
        setCheckFeedback(
          res.currentVersion
            ? t('modals.settings.upToDateWithVersion', { version: res.currentVersion })
            : t('modals.settings.upToDate'),
        );
      } else if (res.status === 'disabled') {
        setCheckFeedback(t('modals.settings.devUpdateDisabled'));
      } else {
        setCheckFeedback(
          t('modals.settings.checkFailed', {
            message: res.message || t('modals.settings.networkError'),
          }),
        );
      }
    } catch (err) {
      setCheckFeedback(
        t('modals.settings.checkFailed', {
          message: err instanceof Error ? err.message : t('modals.settings.networkError'),
        }),
      );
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
      title={t('modals.settings.title')}
      subtitle={t('modals.settings.subtitle')}
      onClose={onClose}
    >
      <form onSubmit={handleSave} className="space-y-4">
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-text-secondary">{t('modals.settings.proxyLabel')}</label>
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
            <label className="block text-xs font-medium text-text-secondary">{t('modals.settings.colabBinaryLabel')}</label>
            <input
              type="text"
              value={colabBinaryPath}
              onChange={(e) => setColabBinaryPath(e.target.value)}
              className="h-9 w-full rounded-md bg-canvas px-3 font-mono text-xs text-text-primary focus:bg-raised focus:outline-none"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-text-secondary">{t('modals.settings.defaultMountPathLabel')}</label>
            <input
              type="text"
              value={defaultMountPath}
              onChange={(e) => setDefaultMountPath(e.target.value)}
              className="h-9 w-full rounded-md bg-canvas px-3 font-mono text-xs text-text-primary focus:bg-raised focus:outline-none"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-text-secondary">{t('modals.settings.authBrowserLabel')}</label>
          <Select
            value={authBrowserMode}
            onChange={(value) => setAuthBrowserMode(value as 'electron' | 'chrome')}
            options={[
              { value: 'electron', label: t('modals.settings.authBrowserElectron') },
              { value: 'chrome', label: t('modals.settings.authBrowserChrome') },
            ]}
          />
        </div>

        <div className="space-y-3 rounded-md border border-white/5 bg-canvas/50 p-3">
          <div className="text-xs font-medium text-text-primary">{t('modals.settings.sshTerminalSection')}</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-text-secondary">{t('modals.settings.defaultShell')}</label>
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
              <label className="block text-xs font-medium text-text-secondary">{t('modals.settings.localeLabel')}</label>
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
              <label className="block text-xs font-medium text-text-secondary">{t('modals.settings.terminalFont')}</label>
              <Select
                value={terminalFont}
                onChange={setTerminalFont}
                options={availableFonts.map((font) => ({ value: font, label: font }))}
                filterable
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-text-secondary">
                {t('modals.settings.fallbackFontLabel')}
              </label>
              <Select
                value={terminalFallbackFont}
                onChange={setTerminalFallbackFont}
                options={[
                  { value: '', label: t('modals.settings.noFallbackFont') },
                  ...availableFonts.map((font) => ({ value: font, label: font })),
                ]}
                filterable
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-text-secondary">{t('modals.settings.terminalFontSizeLabel')}</label>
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
              <div className="font-medium text-text-primary">{t('modals.settings.autoInstallZshTitle')}</div>
              <div className="text-[11px] text-text-muted">{t('modals.settings.autoInstallZshDesc')}</div>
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
              <div className="font-medium text-text-primary">{t('modals.settings.autoInstallOhMyZshTitle')}</div>
              <div className="text-[11px] text-text-muted">{t('modals.settings.autoInstallOhMyZshDesc')}</div>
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
              <div className="text-[11px] text-text-muted">{t('modals.settings.syntaxHighlightingDesc')}</div>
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
              <div className="text-[11px] text-text-muted">{t('modals.settings.autosuggestionsDesc')}</div>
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
              <div className="font-medium text-text-primary">{t('modals.settings.robbyrussellTitle')}</div>
              <div className="text-[11px] text-text-muted">{t('modals.settings.robbyrussellDesc')}</div>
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
            <div className="font-medium text-text-primary">{t('modals.settings.showWelcomeTitle')}</div>
            <div className="text-[11px] text-text-muted">
              {t('modals.settings.showWelcomeDesc')}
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
            <div className="font-medium text-text-primary">{t('modals.settings.autoForwardTitle')}</div>
            <div className="text-[11px] text-text-muted">{t('modals.settings.autoForwardDesc')}</div>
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
              <div className="font-medium text-text-primary">{t('modals.settings.appUpdateTitle')}</div>
              <div className="text-[11px] text-text-muted">
                {appVersion
                  ? t('modals.settings.currentVersion', { version: appVersion })
                  : t('modals.settings.desktopApp')}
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
                  {t('modals.settings.checkingUpdates')}
                </>
              ) : (
                <>
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('modals.settings.checkUpdates')}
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
            {t('modals.settings.cancel')}
          </button>
          <button
            type="submit"
            className="h-8 rounded-md bg-amber-accent px-3.5 text-xs font-semibold text-[#111419] transition-opacity hover:opacity-90"
          >
            {t('modals.settings.saveSettings')}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
