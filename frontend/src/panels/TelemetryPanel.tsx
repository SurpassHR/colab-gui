import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronRight,
  HardDrive,
  Server,
  ShieldCheck,
  Terminal,
  Wifi,
} from 'lucide-react';
import { useDemo } from '../demo/mockStore';
import { useT } from '../i18n';
import { McpConfigModal } from '../modals/McpConfigModal';

const MAX_HISTORY = 24;

interface TelemetryHistory {
  cpu: number[];
  gpu: number[];
  net: number[];
  lastKey: string;
}

const sessionHistories = new Map<string, TelemetryHistory>();

function pushSample(arr: number[], value: number): number[] {
  const clamped = Number.isFinite(value) ? Math.max(0, value) : 0;
  if (arr.length >= MAX_HISTORY) {
    return [...arr.slice(arr.length - MAX_HISTORY + 1), clamped];
  }
  return [...arr, clamped];
}

function formatRate(kbps: number): string {
  if (kbps >= 1024) return `${(kbps / 1024).toFixed(1)} MB/s`;
  return `${Math.round(kbps)} KB/s`;
}

function formatShortGpuName(name: string): string {
  return name.replace(/^NVIDIA\s+/i, '').replace(/^Tesla\s+/i, '');
}

function levelColor(percent: number, base: string): string {
  if (percent >= 90) return '#f87171';
  if (percent >= 78) return '#f59e0b';
  return base;
}

function Sparkline({
  values,
  max,
  color,
  width = 112,
  height = 18,
}: {
  values: number[];
  max: number;
  color: string;
  width?: number;
  height?: number;
}) {
  const safeMax = max > 0 ? max : 100;
  if (values.length === 0) {
    return <div style={{ height }} className="w-full" />;
  }

  const pts = values.length === 1 ? [values[0], values[0]] : values;
  const step = width / Math.max(1, pts.length - 1);
  const coords = pts.map((v, i) => {
    const ratio = Math.min(1, Math.max(0, v / safeMax));
    const x = (i * step).toFixed(1);
    const y = (height - ratio * (height - 3) - 1.5).toFixed(1);
    return `${x},${y}`;
  });
  const poly = coords.join(' ');
  const area = `0,${height} ${poly} ${width},${height}`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className="block w-full overflow-visible"
      style={{ height }}
      aria-hidden="true"
    >
      <polygon points={area} fill={color} fillOpacity="0.16" />
      <polyline
        points={poly}
        fill="none"
        stroke={color}
        strokeWidth="1.5"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

export function TelemetryPanel() {
  const t = useT();
  const { telemetry, activeAccount, activeSession, settings } = useDemo();
  const [mcpConfigOpen, setMcpConfigOpen] = useState(false);

  const sessionKey = activeAccount && activeSession
    ? `${activeAccount.id}::${activeSession.name}`
    : '__none__';

  const [, setHistoryTick] = useState(0);
  const sampleSignature = [
    telemetry.cpuPercent,
    telemetry.gpuMemUsedMB,
    telemetry.colabTxKBps,
    telemetry.colabRxKBps,
    telemetry.colabLatencyMs,
  ].join('|');

  useEffect(() => {
    if (sessionKey === '__none__') return;
    const prev = sessionHistories.get(sessionKey) ?? { cpu: [], gpu: [], net: [], lastKey: '' };
    if (prev.lastKey === sampleSignature && prev.cpu.length > 0) return;

    const totalNet = telemetry.colabTxKBps + telemetry.colabRxKBps;
    const gpuPct =
      telemetry.gpuMemTotalMB > 0
        ? (telemetry.gpuMemUsedMB / telemetry.gpuMemTotalMB) * 100
        : telemetry.gpuUtilPercent;

    sessionHistories.set(sessionKey, {
      cpu: pushSample(prev.cpu, telemetry.cpuPercent),
      gpu: pushSample(prev.gpu, gpuPct),
      net: pushSample(prev.net, totalNet),
      lastKey: sampleSignature,
    });
    setHistoryTick((n) => n + 1);
  }, [sessionKey, sampleSignature, telemetry.cpuPercent, telemetry.gpuMemUsedMB, telemetry.gpuMemTotalMB, telemetry.gpuUtilPercent, telemetry.colabTxKBps, telemetry.colabRxKBps]);

  const currentGpuPct =
    telemetry.gpuMemTotalMB > 0
      ? (telemetry.gpuMemUsedMB / telemetry.gpuMemTotalMB) * 100
      : telemetry.gpuUtilPercent;
  const currentNet = telemetry.colabTxKBps + telemetry.colabRxKBps;

  const history = sessionHistories.get(sessionKey);
  const cpuSeries = history?.cpu.length ? history.cpu : [telemetry.cpuPercent];
  const gpuSeries = history?.gpu.length ? history.gpu : [currentGpuPct];
  const netSeries = history?.net.length ? history.net : [currentNet];
  const netPeak = Math.max(512, ...netSeries);

  const memPct = telemetry.memTotalGB > 0 ? (telemetry.memUsedGB / telemetry.memTotalGB) * 100 : 0;
  const diskPct = telemetry.diskTotalGB > 0 ? (telemetry.diskUsedGB / telemetry.diskTotalGB) * 100 : 0;
  const gpuMemPct = telemetry.gpuMemTotalMB > 0 ? (telemetry.gpuMemUsedMB / telemetry.gpuMemTotalMB) * 100 : 0;

  const cuRate = activeAccount?.usage.consumptionRateHourly ?? 0;
  const accelMismatch =
    Boolean(telemetry.requestedAccelerator) && telemetry.acceleratorMatch === false;
  const accelLabel = telemetry.gpuAvailable
    ? `${telemetry.gpuCount && telemetry.gpuCount > 1 ? `${telemetry.gpuCount}×` : ''}${formatShortGpuName(telemetry.gpuName)}`
    : telemetry.tpuAvailable && telemetry.tpuName
      ? telemetry.tpuName
      : activeSession?.accelerator ?? 'CPU';

  const latencyColorClass =
    !telemetry.colabOnline || telemetry.colabLatencyMs >= 250
      ? 'bg-danger-soft text-danger'
      : telemetry.colabLatencyMs >= 120
        ? 'bg-amber-soft text-amber-accent'
        : 'bg-teal-soft text-teal-accent';

  const mcp = telemetry.mcp;
  const mcpRunning = Boolean(mcp?.enabled);
  const mcpInitialized = Boolean(mcp?.initialized);
  const mcpClients = mcp?.clients ?? [];

  return (
    <>
      <div className="workbench-scroll @container flex h-full min-h-0 flex-col overflow-y-auto bg-panel text-text-primary">
        {/* Compact bound-session header */}
        <div className="flex items-center justify-between gap-2 border-b border-[#252c38] bg-[#151920] px-2.5 py-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                telemetry.colabOnline ? 'bg-teal-accent' : 'bg-danger'
              }`}
              title={telemetry.colabOnline ? t('panels.telemetry.colabOnline') : t('panels.telemetry.colabOffline')}
            />
            <span className="truncate font-mono text-xs font-medium text-text-primary">
              {activeSession?.name ?? t('panels.telemetry.noSession')}
            </span>
          </div>
          {accelMismatch ? (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded bg-danger-soft px-1.5 py-0.5 font-mono text-[10px] font-medium text-danger"
              title={t('panels.telemetry.accelMismatchTitle', { requested: telemetry.requestedAccelerator ?? '', actual: activeSession?.accelerator ?? telemetry.gpuName ?? '' })}
            >
              <AlertTriangle className="h-2.5 w-2.5" />
              {telemetry.requestedAccelerator}→{activeSession?.accelerator ?? '?'}
            </span>
          ) : (
            <span className="truncate font-mono text-[10.5px] text-text-secondary" title={telemetry.gpuName || accelLabel}>
              {accelLabel}
            </span>
          )}
        </div>

        <div className="flex flex-col gap-2 p-2">
          {/* 2x2 Sparkline & Meter HUD Grid */}
          <div className="grid grid-cols-2 gap-1.5">
            {/* CPU Tile */}
            <div className="rounded-md bg-raised/75 px-2 py-1.5">
              <div className="flex items-baseline justify-between gap-1 text-[11px]">
                <span className="text-text-muted">CPU</span>
                <span
                  className={`font-mono font-semibold tabular-nums ${
                    telemetry.cpuPercent >= 90 ? 'text-danger' : 'text-text-primary'
                  }`}
                >
                  {telemetry.cpuPercent}%
                </span>
              </div>
              <div className="mt-1">
                <Sparkline values={cpuSeries} max={100} color={levelColor(telemetry.cpuPercent, '#60a5fa')} />
              </div>
              <div className="mt-0.5 flex items-center justify-between font-mono text-[10px] text-text-muted">
                <span>{telemetry.pythonVersion ? `Py ${telemetry.pythonVersion}` : telemetry.colabOnline ? t('panels.telemetry.online') : t('panels.telemetry.offline')}</span>
                <span className="tabular-nums">{cpuSeries.length > 1 ? `${cpuSeries.length}p` : t('panels.telemetry.sampling')}</span>
              </div>
            </div>

            {/* GPU / VRAM Tile */}
            <div className="rounded-md bg-raised/75 px-2 py-1.5">
              <div className="flex items-baseline justify-between gap-1 text-[11px]">
                <span className="text-text-muted">{telemetry.gpuAvailable ? 'VRAM' : 'GPU'}</span>
                {telemetry.gpuAvailable ? (
                  <span
                    className={`font-mono font-semibold tabular-nums ${
                      gpuMemPct >= 90 ? 'text-danger' : 'text-teal-accent'
                    }`}
                  >
                    {(telemetry.gpuMemUsedMB / 1024).toFixed(1)}G
                  </span>
                ) : (
                  <span className="font-mono text-[10.5px] text-text-muted">N/A</span>
                )}
              </div>
              <div className="mt-1">
                {telemetry.gpuAvailable ? (
                  <Sparkline values={gpuSeries} max={100} color={levelColor(gpuMemPct, '#2dd4bf')} />
                ) : (
                  <div className="flex h-[18px] items-center font-mono text-[10px] text-text-muted">
                    {telemetry.tpuAvailable ? telemetry.tpuName || 'TPU' : 'CPU / TPU'}
                  </div>
                )}
              </div>
              <div className="mt-0.5 flex items-center justify-between font-mono text-[10px] text-text-muted tabular-nums">
                <span>{telemetry.gpuAvailable ? t('panels.telemetry.gpuUtil', { percent: telemetry.gpuUtilPercent }) : '—'}</span>
                <span>
                  {telemetry.gpuAvailable ? `/${(telemetry.gpuMemTotalMB / 1024).toFixed(0)}G` : ''}
                </span>
              </div>
            </div>

            {/* RAM Tile */}
            <div className="rounded-md bg-raised/75 px-2 py-1.5">
              <div className="flex items-baseline justify-between gap-1 text-[11px]">
                <span className="text-text-muted">{t('panels.telemetry.ram')}</span>
                <span
                  className={`font-mono font-semibold tabular-nums ${
                    memPct >= 90 ? 'text-danger' : 'text-text-primary'
                  }`}
                >
                  {memPct.toFixed(0)}%
                </span>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-canvas">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${Math.min(100, Math.max(0, memPct))}%`,
                    backgroundColor: levelColor(memPct, '#38bdf8'),
                  }}
                />
              </div>
              <div className="mt-1 font-mono text-[10px] tabular-nums text-text-muted">
                {telemetry.memUsedGB} / {telemetry.memTotalGB} GB
              </div>
            </div>

            {/* Disk Tile */}
            <div className="rounded-md bg-raised/75 px-2 py-1.5">
              <div className="flex items-baseline justify-between gap-1 text-[11px]">
                <span className="text-text-muted">{t('panels.telemetry.disk')}</span>
                <span
                  className={`font-mono font-semibold tabular-nums ${
                    diskPct >= 90 ? 'text-danger' : 'text-text-primary'
                  }`}
                >
                  {diskPct.toFixed(0)}%
                </span>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-canvas">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${Math.min(100, Math.max(0, diskPct))}%`,
                    backgroundColor: levelColor(diskPct, '#f59e0b'),
                  }}
                />
              </div>
              <div className="mt-1 font-mono text-[10px] tabular-nums text-text-muted">
                {telemetry.diskUsedGB} / {telemetry.diskTotalGB} GB
              </div>
            </div>
          </div>

          {/* Runtime metadata pills (hidden types.ts fields surfaced) */}
          <div className="flex flex-wrap items-center gap-1 text-[10px]">
            {telemetry.cudaVersion && (
              <span className="rounded bg-canvas px-1.5 py-0.5 font-mono text-text-secondary">
                CUDA {telemetry.cudaVersion}
              </span>
            )}
            {telemetry.hostname && (
              <span className="max-w-[110px] truncate rounded bg-canvas px-1.5 py-0.5 font-mono text-text-secondary" title={telemetry.hostname}>
                {telemetry.hostname}
              </span>
            )}
            <span
              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium ${
                activeSession?.driveMounted
                  ? 'bg-teal-soft text-teal-accent'
                  : 'bg-canvas text-text-muted'
              }`}
              title={activeSession?.mountPath}
            >
              <HardDrive className="h-2.5 w-2.5" />
              {activeSession?.driveMounted ? 'Drive OK' : t('panels.telemetry.driveUnmounted')}
            </span>
            {activeAccount && (
              <span
                className="ml-auto rounded bg-canvas px-1.5 py-0.5 font-mono tabular-nums text-amber-accent"
                title={t('panels.telemetry.balanceTitle', { email: activeAccount.email, balance: activeAccount.usage.paidComputeUnitsBalance.toFixed(2) })}
              >
                {cuRate.toFixed(2)} CU/h
              </span>
            )}
          </div>

          {/* Network Pulse Bar */}
          <section className="flex items-center justify-between gap-2 rounded-md bg-raised/75 px-2.5 py-2">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2 font-mono text-xs font-medium tabular-nums">
                <span className="inline-flex items-center gap-0.5 whitespace-nowrap text-amber-accent">
                  <ArrowUp className="h-3 w-3 shrink-0" />
                  {formatRate(telemetry.colabTxKBps)}
                </span>
                <span className="inline-flex items-center gap-0.5 whitespace-nowrap text-teal-accent">
                  <ArrowDown className="h-3 w-3 shrink-0" />
                  {formatRate(telemetry.colabRxKBps)}
                </span>
              </div>
              <div className="flex items-center gap-1 text-[10.5px] text-text-muted">
                {telemetry.proxyActive ? (
                  <ShieldCheck className="h-3 w-3 shrink-0 text-teal-accent" />
                ) : (
                  <Wifi className="h-3 w-3 shrink-0 text-text-muted" />
                )}
                <span className="truncate" title={telemetry.proxyActive ? settings.proxyUrl : t('panels.telemetry.direct')}>
                  {telemetry.proxyActive ? t('panels.telemetry.proxy', { url: settings.proxyUrl }) : t('panels.telemetry.direct')}
                </span>
              </div>
            </div>

            <div className="flex w-[86px] shrink-0 flex-col items-end gap-1">
              <Sparkline values={netSeries} max={netPeak} color="#2dd4bf" width={86} height={16} />
              <span
                className={`inline-flex shrink-0 items-center whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums ${latencyColorClass}`}
              >
                {telemetry.colabLatencyMs} ms
              </span>
            </div>
          </section>

          {/* Compact MCP Status Strip */}
          <section
            role="button"
            tabIndex={0}
            onClick={() => setMcpConfigOpen(true)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setMcpConfigOpen(true);
              }
            }}
            title={mcp?.discoveryFile ? t('panels.telemetry.mcpConfigTitleWithFile', { file: mcp.discoveryFile }) : t('panels.telemetry.mcpConfigTitle')}
            className="flex cursor-pointer flex-col gap-1.5 rounded-md bg-raised/75 px-2.5 py-2 transition-colors hover:bg-hover/65 focus-visible:outline-2 focus-visible:outline-amber-accent"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <Server className="h-3.5 w-3.5 shrink-0 text-amber-accent" />
                <span className="shrink-0 whitespace-nowrap text-xs font-medium text-text-primary">
                  {t('panels.telemetry.mcpService')}
                </span>
                <span
                  className={`inline-flex shrink-0 items-center whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                    mcpRunning ? 'bg-teal-soft text-teal-accent' : 'bg-canvas text-text-muted'
                  }`}
                >
                  {mcpRunning ? t('panels.telemetry.running') : t('panels.telemetry.disabled')}
                </span>
              </div>
              <span className="inline-flex shrink-0 items-center gap-0.5 text-[10.5px] text-amber-accent">
                {t('panels.telemetry.configure')}
                <ChevronRight className="h-3 w-3" />
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] text-text-secondary tabular-nums">
              <span className="truncate">
                {mcp?.toolCount ?? 0}T · {mcp?.requestCount ?? 0}R · {mcpClients.length}
                {mcpInitialized && mcpClients.length === 0 ? t('panels.telemetry.anonymous') : ''}C
              </span>
              <span className="truncate text-text-muted" title={mcp?.lastMethod}>
                {mcp?.lastMethod ?? '—'}
              </span>
            </div>

            {mcpClients.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                {mcpClients.map((c) => (
                  <span
                    key={`${c.name}@${c.version}`}
                    className="inline-flex items-center gap-1 rounded bg-canvas px-1.5 py-0.5 font-mono text-[10px] text-text-secondary"
                  >
                    <Terminal className="h-2.5 w-2.5 text-teal-accent" />
                    {c.name}
                    {c.version ? ` ${c.version}` : ''}
                  </span>
                ))}
                {!mcp?.discoveryReady && (
                  <span className="rounded bg-amber-soft px-1.5 py-0.5 text-[10px] text-amber-accent">
                    {t('panels.telemetry.discoveryNotWritten')}
                  </span>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
      <McpConfigModal
        open={mcpConfigOpen}
        onClose={() => setMcpConfigOpen(false)}
        mcp={telemetry.mcp}
      />
    </>
  );
}
