import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  Check,
  Copy,
  ExternalLink,
  Loader2,
  RotateCcw,
  Square,
  Terminal,
} from 'lucide-react';
import type { DeploymentInfo, DeploymentStatus } from '../api/types';
import { ModalDialog } from '../components/ModalDialog';
import { useDemo } from '../demo/mockStore';
import { t as translate, useT } from '../i18n';
import { getPlatformBridge } from '../platform/bridge';

export const DEPLOY_STATUS_LABELS: Record<DeploymentStatus, string> = {
  get pending() { return translate('panels.deploy.status.pending'); },
  get awaiting_drive() { return translate('panels.deploy.status.awaiting_drive'); },
  get restoring_snapshot() { return translate('panels.deploy.status.restoring_snapshot'); },
  get installing() { return translate('panels.deploy.status.installing'); },
  get saving_snapshot() { return translate('panels.deploy.status.saving_snapshot'); },
  get linking() { return translate('panels.deploy.status.linking'); },
  get starting() { return translate('panels.deploy.status.starting'); },
  get waiting_ready() { return translate('panels.deploy.status.waiting_ready'); },
  get forwarding_ports() { return translate('panels.deploy.status.forwarding_ports'); },
  get running() { return translate('panels.deploy.status.running'); },
  get completed() { return translate('panels.deploy.status.completed'); },
  get failed() { return translate('panels.deploy.status.failed'); },
  get canceled() { return translate('panels.deploy.status.canceled'); },
  get stopped() { return translate('panels.deploy.status.stopped'); },
};

export function isTerminalDeploymentStatus(status: DeploymentStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'canceled' || status === 'stopped';
}

function terminalFontStack(font?: string, fallback?: string): string {
  const clean = (name?: string) => (name || '').replace(/["\\]/g, '').trim();
  const main = clean(font) || 'JetBrains Mono';
  const fallbackName = clean(fallback);
  return `"${main}", ${fallbackName ? `"${fallbackName}", ` : ''}"SF Mono", Menlo, Monaco, ui-monospace, monospace`;
}

function normalizeOpenableUrl(rawUrl: string): string {
  return rawUrl.replace('//0.0.0.0:', '//127.0.0.1:');
}

function getStatusBadgeClasses(status: DeploymentStatus): { pill: string; dot: string } {
  if (status === 'running' || status === 'completed') {
    return { pill: 'bg-teal-soft text-teal-accent', dot: 'bg-teal-accent' };
  }
  if (status === 'failed') {
    return { pill: 'bg-danger-soft text-danger', dot: 'bg-danger' };
  }
  if (status === 'canceled' || status === 'stopped') {
    return { pill: 'bg-canvas text-text-muted', dot: 'bg-text-muted' };
  }
  return { pill: 'bg-amber-soft text-amber-accent', dot: 'bg-amber-accent animate-pulse' };
}

export interface DeployLogPanelProps {
  deployId: string;
  onOpenTerminal?: (accountId: string, sessionName: string) => void;
  onRedeployed?: (deploy: DeploymentInfo) => void;
}

export function DeployLogPanel({ deployId, onOpenTerminal, onRedeployed }: DeployLogPanelProps) {
  const t = useT();
  const {
    deployments,
    templates,
    settings,
    isLiveMode,
    apiClient,
    cancelDeployment,
    saveDeploymentSnapshot,
    deployTemplate,
    getMockDeployLogs,
  } = useDemo();

  const fieldIdPrefix = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const mockWrittenRef = useRef(0);
  const getMockDeployLogsRef = useRef(getMockDeployLogs);
  getMockDeployLogsRef.current = getMockDeployLogs;

  const [wsStatus, setWsStatus] = useState<'connecting' | 'connected' | 'reconnecting' | 'disconnected'>('connecting');
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [savingSnapshot, setSavingSnapshot] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [redeploying, setRedeploying] = useState(false);
  const [secretModalOpen, setSecretModalOpen] = useState(false);
  const [secretValues, setSecretValues] = useState<Record<string, string>>({});
  const [secretError, setSecretError] = useState<string | null>(null);

  const deployment = useMemo(
    () => deployments.find((d) => d.deployId === deployId),
    [deployments, deployId],
  );
  const deploymentRef = useRef<DeploymentInfo | undefined>(undefined);
  deploymentRef.current = deployment;
  const template = useMemo(
    () => (deployment ? templates.find((t) => t.id === deployment.templateId) : undefined),
    [templates, deployment],
  );
  const newerSessionDeployment = useMemo(() => {
    if (!deployment) return undefined;
    const others = deployments.filter(
      (d) =>
        d.deployId !== deployment.deployId &&
        d.accountId === deployment.accountId &&
        d.sessionName === deployment.sessionName &&
        d.updatedAt >= deployment.updatedAt,
    );
    if (others.length === 0) return undefined;
    return others.reduce((latest, cur) => (cur.updatedAt >= latest.updatedAt ? cur : latest));
  }, [deployments, deployment]);

  const requiredSecretParams = useMemo(
    () => (template?.params ?? []).filter((p) => p.type === 'secret' && p.required),
    [template],
  );
  const allSecretKeys = useMemo(
    () => new Set((template?.params ?? []).filter((p) => p.type === 'secret').map((p) => p.key)),
    [template],
  );

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const hasDeployment = Boolean(deployment);

  useEffect(() => {
    const host = containerRef.current;
    if (!host || !hasDeployment) return;

    const term = new XTerm({
      disableStdin: true,
      convertEol: true,
      cursorBlink: false,
      fontSize: settings.terminalFontSize || 12.5,
      lineHeight: 1.35,
      fontFamily: terminalFontStack(settings.terminalFont, settings.terminalFallbackFont),
      theme: {
        background: '#101318',
        foreground: '#dbe5f0',
        cursor: '#f59e0b',
        cursorAccent: '#101318',
        selectionBackground: '#f59e0b44',
        black: '#1a2029',
        red: '#f87171',
        green: '#2dd4bf',
        yellow: '#fbbf24',
        blue: '#60a5fa',
        magenta: '#c084fc',
        cyan: '#22d3ee',
        white: '#e6edf3',
        brightBlack: '#64748b',
        brightGreen: '#5eead4',
        brightYellow: '#fcd34d',
      },
    });

    let disposed = false;
    const fitAddon = new FitAddon();
    const safeFit = () => {
      if (disposed || !host.isConnected || host.clientWidth < 40 || host.clientHeight < 40) return;
      try {
        fitAddon.fit();
      } catch {
        // Ignore transient dockview resize states
      }
    };

    term.loadAddon(fitAddon);
    term.loadAddon(new WebLinksAddon());
    term.open(host);
    termRef.current = term;
    const rafId = window.requestAnimationFrame(safeFit);

    const observer = new ResizeObserver(() => {
      window.requestAnimationFrame(safeFit);
    });
    observer.observe(host);

    if (isLiveMode && apiClient) {
      setWsStatus('connecting');
      const wsUrl = apiClient.buildWsUrl(`/api/ws/deployments/${encodeURIComponent(deployId)}`);
      let ws: WebSocket | null = null;
      let reconnectTimer: number | null = null;
      let reconnectAttempt = 0;
      let errorNotified = false;

      const clearTerminalForReplay = () => {
        const maybeResettable = term as unknown as { reset?: () => void; clear?: () => void };
        if (typeof maybeResettable.reset === 'function') {
          maybeResettable.reset();
        } else if (typeof maybeResettable.clear === 'function') {
          maybeResettable.clear();
        }
      };

      const connect = () => {
        if (disposed) return;
        const socket = new WebSocket(wsUrl);
        ws = socket;
        socket.binaryType = 'arraybuffer';

        socket.onopen = () => {
          if (disposed || ws !== socket) return;
          reconnectAttempt = 0;
          errorNotified = false;
          setWsStatus('connected');
          safeFit();
        };
        socket.onmessage = (evt) => {
          if (disposed || ws !== socket) return;
          if (evt.data instanceof ArrayBuffer) {
            term.write(new Uint8Array(evt.data));
          } else if (typeof evt.data === 'string') {
            term.write(evt.data);
          }
        };
        socket.onerror = () => {
          if (!disposed && !errorNotified) {
            errorNotified = true;
            term.writeln(`\x1b[31m${t('panels.deploy.wsError')}\x1b[0m`);
          }
        };
        socket.onclose = () => {
          if (disposed || ws !== socket) return;
          const current = deploymentRef.current;
          if (current && isTerminalDeploymentStatus(current.status)) {
            setWsStatus('disconnected');
            return;
          }
          setWsStatus('reconnecting');
          const delay = Math.min(1000 * 2 ** Math.min(reconnectAttempt, 4), 15000);
          reconnectAttempt += 1;
          reconnectTimer = window.setTimeout(() => {
            reconnectTimer = null;
            if (disposed) return;
            const latest = deploymentRef.current;
            if (latest && isTerminalDeploymentStatus(latest.status)) {
              setWsStatus('disconnected');
              return;
            }
            clearTerminalForReplay();
            connect();
          }, delay);
        };
      };

      connect();

      return () => {
        disposed = true;
        window.cancelAnimationFrame(rafId);
        observer.disconnect();
        if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
        // Close WS ONLY — never cancel the backend deployment on unmount/tab close
        ws?.close();
        term.dispose();
        termRef.current = null;
      };
    }

    mockWrittenRef.current = 0;
    const flushMockLogs = () => {
      const lines = getMockDeployLogsRef.current(deployId);
      while (mockWrittenRef.current < lines.length) {
        term.writeln(lines[mockWrittenRef.current]);
        mockWrittenRef.current += 1;
      }
    };
    flushMockLogs();
    const pollId = window.setInterval(flushMockLogs, 250);

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      window.clearInterval(pollId);
      observer.disconnect();
      term.dispose();
      termRef.current = null;
    };
    // Intentionally initialize once per deployId / mode change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deployId, hasDeployment, isLiveMode, apiClient]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontFamily = terminalFontStack(settings.terminalFont, settings.terminalFallbackFont);
    term.options.fontSize = settings.terminalFontSize || 12.5;
  }, [settings.terminalFont, settings.terminalFallbackFont, settings.terminalFontSize]);

  if (!deployment) {
    return (
      <div className="flex h-full items-center justify-center bg-[#101318] p-4 text-center text-xs text-text-muted">
        {t('panels.deploy.notFound', { deployId })}
      </div>
    );
  }

  const isTerminal = isTerminalDeploymentStatus(deployment.status);
  const displayStatus: DeploymentStatus =
    deployment.status === 'running' && deployment.phase === 'saving_snapshot'
      ? 'saving_snapshot'
      : deployment.status;
  const statusLabel = DEPLOY_STATUS_LABELS[displayStatus] ?? displayStatus;
  const badgeClasses = getStatusBadgeClasses(displayStatus);
  const snapshotDisabled =
    savingSnapshot ||
    deployment.status === 'saving_snapshot' ||
    deployment.phase === 'saving_snapshot' ||
    (!deployment.restored &&
      (deployment.status !== 'running' || deployment.phase !== 'running'));
  const warnings = deployment.warnings ?? [];
  const portErrors = deployment.portErrors ?? [];
  const hasWarnings = warnings.length > 0 || portErrors.length > 0;

  const buildPublicParams = (): Record<string, unknown> => {
    const next: Record<string, unknown> = {};
    if (deployment.params) {
      for (const [key, value] of Object.entries(deployment.params)) {
        if (!allSecretKeys.has(key)) {
          next[key] = value;
        }
      }
    }
    return next;
  };

  const executeRedeploy = async (extraSecrets?: Record<string, string>) => {
    if (redeploying) return;
    const mergedParams = { ...buildPublicParams(), ...(extraSecrets ?? {}) };
    setRedeploying(true);
    try {
      const next = await deployTemplate(deployment.accountId, deployment.sessionName, {
        templateId: deployment.templateId,
        replaceExisting: true,
        ...(Object.keys(mergedParams).length > 0 ? { params: mergedParams } : {}),
      });
      if (next) {
        setSecretModalOpen(false);
        setSecretValues({});
        setSecretError(null);
        onRedeployed?.(next);
      }
    } finally {
      setRedeploying(false);
    }
  };

  const handleRedeployClick = () => {
    if (requiredSecretParams.length > 0) {
      const initial: Record<string, string> = {};
      for (const param of requiredSecretParams) {
        initial[param.key] = '';
      }
      setSecretValues(initial);
      setSecretError(null);
      setSecretModalOpen(true);
      return;
    }
    void executeRedeploy();
  };

  const handleSecretSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const collected: Record<string, string> = {};
    for (const param of requiredSecretParams) {
      const val = secretValues[param.key] ?? '';
      if (!val.trim()) {
        setSecretError(t('panels.deploy.secretRequired', { label: param.label || param.key }));
        return;
      }
      collected[param.key] = val;
    }
    setSecretError(null);
    await executeRedeploy(collected);
  };

  const handleCloseSecretModal = () => {
    setSecretModalOpen(false);
    setSecretValues({});
    setSecretError(null);
  };

  const handleSaveSnapshot = async () => {
    if (snapshotDisabled) return;
    setSavingSnapshot(true);
    try {
      await saveDeploymentSnapshot(deployId);
    } finally {
      setSavingSnapshot(false);
    }
  };

  const handleCancel = async () => {
    if (canceling || isTerminal) return;
    setCanceling(true);
    try {
      await cancelDeployment(deployId);
    } finally {
      setCanceling(false);
    }
  };

  const handleCopyUrl = (url: string) => {
    navigator.clipboard?.writeText(url).catch(() => {});
    setCopiedUrl(url);
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedUrl(null), 1500);
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#101318] text-text-primary">
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-[#151920] px-3 py-1.5 text-[11px]">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 rounded px-2 py-0.5 text-[10.5px] font-medium ${badgeClasses.pill}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${badgeClasses.dot}`} />
            {statusLabel}
          </span>
          <span className="truncate font-mono text-text-primary">
            {deployment.templateName} · {deployment.sessionName}
          </span>
          {deployment.restored && (
            <span className="shrink-0 rounded bg-canvas px-1.5 py-0.5 text-[10px] text-text-muted">
              {t('panels.deploy.restored')}
            </span>
          )}
          {isLiveMode && wsStatus !== 'connected' && (
            <span className="rounded bg-canvas px-1.5 py-0.5 text-[10px] text-text-muted">
              {wsStatus === 'connecting'
                ? t('panels.deploy.logConnecting')
                : wsStatus === 'reconnecting'
                  ? t('panels.deploy.logReconnecting')
                  : t('panels.deploy.logDisconnected')}
            </span>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1">
          {deployment.snapshotEnabled && (
            <button
              type="button"
              disabled={snapshotDisabled}
              onClick={() => void handleSaveSnapshot()}
              title={t('panels.deploy.updateSnapshotTitle')}
              className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded bg-canvas px-2 text-text-primary transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-45"
            >
              {savingSnapshot ? (
                <Loader2 className="h-3 w-3 animate-spin text-amber-accent" />
              ) : (
                <Archive className="h-3 w-3 text-amber-accent" />
              )}
              {t('panels.deploy.updateSnapshot')}
            </button>
          )}
          <button
            type="button"
            onClick={() => onOpenTerminal?.(deployment.accountId, deployment.sessionName)}
            title={t('panels.deploy.openTerminalTitle')}
            className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded bg-canvas px-2 text-text-primary transition-colors hover:bg-hover"
          >
            <Terminal className="h-3 w-3 text-teal-accent" />
            {t('panels.deploy.openTerminal')}
          </button>
          <button
            type="button"
            disabled={redeploying}
            onClick={handleRedeployClick}
            title={t('panels.deploy.redeployTitle')}
            className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded bg-canvas px-2 text-text-primary transition-colors hover:bg-hover disabled:cursor-wait disabled:opacity-50"
          >
            {redeploying ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <RotateCcw className="h-3 w-3" />
            )}
            {t('panels.deploy.redeploy')}
          </button>
          {!isTerminal && (
            <button
              type="button"
              disabled={canceling}
              onClick={() => void handleCancel()}
              title={deployment.status === 'running' ? t('panels.deploy.stopTitle') : t('panels.deploy.cancelTitle')}
              className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded bg-danger-soft px-2 text-danger transition-colors hover:bg-danger/25 disabled:opacity-50"
            >
              <Square className="h-3 w-3" />
              {deployment.status === 'running' ? t('panels.deploy.stop') : t('panels.deploy.cancel')}
            </button>
          )}
        </div>
      </div>

      {/* Newer deployment notice */}
      {newerSessionDeployment && onRedeployed && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/5 bg-amber-soft/40 px-3 py-1 text-[11px] text-amber-accent">
          <span>
            {t('panels.deploy.newerDeployment', { deployId: newerSessionDeployment.deployId, phase: newerSessionDeployment.phase })}
          </span>
          <button
            type="button"
            onClick={() => onRedeployed(newerSessionDeployment)}
            className="rounded bg-canvas px-2 py-0.5 text-text-primary hover:bg-hover"
          >
            {t('panels.deploy.viewLatest')}
          </button>
        </div>
      )}

      {/* Forwarded Ports Bar */}
      {deployment.forwardedPorts.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-t border-white/5 bg-[#13171e] px-3 py-1.5 text-[11px]">
          <span className="text-text-muted">{t('panels.deploy.forwardedAddresses')}</span>
          {deployment.forwardedPorts.map((port) => {
            const openUrl = normalizeOpenableUrl(port.localUrl);
            const isOpenableHttp = port.protocol === 'http' && /^https?:\/\//i.test(openUrl);
            const isCopied = copiedUrl === openUrl;
            return (
              <div
                key={`${port.id}-${port.remotePort}`}
                className="inline-flex items-center gap-1 rounded bg-raised px-2 py-0.5"
              >
                <span className="text-text-secondary">{port.label}</span>
                {isOpenableHttp ? (
                  <button
                    type="button"
                    onClick={() => void getPlatformBridge().openExternalUrl(openUrl)}
                    className="inline-flex items-center gap-1 font-mono text-teal-accent hover:underline"
                    title={t('panels.deploy.openInBrowser')}
                  >
                    {openUrl}
                    <ExternalLink className="h-3 w-3" />
                  </button>
                ) : (
                  <span className="font-mono text-text-primary">{openUrl}</span>
                )}
                <button
                  type="button"
                  aria-label={t('panels.deploy.copyLinkAria', { url: openUrl })}
                  onClick={() => handleCopyUrl(openUrl)}
                  className="ml-0.5 inline-flex h-4 w-4 items-center justify-center rounded text-text-secondary hover:bg-hover hover:text-text-primary"
                  title={isCopied ? t('panels.deploy.copied') : t('panels.deploy.copyLink')}
                >
                  {isCopied ? (
                    <Check className="h-3 w-3 text-teal-accent" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Error / Warnings Banner */}
      {deployment.error && (
        <div
          role="alert"
          className="flex items-start gap-2 border-t border-danger/20 bg-danger-soft/60 px-3 py-1.5 text-[11px] text-danger"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 break-words">{deployment.error}</span>
        </div>
      )}

      {hasWarnings && (
        <div className="flex items-start gap-2 border-t border-amber-accent/20 bg-amber-soft/50 px-3 py-1.5 text-[11px] text-amber-accent">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <div className="min-w-0 space-y-0.5">
            {warnings.map((w, idx) => (
              <div key={`warn-${idx}`} className="break-words">
                {w}
              </div>
            ))}
            {portErrors.map((pe, idx) => (
              <div key={`port-err-${idx}`} className="break-words">
                {t('panels.deploy.portError', {
                  port: pe.remotePort,
                  label: pe.label ? ` (${pe.label})` : '',
                  error: pe.error,
                })}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Read-only XTerm Log View */}
      <div ref={containerRef} className="min-h-0 flex-1 overflow-hidden" />

      {/* Required Secret Prompt Modal for Redeploy */}
      <ModalDialog
        open={secretModalOpen}
        title={t('panels.deploy.redeployModalTitle', { name: deployment.templateName })}
        subtitle={t('panels.deploy.redeployModalSubtitle')}
        onClose={handleCloseSecretModal}
      >
        <form onSubmit={handleSecretSubmit} className="space-y-3">
          {requiredSecretParams.map((param) => {
            const inputId = `${fieldIdPrefix}-${param.key}`;
            return (
              <div key={param.key} className="space-y-1">
                <label htmlFor={inputId} className="block text-xs font-medium text-text-secondary">
                  {param.label || param.key}
                  <span className="ml-1 text-amber-accent">*</span>
                </label>
                <input
                  id={inputId}
                  type="password"
                  autoComplete="off"
                  value={secretValues[param.key] ?? ''}
                  onChange={(e) => {
                    const value = e.target.value;
                    setSecretValues((prev) => ({ ...prev, [param.key]: value }));
                    if (secretError) setSecretError(null);
                  }}
                  placeholder={param.description || param.key}
                  className="h-9 w-full rounded-md bg-canvas px-3 font-mono text-xs text-text-primary focus:bg-raised focus:outline-none"
                />
                {param.description && (
                  <div className="text-[11px] text-text-muted">{param.description}</div>
                )}
              </div>
            );
          })}

          {secretError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md bg-red-500/10 px-3 py-2 text-xs text-red-400"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 break-words">{secretError}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={redeploying}
              onClick={handleCloseSecretModal}
              className="h-8 rounded-md px-3 text-xs text-text-secondary transition-colors hover:bg-hover hover:text-text-primary disabled:opacity-50"
            >
              {t('panels.deploy.cancel')}
            </button>
            <button
              type="submit"
              disabled={redeploying}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-amber-accent px-3.5 text-xs font-semibold text-[#111419] transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {redeploying && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {t('panels.deploy.confirmRedeploy')}
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
