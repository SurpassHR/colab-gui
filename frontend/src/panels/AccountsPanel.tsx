import {
  AlertTriangle,
  ExternalLink,
  HardDrive,
  Plus,
  RefreshCw,
  RotateCcw,
  Rocket,
  Square,
  Terminal,
  Trash2,
  UserPlus,
} from 'lucide-react';
import type { Accelerator, DeploymentInfo } from '../api/types';
import { useDemo } from '../demo/mockStore';
import { getLanguage, useT } from '../i18n';
import { getPlatformBridge } from '../platform/bridge';
import { DEPLOY_STATUS_LABELS, isTerminalDeploymentStatus } from './DeployLogPanel';

interface AccountsPanelProps {
  onOpenAddAccount: () => void;
  onOpenNewSession: (accountId: string) => void;
  onOpenTerminal: (accountId: string, sessionName: string) => void;
  onOpenDeployLog?: (deploy: DeploymentInfo) => void;
}

const ACCELERATOR_BURN_RATE: Record<Accelerator, number> = {
  CPU: 0.07,
  T4: 1.96,
  L4: 4.82,
  G4: 6.45,
  A100: 11.77,
  H100: 18.4,
  V5E1: 3.12,
  V6E1: 6.8,
};

const SEGMENT_COLORS = ['#f59e0b', '#60a5fa', '#2dd4bf', '#a78bfa'];

function findSessionDeployment(
  deployments: DeploymentInfo[],
  accountId: string,
  sessionName: string,
): DeploymentInfo | undefined {
  const matches = deployments.filter(
    (d) => d.accountId === accountId && d.sessionName === sessionName,
  );
  if (matches.length === 0) return undefined;
  const active = matches.find((d) => !isTerminalDeploymentStatus(d.status));
  if (active) return active;
  return [...matches].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt, getLanguage()))[0];
}

function formatEstimatedHours(balance: number, rate: number): string | null {
  if (!Number.isFinite(rate) || rate <= 0) return null;
  const hrs = balance / rate;
  if (!Number.isFinite(hrs) || hrs <= 0) return null;
  return hrs >= 100 ? `${Math.round(hrs)}h` : `${hrs.toFixed(1)}h`;
}

function formatUptime(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return '—';
  if (minutes >= 60) {
    const h = Math.floor(minutes / 60);
    const m = Math.round(minutes % 60);
    return m > 0 ? `${h}h${m}m` : `${h}h`;
  }
  return `${Math.round(minutes)}m`;
}

export function AccountsPanel({
  onOpenAddAccount,
  onOpenNewSession,
  onOpenTerminal,
  onOpenDeployLog,
}: AccountsPanelProps) {
  const t = useT();
  const {
    accounts,
    deployments,
    forwards,
    isSyncing,
    activeAccountId,
    activeSessionName,
    selectSession,
    refreshUsage,
    removeAccount,
    stopSession,
    adoptSession,
    restartKernel,
    startDriveMount,
    pushToast,
  } = useDemo();

  const totalBalance = accounts.reduce((sum, a) => sum + a.usage.paidComputeUnitsBalance, 0);
  const totalRate = accounts.reduce((sum, a) => sum + a.usage.consumptionRateHourly, 0);
  const totalSessions = accounts.reduce((sum, a) => sum + a.sessions.length, 0);
  const lowFleet = totalBalance < 40 && accounts.length > 0;

  const handleOpenWeb = async (
    accountId: string,
    sessionName: string,
    url: string,
    browser?: string,
    profileDirectory?: string,
  ) => {
    await getPlatformBridge().openColabWeb(accountId, url, browser, profileDirectory);
    pushToast({
      title: t('panels.accounts.openedWebTitle', { session: sessionName }),
      detail: t('panels.accounts.openedWebDetail'),
      tone: 'info',
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-panel text-text-primary">
      {/* Compact toolbar */}
      <div className="flex items-center justify-between gap-2 border-b border-[#252c38] bg-[#151920] px-2.5 py-1.5">
        <span className="truncate text-[11px] font-medium text-text-secondary tabular-nums">
          {t('panels.accounts.summary', { accounts: accounts.length, sessions: totalSessions })}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => refreshUsage()}
            title={t('panels.accounts.refreshUsage')}
            className="flex h-6 w-6 items-center justify-center rounded text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          >
            <RefreshCw className={`h-3 w-3 ${isSyncing ? 'animate-spin text-amber-accent' : ''}`} />
          </button>
          <button
            type="button"
            onClick={onOpenAddAccount}
            className="inline-flex h-6 items-center gap-1 rounded bg-amber-soft px-1.5 text-[11px] font-medium text-amber-accent transition-colors hover:bg-amber-accent/25"
          >
            <UserPlus className="h-3 w-3" />
            {t('panels.accounts.addAccount')}
          </button>
        </div>
      </div>

      {/* Global Fleet KPI Strip */}
      <div className="grid grid-cols-4 gap-1 border-b border-[#252c38] bg-[#151920] px-2 py-1.5 text-center">
        <div className="rounded bg-canvas px-1 py-1">
          <div
            className={`font-mono text-xs font-semibold leading-tight tabular-nums ${
              lowFleet ? 'text-danger' : 'text-amber-accent'
            }`}
          >
            {totalBalance.toFixed(0)}
          </div>
          <div className="mt-0.5 text-[10px] leading-none text-text-muted">{t('panels.accounts.totalCu')}</div>
        </div>
        <div className="rounded bg-canvas px-1 py-1">
          <div className="font-mono text-xs font-semibold leading-tight tabular-nums text-text-primary">
            {totalRate.toFixed(1)}
          </div>
          <div className="mt-0.5 text-[10px] leading-none text-text-muted">CU/h</div>
        </div>
        <div className="rounded bg-canvas px-1 py-1">
          <div className="font-mono text-xs font-semibold leading-tight tabular-nums text-teal-accent">
            {totalSessions}
          </div>
          <div className="mt-0.5 text-[10px] leading-none text-text-muted">{t('panels.accounts.running')}</div>
        </div>
        <div className="rounded bg-canvas px-1 py-1">
          <div className="font-mono text-xs font-semibold leading-tight tabular-nums text-[#60a5fa]">
            {forwards.length}
          </div>
          <div className="mt-0.5 text-[10px] leading-none text-text-muted">{t('panels.accounts.forwards')}</div>
        </div>
      </div>

      {/* Accounts & Matrix Sessions */}
      <div className="workbench-scroll flex-1 divide-y divide-[#252c38] overflow-y-auto">
        {accounts.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-text-muted">
            {t('panels.accounts.empty')}
          </div>
        ) : (
          accounts.map((acct) => {
            const estHours = formatEstimatedHours(
              acct.usage.paidComputeUnitsBalance,
              acct.usage.consumptionRateHourly,
            );
            const lowBalance = acct.usage.paidComputeUnitsBalance < 25;
            const totalEstRate = acct.sessions.reduce(
              (sum, s) => sum + (ACCELERATOR_BURN_RATE[s.accelerator] ?? 0.07),
              0,
            );
            const browserMeta = [acct.browser, acct.browserProfileDirectory]
              .filter(Boolean)
              .join(' · ');

            return (
              <section key={acct.id} className="px-2 py-2">
                {/* Compact account header */}
                <div className="flex items-center gap-1.5">
                  <div
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-[10px] font-bold text-[#0e1116]"
                    style={{ backgroundColor: acct.avatarColor }}
                    title={acct.displayName || acct.email}
                  >
                    {acct.initials}
                  </div>
                  <div
                    className="min-w-0 flex-1 truncate text-xs font-medium text-text-primary"
                    title={`${acct.email}${browserMeta ? ` (${browserMeta})` : ''}`}
                  >
                    {acct.email}
                  </div>
                  {acct.usage.tierLabel && (
                    <span
                      className={`shrink-0 rounded px-1 py-0.5 text-[10px] font-medium ${
                        acct.usage.tier === 'ultra'
                          ? 'bg-[#c084fc]/15 text-[#c084fc]'
                          : acct.usage.tier === 'pro'
                            ? 'bg-teal-soft text-teal-accent'
                            : 'bg-canvas text-text-muted'
                      }`}
                    >
                      {acct.usage.tier === 'ultra'
                        ? 'Ultra'
                        : acct.usage.tier === 'pro'
                          ? 'Pro'
                          : 'Free'}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenNewSession(acct.id)}
                    title={t('panels.accounts.newSessionTitle')}
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-text-secondary transition-colors hover:bg-amber-soft hover:text-amber-accent"
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => removeAccount(acct.id)}
                    title={t('panels.accounts.removeAccountTitle')}
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-text-muted transition-colors hover:bg-danger-soft hover:text-danger"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>

                {/* Quota telemetry line */}
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-0.5 text-[11px] tabular-nums">
                  <span
                    className={`font-mono font-semibold ${
                      lowBalance ? 'text-danger' : 'text-amber-accent'
                    }`}
                  >
                    {acct.usage.paidComputeUnitsBalance.toFixed(2)} CU
                  </span>
                  <span className="font-mono text-text-secondary">
                    {acct.usage.consumptionRateHourly.toFixed(2)}/hr
                  </span>
                  {estHours && <span className="text-text-muted">{t('panels.accounts.remaining', { hours: estHours })}</span>}
                  <span
                    className="ml-auto font-mono text-[10px] text-text-muted"
                    title={t('panels.accounts.assignmentsTitle', { count: acct.usage.assignmentsCount })}
                  >
                    {t('panels.accounts.assignments', { count: acct.usage.assignmentsCount })}
                    {acct.browser ? ` · ${acct.browser}` : ''}
                  </span>
                </div>

                {/* Segmented burn-rate share bar */}
                <div className="mt-1.5 flex h-1.5 w-full gap-px overflow-hidden rounded-sm bg-canvas">
                  {acct.sessions.length === 0 ? (
                    <div
                      className="h-full rounded-sm opacity-45"
                      style={{
                        width: `${Math.min(100, Math.max(4, (acct.usage.paidComputeUnitsBalance / 200) * 100))}%`,
                        backgroundColor: lowBalance ? '#f87171' : acct.avatarColor,
                      }}
                    />
                  ) : (
                    acct.sessions.map((s, idx) => {
                      const sRate = ACCELERATOR_BURN_RATE[s.accelerator] ?? 0.07;
                      const pct = totalEstRate > 0 ? (sRate / totalEstRate) * 100 : 100 / acct.sessions.length;
                      return (
                        <div
                          key={s.name}
                          className="h-full transition-all"
                          style={{
                            width: `${Math.max(4, pct)}%`,
                            backgroundColor: SEGMENT_COLORS[idx % SEGMENT_COLORS.length],
                          }}
                          title={`${s.name} · ${s.accelerator} (~${sRate.toFixed(2)} CU/hr)`}
                        />
                      );
                    })
                  )}
                </div>

                {/* Matrix session rows */}
                <div className="mt-1.5 divide-y divide-[#252c38]/80 overflow-hidden rounded-md bg-raised/55">
                  {acct.sessions.length === 0 ? (
                    <div className="flex items-center justify-between px-2 py-1.5 text-[11px] text-text-muted">
                      <span>{t('panels.accounts.noActiveSessions')}</span>
                      <button
                        type="button"
                        onClick={() => onOpenNewSession(acct.id)}
                        className="inline-flex items-center gap-0.5 text-amber-accent hover:underline"
                      >
                        <Plus className="h-3 w-3" />
                        {t('panels.accounts.new')}
                      </button>
                    </div>
                  ) : (
                    acct.sessions.map((session, idx) => {
                      const isActive = acct.id === activeAccountId && session.name === activeSessionName;
                      const sessionDeploy = findSessionDeployment(deployments, acct.id, session.name);
                      const sessionPortCount = forwards.filter(
                        (f) => f.accountId === acct.id && f.sessionName === session.name,
                      ).length;
                      const segColor = SEGMENT_COLORS[idx % SEGMENT_COLORS.length];
                      const deployFailed = sessionDeploy?.status === 'failed';
                      const deployBusy = sessionDeploy && !isTerminalDeploymentStatus(sessionDeploy.status) && sessionDeploy.status !== 'running';

                      let statusText = session.driveMounted ? 'DRV' : '—';
                      let statusClass = session.driveMounted ? 'text-teal-accent' : 'text-text-muted';
                      if (session.remoteOnly) {
                        statusText = t('panels.accounts.statusRemote');
                        statusClass = 'text-amber-accent';
                      } else if (deployFailed) {
                        statusText = t('panels.accounts.statusError');
                        statusClass = 'text-danger';
                      } else if (deployBusy) {
                        statusText = t('panels.accounts.statusDeploying');
                        statusClass = 'text-amber-accent';
                      }

                      return (
                        <div
                          key={session.name}
                          onClick={() => selectSession(acct.id, session.name)}
                          className={`relative cursor-pointer px-2 py-1.5 transition-colors ${
                            isActive ? 'bg-[#263242]' : 'hover:bg-hover/55'
                          }`}
                        >
                          {isActive && (
                            <span
                              className="absolute inset-y-0 left-0 w-[2px]"
                              style={{ backgroundColor: segColor }}
                            />
                          )}
                          {/* Row 1: Aligned matrix columns */}
                          <div className="grid grid-cols-[minmax(0,1fr)_52px_34px_38px] items-center gap-1 text-[11.5px]">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span
                                className="h-1.5 w-1.5 shrink-0 rounded-sm"
                                style={{ backgroundColor: segColor }}
                              />
                              <span className="truncate font-mono font-medium text-text-primary">
                                {session.name}
                              </span>
                            </div>
                            <span className="truncate text-right font-mono text-[10.5px] text-text-secondary">
                              {session.accelerator}
                              {session.highMem ? '+' : ''}
                            </span>
                            <span
                              className={`text-right text-[10.5px] font-medium ${statusClass}`}
                              title={
                                session.remoteOnly
                                  ? t('panels.accounts.remoteTitle')
                                  : session.driveMounted
                                    ? t('panels.accounts.driveMountedTitle', { path: session.mountPath })
                                    : t('panels.accounts.driveUnmountedTitle')
                              }
                            >
                              {statusText}
                            </span>
                            <span className="text-right font-mono text-[10.5px] tabular-nums text-text-muted">
                              {formatUptime(session.uptimeMinutes)}
                            </span>
                          </div>

                          {/* Row 2: Compact context & actions when active (or deploy alert) */}
                          {(isActive || deployFailed || session.remoteOnly) && (
                            <div
                              className="mt-1 flex items-center justify-between gap-1.5 border-t border-[#252c38]/70 pt-1"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="flex min-w-0 flex-wrap items-center gap-1">
                                {sessionDeploy ? (
                                  <button
                                    type="button"
                                    onClick={() => onOpenDeployLog?.(sessionDeploy)}
                                    title={t('panels.accounts.openDeployLog')}
                                    className={`inline-flex max-w-[132px] items-center gap-1 rounded px-1 py-0.5 text-[10px] font-medium transition-opacity hover:opacity-85 ${
                                      deployFailed
                                        ? 'bg-danger-soft text-danger'
                                        : sessionDeploy.status === 'running' || sessionDeploy.status === 'completed'
                                          ? 'bg-teal-soft text-teal-accent'
                                          : isTerminalDeploymentStatus(sessionDeploy.status)
                                            ? 'bg-canvas text-text-muted'
                                            : 'bg-amber-soft text-amber-accent'
                                    }`}
                                  >
                                    {deployFailed ? (
                                      <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
                                    ) : (
                                      <Rocket className="h-2.5 w-2.5 shrink-0" />
                                    )}
                                    <span className="truncate">
                                      {sessionDeploy.templateName}·{DEPLOY_STATUS_LABELS[sessionDeploy.status] ?? sessionDeploy.status}
                                    </span>
                                  </button>
                                ) : (
                                  <span className="font-mono text-[10px] tabular-nums text-text-muted">
                                    ~{(ACCELERATOR_BURN_RATE[session.accelerator] ?? 0.07).toFixed(2)}/h
                                  </span>
                                )}
                                {sessionPortCount > 0 && (
                                  <span className="rounded bg-[#60a5fa]/15 px-1 py-0.5 font-mono text-[10px] tabular-nums text-[#60a5fa]">
                                    {sessionPortCount}P
                                  </span>
                                )}
                              </div>

                              <div className="flex shrink-0 items-center gap-0.5">
                                {session.remoteOnly ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      adoptSession(acct.id, session.endpoint ?? session.name, session.name)
                                    }
                                    title={t('panels.accounts.adoptTitle')}
                                    className="inline-flex h-5 items-center gap-0.5 rounded bg-amber-soft px-1.5 text-[10.5px] font-medium text-amber-accent transition-colors hover:bg-amber-accent/25"
                                  >
                                    <RefreshCw className="h-2.5 w-2.5" />
                                    {t('panels.accounts.adopt')}
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    title={t('panels.accounts.openTerminal')}
                                    onClick={() => onOpenTerminal(acct.id, session.name)}
                                    className="flex h-5 w-5 items-center justify-center rounded bg-canvas text-teal-accent transition-colors hover:bg-hover"
                                  >
                                    <Terminal className="h-3 w-3" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={session.remoteOnly}
                                  title={
                                    session.remoteOnly
                                      ? t('panels.accounts.mountDisabledTitle')
                                      : session.driveMounted
                                        ? t('panels.accounts.remountDrive')
                                        : t('panels.accounts.mountDrive')
                                  }
                                  onClick={() => startDriveMount(acct.id, session.name)}
                                  className="flex h-5 w-5 items-center justify-center rounded bg-canvas text-amber-accent transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
                                >
                                  <HardDrive className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleOpenWeb(
                                      acct.id,
                                      session.name,
                                      session.webUrl,
                                      acct.browser,
                                      acct.browserProfileDirectory,
                                    )
                                  }
                                  title={t('panels.accounts.openWeb')}
                                  className="flex h-5 w-5 items-center justify-center rounded bg-canvas text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
                                >
                                  <ExternalLink className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => restartKernel(acct.id, session.name)}
                                  title={t('panels.accounts.restartKernel')}
                                  className="flex h-5 w-5 items-center justify-center rounded bg-canvas text-text-secondary transition-colors hover:bg-hover hover:text-amber-accent"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => stopSession(acct.id, session.name)}
                                  title={t('panels.accounts.stopSession')}
                                  className="flex h-5 w-5 items-center justify-center rounded bg-canvas text-text-secondary transition-colors hover:bg-danger-soft hover:text-danger"
                                >
                                  <Square className="h-2.5 w-2.5" />
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </section>
            );
          })
        )}
      </div>
    </div>
  );
}
