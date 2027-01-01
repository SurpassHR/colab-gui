import {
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
import type { DeploymentInfo } from '../api/types';
import { useDemo } from '../demo/mockStore';
import { getPlatformBridge } from '../platform/bridge';
import { DEPLOY_STATUS_LABELS, isTerminalDeploymentStatus } from './DeployLogPanel';

interface AccountsPanelProps {
  onOpenAddAccount: () => void;
  onOpenNewSession: (accountId: string) => void;
  onOpenTerminal: (accountId: string, sessionName: string) => void;
  onOpenDeployLog?: (deploy: DeploymentInfo) => void;
}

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
  return [...matches].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
}

function formatEstimatedHours(balance: number, rate: number): string | null {
  if (!Number.isFinite(rate) || rate <= 0) return null;
  const hrs = balance / rate;
  if (!Number.isFinite(hrs) || hrs <= 0) return null;
  return hrs >= 100 ? `${Math.round(hrs)}h` : `${hrs.toFixed(1)}h`;
}

export function AccountsPanel({
  onOpenAddAccount,
  onOpenNewSession,
  onOpenTerminal,
  onOpenDeployLog,
}: AccountsPanelProps) {
  const {
    accounts,
    deployments,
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

  const handleOpenWeb = async (
    accountId: string,
    sessionName: string,
    url: string,
    browser?: string,
    profileDirectory?: string,
  ) => {
    await getPlatformBridge().openColabWeb(accountId, url, browser, profileDirectory);
    pushToast({ title: `已在账号对应 Chrome Profile 打开 ${sessionName}`, detail: '连接至当前 CLI 会话对应的网页版 Colab', tone: 'info' });
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-panel text-text-primary">
      <div className="flex items-center justify-between gap-2 bg-[#151920] px-3 py-2">
        <span className="text-xs font-medium text-text-secondary">
          {accounts.length} 个 Google 账号
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => refreshUsage()}
            title="刷新全部 Compute Units 额度"
            className="flex h-7 w-7 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin text-amber-accent' : ''}`} />
          </button>
          <button
            type="button"
            onClick={onOpenAddAccount}
            className="inline-flex h-7 items-center gap-1 rounded-md bg-amber-soft px-2 text-xs font-medium text-amber-accent transition-colors hover:bg-amber-accent/25"
          >
            <UserPlus className="h-3.5 w-3.5" />
            添加账号
          </button>
        </div>
      </div>

      <div className="workbench-scroll flex-1 space-y-3 overflow-y-auto p-2.5">
        {accounts.map((acct) => {
          const estHours = formatEstimatedHours(
            acct.usage.paidComputeUnitsBalance,
            acct.usage.consumptionRateHourly,
          );
          const lowBalance = acct.usage.paidComputeUnitsBalance < 25;

          return (
            <section
              key={acct.id}
              className="rounded-lg bg-raised overflow-hidden"
            >
              {/* Account header + Compute Units */}
              <div className="px-3 py-2.5">
                <div className="flex items-center gap-2.5">
                  <div
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold text-[#0e1116]"
                    style={{ backgroundColor: acct.avatarColor }}
                  >
                    {acct.initials}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-text-primary">{acct.email}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] tabular-nums">
                      <span className={lowBalance ? 'font-semibold text-danger' : 'font-semibold text-amber-accent'}>
                        {acct.usage.paidComputeUnitsBalance.toFixed(2)} CU
                      </span>
                      <span className="text-text-secondary">
                        {acct.usage.consumptionRateHourly.toFixed(2)}/hr
                      </span>
                      {estHours && (
                        <span className="text-text-muted">余 ~{estHours}</span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => removeAccount(acct.id)}
                    title="移除账号"
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-muted transition-colors hover:bg-danger-soft hover:text-danger"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>

                {/* CU allocation bar */}
                <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-canvas">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${Math.min(100, Math.max(4, (acct.usage.paidComputeUnitsBalance / 200) * 100))}%`,
                      backgroundColor: lowBalance ? '#f87171' : '#f59e0b',
                    }}
                  />
                </div>
              </div>

              {/* Sessions list */}
              <div className="space-y-1.5 p-2">
                {acct.sessions.length === 0 ? (
                  <p className="px-1.5 py-2 text-center text-[11px] text-text-muted">
                    暂无活动会话
                  </p>
                ) : (
                  acct.sessions.map((session) => {
                    const isActive = acct.id === activeAccountId && session.name === activeSessionName;
                    const sessionDeploy = findSessionDeployment(deployments, acct.id, session.name);
                    return (
                      <div
                        key={session.name}
                        onClick={() => selectSession(acct.id, session.name)}
                        className={`cursor-pointer rounded-md px-2.5 py-2 transition-colors ${
                          isActive
                            ? 'bg-[#2a3442]'
                            : 'bg-panel/70 hover:bg-hover/60'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                isActive ? 'bg-teal-accent' : 'bg-text-muted'
                              }`}
                            />
                            <span className="truncate font-mono text-xs font-medium text-text-primary">
                              {session.name}
                            </span>
                          </div>
                          <span className="shrink-0 rounded bg-canvas px-1.5 py-0.5 font-mono text-[10px] font-medium text-text-secondary">
                            {session.accelerator}
                            {session.highMem ? ' · HM' : ''}
                          </span>
                        </div>

                        <div className="mt-1.5 flex items-center justify-between gap-1">
                          {session.remoteOnly ? (
                            <span className="inline-flex items-center gap-1 rounded bg-amber-soft px-1.5 py-0.5 text-[10px] font-medium text-amber-accent">
                              云端占用（可停止释放）
                            </span>
                          ) : (
                            <span
                              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                session.driveMounted
                                  ? 'bg-teal-soft text-teal-accent'
                                  : 'bg-canvas text-text-muted'
                              }`}
                            >
                              <HardDrive className="h-2.5 w-2.5" />
                              {session.driveMounted ? 'Drive 已挂载' : '未挂载 Drive'}
                            </span>
                          )}
                          <span className="text-[10px] tabular-nums text-text-muted">
                            {session.uptimeMinutes ? `${session.uptimeMinutes}m` : ''}
                          </span>
                        </div>

                        {sessionDeploy && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenDeployLog?.(sessionDeploy);
                            }}
                            title="打开部署日志"
                            className={`mt-1.5 inline-flex max-w-full items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium transition-opacity hover:opacity-90 ${
                              sessionDeploy.status === 'running' || sessionDeploy.status === 'completed'
                                ? 'bg-teal-soft text-teal-accent'
                                : sessionDeploy.status === 'failed'
                                  ? 'bg-danger-soft text-danger'
                                  : isTerminalDeploymentStatus(sessionDeploy.status)
                                    ? 'bg-canvas text-text-muted'
                                    : 'bg-amber-soft text-amber-accent'
                            }`}
                          >
                            <Rocket className="h-2.5 w-2.5 shrink-0" />
                            <span className="truncate">
                              {sessionDeploy.templateName} ·{' '}
                              {DEPLOY_STATUS_LABELS[sessionDeploy.status] ?? sessionDeploy.status}
                            </span>
                          </button>
                        )}

                        <div
                          className="mt-2 flex flex-wrap items-center gap-1 pt-1.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {session.remoteOnly ? (
                            <button
                              type="button"
                              onClick={() =>
                                adoptSession(acct.id, session.endpoint ?? session.name, session.name)
                              }
                              title="接管该远端会话，将其写入本地会话存储后可打开终端/文件/转发"
                              className="inline-flex h-6 items-center gap-1 rounded bg-amber-soft px-1.5 text-[11px] font-medium text-amber-accent transition-colors hover:bg-amber-accent/25"
                            >
                              <RefreshCw className="h-3 w-3" />
                              接管
                            </button>
                          ) : (
                            <button
                              type="button"
                              title="打开终端"
                              onClick={() => onOpenTerminal(acct.id, session.name)}
                              className="inline-flex h-6 items-center gap-1 rounded bg-canvas px-1.5 text-[11px] text-text-primary transition-colors hover:bg-hover"
                            >
                              <Terminal className="h-3 w-3 text-teal-accent" />
                              终端
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={session.remoteOnly}
                            title={session.remoteOnly ? '该会话由外部创建，无法直接挂载' : '挂载 Google Drive'}
                            onClick={() => startDriveMount(acct.id, session.name)}
                            className="inline-flex h-6 items-center gap-1 rounded bg-canvas px-1.5 text-[11px] text-text-primary transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            <HardDrive className="h-3 w-3 text-amber-accent" />
                            {session.driveMounted ? '重挂' : '挂载'}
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
                            title="打开对应网页版 Colab"
                            className="flex h-6 w-6 items-center justify-center rounded bg-canvas text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
                          >
                            <ExternalLink className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => restartKernel(acct.id, session.name)}
                            title="重启内核"
                            className="flex h-6 w-6 items-center justify-center rounded bg-canvas text-text-secondary transition-colors hover:bg-hover hover:text-amber-accent"
                          >
                            <RotateCcw className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => stopSession(acct.id, session.name)}
                            title="停止会话"
                            className="ml-auto flex h-6 w-6 items-center justify-center rounded bg-canvas text-text-secondary transition-colors hover:bg-danger-soft hover:text-danger"
                          >
                            <Square className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}

                <button
                  type="button"
                  onClick={() => onOpenNewSession(acct.id)}
                  className="flex h-7 w-full items-center justify-center gap-1 rounded-md bg-canvas/60 text-[11px] text-text-secondary transition-colors hover:bg-amber-soft/50 hover:text-amber-accent"
                >
                  <Plus className="h-3 w-3" />
                  新建会话
                </button>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
