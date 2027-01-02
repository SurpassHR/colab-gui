import { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ExternalLink,
  Globe,
  HardDrive,
  PanelLeft,
  Plus,
  RefreshCw,
  Rocket,
  RotateCcw,
  Search,
  Server,
  Settings,
  Square,
  Terminal,
  Trash2,
  UserPlus,
} from 'lucide-react';
import type { Accelerator, DeploymentInfo } from '../api/types';
import { useDemo } from '../demo/mockStore';
import { getPlatformBridge } from '../platform/bridge';
import { PortsPanel } from '../panels/PortsPanel';
import { DEPLOY_STATUS_LABELS, isTerminalDeploymentStatus } from '../panels/DeployLogPanel';

type VaultNavId = 'hosts' | 'ports' | 'templates' | 'network' | 'mcp';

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

const SEGMENT_COLORS = ['#f59e0b', '#60a5fa', '#2dd4bf', '#a78bfa'];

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

function formatRate(kbps: number): string {
  if (kbps >= 1024) return `${(kbps / 1024).toFixed(1)} MB/s`;
  return `${Math.round(kbps)} KB/s`;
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

interface VaultsViewProps {
  onOpenAddAccount: () => void;
  onOpenNewSession: (accountId: string, templateId?: string) => void;
  onOpenSession: (accountId: string, sessionName: string) => void;
  onOpenDeployLog: (deploy: DeploymentInfo) => void;
  onOpenSettings: () => void;
  onOpenMcpWizard: () => void;
}

function getTierBadgeStyle(tier?: string): string {
  if (tier === 'ultra') return 'bg-[#c084fc]/15 text-[#c084fc]';
  if (tier === 'pro') return 'bg-teal-soft text-teal-accent';
  if (tier === 'free') return 'bg-canvas text-text-secondary';
  return 'bg-canvas text-text-muted';
}

function formatRefillTime(iso?: string): string | null {
  if (!iso) return null;
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return null;
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function VaultsView({
  onOpenAddAccount,
  onOpenNewSession,
  onOpenSession,
  onOpenDeployLog,
  onOpenSettings,
  onOpenMcpWizard,
}: VaultsViewProps) {
  const {
    accounts,
    deployments,
    forwards,
    templates,
    telemetry,
    settings,
    isSyncing,
    activeAccountId,
    activeSessionName,
    refreshUsage,
    removeAccount,
    stopSession,
    adoptSession,
    restartKernel,
    startDriveMount,
    pushToast,
  } = useDemo();

  const [nav, setNav] = useState<VaultNavId>('hosts');
  const [collapsed, setCollapsed] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'running' | 'remote'>('all');

  const allSessions = useMemo(
    () =>
      accounts.flatMap((acct) =>
        acct.sessions.map((session) => ({ acct, session })),
      ),
    [accounts],
  );

  const filteredSessions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allSessions.filter(({ acct, session }) => {
      if (filter === 'running' && session.remoteOnly) return false;
      if (filter === 'remote' && !session.remoteOnly) return false;
      if (!q) return true;
      const dep = findSessionDeployment(deployments, acct.id, session.name);
      return `${session.name} ${session.accelerator} ${acct.email} ${dep?.templateName ?? ''}`
        .toLowerCase()
        .includes(q);
    });
  }, [allSessions, deployments, filter, search]);

  const totalBalance = accounts.reduce((sum, a) => sum + a.usage.paidComputeUnitsBalance, 0);
  const totalRate = accounts.reduce((sum, a) => sum + a.usage.consumptionRateHourly, 0);
  const activeMismatch =
    Boolean(telemetry.requestedAccelerator) && telemetry.acceleratorMatch === false;

  const navItems: Array<{ id: VaultNavId; icon: React.ReactNode; label: string; badge?: number }> = [
    { id: 'hosts', icon: <Server className="h-4 w-4 shrink-0" />, label: '会话与账号', badge: allSessions.length },
    { id: 'ports', icon: <Globe className="h-4 w-4 shrink-0" />, label: '端口转发', badge: forwards.length },
    { id: 'templates', icon: <Rocket className="h-4 w-4 shrink-0" />, label: '应用模板', badge: templates.length },
    { id: 'network', icon: <Activity className="h-4 w-4 shrink-0" />, label: '网络与代理' },
    { id: 'mcp', icon: <Terminal className="h-4 w-4 shrink-0" />, label: 'MCP 与日志' },
  ];

  const handleOpenWeb = async (
    accountId: string,
    sessionName: string,
    url: string,
    browser?: string,
    profileDirectory?: string,
  ) => {
    await getPlatformBridge().openColabWeb(accountId, url, browser, profileDirectory);
    pushToast({
      title: `已在账号对应 Chrome Profile 打开 ${sessionName}`,
      detail: '连接至当前 CLI 会话对应的网页版 Colab',
      tone: 'info',
    });
  };

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden bg-canvas text-text-primary">
      {/* Left slim collapsible nav rail */}
      <aside
        className={`sidebar-transition flex shrink-0 flex-col overflow-hidden border-r border-[#252c38] bg-[#151920] ${
          collapsed ? 'w-14' : 'w-48'
        }`}
      >
        <div
          className={`flex h-11 shrink-0 items-center ${
            collapsed ? 'justify-center' : 'justify-between px-3'
          }`}
        >
          {!collapsed && (
            <span className="whitespace-nowrap text-xs font-semibold tracking-tight text-text-secondary">
              资源中心
            </span>
          )}
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            title={collapsed ? '展开导航' : '收起导航'}
            aria-label={collapsed ? '展开导航' : '收起导航'}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-hover hover:text-text-primary"
          >
            <PanelLeft className="h-4 w-4 shrink-0" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 overflow-hidden px-2 py-1">
          {navItems.map((item) => {
            const active = nav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setNav(item.id)}
                title={item.label}
                className={`flex h-9 w-full min-w-0 items-center overflow-hidden whitespace-nowrap rounded-lg text-xs font-medium transition-colors ${
                  collapsed ? 'justify-center' : 'gap-2.5 px-2.5'
                } ${
                  active
                    ? 'bg-raised text-text-primary ring-1 ring-inset ring-[#323c4c]'
                    : 'text-text-secondary hover:bg-hover/70 hover:text-text-primary'
                }`}
              >
                {item.icon}
                {!collapsed && <span className="whitespace-nowrap">{item.label}</span>}
                {!collapsed && item.badge !== undefined && item.badge > 0 && (
                  <span className="ml-auto shrink-0 rounded bg-canvas px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-text-muted">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="overflow-hidden border-t border-[#252c38] p-2">
          <button
            type="button"
            onClick={onOpenSettings}
            title="打开设置"
            className={`flex h-9 w-full min-w-0 items-center overflow-hidden whitespace-nowrap rounded-lg text-xs font-medium text-text-secondary transition-colors hover:bg-hover/70 hover:text-text-primary ${
              collapsed ? 'justify-center' : 'gap-2.5 px-2.5'
            }`}
          >
            <Settings className="h-4 w-4 shrink-0" />
            {!collapsed && <span className="whitespace-nowrap">设置</span>}
          </button>
        </div>
      </aside>

      {/* Main spacious content area */}
      <main className="workbench-scroll min-w-0 flex-1 overflow-y-auto">
        {nav === 'ports' ? (
          <div className="h-full min-h-0">
            <PortsPanel />
          </div>
        ) : (
          <div className="mx-auto max-w-5xl space-y-5 p-5">
            {nav === 'hosts' && (
              <>
                {/* Search & action bar */}
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative min-w-[220px] flex-1">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="查找会话、账号、GPU 型号或部署模板…"
                      className="h-9 w-full rounded-lg border border-[#252c38] bg-panel pl-9 pr-3 text-xs text-text-primary placeholder:text-text-muted focus:border-amber-accent focus:outline-none"
                    />
                  </div>
                  <div className="flex items-center rounded-lg border border-[#252c38] bg-panel p-0.5 text-xs">
                    {(
                      [
                        ['all', '全部'],
                        ['running', '本地受管'],
                        ['remote', '远端占用'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setFilter(id)}
                        className={`h-7 rounded-md px-2.5 font-medium transition-colors ${
                          filter === id
                            ? 'bg-raised text-text-primary'
                            : 'text-text-secondary hover:text-text-primary'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => refreshUsage()}
                    title="刷新 Compute Units 额度"
                    className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#252c38] bg-panel text-text-secondary hover:bg-hover hover:text-text-primary"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin text-amber-accent' : ''}`} />
                  </button>
                  <button
                    type="button"
                    onClick={onOpenAddAccount}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#252c38] bg-panel px-3 text-xs font-medium text-text-primary hover:bg-hover"
                  >
                    <UserPlus className="h-3.5 w-3.5 text-amber-accent" />
                    添加账号
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenNewSession(accounts[0]?.id ?? '')}
                    disabled={accounts.length === 0}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-accent px-3.5 text-xs font-semibold text-[#111419] transition-opacity hover:opacity-90 disabled:opacity-45"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    新建会话
                  </button>
                </div>

                {/* Fleet KPI summary strip */}
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                  <div className="rounded-xl border border-[#252c38] bg-panel px-3.5 py-2.5">
                    <div className="text-[11px] text-text-muted">总 Compute Units</div>
                    <div className="mt-1 font-mono text-base font-semibold tabular-nums text-amber-accent">
                      {totalBalance.toFixed(1)} CU
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#252c38] bg-panel px-3.5 py-2.5">
                    <div className="text-[11px] text-text-muted">当前总速率</div>
                    <div className="mt-1 font-mono text-base font-semibold tabular-nums text-text-primary">
                      {totalRate.toFixed(2)}/hr
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#252c38] bg-panel px-3.5 py-2.5">
                    <div className="text-[11px] text-text-muted">活动会话</div>
                    <div className="mt-1 font-mono text-base font-semibold tabular-nums text-teal-accent">
                      {allSessions.length} 台
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#252c38] bg-panel px-3.5 py-2.5">
                    <div className="text-[11px] text-text-muted">已转发端口</div>
                    <div className="mt-1 font-mono text-base font-semibold tabular-nums text-[#60a5fa]">
                      {forwards.length} 个
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#252c38] bg-panel px-3.5 py-2.5">
                    <div className="text-[11px] text-text-muted">规格健康度</div>
                    <div
                      className={`mt-1 font-mono text-base font-semibold ${
                        activeMismatch ? 'text-danger' : 'text-teal-accent'
                      }`}
                    >
                      {activeMismatch ? '已降级' : '正常'}
                    </div>
                  </div>
                </div>

                {/* Running sessions card grid */}
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-text-primary">活动会话</h2>
                    <span className="text-xs text-text-muted">点击卡片直接进入全屏终端</span>
                  </div>
                  {filteredSessions.length === 0 ? (
                    <div className="rounded-xl border border-[#252c38] bg-panel px-4 py-10 text-center text-xs text-text-muted">
                      没有符合条件的会话
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                      {filteredSessions.map(({ acct, session }) => {
                        const deploy = findSessionDeployment(deployments, acct.id, session.name);
                        const portCount = forwards.filter(
                          (f) => f.accountId === acct.id && f.sessionName === session.name,
                        ).length;
                        const isActive =
                          acct.id === activeAccountId && session.name === activeSessionName;
                        const badgeBg = ACCEL_BADGE_COLORS[session.accelerator] ?? '#475569';
                        const estBurn = ACCELERATOR_BURN_RATE[session.accelerator] ?? 0.07;

                        return (
                          <div
                            key={`${acct.id}::${session.name}`}
                            onClick={() => onOpenSession(acct.id, session.name)}
                            className={`flex cursor-pointer flex-col gap-3 rounded-xl border bg-panel p-3.5 transition-colors hover:bg-raised/85 ${
                              isActive ? 'border-amber-accent/45' : 'border-[#252c38]'
                            }`}
                          >
                            <div className="flex items-start gap-3">
                              <div
                                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl font-mono text-[11px] font-bold text-white"
                                style={{ backgroundColor: badgeBg }}
                              >
                                {session.accelerator}
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate font-mono text-sm font-semibold text-text-primary">
                                    {session.name}
                                  </span>
                                  {session.highMem && (
                                    <span className="rounded bg-canvas px-1 py-0.5 font-mono text-[10px] text-text-secondary">
                                      HM
                                    </span>
                                  )}
                                  <span
                                    className={`ml-auto h-2 w-2 shrink-0 rounded-full ${
                                      session.remoteOnly
                                        ? 'bg-amber-accent'
                                        : isActive && activeMismatch
                                          ? 'bg-danger'
                                          : 'bg-teal-accent'
                                    }`}
                                  />
                                </div>
                                <div className="mt-0.5 truncate text-xs text-text-secondary">
                                  {acct.email}
                                </div>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                              {session.remoteOnly ? (
                                <span className="rounded bg-amber-soft px-2 py-0.5 font-medium text-amber-accent">
                                  云端占用
                                </span>
                              ) : (
                                <span
                                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium ${
                                    session.driveMounted
                                      ? 'bg-teal-soft text-teal-accent'
                                      : 'bg-canvas text-text-muted'
                                  }`}
                                >
                                  <HardDrive className="h-3 w-3" />
                                  {session.driveMounted ? 'Drive 已挂载' : '未挂 Drive'}
                                </span>
                              )}
                              {deploy && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenDeployLog(deploy);
                                  }}
                                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium ${
                                    deploy.status === 'failed'
                                      ? 'bg-danger-soft text-danger'
                                      : deploy.status === 'running' || deploy.status === 'completed'
                                        ? 'bg-teal-soft text-teal-accent'
                                        : 'bg-amber-soft text-amber-accent'
                                  }`}
                                >
                                  {deploy.status === 'failed' ? (
                                    <AlertTriangle className="h-3 w-3" />
                                  ) : (
                                    <Rocket className="h-3 w-3" />
                                  )}
                                  {deploy.templateName} ·{' '}
                                  {DEPLOY_STATUS_LABELS[deploy.status] ?? deploy.status}
                                </button>
                              )}
                              {portCount > 0 && (
                                <span className="rounded bg-[#60a5fa]/15 px-1.5 py-0.5 font-mono text-[#60a5fa]">
                                  {portCount} 端口
                                </span>
                              )}
                              <span className="ml-auto font-mono text-text-muted tabular-nums">
                                ~{estBurn.toFixed(1)}/h · {formatUptime(session.uptimeMinutes)}
                              </span>
                            </div>

                            <div
                              className="flex items-center justify-end gap-1 border-t border-[#252c38] pt-2"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {session.remoteOnly ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    adoptSession(acct.id, session.endpoint ?? session.name, session.name)
                                  }
                                  className="inline-flex h-6 items-center gap-1 rounded bg-amber-soft px-2 text-[11px] font-medium text-amber-accent hover:bg-amber-accent/25"
                                >
                                  <RefreshCw className="h-3 w-3" />
                                  接管
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => onOpenSession(acct.id, session.name)}
                                  className="inline-flex h-6 items-center gap-1 rounded bg-canvas px-2 text-[11px] text-teal-accent hover:bg-hover"
                                >
                                  <Terminal className="h-3 w-3" />
                                  终端
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={session.remoteOnly}
                                onClick={() => startDriveMount(acct.id, session.name)}
                                title={session.driveMounted ? '重新挂载 Drive' : '挂载 Drive'}
                                className="flex h-6 w-6 items-center justify-center rounded bg-canvas text-amber-accent hover:bg-hover disabled:opacity-40"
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
                                title="打开网页版 Colab"
                                className="flex h-6 w-6 items-center justify-center rounded bg-canvas text-text-secondary hover:bg-hover hover:text-text-primary"
                              >
                                <ExternalLink className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => restartKernel(acct.id, session.name)}
                                title="重启内核"
                                className="flex h-6 w-6 items-center justify-center rounded bg-canvas text-text-secondary hover:bg-hover hover:text-amber-accent"
                              >
                                <RotateCcw className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => stopSession(acct.id, session.name)}
                                title="停止会话"
                                className="flex h-6 w-6 items-center justify-center rounded bg-canvas text-text-secondary hover:bg-danger-soft hover:text-danger"
                              >
                                <Square className="h-3 w-3" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                {/* Google accounts & burn share bars */}
                <section className="space-y-2.5">
                  <h2 className="text-sm font-semibold text-text-primary">Google 账号与配额</h2>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {accounts.map((acct) => {
                      const estHours = formatEstimatedHours(
                        acct.usage.paidComputeUnitsBalance,
                        acct.usage.consumptionRateHourly,
                      );
                      const lowBalance = acct.usage.paidComputeUnitsBalance < 25;
                      const totalEstRate = acct.sessions.reduce(
                        (sum, s) => sum + (ACCELERATOR_BURN_RATE[s.accelerator] ?? 0.07),
                        0,
                      );

                      return (
                        <div
                          key={acct.id}
                          className="space-y-3 rounded-xl border border-[#252c38] bg-panel p-4 text-xs"
                        >
                          <div className="flex items-center gap-3">
                            <div
                              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-xs font-bold text-[#0e1116]"
                              style={{ backgroundColor: acct.avatarColor }}
                            >
                              {acct.initials}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-sm font-medium text-text-primary">
                                  {acct.email}
                                </span>
                                {acct.usage.tierLabel && (
                                  <span
                                    className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${getTierBadgeStyle(acct.usage.tier)}`}
                                    title={
                                      acct.usage.tier === 'free'
                                        ? 'Colab API 对免费版与 Free Trial 返回相同配额结构（仅 T4）'
                                        : acct.usage.tierLabel
                                    }
                                  >
                                    {acct.usage.tierLabel}
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 truncate text-[11px] text-text-muted">
                                {acct.usage.assignmentsCount} 台运行时
                                {acct.browser ? ` · ${acct.browser}` : ''}
                                {acct.usage.eligibleGpus?.length
                                  ? ` · 可用: ${acct.usage.eligibleGpus.join('/')}`
                                  : ''}
                                {acct.usage.freeQuotaRefillAt && formatRefillTime(acct.usage.freeQuotaRefillAt)
                                  ? ` · 刷新 ${formatRefillTime(acct.usage.freeQuotaRefillAt)}`
                                  : ''}
                              </div>
                            </div>
                            <div className="shrink-0 text-right font-mono tabular-nums">
                              <div
                                className={`text-sm font-semibold ${
                                  lowBalance ? 'text-danger' : 'text-amber-accent'
                                }`}
                              >
                                {acct.usage.paidComputeUnitsBalance.toFixed(2)} CU
                              </div>
                              <div className="text-[11px] text-text-muted">
                                {acct.usage.consumptionRateHourly.toFixed(2)}/hr
                                {estHours ? ` · 余 ~${estHours}` : ''}
                              </div>
                            </div>
                          </div>

                          <div className="flex h-2 w-full gap-0.5 overflow-hidden rounded bg-canvas">
                            {acct.sessions.map((s, idx) => {
                              const sRate = ACCELERATOR_BURN_RATE[s.accelerator] ?? 0.07;
                              const pct =
                                totalEstRate > 0
                                  ? (sRate / totalEstRate) * 100
                                  : 100 / Math.max(1, acct.sessions.length);
                              return (
                                <div
                                  key={s.name}
                                  style={{
                                    width: `${Math.max(4, pct)}%`,
                                    backgroundColor: SEGMENT_COLORS[idx % SEGMENT_COLORS.length],
                                  }}
                                  title={`${s.name}: ~${sRate.toFixed(2)} CU/hr`}
                                />
                              );
                            })}
                          </div>

                          <div className="flex items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-text-secondary">
                              {acct.sessions.map((s, idx) => (
                                <button
                                  key={s.name}
                                  type="button"
                                  onClick={() => onOpenSession(acct.id, s.name)}
                                  className="inline-flex items-center gap-1.5 hover:text-text-primary"
                                >
                                  <span
                                    className="h-2 w-2 rounded-sm"
                                    style={{
                                      backgroundColor: SEGMENT_COLORS[idx % SEGMENT_COLORS.length],
                                    }}
                                  />
                                  <span className="font-mono">{s.name}</span>
                                </button>
                              ))}
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                onClick={() => onOpenNewSession(acct.id)}
                                className="inline-flex h-6 items-center gap-1 rounded bg-amber-soft px-2 text-[11px] font-medium text-amber-accent hover:bg-amber-accent/25"
                              >
                                <Plus className="h-3 w-3" />
                                新建
                              </button>
                              <button
                                type="button"
                                onClick={() => removeAccount(acct.id)}
                                title="移除账号"
                                className="flex h-6 w-6 items-center justify-center rounded text-text-muted hover:bg-danger-soft hover:text-danger"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              </>
            )}

            {nav === 'templates' && (
              <div className="space-y-4">
                <div>
                  <h1 className="text-lg font-semibold">应用模板</h1>
                  <p className="mt-0.5 text-xs text-text-secondary">
                    声明式一键部署模板，支持 Drive 分层挂载、快照恢复与端口自动转发。
                  </p>
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {templates.map((tpl) => (
                    <div
                      key={tpl.id}
                      className="flex flex-col gap-3 rounded-xl border border-[#252c38] bg-panel p-4 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-sm font-semibold text-text-primary">{tpl.name}</div>
                          <div className="mt-1 flex flex-wrap gap-1.5">
                            {tpl.category && (
                              <span className="rounded bg-canvas px-1.5 py-0.5 text-text-secondary">
                                {tpl.category}
                              </span>
                            )}
                            {tpl.runtime?.accelerator && (
                              <span className="rounded bg-amber-soft px-1.5 py-0.5 font-mono text-amber-accent">
                                {tpl.runtime.accelerator}
                              </span>
                            )}
                            {tpl.snapshot?.enabled && (
                              <span className="rounded bg-teal-soft px-1.5 py-0.5 text-teal-accent">
                                快照
                              </span>
                            )}
                          </div>
                        </div>
                        {tpl.ports?.[0] && (
                          <span className="font-mono text-text-muted">
                            :{tpl.ports[0].remotePort}
                          </span>
                        )}
                      </div>
                      {tpl.description && (
                        <p className="leading-relaxed text-text-secondary">{tpl.description}</p>
                      )}
                      <div className="mt-auto flex justify-end">
                        <button
                          type="button"
                          onClick={() => onOpenNewSession(accounts[0]?.id ?? '', tpl.id)}
                          className="rounded-lg bg-amber-accent px-3 py-1.5 font-semibold text-[#111419] hover:opacity-90"
                        >
                          新建会话并部署
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
                {deployments.length > 0 && (
                  <section className="space-y-2 pt-2">
                    <h2 className="text-sm font-semibold">部署记录 ({deployments.length})</h2>
                    <div className="divide-y divide-[#252c38] overflow-hidden rounded-xl border border-[#252c38] bg-panel">
                      {deployments.map((dep) => (
                        <div
                          key={dep.deployId}
                          className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs hover:bg-hover/50"
                        >
                          <div className="min-w-0">
                            <div className="font-medium text-text-primary">
                              {dep.templateName}{' '}
                              <span className="font-mono text-text-muted">· {dep.sessionName}</span>
                            </div>
                            <div className="truncate text-[11px] text-text-muted">
                              {dep.phase || dep.status}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => onOpenDeployLog(dep)}
                            className="shrink-0 rounded-md bg-amber-soft px-2.5 py-1 font-medium text-amber-accent hover:bg-amber-accent/25"
                          >
                            查看日志
                          </button>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
              </div>
            )}

            {nav === 'network' && (
              <div className="space-y-4">
                <div>
                  <h1 className="text-lg font-semibold">网络与代理</h1>
                  <p className="mt-0.5 text-xs text-text-secondary">
                    当前活跃会话的 Colab 连通性、吞吐速率和运行时元数据。
                  </p>
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-3 text-xs">
                  <div className="rounded-xl border border-[#252c38] bg-panel p-4">
                    <div className="text-text-muted">代理出口</div>
                    <div className="mt-1 truncate font-mono text-sm font-semibold text-teal-accent">
                      {telemetry.proxyActive ? settings.proxyUrl || '已启用' : '直连 Colab'}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#252c38] bg-panel p-4">
                    <div className="text-text-muted">延迟</div>
                    <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-text-primary">
                      {telemetry.colabLatencyMs} ms
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#252c38] bg-panel p-4">
                    <div className="text-text-muted">上行 / 下行</div>
                    <div className="mt-1 font-mono text-sm font-semibold tabular-nums">
                      <span className="text-amber-accent">↑ {formatRate(telemetry.colabTxKBps)}</span>{' '}
                      <span className="text-teal-accent">↓ {formatRate(telemetry.colabRxKBps)}</span>
                    </div>
                  </div>
                </div>
                <div className="rounded-xl border border-[#252c38] bg-panel p-4 text-xs">
                  <div className="mb-2 font-medium text-text-primary">当前运行时信息</div>
                  <div className="grid grid-cols-2 gap-2 font-mono text-text-secondary sm:grid-cols-4">
                    <div className="rounded bg-canvas px-2.5 py-2">
                      <div className="font-sans text-[10.5px] text-text-muted">GPU</div>
                      <div className="mt-0.5 truncate">{telemetry.gpuName || 'N/A'}</div>
                    </div>
                    <div className="rounded bg-canvas px-2.5 py-2">
                      <div className="font-sans text-[10.5px] text-text-muted">CUDA</div>
                      <div className="mt-0.5">{telemetry.cudaVersion || '—'}</div>
                    </div>
                    <div className="rounded bg-canvas px-2.5 py-2">
                      <div className="font-sans text-[10.5px] text-text-muted">Python</div>
                      <div className="mt-0.5">{telemetry.pythonVersion || '—'}</div>
                    </div>
                    <div className="rounded bg-canvas px-2.5 py-2">
                      <div className="font-sans text-[10.5px] text-text-muted">主机名</div>
                      <div className="mt-0.5 truncate">{telemetry.hostname || '—'}</div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {nav === 'mcp' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h1 className="text-lg font-semibold">MCP 服务与日志</h1>
                    <p className="mt-0.5 text-xs text-text-secondary">
                      管理暴露给外部 Agent 的 Streamable HTTP MCP 端点与连接状态。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenMcpWizard}
                    className="rounded-lg bg-amber-accent px-3.5 py-2 text-xs font-semibold text-[#111419] hover:opacity-90"
                  >
                    配置向导
                  </button>
                </div>
                <div className="grid grid-cols-1 gap-3 text-xs md:grid-cols-2">
                  <div className="space-y-2 rounded-xl border border-[#252c38] bg-panel p-4">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold">本地端点</span>
                      <span
                        className={`rounded px-2 py-0.5 font-medium ${
                          telemetry.mcp?.enabled
                            ? 'bg-teal-soft text-teal-accent'
                            : 'bg-canvas text-text-muted'
                        }`}
                      >
                        {telemetry.mcp?.enabled ? '运行中' : '未启用'}
                      </span>
                    </div>
                    <div className="truncate rounded-md bg-canvas px-2.5 py-2 font-mono text-text-secondary">
                      {telemetry.mcp?.endpoint ?? '/mcp'}
                    </div>
                    <div className="flex justify-between text-[11px] text-text-muted">
                      <span>协议：{telemetry.mcp?.transport ?? 'http'}</span>
                      <span>{telemetry.mcp?.discoveryReady ? '发现文件已就绪' : '发现文件未写入'}</span>
                    </div>
                  </div>
                  <div className="space-y-2 rounded-xl border border-[#252c38] bg-panel p-4">
                    <div className="font-semibold">
                      已连接客户端 ({telemetry.mcp?.clients?.length ?? 0})
                    </div>
                    {(telemetry.mcp?.clients?.length ?? 0) === 0 ? (
                      <div className="rounded-md bg-canvas px-3 py-3 text-text-muted">
                        尚无 MCP 客户端连接
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {telemetry.mcp?.clients.map((c) => (
                          <div
                            key={`${c.name}@${c.version}`}
                            className="flex items-center justify-between rounded-md bg-canvas px-2.5 py-1.5 font-mono"
                          >
                            <span>
                              {c.name} <span className="text-text-muted">{c.version}</span>
                            </span>
                            <span className="text-[11px] text-text-muted">{c.lastSeen}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
