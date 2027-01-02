import { useEffect, useRef, useState } from 'react';
import {
  ArrowUpDown,
  Copy,
  FolderOpen,
  LayoutGrid,
  Minus,
  PanelLeft,
  Plus,
  Rocket,
  Server,
  Settings,
  Square,
  X,
} from 'lucide-react';
import type { Account, SessionInfo } from '../api/types';
import { useDemo } from '../demo/mockStore';
import { getPlatformBridge } from '../platform/bridge';
import { BrandIcon } from '../components/BrandIcon';
import { useT } from '../i18n';

export type WorkspaceTab =
  | { kind: 'vaults' }
  | { kind: 'sftp' }
  | { kind: 'session'; key: string; accountId: string; sessionName: string }
  | { kind: 'deploy-log'; deployId: string; title: string };

const ACCEL_BADGE_COLORS: Record<string, string> = {
  A100: '#d9531e',
  H100: '#b91c1c',
  L4: '#0284c7',
  G4: '#0d9488',
  T4: '#d97706',
  V5E1: '#7c3aed',
  V6E1: '#6d28d9',
  CPU: '#475569',
};

export function sessionTabKey(accountId: string, sessionName: string): string {
  return `${accountId}::${sessionName}`;
}

interface TopTabBarProps {
  activeTab: WorkspaceTab;
  sessionsRailOpen?: boolean;
  onToggleSessionsRail?: () => void;
  openSessionTabs: Array<{ key: string; accountId: string; sessionName: string }>;
  openDeployTabs: Array<{ deployId: string; title: string }>;
  onSelectTab: (tab: WorkspaceTab) => void;
  onCloseSessionTab: (key: string) => void;
  onCloseDeployTab: (deployId: string) => void;
  onOpenNewSession: () => void;
  onOpenDeployLog: () => void;
  onOpenSettings: () => void;
  onOpenMcpWizard: () => void;
}

export function TopTabBar({
  activeTab,
  sessionsRailOpen = false,
  onToggleSessionsRail,
  openSessionTabs,
  openDeployTabs,
  onSelectTab,
  onCloseSessionTab,
  onCloseDeployTab,
  onOpenNewSession,
  onOpenDeployLog,
  onOpenSettings,
  onOpenMcpWizard,
}: TopTabBarProps) {
  const { accounts, deployments, telemetry, uploads, isDesktopMode, isLiveMode, isSyncing } = useDemo();
  const t = useT();
  const [transfersOpen, setTransfersOpen] = useState(false);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const popoverAreaRef = useRef<HTMLDivElement>(null);

  const isDesktop = getPlatformBridge().isDesktop;
  const isMacDesktop = isDesktop && getPlatformBridge().platform === 'darwin';

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (popoverAreaRef.current && e.target instanceof Node && !popoverAreaRef.current.contains(e.target)) {
        setTransfersOpen(false);
        setMcpOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setTransfersOpen(false);
        setMcpOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const findMeta = (
    accountId: string,
    sessionName: string,
  ): { account?: Account; session?: SessionInfo } => {
    const account = accounts.find((a) => a.id === accountId);
    const session = account?.sessions.find((s) => s.name === sessionName);
    return { account, session };
  };

  const activeUploads = uploads.filter((u) => u.percent < 100);
  const mcp = telemetry.mcp;
  const mcpRunning = Boolean(mcp?.enabled);
  const accelMismatch =
    Boolean(telemetry.requestedAccelerator) && telemetry.acceleratorMatch === false;

  return (
    <header
      className={`app-drag flex h-11 shrink-0 select-none items-center justify-between gap-2 border-b border-[#252c38] bg-[#151920] ${
        isMacDesktop ? 'pl-[84px] pr-2.5' : 'px-2.5'
      }`}
    >
      {/* Left: pinned workspaces + dynamic session tabs (empty space remains draggable) */}
      <div className="flex h-full min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1 workbench-scroll">
        <div className="mr-1 flex shrink-0 items-center gap-1.5" title="Colab GUI">
          <BrandIcon className="h-5 w-5 shrink-0" />
          {!isDesktopMode && !isLiveMode && (
            <span className="hidden rounded bg-amber-soft px-1 py-0.5 text-[10px] font-medium text-amber-accent xl:inline">
              Demo
            </span>
          )}
          {isDesktopMode && isLiveMode && isSyncing && (
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-accent" title={t('shell.topBar.syncing')} />
          )}
        </div>

        {onToggleSessionsRail && (
          <button
            type="button"
            onClick={onToggleSessionsRail}
            title={sessionsRailOpen ? t('shell.topBar.collapseRail') : t('shell.topBar.expandRail')}
            aria-label={sessionsRailOpen ? t('shell.topBar.collapseRail') : t('shell.topBar.expandRail')}
            className={`app-no-drag flex h-8 w-8 shrink-0 items-center justify-center rounded-md border transition-colors ${
              sessionsRailOpen
                ? 'border-amber-accent/30 bg-amber-soft text-amber-accent'
                : 'border-transparent text-text-secondary hover:bg-hover hover:text-text-primary'
            }`}
          >
            <PanelLeft className="h-4 w-4" />
          </button>
        )}

        <button
          type="button"
          onClick={() => onSelectTab({ kind: 'vaults' })}
          className={`app-no-drag inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 text-xs font-medium transition-colors ${
            activeTab.kind === 'vaults'
              ? 'border-amber-accent/30 bg-amber-soft text-amber-accent'
              : 'border-transparent text-text-secondary hover:bg-hover hover:text-text-primary'
          }`}
        >
          <LayoutGrid className="h-3.5 w-3.5" />
          <span>{t('shell.common.resources')}</span>
        </button>

        <button
          type="button"
          onClick={() => onSelectTab({ kind: 'sftp' })}
          className={`app-no-drag inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 text-xs font-medium transition-colors ${
            activeTab.kind === 'sftp'
              ? 'border-amber-accent/30 bg-amber-soft text-amber-accent'
              : 'border-transparent text-text-secondary hover:bg-hover hover:text-text-primary'
          }`}
        >
          <FolderOpen className="h-3.5 w-3.5" />
          <span>{t('shell.common.sftpFiles')}</span>
        </button>

        <span className="mx-1 h-4 w-px shrink-0 bg-[#2e3746]" />

        {openSessionTabs.map((tab) => {
          const { session } = findMeta(tab.accountId, tab.sessionName);
          const isActive = activeTab.kind === 'session' && activeTab.key === tab.key;
          const accel = session?.accelerator ?? 'CPU';
          const badgeBg = ACCEL_BADGE_COLORS[accel] ?? '#475569';
          const dotClass = !session
            ? 'bg-text-muted'
            : session.status === 'starting'
              ? 'animate-pulse bg-amber-accent'
              : session.status === 'stopping'
                ? 'bg-danger'
                : session.remoteOnly
                  ? 'bg-amber-accent'
                  : 'bg-teal-accent';
          const isMismatchHere =
            isActive && accelMismatch;

          return (
            <div
              key={tab.key}
              role="tab"
              tabIndex={0}
              aria-selected={isActive}
              onClick={() => onSelectTab({ kind: 'session', ...tab })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectTab({ kind: 'session', ...tab });
                }
              }}
              className={`app-no-drag group flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border px-2 text-xs transition-colors ${
                isActive
                  ? 'border-[#354052] bg-raised font-medium text-text-primary'
                  : 'border-transparent text-text-secondary hover:bg-hover/80 hover:text-text-primary'
              }`}
            >
              <span
                className="flex h-4 w-4 shrink-0 items-center justify-center rounded-sm text-[10px] font-bold text-white"
                style={{ backgroundColor: badgeBg }}
                title={accel}
              >
                {accel[0]}
              </span>
              <span className="max-w-[140px] truncate font-mono">{tab.sessionName}</span>
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${isMismatchHere ? 'bg-danger' : dotClass}`}
                title={
                  !session
                    ? t('shell.topBar.sessionStopped')
                    : isMismatchHere
                      ? t('shell.topBar.specDowngraded', { requested: telemetry.requestedAccelerator ?? '' })
                      : session.remoteOnly
                        ? t('shell.common.cloudOccupied')
                        : t('shell.common.running')
                }
              />
              <button
                type="button"
                aria-label={t('shell.topBar.closeTabAria', { name: tab.sessionName })}
                title={t('shell.topBar.closeTabTitle')}
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseSessionTab(tab.key);
                }}
                className="ml-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded text-text-muted transition-colors hover:bg-black/30 hover:text-text-primary"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          );
        })}

        {openDeployTabs.map((tab) => {
          const isActive = activeTab.kind === 'deploy-log' && activeTab.deployId === tab.deployId;
          return (
            <div
              key={tab.deployId}
              role="tab"
              tabIndex={0}
              aria-selected={isActive}
              onClick={() => onSelectTab({ kind: 'deploy-log', ...tab })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectTab({ kind: 'deploy-log', ...tab });
                }
              }}
              className={`app-no-drag flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border px-2 text-xs transition-colors ${
                isActive
                  ? 'border-[#354052] bg-raised font-medium text-text-primary'
                  : 'border-transparent text-text-secondary hover:bg-hover/80 hover:text-text-primary'
              }`}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-amber-accent" />
              <span className="max-w-[140px] truncate">{tab.title}</span>
              <button
                type="button"
                aria-label={t('shell.topBar.closeDeployAria', { title: tab.title })}
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseDeployTab(tab.deployId);
                }}
                className="ml-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded text-text-muted hover:bg-black/30 hover:text-text-primary"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          );
        })}

        <button
          type="button"
          onClick={onOpenNewSession}
          aria-label={t('shell.common.newSession')}
          title={t('shell.common.newSession')}
          className="app-no-drag flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Right: global utilities */}
      <div ref={popoverAreaRef} className="app-no-drag relative flex shrink-0 items-center gap-1">
        <button
          type="button"
          disabled={deployments.length === 0}
          onClick={onOpenDeployLog}
          aria-label={t('shell.topBar.openDeploy')}
          title={deployments.length > 0 ? t('shell.topBar.openDeploy') : t('shell.topBar.noDeployments')}
          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-text-secondary transition-colors hover:bg-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-text-secondary"
        >
          <Rocket className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">{t('shell.topBar.deploy')}</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setTransfersOpen((v) => !v);
            setMcpOpen(false);
          }}
          aria-label={t('shell.topBar.transfers')}
          title={t('shell.topBar.transfersTitle')}
          className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs transition-colors ${
            transfersOpen ? 'bg-hover text-text-primary' : 'text-text-secondary hover:bg-hover hover:text-text-primary'
          }`}
        >
          <ArrowUpDown className="h-3.5 w-3.5" />
          {activeUploads.length > 0 && (
            <span className="rounded bg-amber-soft px-1 font-mono text-[10px] tabular-nums text-amber-accent">
              {activeUploads.length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            setMcpOpen((v) => !v);
            setTransfersOpen(false);
          }}
          aria-label={t('shell.common.mcpService')}
          title={t('shell.topBar.mcpStatus')}
          className={`hidden h-7 items-center gap-1.5 rounded-md px-2 text-xs transition-colors sm:inline-flex ${
            mcpOpen ? 'bg-hover text-text-primary' : 'text-text-secondary hover:bg-hover hover:text-text-primary'
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${mcpRunning ? 'bg-teal-accent' : 'bg-text-muted'}`}
          />
          <span className="font-mono text-[11px] tabular-nums">MCP {mcp?.toolCount ?? 0}</span>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          aria-label={t('shell.common.openSettings')}
          title={t('shell.common.settings')}
          className="flex h-7 w-7 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
        >
          <Settings className="h-3.5 w-3.5" />
        </button>

        {isDesktop && !isMacDesktop && (
          <div className="ml-1 flex items-center gap-0.5 pl-1">
            <button
              type="button"
              onClick={() => void getPlatformBridge().minimizeWindow()}
              aria-label={t('shell.topBar.minimize')}
              className="flex h-7 w-7 items-center justify-center rounded-md text-text-secondary hover:bg-hover hover:text-text-primary"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={async () => {
                const next = await getPlatformBridge().toggleMaximizeWindow();
                setMaximized(next);
              }}
              aria-label={maximized ? t('shell.topBar.restoreWindow') : t('shell.topBar.maximizeWindow')}
              className="flex h-7 w-7 items-center justify-center rounded-md text-text-secondary hover:bg-hover hover:text-text-primary"
            >
              {maximized ? <Copy className="h-3 w-3" /> : <Square className="h-3 w-3" />}
            </button>
            <button
              type="button"
              onClick={() => void getPlatformBridge().closeWindow()}
              aria-label={t('shell.topBar.closeWindow')}
              className="flex h-7 w-7 items-center justify-center rounded-md text-text-secondary hover:bg-danger/20 hover:text-danger"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Transfers popover */}
        {transfersOpen && (
          <div className="absolute right-0 top-9 z-40 w-72 rounded-xl border border-[#323c4c] bg-raised p-2.5 text-xs shadow-2xl">
            <div className="mb-2 flex items-center justify-between font-medium text-text-primary">
              <span>{t('shell.topBar.transferQueueTitle', { count: uploads.length })}</span>
              <button
                type="button"
                onClick={() => setTransfersOpen(false)}
                className="text-text-muted hover:text-text-primary"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {uploads.length === 0 ? (
              <div className="rounded-lg bg-canvas px-3 py-4 text-center text-text-muted">
                {t('shell.topBar.noTransfers')}
              </div>
            ) : (
              <div className="max-h-60 space-y-1.5 overflow-y-auto workbench-scroll">
                {uploads.map((u) => (
                  <div key={u.id} className="rounded-lg bg-canvas p-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-text-primary">{u.fileName}</span>
                      <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-text-muted">
                        {u.percent}%
                      </span>
                    </div>
                    <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-raised">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${Math.min(100, Math.max(0, u.percent))}%`,
                          backgroundColor: u.percent >= 100 ? '#2dd4bf' : '#f59e0b',
                        }}
                      />
                    </div>
                    <div className="mt-1 truncate text-[10.5px] text-text-muted">{u.targetDir}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* MCP popover */}
        {mcpOpen && (
          <div className="absolute right-0 top-9 z-40 w-72 space-y-2 rounded-xl border border-[#323c4c] bg-raised p-3 text-xs shadow-2xl">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 font-semibold text-text-primary">
                <Server className="h-3.5 w-3.5 text-amber-accent" />
                {t('shell.common.mcpService')}
              </span>
              <span
                className={`rounded px-1.5 py-0.5 text-[10.5px] font-medium ${
                  mcpRunning ? 'bg-teal-soft text-teal-accent' : 'bg-canvas text-text-muted'
                }`}
              >
                {mcpRunning ? t('shell.common.running') : t('shell.common.disabled')}
              </span>
            </div>
            <div className="truncate rounded-md bg-canvas px-2 py-1.5 font-mono text-[11px] text-text-secondary">
              {mcp?.endpoint ?? '/mcp'}
            </div>
            <div className="grid grid-cols-3 gap-1.5 text-center">
              <div className="rounded-md bg-canvas py-1.5">
                <div className="font-mono font-semibold tabular-nums">{mcp?.toolCount ?? 0}</div>
                <div className="text-[10.5px] text-text-muted">{t('shell.topBar.tools')}</div>
              </div>
              <div className="rounded-md bg-canvas py-1.5">
                <div className="font-mono font-semibold tabular-nums">{mcp?.requestCount ?? 0}</div>
                <div className="text-[10.5px] text-text-muted">{t('shell.topBar.requests')}</div>
              </div>
              <div className="rounded-md bg-canvas py-1.5">
                <div className="font-mono font-semibold tabular-nums">{mcp?.clients?.length ?? 0}</div>
                <div className="text-[10.5px] text-text-muted">{t('shell.topBar.clients')}</div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setMcpOpen(false);
                onOpenMcpWizard();
              }}
              className="h-7 w-full rounded-md bg-amber-soft font-medium text-amber-accent transition-colors hover:bg-amber-accent/25"
            >
              {t('shell.topBar.openWizard')}
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
