import { ArrowDown, ArrowUp, Cpu, HardDrive, ShieldCheck, Wifi, Zap } from 'lucide-react';
import { useDemo } from '../demo/mockStore';

function formatRate(kbps: number): string {
  if (kbps >= 1024) return `${(kbps / 1024).toFixed(1)} MB/s`;
  return `${Math.round(kbps)} KB/s`;
}

function MeterBar({ label, valueText, percent, color }: { label: string; valueText: string; percent: number; color: string }) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2 text-[11.5px]">
        <span className="shrink-0 whitespace-nowrap text-text-secondary">{label}</span>
        <span className="whitespace-nowrap font-mono tabular-nums text-text-primary">{valueText}</span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-canvas">
        <div
          className="h-full rounded-full transition-all duration-300"
          style={{ width: `${Math.min(100, Math.max(0, percent))}%`, backgroundColor: color }}
        />
      </div>
    </div>
  );
}

export function TelemetryPanel() {
  const { telemetry, activeAccount, activeSession, settings } = useDemo();

  const memPct = telemetry.memTotalGB > 0 ? (telemetry.memUsedGB / telemetry.memTotalGB) * 100 : 0;
  const diskPct = telemetry.diskTotalGB > 0 ? (telemetry.diskUsedGB / telemetry.diskTotalGB) * 100 : 0;
  const gpuMemPct = telemetry.gpuMemTotalMB > 0 ? (telemetry.gpuMemUsedMB / telemetry.gpuMemTotalMB) * 100 : 0;

  const cuBalance = activeAccount?.usage.paidComputeUnitsBalance ?? 0;
  const cuRate = activeAccount?.usage.consumptionRateHourly ?? 0;
  const estHours = cuRate > 0 ? (cuBalance / cuRate).toFixed(1) : null;

  return (
    <div className="workbench-scroll @container h-full overflow-y-auto bg-panel p-3">
      <div className="grid grid-cols-1 gap-3 @[500px]:grid-cols-2 @[720px]:grid-cols-3">
        {/* VM Hardware */}
        <section className="space-y-2.5 rounded-lg border border-border-subtle bg-raised/60 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs font-medium text-text-primary">
              <Cpu className="h-3.5 w-3.5 text-amber-accent" />
              远端 VM ({activeSession?.name ?? '—'})
            </span>
            <span className="truncate font-mono text-[10.5px] text-text-muted">
              {telemetry.gpuAvailable ? telemetry.gpuName : activeSession?.accelerator ?? 'CPU'}
            </span>
          </div>

          <MeterBar label="CPU" valueText={`${telemetry.cpuPercent}%`} percent={telemetry.cpuPercent} color="#60a5fa" />
          <MeterBar
            label="内存"
            valueText={`${telemetry.memUsedGB} / ${telemetry.memTotalGB} GB`}
            percent={memPct}
            color="#38bdf8"
          />
          {telemetry.gpuAvailable ? (
            <MeterBar
              label={`GPU (${telemetry.gpuUtilPercent}%)`}
              valueText={`${(telemetry.gpuMemUsedMB / 1024).toFixed(1)} / ${(telemetry.gpuMemTotalMB / 1024).toFixed(0)} GB`}
              percent={gpuMemPct}
              color="#2dd4bf"
            />
          ) : (
            <div className="flex items-center justify-between text-[11.5px]">
              <span className="text-text-secondary">GPU</span>
              <span className="font-mono text-text-muted">N/A (CPU / TPU)</span>
            </div>
          )}
          <MeterBar
            label="硬盘 (/content)"
            valueText={`${telemetry.diskUsedGB} / ${telemetry.diskTotalGB} GB`}
            percent={diskPct}
            color="#f59e0b"
          />
        </section>

        {/* Compute Units */}
        <section className="flex flex-col justify-between gap-2 rounded-lg border border-border-subtle bg-raised/60 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-text-primary">
              <Zap className="h-3.5 w-3.5 text-amber-accent" />
              Compute Units 额度
            </span>
            <span className="truncate font-mono text-[10.5px] text-text-muted">{activeAccount?.email}</span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-mono text-2xl font-semibold tabular-nums text-amber-accent">
              {cuBalance.toFixed(2)}
            </span>
            <span className="text-xs text-text-secondary">CU 剩余</span>
          </div>
          <div className="grid grid-cols-2 gap-2 border-t border-border-subtle/70 pt-2 text-[11.5px]">
            <div>
              <div className="text-text-muted">消耗速率</div>
              <div className="mt-0.5 font-mono font-medium tabular-nums text-text-primary">
                {cuRate.toFixed(2)} CU/hr
              </div>
            </div>
            <div>
              <div className="text-text-muted">预估可用</div>
              <div className="mt-0.5 font-mono font-medium tabular-nums text-teal-accent">
                {estHours ? `~${estHours} 小时` : '空闲计费 0'}
              </div>
            </div>
          </div>
        </section>

        {/* Local Network */}
        <section className="flex flex-col justify-between gap-2 rounded-lg border border-border-subtle bg-raised/60 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs font-medium text-text-primary">
              <Wifi className="h-3.5 w-3.5 text-teal-accent" />
              本机网络
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded bg-teal-soft px-1.5 py-0.5 font-mono text-[10.5px] font-medium tabular-nums text-teal-accent">
              {telemetry.colabLatencyMs} ms
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-md bg-canvas px-2.5 py-2">
              <div className="inline-flex items-center gap-1 whitespace-nowrap text-[10.5px] text-text-muted">
                <ArrowUp className="h-3 w-3 shrink-0 text-amber-accent" />
                本机上行
              </div>
              <div className="mt-1 whitespace-nowrap font-mono text-sm font-medium tabular-nums text-text-primary">
                {formatRate(telemetry.localTxKBps)}
              </div>
            </div>
            <div className="rounded-md bg-canvas px-2.5 py-2">
              <div className="inline-flex items-center gap-1 whitespace-nowrap text-[10.5px] text-text-muted">
                <ArrowDown className="h-3 w-3 shrink-0 text-teal-accent" />
                本机下行
              </div>
              <div className="mt-1 whitespace-nowrap font-mono text-sm font-medium tabular-nums text-text-primary">
                {formatRate(telemetry.localRxKBps)}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-border-subtle/70 pt-2 text-[11px]">
            <span className="inline-flex items-center gap-1 text-text-secondary">
              <ShieldCheck className="h-3.5 w-3.5 text-teal-accent" />
              {telemetry.proxyActive ? `代理已启用 (${settings.proxyUrl})` : '直连 Colab 服务'}
            </span>
            <span className="inline-flex items-center gap-1 text-text-muted">
              <HardDrive className="h-3 w-3" />
              {activeSession?.driveMounted ? 'Drive OK' : '未挂 Drive'}
            </span>
          </div>
        </section>
      </div>
    </div>
  );
}
