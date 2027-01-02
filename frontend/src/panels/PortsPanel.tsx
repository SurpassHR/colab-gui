import { useState } from 'react';
import { ArrowRight, Copy, ExternalLink, Plus, Radio, Square } from 'lucide-react';
import { Select } from '../components/Select';
import { useDemo } from '../demo/mockStore';
import { useT } from '../i18n';
import { getPlatformBridge } from '../platform/bridge';

export function PortsPanel() {
  const t = useT();
  const { forwards, detectedPorts, activeSessionName, forwardPort, unforwardPort, togglePortBind, pushToast } = useDemo();
  const [remoteInput, setRemoteInput] = useState('');
  const [localInput, setLocalInput] = useState('');
  const [bindAddr, setBindAddr] = useState<'127.0.0.1' | '0.0.0.0'>('127.0.0.1');

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const remotePort = Number(remoteInput);
    if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
      pushToast({ title: t('panels.ports.invalidPort'), tone: 'error' });
      return;
    }
    const localPort = localInput.trim() ? Number(localInput) : undefined;
    const ok = await forwardPort(remotePort, localPort, bindAddr);
    if (ok) {
      setRemoteInput('');
      setLocalInput('');
    }
  };

  const forwardedRemoteSet = new Set(
    forwards.filter((f) => f.sessionName === activeSessionName).map((f) => f.remotePort),
  );

  return (
    <div className="flex h-full flex-col bg-panel text-text-primary">
      {/* Manual forward bar */}
      <form
        onSubmit={handleAdd}
        className="flex flex-wrap items-center gap-1.5 bg-[#151920] px-3 py-2"
      >
        <input
          type="number"
          min={1}
          max={65535}
          value={remoteInput}
          onChange={(e) => setRemoteInput(e.target.value)}
          placeholder={t('panels.ports.remotePort')}
          aria-label={t('panels.ports.remotePort')}
          className="h-7 min-w-[82px] flex-1 max-w-[116px] rounded-md bg-canvas px-2 font-mono text-xs text-text-primary placeholder:text-text-muted focus:bg-raised focus:outline-none"
        />
        <input
          type="number"
          min={1}
          max={65535}
          value={localInput}
          onChange={(e) => setLocalInput(e.target.value)}
          placeholder={t('panels.ports.localPort')}
          aria-label={t('panels.ports.localPort')}
          className="h-7 min-w-[82px] flex-1 max-w-[116px] rounded-md bg-canvas px-2 font-mono text-xs text-text-primary placeholder:text-text-muted focus:bg-raised focus:outline-none"
        />
        <Select
          value={bindAddr}
          onChange={(value) => setBindAddr(value as '127.0.0.1' | '0.0.0.0')}
          options={[
            { value: '127.0.0.1', label: '127.0.0.1' },
            { value: '0.0.0.0', label: '0.0.0.0' },
          ]}
          compact
          className="inline-block"
          ariaLabel={t('panels.ports.bindAddress')}
        />
        <button
          type="submit"
          className="inline-flex h-7 items-center gap-1 rounded-md bg-amber-soft px-2.5 text-xs font-medium text-amber-accent transition-colors hover:bg-amber-accent/25"
        >
          <Plus className="h-3.5 w-3.5" />
          {t('panels.ports.forward')}
        </button>
      </form>

      <div className="workbench-scroll flex-1 space-y-3 overflow-y-auto p-3">
        {/* Active forwards */}
        <div>
          <div className="mb-1.5 flex items-center justify-between text-xs text-text-secondary">
            <span>{t('panels.ports.forwardedCount', { count: forwards.length })}</span>
            <span className="text-[11px] text-text-muted">{t('panels.ports.desc')}</span>
          </div>
          {forwards.length === 0 ? (
            <div className="rounded-md bg-raised/50 px-3 py-4 text-center text-xs text-text-muted">
              {t('panels.ports.empty')}
            </div>
          ) : (
            <div className="space-y-1.5">
              {forwards.map((rule) => {
                const url = `http://${rule.bindAddress === '0.0.0.0' ? '127.0.0.1' : rule.bindAddress}:${rule.localPort}`;
                return (
                  <div
                    key={rule.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-raised px-2.5 py-2"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-teal-accent" />
                      <span className="font-mono text-xs font-medium text-text-primary tabular-nums">
                        {rule.remotePort}
                      </span>
                      <ArrowRight className="h-3 w-3 shrink-0 text-text-muted" />
                      <span className="font-mono text-xs text-teal-accent tabular-nums">
                        {rule.bindAddress}:{rule.localPort}
                      </span>
                      <span className="truncate rounded bg-canvas px-1.5 py-0.5 text-[10.5px] text-text-secondary">
                        {rule.sessionName} / {rule.label}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => togglePortBind(rule.id)}
                        title={t('panels.ports.toggleBindTitle')}
                        className="rounded bg-canvas px-1.5 py-0.5 font-mono text-[10px] text-text-secondary hover:bg-hover hover:text-text-primary"
                      >
                        {rule.bindAddress}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(url).catch(() => {});
                          pushToast({ title: t('panels.ports.copiedLocal'), detail: url, tone: 'info' });
                        }}
                        title={t('panels.ports.copyAddress')}
                        className="flex h-6 w-6 items-center justify-center rounded text-text-secondary hover:bg-hover hover:text-text-primary"
                      >
                        <Copy className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => getPlatformBridge().openExternalUrl(url)}
                        title={t('panels.ports.openInBrowser')}
                        className="flex h-6 w-6 items-center justify-center rounded text-text-secondary hover:bg-hover hover:text-teal-accent"
                      >
                        <ExternalLink className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => unforwardPort(rule.id)}
                        title={t('panels.ports.stopForward')}
                        className="flex h-6 w-6 items-center justify-center rounded text-text-secondary hover:bg-danger-soft hover:text-danger"
                      >
                        <Square className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Auto-detected remote ports */}
        <div>
          <div className="mb-1.5 flex items-center gap-1.5 text-xs text-text-secondary">
            <Radio className="h-3.5 w-3.5 text-amber-accent" />
            <span>{t('panels.ports.detectedTitle', { session: activeSessionName })}</span>
          </div>
          <div className="space-y-1">
            {detectedPorts.length === 0 ? (
              <p className="text-[11px] text-text-muted">
                {t('panels.ports.noDetected')}
              </p>
            ) : (
              detectedPorts.map((dp) => {
                const active = forwardedRemoteSet.has(dp.port);
                return (
                  <div
                    key={dp.port}
                    className="flex items-center justify-between gap-2 rounded-md bg-canvas/80 px-2.5 py-1.5"
                  >
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-mono font-medium text-text-primary tabular-nums">{dp.port}</span>
                      <span className="font-mono text-[11px] text-text-secondary">{dp.process}</span>
                    </div>
                    {active ? (
                      <span className="rounded bg-teal-soft px-2 py-0.5 text-[10.5px] font-medium text-teal-accent">
                        {t('panels.ports.forwarded')}
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void forwardPort(dp.port, undefined, '127.0.0.1', dp.process)}
                        className="rounded bg-raised px-2 py-0.5 text-[11px] font-medium text-text-primary transition-colors hover:bg-hover hover:text-amber-accent"
                      >
                        {t('panels.ports.forwardOneClick')}
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
