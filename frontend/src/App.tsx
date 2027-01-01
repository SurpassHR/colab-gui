import { Component, createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  DockviewReact,
  type DockviewApi,
  type DockviewReadyEvent,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
} from 'dockview';
import {
  Copy,
  Minus,
  PanelTop,
  Settings,
  Square,
  X,
} from 'lucide-react';
import { BrandIcon } from './components/BrandIcon';
import type { DeploymentInfo, FileEntry, PanelKind, UpdateStatus } from './api/types';
import { DemoProvider, useDemo } from './demo/mockStore';
import { loadClosedPanels, saveClosedPanels } from './demo/stateSnapshot';
import { getPlatformBridge } from './platform/bridge';
import {
  loadSavedLayout,
  PANEL_META,
  PANEL_MIN_SIZE,
  resetTerminalPanelsToWelcome,
  saveLayout,
} from './layout/presets';
import { AccountsPanel } from './panels/AccountsPanel';
import { DeployLogPanel } from './panels/DeployLogPanel';
import { FilePreviewPanel } from './panels/FilePreviewPanel';
import { FileTreePanel } from './panels/FileTreePanel';
import { PortsPanel } from './panels/PortsPanel';
import { TelemetryPanel } from './panels/TelemetryPanel';
import { TerminalPanel } from './panels/TerminalPanel';
import { AddAccountModal } from './modals/AddAccountModal';
import { DriveMountModal } from './modals/DriveMountModal';
import { NewSessionModal } from './modals/NewSessionModal';
import { SettingsModal } from './modals/SettingsModal';
import { QuitConfirmModal } from './modals/QuitConfirmModal';
import { UpdatePrompt } from './components/UpdatePrompt';

const PANEL_KIND_BY_ID: Record<string, PanelKind> = Object.fromEntries(
  (Object.keys(PANEL_META) as PanelKind[]).map((kind) => [PANEL_META[kind].id, kind]),
);

interface PanelLayoutContextValue {
  closedPanels: Set<PanelKind>;
  closePanel: (kind: PanelKind) => void;
}

const PanelLayoutContext = createContext<PanelLayoutContextValue>({
  closedPanels: new Set(),
  closePanel: () => {},
});

function PanelTab(props: IDockviewPanelHeaderProps) {
  const { closedPanels, closePanel } = useContext(PanelLayoutContext);
  const kind = PANEL_KIND_BY_ID[props.api.id];
  const closed = kind ? closedPanels.has(kind) : false;
  const anchorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const tabEl = anchorRef.current?.closest('.dv-tab') as HTMLElement | null;
    if (!tabEl) return;
    tabEl.style.display = closed ? 'none' : '';
    return () => {
      tabEl.style.display = '';
    };
  }, [closed]);

  if (!kind) return null;

  return (
    <div ref={anchorRef} className="flex h-full min-w-0 items-center gap-1">
      <span className="truncate text-xs font-medium">{props.api.title ?? PANEL_META[kind].title}</span>
      <button
        type="button"
        aria-label={`关闭${PANEL_META[kind].title}`}
        title="关闭面板"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          closePanel(kind);
        }}
        className="ml-1 flex h-4 w-4 shrink-0 items-center justify-center rounded text-text-muted transition-colors hover:bg-hover hover:text-text-primary"
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  );
}

function FixedPanelGate({
  kind,
  panelId,
  children,
}: {
  kind: PanelKind;
  panelId?: string;
  children: ReactNode;
}) {
  const { closedPanels } = useContext(PanelLayoutContext);
  const hidden = closedPanels.has(kind) && (!panelId || panelId === PANEL_META[kind].id);
  return (
    <div className={hidden ? 'hidden h-full min-h-0' : 'h-full min-h-0 overflow-hidden'}>
      {children}
    </div>
  );
}

function getOpenPanelKinds(api: DockviewApi, closedPanels: Set<PanelKind>): Set<PanelKind> {
  const open = new Set<PanelKind>();
  for (const kind of Object.keys(PANEL_META) as PanelKind[]) {
    if (closedPanels.has(kind)) continue;
    if (api.getPanel(PANEL_META[kind].id)) open.add(kind);
  }
  return open;
}

const tabComponents = { panelTab: PanelTab };

function Workbench() {
  const {
    isLiveMode,
    isDesktopMode,
    isSyncing,
    hasCachedSettings,
    accounts,
    activeAccount,
    activeSession,
    terminals,
    telemetry,
    createTerminal,
    toasts,
    settings,
    settingsLoaded,
    dismissToast,
    flushPersistedState,
  } = useDemo();

  const apiRef = useRef<DockviewApi | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const terminalsRef = useRef(terminals);
  terminalsRef.current = terminals;
  const initialLayoutKindRef = useRef<'welcome' | 'saved' | null>(null);
  const reconciledSettingsRef = useRef(false);
  const openingSessionsRef = useRef<Set<string>>(new Set());
  const dismissedTerminalIdsRef = useRef<Set<string>>(new Set());
  const startupAppliedRef = useRef(false);
  const suppressSaveRef = useRef(false);
  const pendingRestorePanelsRef = useRef<Map<string, { accountId: string; sessionName: string }>>(
    new Map(),
  );
  const restoringPanelsRef = useRef<Set<string>>(new Set());
  const [addAccountOpen, setAddAccountOpen] = useState(false);
  const [newSessionAccountId, setNewSessionAccountId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [closedPanels, setClosedPanels] = useState<Set<PanelKind>>(() =>
    isDesktopMode ? loadClosedPanels() : new Set<PanelKind>(),
  );
  const [openPanelKinds, setOpenPanelKinds] = useState<Set<PanelKind>>(new Set());
  const [dockviewReady, setDockviewReady] = useState(false);
  const [quitConfirmOpen, setQuitConfirmOpen] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [updateAccepted, setUpdateAccepted] = useState(false);
  const dismissedUpdateRef = useRef<string | null>(null);
  const isDesktop = getPlatformBridge().isDesktop;
  const isMacDesktop = isDesktop && getPlatformBridge().platform === 'darwin';
  const panelsPopoverRef = useRef<HTMLDivElement>(null);

  const attachTerminalPanel = useCallback(
    (
      api: DockviewApi,
      termId: string,
      accountId: string,
      sessionName: string,
      liveIds?: Set<string>,
    ) => {
      const existingByTerm = api.panels.find(
        (p) =>
          p.view.contentComponent === 'terminal' &&
          (p.params as { terminalId?: string } | undefined)?.terminalId === termId,
      );
      if (existingByTerm) {
        existingByTerm.api.setActive();
        return;
      }
      const panelId = `panel-${termId}`;
      const existing = api.getPanel(panelId);
      if (existing) {
        existing.api.setActive();
        return;
      }
      const existingTerm = api.panels.find((p) => p.view.contentComponent === 'terminal');
      const panel = api.addPanel({
        id: panelId,
        component: 'terminal',
        title: `${sessionName} · ${settings.terminalShell}`,
        params: { terminalId: termId, accountId, sessionName },
        position: existingTerm ? { referencePanel: existingTerm, direction: 'within' } : undefined,
        ...PANEL_MIN_SIZE.terminal,
      });
      panel.api.setActive();

      if (liveIds) {
        for (const p of [...api.panels]) {
          if (p.id === panelId || p.view.contentComponent !== 'terminal') continue;
          if (pendingRestorePanelsRef.current.has(p.id) || restoringPanelsRef.current.has(p.id)) {
            continue;
          }
          const pid = (p.params as { terminalId?: string } | undefined)?.terminalId;
          if (pid && !liveIds.has(pid)) {
            p.api.close();
          }
        }
      }
    },
    [settings.terminalShell],
  );

  const openTerminalPanel = useCallback(
    async (accountId: string, sessionName: string, panelId?: string) => {
      const lockKey = `${accountId}::${sessionName}`;
      if (openingSessionsRef.current.has(lockKey)) return;
      openingSessionsRef.current.add(lockKey);
      try {
        const term = await createTerminal(accountId, sessionName);
        if (!term) return;
        const api = apiRef.current;
        if (!api) return;
        if (panelId) {
          const panel = api.getPanel(panelId);
          if (panel) {
            dismissedTerminalIdsRef.current.add(term.id);
            panel.api.updateParameters({ terminalId: term.id });
            panel.api.setTitle(`${sessionName} · ${settings.terminalShell}`);
            panel.api.setActive();
            return;
          }
        }
        const liveIds = isLiveMode
          ? new Set([...terminalsRef.current.map((t) => t.id), term.id])
          : undefined;
        attachTerminalPanel(api, term.id, accountId, sessionName, liveIds);
      } finally {
        openingSessionsRef.current.delete(lockKey);
      }
    },
    [attachTerminalPanel, createTerminal, isLiveMode, settings.terminalShell],
  );

  const openTerminalRef = useRef(openTerminalPanel);
  openTerminalRef.current = openTerminalPanel;
  const stableOpenTerminal = useCallback(
    (accountId: string, sessionName: string) => openTerminalRef.current(accountId, sessionName),
    [],
  );

  useEffect(() => {
    if (!isLiveMode || !apiRef.current || terminals.length === 0) return;
    const api = apiRef.current;
    const liveIds = new Set(terminals.map((t) => t.id));
    for (const id of [...dismissedTerminalIdsRef.current]) {
      if (!liveIds.has(id)) dismissedTerminalIdsRef.current.delete(id);
    }
    for (const term of terminals) {
      if (dismissedTerminalIdsRef.current.has(term.id)) continue;
      attachTerminalPanel(api, term.id, term.accountId, term.sessionName, liveIds);
    }
  }, [attachTerminalPanel, isLiveMode, terminals]);

  const activeWorkspaceRef = useRef({ accountId: '', sessionName: '' });
  const previewWorkspacesRef = useRef<Map<string, FileEntry[]>>(new Map());

  const addPreviewPanel = useCallback(
    (api: DockviewApi, entry: FileEntry, accountId: string, sessionName: string) => {
      const panelId = `panel-preview-${accountId}::${sessionName}::${entry.path}`;
      const existing = api.getPanel(panelId);
      if (existing) {
        existing.api.setActive();
        return;
      }
      const existingTerm = api.panels.find((p) => p.view.contentComponent === 'terminal');
      const anchor = existingTerm ?? api.getPanel(PANEL_META.files.id);
      const panel = api.addPanel({
        id: panelId,
        component: 'preview',
        title: entry.name,
        params: { entry, accountId, sessionName },
        position: anchor
          ? {
              referencePanel: anchor,
              direction: existingTerm ? ('within' as const) : ('right' as const),
            }
          : undefined,
        minimumWidth: 420,
        minimumHeight: 280,
      });
      panel.api.setActive();
    },
    [],
  );

  const openPreviewPanel = useCallback((entry: FileEntry) => {
    const api = apiRef.current;
    if (!api) return;
    const { accountId, sessionName } = activeWorkspaceRef.current;
    if (!accountId || !sessionName) return;
    addPreviewPanel(api, entry, accountId, sessionName);
  }, [addPreviewPanel]);

  const openDeployLogPanel = useCallback((deploy: DeploymentInfo) => {
    const api = apiRef.current;
    if (!api) return;
    const panelId = `panel-deploy-${deploy.deployId}`;
    const existing = api.getPanel(panelId);
    if (existing) {
      existing.api.setActive();
      return;
    }
    const existingTerm = api.panels.find((p) => p.view.contentComponent === 'terminal');
    const existingDeploy = api.panels.find((p) => p.view.contentComponent === 'deploy-log');
    const anchor = existingTerm ?? existingDeploy ?? api.getPanel(PANEL_META.files.id);
    const panel = api.addPanel({
      id: panelId,
      component: 'deploy-log',
      title: `部署 · ${deploy.templateName}`,
      params: { deployId: deploy.deployId },
      position: anchor
        ? {
            referencePanel: anchor,
            direction: existingTerm || existingDeploy ? ('within' as const) : ('right' as const),
          }
        : undefined,
      ...PANEL_MIN_SIZE.terminal,
    });
    panel.api.setActive();
  }, []);

  const activeSessionKey = activeAccount && activeSession ? `${activeAccount.id}::${activeSession.name}` : '';
  const activeAccountIdValue = activeAccount?.id ?? '';
  const activeSessionNameValue = activeSession?.name ?? '';

  useEffect(() => {
    activeWorkspaceRef.current = {
      accountId: activeAccountIdValue,
      sessionName: activeSessionNameValue,
    };
    const api = apiRef.current;
    if (!api || !activeAccountIdValue || !activeSessionNameValue) return;
    const currentKey = `${activeAccountIdValue}::${activeSessionNameValue}`;
    const previews = api.panels.filter((p) => p.view.contentComponent === 'preview');
    for (const panel of previews) {
      const params = panel.params as
        | { entry?: FileEntry; accountId?: string; sessionName?: string }
        | undefined;
      if (!params?.entry) continue;
      const panelKey = `${params.accountId ?? ''}::${params.sessionName ?? ''}`;
      if (panelKey === currentKey) continue;
      const saved = previewWorkspacesRef.current.get(panelKey) ?? [];
      if (!saved.some((e) => e.path === params.entry!.path)) {
        saved.push(params.entry);
      }
      previewWorkspacesRef.current.set(panelKey, saved);
      panel.api.close();
    }
    const toRestore = previewWorkspacesRef.current.get(currentKey) ?? [];
    if (toRestore.length > 0) {
      previewWorkspacesRef.current.delete(currentKey);
      for (const entry of toRestore) {
        addPreviewPanel(api, entry, activeAccountIdValue, activeSessionNameValue);
      }
    }
  }, [activeSessionKey, activeAccountIdValue, activeSessionNameValue, addPreviewPanel]);

  useEffect(() => {
    if (!dockviewReady || !settingsLoaded || !startupAppliedRef.current) return;
    const api = apiRef.current;
    const panel = api?.getPanel(PANEL_META.terminal.id);
    if (!panel || !activeAccount || !activeSession) return;
    const panelParams = panel.params as
      | { terminalId?: string; accountId?: string; sessionName?: string }
      | undefined;
    if (settings.showWelcomePage && !panelParams?.terminalId) return;
    const boundTerm = panelParams?.terminalId
      ? terminals.find((t) => t.id === panelParams.terminalId)
      : undefined;
    if (
      boundTerm &&
      boundTerm.accountId === activeAccount.id &&
      boundTerm.sessionName === activeSession.name
    ) {
      return;
    }
    const term = [...terminals]
      .reverse()
      .find((t) => t.accountId === activeAccount.id && t.sessionName === activeSession.name);
    if (!term) return;
    panel.api.updateParameters({
      terminalId: term.id,
      accountId: activeAccount.id,
      sessionName: activeSession.name,
    });
    panel.api.setTitle(`${activeSession.name} · ${settings.terminalShell}`);
  }, [dockviewReady, settingsLoaded, activeAccount?.id, activeAccount, activeSession?.name, activeSession, terminals, settings.terminalShell, settings.showWelcomePage]);

  const collectPendingRestorePanels = useCallback(
    (api: DockviewApi) => {
      const candidates = accounts.flatMap((account) =>
        account.sessions
          .filter((session) => !session.remoteOnly)
          .map((session) => ({ accountId: account.id, sessionName: session.name })),
      );
      for (const panel of api.panels) {
        if (panel.view.contentComponent !== 'terminal') continue;
        if (pendingRestorePanelsRef.current.has(panel.id) || restoringPanelsRef.current.has(panel.id)) {
          continue;
        }
        const params = panel.params as
          | { terminalId?: string; accountId?: string; sessionName?: string }
          | undefined;
        if (params?.terminalId && terminalsRef.current.some((t) => t.id === params.terminalId)) {
          continue;
        }
        let accountId = params?.accountId;
        let sessionName = params?.sessionName;
        if (!accountId || !sessionName) {
          const titleMatch = (panel.title ?? '').match(/^(.+?)\s+·\s+(?:zsh|bash)$/);
          const titleName = titleMatch?.[1];
          if (titleName) {
            const match =
              candidates.find(
                (c) => c.accountId === activeAccount?.id && c.sessionName === titleName,
              ) ?? candidates.find((c) => c.sessionName === titleName);
            if (match) {
              accountId = match.accountId;
              sessionName = match.sessionName;
            }
          }
        }
        if (accountId && sessionName) {
          pendingRestorePanelsRef.current.set(panel.id, { accountId, sessionName });
        }
      }
    },
    [accounts, activeAccount?.id],
  );

  // Mount Dockview layout immediately when Dockview is ready without blocking on backend settings.
  useEffect(() => {
    if (!dockviewReady || startupAppliedRef.current) return;
    const api = apiRef.current;
    if (!api) return;
    startupAppliedRef.current = true;
    suppressSaveRef.current = true;
    try {
      loadSavedLayout(api, window.localStorage);
      if (hasCachedSettings && settings.showWelcomePage) {
        resetTerminalPanelsToWelcome(api);
        initialLayoutKindRef.current = 'welcome';
        return;
      }
      initialLayoutKindRef.current = 'saved';
    } finally {
      window.setTimeout(() => {
        suppressSaveRef.current = false;
      }, 0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dockviewReady]);

  // Reconcile layout once live settings arrive and collect terminal tabs to restore.
  useEffect(() => {
    if (!dockviewReady || !settingsLoaded || !startupAppliedRef.current) return;
    const api = apiRef.current;
    if (!api) return;
    if (!reconciledSettingsRef.current) {
      reconciledSettingsRef.current = true;
      if (!hasCachedSettings && settings.showWelcomePage && initialLayoutKindRef.current === 'saved') {
        suppressSaveRef.current = true;
        try {
          resetTerminalPanelsToWelcome(api);
          initialLayoutKindRef.current = 'welcome';
        } finally {
          window.setTimeout(() => {
            suppressSaveRef.current = false;
          }, 0);
        }
        return;
      }
    }
    if (!settings.showWelcomePage) {
      collectPendingRestorePanels(api);
    }
  }, [
    dockviewReady,
    settingsLoaded,
    hasCachedSettings,
    settings.showWelcomePage,
    collectPendingRestorePanels,
  ]);

  useEffect(() => {
    if (!isLiveMode || !dockviewReady || !settingsLoaded || !startupAppliedRef.current) return;
    const api = apiRef.current;
    if (!api) return;
    for (const [panelId, info] of [...pendingRestorePanelsRef.current]) {
      const panel = api.getPanel(panelId);
      if (!panel) {
        pendingRestorePanelsRef.current.delete(panelId);
        continue;
      }
      const params = panel.params as { terminalId?: string } | undefined;
      if (params?.terminalId && terminals.some((t) => t.id === params.terminalId)) {
        pendingRestorePanelsRef.current.delete(panelId);
        continue;
      }
      if (restoringPanelsRef.current.has(panelId)) continue;
      restoringPanelsRef.current.add(panelId);
      void createTerminal(info.accountId, info.sessionName).then((term) => {
        restoringPanelsRef.current.delete(panelId);
        pendingRestorePanelsRef.current.delete(panelId);
        if (!term) return;
        dismissedTerminalIdsRef.current.add(term.id);
        const target = api.getPanel(panelId);
        if (!target) return;
        target.api.updateParameters({
          terminalId: term.id,
          accountId: info.accountId,
          sessionName: info.sessionName,
        });
        target.api.setTitle(`${info.sessionName} · ${settings.terminalShell}`);
      });
    }
  }, [dockviewReady, settingsLoaded, isLiveMode, terminals, createTerminal, settings.terminalShell]);

  const closePanel = useCallback((kind: PanelKind) => {
    setClosedPanels((prev) => {
      if (prev.has(kind)) return prev;
      const next = new Set(prev);
      next.add(kind);
      return next;
    });
  }, []);

  const restorePanel = useCallback(
    (kind: PanelKind) => {
      const api = apiRef.current;
      if (!api) return;
      const meta = PANEL_META[kind];
      const existing = api.getPanel(meta.id);
      if (existing && !closedPanels.has(kind)) {
        closePanel(kind);
        return;
      }
      setClosedPanels((prev) => {
        if (!prev.has(kind)) return prev;
        const next = new Set(prev);
        next.delete(kind);
        return next;
      });
      if (existing) {
        existing.api.setActive();
      } else {
        const panel = api.addPanel({
          id: meta.id,
          component: kind,
          title: meta.title,
          tabComponent: 'panelTab',
          ...PANEL_MIN_SIZE[kind],
        });
        panel.api.setActive();
      }
    },
    [closePanel, closedPanels],
  );

  const handleReady = useCallback((event: DockviewReadyEvent) => {
    apiRef.current = event.api;
    setDockviewReady(true);

    event.api.onDidRemovePanel((panel) => {
      if (panel.view.contentComponent !== 'terminal') return;
      const tid = (panel.params as { terminalId?: string } | undefined)?.terminalId;
      if (tid) dismissedTerminalIdsRef.current.add(tid);
    });

    event.api.onDidLayoutChange(() => {
      if (!startupAppliedRef.current || suppressSaveRef.current) return;
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        if (apiRef.current) saveLayout(apiRef.current);
      }, 300);
    });
  }, []);

  useEffect(() => {
    const flushLayout = () => {
      if (!startupAppliedRef.current || suppressSaveRef.current || !apiRef.current) return;
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      saveLayout(apiRef.current);
    };
    window.addEventListener('pagehide', flushLayout);
    window.addEventListener('beforeunload', flushLayout);
    return () => {
      window.removeEventListener('pagehide', flushLayout);
      window.removeEventListener('beforeunload', flushLayout);
    };
  }, []);

  useEffect(() => {
    if (!isDesktopMode) return;
    saveClosedPanels(closedPanels);
  }, [isDesktopMode, closedPanels]);

  useEffect(() => {
    const api = apiRef.current;
    if (!api || !dockviewReady) return;
    setOpenPanelKinds(getOpenPanelKinds(api, closedPanels));
  }, [closedPanels, dockviewReady]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

  const hasRunningSessions = accounts.some((account) => account.sessions.length > 0);
  useEffect(() => {
    return getPlatformBridge().onQuitRequested(() => {
      if (!hasRunningSessions) {
        if (apiRef.current) saveLayout(apiRef.current);
        flushPersistedState();
        setQuitConfirmOpen(false);
        void getPlatformBridge().confirmQuit();
        return;
      }
      setQuitConfirmOpen(true);
    });
  }, [hasRunningSessions, flushPersistedState]);

  useEffect(() => {
    return getPlatformBridge().onUpdateStatus((status) => {
      if (status.state === 'available') {
        if (dismissedUpdateRef.current === status.version) return;
        setUpdateAccepted(false);
        setUpdateStatus(status);
        return;
      }
      if (status.state === 'error') {
        setUpdateAccepted(false);
        setUpdateStatus(status);
        return;
      }
      if (status.state === 'downloading' || status.state === 'downloaded') {
        setUpdateStatus(status);
      }
    });
  }, []);

  useEffect(() => {
    if (updateAccepted && updateStatus?.state === 'downloaded') {
      void getPlatformBridge().installUpdate();
    }
  }, [updateAccepted, updateStatus]);

  useEffect(() => {
    return getPlatformBridge().onCloseActiveTab(() => {
      const api = apiRef.current;
      const active = api?.activePanel;
      if (!api || !active) return;
      const fixedKind = PANEL_KIND_BY_ID[active.id];
      if (fixedKind) {
        closePanel(fixedKind);
      } else {
        active.api.close();
      }
    });
  }, [closePanel]);

  const components = useMemo(
    () => ({
      accounts: (_props: IDockviewPanelProps) => (
        <FixedPanelGate kind="accounts">
          <AccountsPanel
            onOpenAddAccount={() => setAddAccountOpen(true)}
            onOpenNewSession={(accountId) => setNewSessionAccountId(accountId)}
            onOpenTerminal={stableOpenTerminal}
            onOpenDeployLog={openDeployLogPanel}
          />
        </FixedPanelGate>
      ),
      files: (_props: IDockviewPanelProps) => (
        <FixedPanelGate kind="files">
          <FileTreePanel onOpenPreview={openPreviewPanel} />
        </FixedPanelGate>
      ),
      ports: (_props: IDockviewPanelProps) => (
        <FixedPanelGate kind="ports">
          <PortsPanel />
        </FixedPanelGate>
      ),
      telemetry: (_props: IDockviewPanelProps) => (
        <FixedPanelGate kind="telemetry">
          <TelemetryPanel />
        </FixedPanelGate>
      ),
      terminal: (props: IDockviewPanelProps<{ terminalId: string }>) => (
        <FixedPanelGate kind="terminal" panelId={props.api.id}>
          <TerminalPanel
            terminalId={props.params.terminalId}
            onOpenSessionTerminal={(accountId, sessionName) =>
              openTerminalRef.current(accountId, sessionName, props.api.id)
            }
          />
        </FixedPanelGate>
      ),
      preview: (
        props: IDockviewPanelProps<{ entry?: FileEntry; accountId?: string; sessionName?: string }>,
      ) =>
        props.params?.entry && props.params.accountId && props.params.sessionName ? (
          <FilePreviewPanel
            entry={props.params.entry}
            accountId={props.params.accountId}
            sessionName={props.params.sessionName}
            onClose={() => props.api.close()}
          />
        ) : (
          <div className="flex h-full items-center justify-center bg-[#101318] text-xs text-text-muted">
            文件信息缺失，请重新打开预览
          </div>
        ),
      'deploy-log': (props: IDockviewPanelProps<{ deployId?: string }>) =>
        props.params?.deployId ? (
          <DeployLogPanel
            deployId={props.params.deployId}
            onOpenTerminal={stableOpenTerminal}
            onRedeployed={openDeployLogPanel}
          />
        ) : (
          <div className="flex h-full items-center justify-center bg-[#101318] text-xs text-text-muted">
            部署信息缺失，请从会话列表重新打开部署日志
          </div>
        ),
    }),
    [openDeployLogPanel, openPreviewPanel, stableOpenTerminal],
  );

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-canvas text-text-primary">
      {/* Top Workbench Bar */}
      <header
        className={`app-drag flex h-11 shrink-0 select-none items-center justify-between gap-3 bg-[#151920] ${isMacDesktop ? 'pl-[84px] pr-3' : 'px-3'}`}
      >
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex items-center gap-2">
            <BrandIcon className="h-6 w-6 shrink-0" />
            <span className="text-[13px] font-semibold tracking-tight text-text-primary">
              Colab GUI
            </span>
            {!isDesktopMode && !isLiveMode && (
              <span className="rounded bg-amber-soft px-1.5 py-0.5 text-[10px] font-medium text-amber-accent">
                前端 Demo
              </span>
            )}
            {isDesktopMode && !isLiveMode && (
              <span className="rounded bg-raised px-1.5 py-0.5 text-[10px] font-medium text-text-muted">
                连接中…
              </span>
            )}
            {isDesktopMode && isLiveMode && isSyncing && (
              <span className="rounded bg-raised px-1.5 py-0.5 text-[10px] font-medium text-text-muted">
                同步中…
              </span>
            )}
          </div>

          {activeAccount && activeSession && (
            <div className="hidden items-center gap-2 rounded-md bg-raised/80 px-2.5 py-1 text-[11.5px] lg:flex">
              <span className="h-1.5 w-1.5 rounded-full bg-teal-accent" />
              <span className="text-text-secondary">{activeAccount.email}</span>
              <span className="text-text-muted">/</span>
              <span className="font-mono font-medium text-text-primary">{activeSession.name}</span>
              <span className="rounded bg-canvas px-1.5 py-0.5 font-mono text-[10px] text-text-secondary">
                {activeSession.accelerator}
              </span>
              <span className="font-mono text-[10.5px] tabular-nums text-amber-accent">
                {activeAccount.usage.paidComputeUnitsBalance.toFixed(1)} CU
              </span>
              <span className="font-mono text-[10.5px] tabular-nums text-teal-accent">
                {telemetry.colabLatencyMs}ms
              </span>
            </div>
          )}
        </div>

        <div className="app-no-drag flex shrink-0 items-center gap-1.5">
          {/* Restore / open panels menu */}
          <button
            type="button"
            popoverTarget="panels-restore-menu"
            onClick={() => {
              if (apiRef.current) setOpenPanelKinds(getOpenPanelKinds(apiRef.current, closedPanels));
            }}
            aria-label="面板"
            title="面板"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-raised/70 text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          >
            <PanelTop className="h-3.5 w-3.5" />
          </button>
          <div
            id="panels-restore-menu"
            ref={panelsPopoverRef}
            popover="auto"
            className="colab-popover fixed right-3 top-12 bottom-auto left-auto"
          >
            {(Object.keys(PANEL_META) as PanelKind[]).map((kind) => {
              const isOpen = openPanelKinds.has(kind);
              return (
                <button
                  key={kind}
                  type="button"
                  onClick={() => restorePanel(kind)}
                  className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-xs text-text-primary transition-colors hover:bg-hover"
                >
                  <span>{PANEL_META[kind].label}</span>
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      isOpen
                        ? 'bg-teal-soft text-teal-accent'
                        : 'bg-canvas text-text-muted'
                    }`}
                  >
                    {isOpen ? '已打开' : '未打开'}
                  </span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-label="打开设置"
            className="flex h-7 w-7 items-center justify-center rounded-md bg-raised/70 text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          >
            <Settings className="h-3.5 w-3.5" />
          </button>

          {isDesktop && !isMacDesktop && (
            <div className="ml-1 flex items-center gap-0.5 pl-1.5">
              <button
                type="button"
                onClick={() => void getPlatformBridge().minimizeWindow()}
                aria-label="最小化窗口"
                title="最小化"
                className="flex h-7 w-7 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
              >
                <Minus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={async () => {
                  const next = await getPlatformBridge().toggleMaximizeWindow();
                  setMaximized(next);
                }}
                aria-label={maximized ? '还原窗口' : '最大化窗口'}
                title={maximized ? '还原' : '最大化'}
                className="flex h-7 w-7 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
              >
                {maximized ? <Copy className="h-3 w-3" /> : <Square className="h-3 w-3" />}
              </button>
              <button
                type="button"
                onClick={() => void getPlatformBridge().closeWindow()}
                aria-label="关闭窗口"
                title="关闭"
                className="flex h-7 w-7 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-danger/20 hover:text-danger"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Dockable Modular Workbench */}
      <main className="min-h-0 flex-1 overflow-hidden">
        <PanelLayoutContext.Provider value={{ closedPanels, closePanel }}>
          <DockviewReact
            className="colab-dockview dockview-theme-abyss h-full w-full"
            components={components}
            tabComponents={tabComponents}
            onReady={handleReady}
            disableDnd
          />
        </PanelLayoutContext.Provider>
      </main>

      {/* Modals */}
      <AddAccountModal open={addAccountOpen} onClose={() => setAddAccountOpen(false)} />
      <DriveMountModal />
      <NewSessionModal
        open={Boolean(newSessionAccountId)}
        defaultAccountId={newSessionAccountId ?? ''}
        onClose={() => setNewSessionAccountId(null)}
        onDeploymentStarted={openDeployLogPanel}
      />
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onCheckUpdates={async () => {
          dismissedUpdateRef.current = null;
          return getPlatformBridge().checkForUpdates();
        }}
      />
      <QuitConfirmModal
        open={quitConfirmOpen}
        onClose={() => setQuitConfirmOpen(false)}
        onBeforeQuit={() => {
          if (apiRef.current) saveLayout(apiRef.current);
        }}
      />

      <UpdatePrompt
        status={updateStatus}
        onUpdate={() => {
          setUpdateAccepted(true);
          void getPlatformBridge().downloadUpdate().then((ok) => {
            if (!ok) setUpdateStatus({ state: 'error', message: '无法开始下载更新' });
          });
        }}
        onOpenRelease={(url) => {
          void getPlatformBridge().openExternalUrl(url);
        }}
        onRetry={() => {
          setUpdateAccepted(true);
          void getPlatformBridge().downloadUpdate().then((ok) => {
            if (!ok) setUpdateStatus({ state: 'error', message: '无法开始下载更新' });
          });
        }}
        onDismiss={() => {
          if (updateStatus?.state === 'available') {
            dismissedUpdateRef.current = updateStatus.version;
          }
          setUpdateAccepted(false);
          setUpdateStatus(null);
        }}
      />

      {/* Toast stack */}
      {toasts.length > 0 && (
        <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-80 max-w-[calc(100vw-32px)] flex-col gap-2">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`pointer-events-auto flex items-start justify-between gap-2 rounded-lg px-3 py-2.5 shadow-xl ${
                t.tone === 'success'
                  ? 'bg-[#182426]'
                  : t.tone === 'error'
                    ? 'bg-[#291b1e]'
                    : t.tone === 'warning'
                      ? 'bg-[#272116]'
                      : 'bg-raised'
              }`}
            >
              <div className="min-w-0">
                <div className="text-xs font-medium text-text-primary">{t.title}</div>
                {t.detail && <div className="mt-0.5 text-[11px] text-text-secondary">{t.detail}</div>}
              </div>
              <button
                type="button"
                onClick={() => dismissToast(t.id)}
                aria-label="关闭通知"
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
          <div className="text-sm font-medium">界面渲染发生错误</div>
          <div className="max-w-xl break-all font-mono text-xs text-text-secondary">
            {this.state.error.message}
          </div>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-md bg-amber-accent px-3.5 py-2 text-xs font-semibold text-[#111419]"
          >
            重新加载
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
