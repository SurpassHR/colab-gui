import { Component, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { AppSettings, DeploymentInfo, FileEntry, UpdateStatus } from './api/types';
import { DemoProvider, useDemo } from './demo/mockStore';
import { getLanguage, t, useT } from './i18n';
import { getPlatformBridge } from './platform/bridge';
import { DeployLogPanel } from './panels/DeployLogPanel';
import { AddAccountModal } from './modals/AddAccountModal';
import { DriveMountModal } from './modals/DriveMountModal';
import { McpConfigModal } from './modals/McpConfigModal';
import { NewSessionModal } from './modals/NewSessionModal';
import { SettingsModal } from './modals/SettingsModal';
import { QuitConfirmModal } from './modals/QuitConfirmModal';
import { UpdatePrompt } from './components/UpdatePrompt';
import { TopTabBar, sessionTabKey, type WorkspaceTab } from './shell/TopTabBar';
import { VaultsView } from './shell/VaultsView';
import { SessionWorkspace } from './shell/SessionWorkspace';
import { SftpWorkspace } from './shell/SftpWorkspace';
import { SessionsRail } from './shell/SessionsRail';
import type { DrawerTabId } from './shell/SessionDrawer';

const SHELL_STATE_KEY = 'colab-gui:shell-state:v1';

interface PersistedShellState {
  openSessionTabs: Array<{ key: string; accountId: string; sessionName: string }>;
  drawerOpen: boolean;
  drawerTab: DrawerTabId;
  drawerSide: 'left' | 'right';
  drawerWidth: number;
  sessionsRailOpen: boolean;
}

function loadShellState(): PersistedShellState {
  const fallback: PersistedShellState = {
    openSessionTabs: [],
    drawerOpen: true,
    drawerTab: 'files',
    drawerSide: 'left',
    drawerWidth: 392,
    sessionsRailOpen: false,
  };
  try {
    const raw = window.localStorage.getItem(SHELL_STATE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedShellState>;
    const rawWidth = typeof parsed.drawerWidth === 'number' ? parsed.drawerWidth : 392;
    return {
      openSessionTabs: Array.isArray(parsed.openSessionTabs) ? parsed.openSessionTabs : [],
      drawerOpen: typeof parsed.drawerOpen === 'boolean' ? parsed.drawerOpen : true,
      drawerTab: parsed.drawerTab ?? 'files',
      drawerSide: parsed.drawerSide === 'right' ? 'right' : 'left',
      drawerWidth: Math.min(620, Math.max(280, rawWidth)),
      sessionsRailOpen: Boolean(parsed.sessionsRailOpen),
    };
  } catch {
    return fallback;
  }
}

function saveShellState(state: PersistedShellState): void {
  try {
    window.localStorage.setItem(SHELL_STATE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

function Workbench() {
  const {
    accounts,
    activeAccount,
    activeSession,
    deployments,
    telemetry,
    toasts,
    settings,
    selectSession,
    applyExternalSettings,
    dismissToast,
    flushPersistedState,
    terminalFocus,
    terminateSessionTerminals,
  } = useDemo();
  const tr = useT();

  const [initialShell] = useState<PersistedShellState>(() => loadShellState());
  const [activeTab, setActiveTab] = useState<WorkspaceTab>({ kind: 'vaults' });
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const [openSessionTabs, setOpenSessionTabs] = useState(initialShell.openSessionTabs);
  const openSessionTabsRef = useRef(openSessionTabs);
  openSessionTabsRef.current = openSessionTabs;
  const [openDeployTabs, setOpenDeployTabs] = useState<Array<{ deployId: string; title: string }>>(
    [],
  );
  const openDeployTabsRef = useRef(openDeployTabs);
  openDeployTabsRef.current = openDeployTabs;
  const [lastClosedDeploy, setLastClosedDeploy] = useState<{
    deployId: string;
    title: string;
  } | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(initialShell.drawerOpen);
  const [drawerTab, setDrawerTab] = useState<DrawerTabId>(initialShell.drawerTab);
  const [drawerSide, setDrawerSide] = useState<'left' | 'right'>(initialShell.drawerSide);
  const [drawerWidth, setDrawerWidth] = useState<number>(initialShell.drawerWidth);
  const [sessionsRailOpen, setSessionsRailOpen] = useState<boolean>(initialShell.sessionsRailOpen);

  const [addAccountOpen, setAddAccountOpen] = useState(false);
  const [newSessionRequest, setNewSessionRequest] = useState<{
    accountId: string;
    templateId?: string;
  } | null>(null);
  const openNewSession = useCallback((accountId: string, templateId?: string) => {
    setNewSessionRequest(templateId ? { accountId, templateId } : { accountId });
  }, []);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mcpWizardOpen, setMcpWizardOpen] = useState(false);
  const [quitConfirmOpen, setQuitConfirmOpen] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(null);

  useEffect(() => {
    saveShellState({
      openSessionTabs,
      drawerOpen,
      drawerTab,
      drawerSide,
      drawerWidth,
      sessionsRailOpen,
    });
  }, [openSessionTabs, drawerOpen, drawerTab, drawerSide, drawerWidth, sessionsRailOpen]);

  const openSessionTab = useCallback(
    (accountId: string, sessionName: string) => {
      const key = sessionTabKey(accountId, sessionName);
      selectSession(accountId, sessionName);
      setOpenSessionTabs((prev) =>
        prev.some((t) => t.key === key) ? prev : [...prev, { key, accountId, sessionName }],
      );
      setActiveTab({ kind: 'session', key, accountId, sessionName });
    },
    [selectSession],
  );

  useEffect(() => {
    if (!terminalFocus) return;
    openSessionTab(terminalFocus.accountId, terminalFocus.sessionName);
  }, [openSessionTab, terminalFocus]);

  const closeSessionTab = useCallback(
    (key: string) => {
      const closing = openSessionTabsRef.current.find((t) => t.key === key);
      const next = openSessionTabsRef.current.filter((t) => t.key !== key);
      setOpenSessionTabs(next);
      if (closing) {
        terminateSessionTerminals(closing.accountId, closing.sessionName);
      }
      const cur = activeTabRef.current;
      if (cur.kind === 'session' && cur.key === key) {
        if (next.length > 0) setActiveTab({ kind: 'session', ...next[next.length - 1] });
        else setActiveTab({ kind: 'vaults' });
      }
    },
    [terminateSessionTerminals],
  );

  const openDeployLogTab = useCallback((deploy: DeploymentInfo) => {
    const title = tr('app.deployTabTitle', { name: deploy.templateName });
    setLastClosedDeploy(null);
    setOpenDeployTabs((prev) =>
      prev.some((t) => t.deployId === deploy.deployId)
        ? prev
        : [...prev, { deployId: deploy.deployId, title }],
    );
    setActiveTab({ kind: 'deploy-log', deployId: deploy.deployId, title });
  }, [tr]);

  const closeDeployTab = useCallback((deployId: string) => {
    const closing = openDeployTabsRef.current.find((t) => t.deployId === deployId);
    if (closing) setLastClosedDeploy(closing);
    const next = openDeployTabsRef.current.filter((t) => t.deployId !== deployId);
    setOpenDeployTabs(next);
    const cur = activeTabRef.current;
    if (cur.kind === 'deploy-log' && cur.deployId === deployId) {
      if (next.length > 0) setActiveTab({ kind: 'deploy-log', ...next[next.length - 1] });
      else setActiveTab({ kind: 'vaults' });
    }
  }, []);

  const reopenDeployLog = useCallback(() => {
    if (lastClosedDeploy) {
      const closed = deployments.find((d) => d.deployId === lastClosedDeploy.deployId);
      if (closed) {
        openDeployLogTab(closed);
        return;
      }
    }
    const latest = [...deployments].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt, getLanguage()))[0];
    if (latest) openDeployLogTab(latest);
  }, [deployments, lastClosedDeploy, openDeployLogTab]);

  const openFilePreview = useCallback(
    (accountId: string, sessionName: string, entry: FileEntry) => {
      if (!accountId || !sessionName) return;
      void getPlatformBridge().openFileWindow({ accountId, sessionName, entry });
    },
    [],
  );

  const hasRunningSessions = accounts.some((account) => account.sessions.length > 0);
  useEffect(() => {
    return getPlatformBridge().onQuitRequested(() => {
      if (!hasRunningSessions) {
        saveShellState({
          openSessionTabs,
          drawerOpen,
          drawerTab,
          drawerSide,
          drawerWidth,
          sessionsRailOpen,
        });
        flushPersistedState();
        setQuitConfirmOpen(false);
        void getPlatformBridge().confirmQuit();
        return;
      }
      setQuitConfirmOpen(true);
    });
  }, [
    hasRunningSessions,
    flushPersistedState,
    openSessionTabs,
    drawerOpen,
    drawerTab,
    drawerSide,
    drawerWidth,
    sessionsRailOpen,
  ]);

  useEffect(() => {
    return getPlatformBridge().onUpdateStatus((status) => {
      if (status.state === 'available' && dismissedUpdateVersion === status.version) {
        return;
      }
      setUpdateStatus(status);
    });
  }, [dismissedUpdateVersion]);

  useEffect(() => {
    return getPlatformBridge().onSettingsUpdated((nextSettings) => {
      applyExternalSettings(nextSettings as Partial<AppSettings>);
    });
  }, [applyExternalSettings]);

  const handleOpenSettings = useCallback(() => {
    const bridge = getPlatformBridge();
    if (bridge.isDesktop) {
      void bridge.openSettingsWindow().then((opened) => {
        if (!opened) setSettingsOpen(true);
      });
      return;
    }
    setSettingsOpen(true);
  }, []);

  useEffect(() => {
    return getPlatformBridge().onCloseActiveTab(() => {
      const cur = activeTabRef.current;
      if (cur.kind === 'session') {
        closeSessionTab(cur.key);
      } else if (cur.kind === 'deploy-log') {
        closeDeployTab(cur.deployId);
      }
    });
  }, [closeDeployTab, closeSessionTab]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.altKey) return;
      if (!e.shiftKey && e.key === ',') {
        e.preventDefault();
        handleOpenSettings();
      } else if (!e.shiftKey && e.key === '1') {
        e.preventDefault();
        setActiveTab({ kind: 'vaults' });
      } else if (!e.shiftKey && e.key === '2') {
        e.preventDefault();
        setActiveTab({ kind: 'sftp' });
      } else if (e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setDrawerOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleOpenSettings]);

  useEffect(() => {
    if (!settings.showWelcomePage && openSessionTabs.length === 0 && activeAccount && activeSession) {
      openSessionTab(activeAccount.id, activeSession.name);
    }
    // Run only once when initial accounts hydrate
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.showWelcomePage]);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-canvas text-text-primary">
      <TopTabBar
        activeTab={activeTab}
        sessionsRailOpen={sessionsRailOpen}
        onToggleSessionsRail={() => setSessionsRailOpen((v) => !v)}
        openSessionTabs={openSessionTabs}
        openDeployTabs={openDeployTabs}
        onSelectTab={setActiveTab}
        onCloseSessionTab={closeSessionTab}
        onCloseDeployTab={closeDeployTab}
        onOpenNewSession={() => openNewSession(accounts[0]?.id ?? '')}
        onOpenDeployLog={reopenDeployLog}
        onOpenSettings={handleOpenSettings}
        onOpenMcpWizard={() => setMcpWizardOpen(true)}
      />

      {/* Main Workspace Area */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div
          style={{ width: sessionsRailOpen ? 208 : 0 }}
          aria-hidden={!sessionsRailOpen}
          inert={!sessionsRailOpen}
          className={`sidebar-transition flex h-full shrink-0 overflow-hidden ${
            sessionsRailOpen ? 'opacity-100' : 'pointer-events-none opacity-0'
          }`}
        >
          <SessionsRail
            activeAccountId={activeTab.kind === 'session' ? activeTab.accountId : undefined}
            activeSessionName={activeTab.kind === 'session' ? activeTab.sessionName : undefined}
            onSelectSession={openSessionTab}
            onOpenNewSession={(accountId) => openNewSession(accountId)}
            onCollapse={() => setSessionsRailOpen(false)}
          />
        </div>
        {activeTab.kind === 'vaults' && (
          <VaultsView
            onOpenAddAccount={() => setAddAccountOpen(true)}
            onOpenNewSession={(accountId, templateId) => openNewSession(accountId, templateId)}
            onOpenSession={openSessionTab}
            onOpenDeployLog={openDeployLogTab}
            onOpenSettings={handleOpenSettings}
            onOpenMcpWizard={() => setMcpWizardOpen(true)}
          />
        )}

        {activeTab.kind === 'sftp' && (
          <SftpWorkspace
            onOpenPreview={(entry) => {
              if (activeAccount && activeSession) {
                openFilePreview(activeAccount.id, activeSession.name, entry);
              }
            }}
          />
        )}

        {/* Keep open session workspaces mounted so switching tabs never drops PTY/scrollback */}
        {openSessionTabs.map((tab) => {
          const isCurrent = activeTab.kind === 'session' && activeTab.key === tab.key;
          return (
            <div
              key={tab.key}
              className={isCurrent ? 'flex min-h-0 flex-1 overflow-hidden' : 'hidden'}
            >
              <SessionWorkspace
                accountId={tab.accountId}
                sessionName={tab.sessionName}
                isActive={isCurrent}
                drawerOpen={drawerOpen}
                drawerTab={drawerTab}
                drawerSide={drawerSide}
                drawerWidth={drawerWidth}
                onDrawerOpenChange={setDrawerOpen}
                onDrawerTabChange={setDrawerTab}
                onDrawerWidthChange={setDrawerWidth}
                onToggleDrawerSide={() => setDrawerSide((s) => (s === 'left' ? 'right' : 'left'))}
                onExpandSftp={() => setActiveTab({ kind: 'sftp' })}
                onOpenPreview={(entry) => openFilePreview(tab.accountId, tab.sessionName, entry)}
                onOpenDeployLog={openDeployLogTab}
                onOpenNewSession={(accountId, templateId) => openNewSession(accountId, templateId)}
              />
            </div>
          );
        })}

        {activeTab.kind === 'deploy-log' && (
          <div className="min-h-0 min-w-0 flex-1 overflow-hidden bg-[#101318]">
            <DeployLogPanel
              deployId={activeTab.deployId}
              onOpenTerminal={openSessionTab}
              onRedeployed={openDeployLogTab}
            />
          </div>
        )}
      </div>

      {/* Modals */}
      <AddAccountModal open={addAccountOpen} onClose={() => setAddAccountOpen(false)} />
      <DriveMountModal />
      <NewSessionModal
        open={Boolean(newSessionRequest)}
        defaultAccountId={newSessionRequest?.accountId ?? ''}
        defaultTemplateId={newSessionRequest?.templateId}
        onClose={() => setNewSessionRequest(null)}
        onDeploymentStarted={openDeployLogTab}
      />
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onCheckUpdates={async () => {
          setDismissedUpdateVersion(null);
          return getPlatformBridge().checkForUpdates();
        }}
      />
      <McpConfigModal
        open={mcpWizardOpen}
        onClose={() => setMcpWizardOpen(false)}
        mcp={telemetry.mcp}
      />
      <QuitConfirmModal
        open={quitConfirmOpen}
        onClose={() => setQuitConfirmOpen(false)}
        onBeforeQuit={() => {
          saveShellState({
            openSessionTabs,
            drawerOpen,
            drawerTab,
            drawerSide,
            drawerWidth,
            sessionsRailOpen,
          });
        }}
      />

      <UpdatePrompt
        status={updateStatus}
        onUpdate={() => {
          void getPlatformBridge().downloadUpdate().then((ok) => {
            if (!ok) setUpdateStatus({ state: 'error', message: t('app.updateDownloadFailed') });
          });
        }}
        onOpenRelease={(url) => {
          void getPlatformBridge().openExternalUrl(url);
        }}
        onRetry={() => {
          void getPlatformBridge().downloadUpdate().then((ok) => {
            if (!ok) setUpdateStatus({ state: 'error', message: t('app.updateDownloadFailed') });
          });
        }}
        onDismiss={() => {
          if (updateStatus?.state === 'available') {
            setDismissedUpdateVersion(updateStatus.version);
          }
          setUpdateStatus(null);
        }}
      />

      {/* Toast stack */}
      {toasts.length > 0 && (
        <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-80 max-w-[calc(100vw-32px)] flex-col gap-2">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={`pointer-events-auto flex items-start justify-between gap-2 rounded-lg px-3 py-2.5 shadow-xl ${
                toast.tone === 'success'
                  ? 'bg-[#182426]'
                  : toast.tone === 'error'
                    ? 'bg-[#291b1e]'
                    : toast.tone === 'warning'
                      ? 'bg-[#272116]'
                      : 'bg-raised'
              }`}
            >
              <div className="min-w-0">
                <div className="text-xs font-medium text-text-primary">{toast.title}</div>
                {toast.detail && <div className="mt-0.5 text-[11px] text-text-secondary">{toast.detail}</div>}
              </div>
              <button
                type="button"
                onClick={() => dismissToast(toast.id)}
                aria-label={t('common.dismiss')}
                className="shrink-0 rounded p-0.5 text-text-muted hover:text-text-primary"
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

class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex h-screen w-screen flex-col items-center justify-center gap-3 bg-canvas p-6 text-center text-text-primary">
          <div className="text-sm font-medium">{t('app.renderError')}</div>
          <div className="max-w-xl break-all font-mono text-xs text-text-secondary">
            {this.state.error.message}
          </div>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-md bg-amber-accent px-3.5 py-2 text-xs font-semibold text-[#111419]"
          >
            {t('app.reload')}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <AppErrorBoundary>
      <DemoProvider>
        <Workbench />
      </DemoProvider>
    </AppErrorBoundary>
  );
}
