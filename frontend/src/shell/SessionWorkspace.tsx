import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Columns2,
  Copy,
  ExternalLink,
  Folder,
  HardDrive,
  PanelLeft,
  RefreshCw,
  Rocket,
  RotateCcw,
  Rows2,
  Square,
  Terminal as TerminalIcon,
} from 'lucide-react';
import type { DeploymentInfo, FileEntry } from '../api/types';
import { useDemo } from '../demo/mockStore';
import { getPlatformBridge } from '../platform/bridge';
import { TerminalPanel } from '../panels/TerminalPanel';
import { DEPLOY_STATUS_LABELS, isTerminalDeploymentStatus } from '../panels/DeployLogPanel';
import { SessionDrawer, type DrawerTabId, type TerminalSplitMode } from './SessionDrawer';

function formatRate(kbps: number): string {
  if (kbps >= 1024) return `${(kbps / 1024).toFixed(1)}M`;
  return `${Math.round(kbps)}K`;
}

function levelColor(pct: number, fallback: string): string {
  if (pct >= 90) return '#f87171';
  if (pct >= 78) return '#f59e0b';
  return fallback;
}

interface SessionWorkspaceProps {
  accountId: string;
  sessionName: string;
  isActive?: boolean;
  drawerOpen: boolean;
  drawerTab: DrawerTabId;
  drawerSide: 'left' | 'right';
  drawerWidth: number;
  onDrawerOpenChange: (open: boolean) => void;
  onDrawerTabChange: (tab: DrawerTabId) => void;
  onDrawerWidthChange: (width: number) => void;
  onToggleDrawerSide: () => void;
  onExpandSftp: () => void;
  onOpenPreview: (entry: FileEntry) => void;
  onOpenDeployLog: (deploy: DeploymentInfo) => void;
  onOpenNewSession: (accountId: string, templateId?: string) => void;
}

export function SessionWorkspace({
  accountId,
  sessionName,
  isActive = true,
  drawerOpen,
  drawerTab,
  drawerSide,
  drawerWidth,
  onDrawerOpenChange,
  onDrawerTabChange,
  onDrawerWidthChange,
  onToggleDrawerSide,
  onExpandSftp,
  onOpenPreview,
  onOpenDeployLog,
  onOpenNewSession,
}: SessionWorkspaceProps) {
  const {
    accounts,
    terminals,
    terminalFocus,
    deployments,
    telemetry,
    isLiveMode,
    isDesktopMode,
    createTerminal,
    startDriveMount,
    restartKernel,
    stopSession,
    adoptSession,
    cancelDeployment,
    selectSession,
    pushToast,
  } = useDemo();

  const [splitMode, setSplitMode] = useState<TerminalSplitMode>('none');
  const splitOpen = splitMode !== 'none';
  const [creatingTerm, setCreatingTerm] = useState(false);
  const [creatingSecondaryTerm, setCreatingSecondaryTerm] = useState(false);
  const [primaryTerminated, setPrimaryTerminated] = useState(false);
  const [autoConnectFailed, setAutoConnectFailed] = useState(false);
  const [secondaryConnectFailed, setSecondaryConnectFailed] = useState(false);
  const [drawerResizing, setDrawerResizing] = useState(false);
  const [primaryTermId, setPrimaryTermId] = useState('');
  const [secondaryTermId, setSecondaryTermId] = useState('');
  const [syncedDrawerPath, setSyncedDrawerPath] = useState<{ path: string; seq: number } | null>(
    null,
  );
  const pendingCwdSyncRef = useRef(false);
  const autoConnectKeyRef = useRef<string | null>(null);

  const account = accounts.find((a) => a.id === accountId);
  const session = account?.sessions.find((s) => s.name === sessionName);
  const sessionTerminals = terminals.filter(
    (t) => t.accountId === accountId && t.sessionName === sessionName,
  );
  const userTerminals = sessionTerminals.filter((t) => t.origin !== 'mcp');
  const activeDeploy = deployments.find(
    (d) =>
      d.accountId === accountId &&
      d.sessionName === sessionName &&
      !isTerminalDeploymentStatus(d.status) &&
      d.status !== 'running',
  );

  useEffect(() => {
    if (isActive) {
      selectSession(accountId, sessionName);
      window.requestAnimationFrame(() => {
        window.dispatchEvent(new Event('resize'));
      });
    }
  }, [accountId, isActive, sessionName, selectSession]);

  const sessionKey = `${accountId}::${sessionName}`;
  const effectivePrimaryTermId =
    primaryTermId && userTerminals.some((t) => t.id === primaryTermId)
      ? primaryTermId
      : (userTerminals[0]?.id ?? '');

  useEffect(() => {
    setPrimaryTerminated(false);
    setAutoConnectFailed(false);
    setSecondaryConnectFailed(false);
    setSplitMode('none');
    setSecondaryTermId('');
  }, [sessionKey]);

  useEffect(() => {
    if (sessionTerminals.length === 0) {
      setPrimaryTermId('');
      setSecondaryTermId('');
      if (!creatingSecondaryTerm && splitOpen) {
        setSplitMode('none');
        setSecondaryConnectFailed(false);
      }
      return;
    }
    if (userTerminals.length === 0) {
      if (primaryTermId) setPrimaryTermId('');
    } else if (!primaryTermId || !userTerminals.some((t) => t.id === primaryTermId)) {
      setPrimaryTermId(userTerminals[0].id);
    }
    if (splitOpen && !creatingSecondaryTerm && secondaryTermId) {
      if (!sessionTerminals.some((t) => t.id === secondaryTermId)) {
        setSecondaryTermId('');
        setSecondaryConnectFailed(false);
        setSplitMode('none');
      }
    } else if (splitOpen && !creatingSecondaryTerm && userTerminals.length > 1) {
      const other = userTerminals.find((t) => t.id !== primaryTermId);
      if (other) setSecondaryTermId(other.id);
    }
  }, [
    primaryTermId,
    secondaryTermId,
    sessionTerminals,
    userTerminals,
    splitOpen,
    creatingSecondaryTerm,
  ]);

  const terminalFocusHandledRef = useRef<number>(0);

  useEffect(() => {
    if (!terminalFocus) return;
    if (terminalFocus.accountId !== accountId || terminalFocus.sessionName !== sessionName) return;
    if (terminalFocus.seq === terminalFocusHandledRef.current) return;
    const focused = sessionTerminals.find((t) => t.id === terminalFocus.terminalId);
    if (!focused) return;
    if (focused.origin === 'mcp') {
      terminalFocusHandledRef.current = terminalFocus.seq;
      if (secondaryTermId !== focused.id) {
        setSplitMode((prev) => (prev === 'none' ? 'horizontal' : prev));
        setSecondaryTermId(focused.id);
        setSecondaryConnectFailed(false);
      }
      return;
    }
    if (!effectivePrimaryTermId || effectivePrimaryTermId === focused.id) {
      terminalFocusHandledRef.current = terminalFocus.seq;
      setPrimaryTermId(focused.id);
      setPrimaryTerminated(false);
      return;
    }
    terminalFocusHandledRef.current = terminalFocus.seq;
    if (secondaryTermId !== focused.id) {
      setSplitMode((prev) => (prev === 'none' ? 'horizontal' : prev));
      setSecondaryTermId(focused.id);
      setSecondaryConnectFailed(false);
    }
  }, [
    terminalFocus,
    accountId,
    sessionName,
    sessionTerminals,
    effectivePrimaryTermId,
    secondaryTermId,
  ]);

  const handleOpenTerminal = async (targetSplitMode?: TerminalSplitMode) => {
    const isSecondary = Boolean(targetSplitMode && targetSplitMode !== 'none');
    if ((isSecondary ? creatingSecondaryTerm : creatingTerm) || !session || session.remoteOnly) {
      return;
    }
    if (isSecondary) {
      setCreatingSecondaryTerm(true);
      setSecondaryConnectFailed(false);
    } else {
      setCreatingTerm(true);
      setPrimaryTerminated(false);
      setAutoConnectFailed(false);
    }
    try {
      const created = await createTerminal(accountId, sessionName);
      if (!created) {
        if (isSecondary) {
          setSecondaryConnectFailed(true);
        } else {
          setAutoConnectFailed(true);
        }
        return;
      }
      if (isSecondary) {
        setSecondaryTermId(created.id);
      } else {
        setPrimaryTermId(created.id);
      }
    } finally {
      if (isSecondary) {
        setCreatingSecondaryTerm(false);
      } else {
        setCreatingTerm(false);
      }
    }
  };

  const handleTerminated = (terminatedId: string) => {
    if (terminatedId === secondaryTermId) {
      setSecondaryTermId('');
      setSecondaryConnectFailed(false);
      setSplitMode('none');
      return;
    }
    if (terminatedId === effectivePrimaryTermId) {
      if (splitOpen && secondaryTermId && secondaryTermId !== terminatedId) {
        setPrimaryTermId(secondaryTermId);
        setSecondaryTermId('');
        setSecondaryConnectFailed(false);
        setSplitMode('none');
      } else {
        setPrimaryTermId('');
        setPrimaryTerminated(true);
      }
    }
  };

  useEffect(() => {
    if (!isActive || !session || session.remoteOnly || activeDeploy) return;
    if (userTerminals.length > 0) {
      autoConnectKeyRef.current = sessionKey;
      setAutoConnectFailed(false);
      setPrimaryTerminated(false);
      return;
    }
    if (isDesktopMode && !isLiveMode) return;
    if (autoConnectKeyRef.current === sessionKey || creatingTerm) return;
    autoConnectKeyRef.current = sessionKey;
    void handleOpenTerminal();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isActive,
    sessionKey,
    Boolean(session),
    Boolean(session?.remoteOnly),
    Boolean(activeDeploy),
    userTerminals.length,
    isDesktopMode,
    isLiveMode,
    creatingTerm,
  ]);

  const handleSelectSplitMode = (nextMode: TerminalSplitMode) => {
    if (nextMode === 'none') {
      setSplitMode('none');
      setSecondaryConnectFailed(false);
      return;
    }
    if (splitMode !== 'none') {
      setSplitMode(nextMode);
      return;
    }
    // Optimistically split at frame 0 so the user immediately sees the second pane & Instant Prompt
    setSplitMode(nextMode);
    const existingOther = userTerminals.find((t) => t.id !== effectivePrimaryTermId);
    if (existingOther) {
      setSecondaryTermId(existingOther.id);
      setSecondaryConnectFailed(false);
    } else {
      setSecondaryTermId('');
      void handleOpenTerminal(nextMode);
    }
  };

  const handleOpenWeb = async () => {
    if (!account || !session) return;
    await getPlatformBridge().openColabWeb(
      account.id,
      session.webUrl,
      account.browser,
      account.browserProfileDirectory,
    );
    pushToast({
      title: `已在账号对应 Chrome Profile 打开 ${session.name}`,
      detail: '连接至当前 CLI 会话对应的网页版 Colab',
      tone: 'info',
    });
  };

  const memPct = telemetry.memTotalGB > 0 ? (telemetry.memUsedGB / telemetry.memTotalGB) * 100 : 0;
  const vramPct =
    telemetry.gpuMemTotalMB > 0 ? (telemetry.gpuMemUsedMB / telemetry.gpuMemTotalMB) * 100 : 0;
  const diskPct = telemetry.diskTotalGB > 0 ? (telemetry.diskUsedGB / telemetry.diskTotalGB) * 100 : 0;
  const accelMismatch =
    Boolean(telemetry.requestedAccelerator) && telemetry.acceleratorMatch === false;

  useEffect(() => {
    const onTerminalCwd = (evt: Event) => {
      const detail = (evt as CustomEvent<{ terminalId?: string; path?: string }>).detail;
      if (!detail || detail.terminalId !== primaryTermId || !detail.path) return;
      if (!pendingCwdSyncRef.current) return;
      pendingCwdSyncRef.current = false;
      setSyncedDrawerPath((prev) => ({ path: detail.path!, seq: (prev?.seq ?? 0) + 1 }));
      pushToast({ title: '已同步终端路径到目录', detail: detail.path, tone: 'info' });
    };
    window.addEventListener('colab:terminal-cwd', onTerminalCwd);
    return () => window.removeEventListener('colab:terminal-cwd', onTerminalCwd);
  }, [primaryTermId, pushToast]);

  const handleSyncFromTerminal = () => {
    if (!primaryTermId) {
      pushToast({ title: '当前没有活动终端，无法读取路径', tone: 'warning' });
      return;
    }
    pendingCwdSyncRef.current = true;
    window.dispatchEvent(
      new CustomEvent('colab:terminal-request-cwd', {
        detail: { terminalId: primaryTermId },
      }),
    );
  };

  const handleCdInTerminal = (dirPath: string) => {
    const escaped = `'${dirPath.replace(/'/g, `'\\''`)}'`;
    if (!primaryTermId) {
      navigator.clipboard?.writeText(`cd ${escaped}`).catch(() => {});
      pushToast({ title: '已复制 cd 命令', detail: `cd ${escaped}`, tone: 'info' });
      return;
    }
    window.dispatchEvent(
      new CustomEvent('colab:terminal-send-input', {
        detail: { terminalId: primaryTermId, data: `cd ${escaped}\r` },
      }),
    );
    pushToast({ title: '已在终端切换工作目录', detail: dirPath, tone: 'info' });
  };

  // Keep only the active tab's drawer in DOM (with smooth animated width wrapper)
  const drawerNode = isActive ? (
    <div
      style={{ width: drawerOpen ? drawerWidth : 0 }}
      aria-hidden={!drawerOpen}
      inert={!drawerOpen}
      className={`flex h-full max-w-[55vw] shrink-0 overflow-hidden ${
        drawerResizing ? '' : 'sidebar-transition'
      } ${drawerOpen ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
    >
      <SessionDrawer
        accountId={accountId}
        sessionName={sessionName}
        activeTab={drawerTab}
        side={drawerSide}
        width={drawerWidth}
        splitMode={splitMode}
        onWidthChange={onDrawerWidthChange}
        onResizingChange={setDrawerResizing}
        onTabChange={onDrawerTabChange}
        onToggleSide={onToggleDrawerSide}
        onSelectSplitMode={handleSelectSplitMode}
        onClose={() => onDrawerOpenChange(false)}
        onExpandSftp={onExpandSftp}
        onSyncFromTerminal={handleSyncFromTerminal}
        onCdInTerminal={handleCdInTerminal}
        externalPath={syncedDrawerPath}
        onOpenPreview={onOpenPreview}
        onOpenDeployLog={onOpenDeployLog}
        onOpenNewSession={onOpenNewSession}
      />
    </div>
  ) : null;

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden bg-canvas text-text-primary">
      {drawerSide === 'left' && drawerNode}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Container-aware 36px terminal sub-toolbar with inline telemetry */}
        <div className="term-toolbar flex h-9 shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-[#252c38] bg-panel px-2.5 text-xs">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden whitespace-nowrap">
            <button
              type="button"
              onClick={() => onDrawerOpenChange(!drawerOpen)}
              title={drawerOpen ? '收起侧边栏' : '呼出侧边栏'}
              aria-label={drawerOpen ? '收起侧边栏' : '呼出侧边栏'}
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded transition-colors ${
                drawerOpen
                  ? 'bg-amber-soft text-amber-accent'
                  : 'text-text-secondary hover:bg-hover hover:text-text-primary'
              }`}
            >
              <PanelLeft className="h-3.5 w-3.5" />
            </button>
            <span className="max-w-[160px] shrink-0 truncate font-mono font-medium text-text-primary">
              {sessionName}
            </span>
            {session && (
              <span
                className={`shrink-0 rounded px-1 py-0.5 font-mono text-[10px] ${
                  accelMismatch ? 'bg-danger-soft text-danger' : 'bg-canvas text-text-secondary'
                }`}
                title={
                  accelMismatch
                    ? `请求 ${telemetry.requestedAccelerator}，实际分配 ${session.accelerator}`
                    : session.accelerator
                }
              >
                {session.accelerator}
                {session.highMem ? '+' : ''}
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                const target = `${account?.email ?? accountId}/${sessionName}`;
                navigator.clipboard?.writeText(target).catch(() => {});
                pushToast({ title: '已复制会话标识', detail: target, tone: 'info' });
              }}
              title="复制会话标识"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-secondary hover:bg-hover hover:text-text-primary"
            >
              <Copy className="h-3.5 w-3.5" />
            </button>

            <span className="tm-sep mx-1 h-3.5 w-px shrink-0 bg-[#2e3746]" />

            {/* Inline progressive-collapse telemetry strip */}
            <button
              type="button"
              onClick={() => {
                onDrawerOpenChange(true);
                onDrawerTabChange('monitor');
              }}
              title="点击在侧边栏展开系统监控 HUD"
              className="tm-full inline-flex min-w-0 items-center gap-2 overflow-hidden rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-text-secondary hover:bg-hover"
            >
              <span className="shrink-0">
                CPU{' '}
                <strong style={{ color: levelColor(telemetry.cpuPercent, '#e6edf3') }}>
                  {telemetry.cpuPercent}%
                </strong>
              </span>
              <span className="tm-ram shrink-0">
                RAM{' '}
                <strong className="text-text-primary">
                  {telemetry.memUsedGB}/{telemetry.memTotalGB}G
                </strong>{' '}
                ({memPct.toFixed(0)}%)
              </span>
              {telemetry.gpuAvailable && (
                <span className="tm-vram shrink-0">
                  VRAM{' '}
                  <strong style={{ color: levelColor(vramPct, '#2dd4bf') }}>
                    {(telemetry.gpuMemUsedMB / 1024).toFixed(1)}/
                    {(telemetry.gpuMemTotalMB / 1024).toFixed(0)}G
                  </strong>
                </span>
              )}
              <span className="tm-disk shrink-0">
                盘 <strong className="text-text-primary">{diskPct.toFixed(0)}%</strong>
              </span>
              <span className="tm-net shrink-0 text-teal-accent">
                ↓{formatRate(telemetry.colabRxKBps)}
              </span>
              <span className="tm-net shrink-0 text-amber-accent">
                ↑{formatRate(telemetry.colabTxKBps)}
              </span>
              <span
                className={`shrink-0 ${
                  telemetry.colabLatencyMs >= 250
                    ? 'text-danger'
                    : telemetry.colabLatencyMs >= 120
                      ? 'text-amber-accent'
                      : 'text-teal-accent'
                }`}
              >
                {telemetry.colabLatencyMs}ms
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                onDrawerOpenChange(true);
                onDrawerTabChange('monitor');
              }}
              title="打开系统监控"
              className="tm-compact shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-text-secondary hover:bg-hover"
            >
              <Activity className="h-3 w-3" />
              <span>{telemetry.cpuPercent}%</span>
            </button>
          </div>

          {/* Right action buttons (hard shield against overlap) */}
          <div className="relative z-10 flex shrink-0 items-center gap-1 bg-panel pl-1">
            <button
              type="button"
              onClick={() => {
                if (drawerOpen && drawerTab === 'files') onDrawerOpenChange(false);
                else {
                  onDrawerOpenChange(true);
                  onDrawerTabChange('files');
                }
              }}
              title="呼出/收起 SFTP 文件侧边栏"
              className={`inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] transition-colors ${
                drawerOpen && drawerTab === 'files'
                  ? 'bg-amber-soft text-amber-accent'
                  : 'text-text-secondary hover:bg-hover hover:text-text-primary'
              }`}
            >
              <Folder className="h-3.5 w-3.5" />
              <span className="tm-sftp-label">SFTP</span>
            </button>
            {session && !session.remoteOnly && (
              <button
                type="button"
                onClick={() => startDriveMount(accountId, sessionName)}
                title={session.driveMounted ? '重新挂载 Google Drive' : '挂载 Google Drive'}
                className={`inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] transition-colors ${
                  session.driveMounted
                    ? 'bg-teal-soft text-teal-accent'
                    : 'text-text-secondary hover:bg-hover hover:text-text-primary'
                }`}
              >
                <HardDrive className="h-3 w-3" />
                <span className="tm-drive-label">Drive</span>
              </button>
            )}
            <button
              type="button"
              disabled={!session || session.remoteOnly}
              onClick={() => handleSelectSplitMode(splitMode === 'horizontal' ? 'none' : 'horizontal')}
              title="左右分屏"
              aria-label="左右分屏"
              className={`flex h-6 w-6 items-center justify-center rounded transition-colors disabled:opacity-40 ${
                splitMode === 'horizontal'
                  ? 'bg-amber-soft text-amber-accent'
                  : 'text-text-secondary hover:bg-hover hover:text-text-primary'
              }`}
            >
              <Columns2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={!session || session.remoteOnly}
              onClick={() => handleSelectSplitMode(splitMode === 'vertical' ? 'none' : 'vertical')}
              title="上下分屏"
              aria-label="上下分屏"
              className={`flex h-6 w-6 items-center justify-center rounded transition-colors disabled:opacity-40 ${
                splitMode === 'vertical'
                  ? 'bg-amber-soft text-amber-accent'
                  : 'text-text-secondary hover:bg-hover hover:text-text-primary'
              }`}
            >
              <Rows2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={!session}
              onClick={() => void handleOpenWeb()}
              title="打开网页版 Colab"
              className="flex h-6 w-6 items-center justify-center rounded text-text-secondary hover:bg-hover hover:text-text-primary disabled:opacity-40"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={!session}
              onClick={() => restartKernel(accountId, sessionName)}
              title="重启内核"
              className="flex h-6 w-6 items-center justify-center rounded text-text-secondary hover:bg-hover hover:text-amber-accent disabled:opacity-40"
            >
              <RotateCcw className="h-3 w-3" />
            </button>
            <button
              type="button"
              disabled={!session}
              onClick={() => stopSession(accountId, sessionName)}
              title="停止会话"
              className="flex h-6 w-6 items-center justify-center rounded bg-danger-soft text-danger hover:opacity-85 disabled:opacity-40"
            >
              <Square className="h-3 w-3" />
            </button>
          </div>
        </div>

        {/* Main Terminal Canvas */}
        <div className="relative flex min-h-0 flex-1 overflow-hidden bg-[#101318]">
          {!session ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-xs text-text-muted">
              <TerminalIcon className="h-8 w-8 opacity-40" />
              <div>会话 {sessionName} 已停止或不存在</div>
            </div>
          ) : activeDeploy && !primaryTermId ? (
            /* Netcatty-style centered deployment progress card */
            <div className="flex flex-1 items-center justify-center p-6">
              <div className="w-full max-w-lg space-y-4 rounded-2xl border border-[#2e3746] bg-panel p-5 shadow-2xl">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-soft text-amber-accent">
                      <Rocket className="h-5 w-5" />
                    </div>
                    <div>
                      <div className="font-mono text-base font-semibold text-text-primary">
                        {sessionName}
                      </div>
                      <div className="mt-0.5 text-xs text-text-secondary">
                        {activeDeploy.templateName} ·{' '}
                        {DEPLOY_STATUS_LABELS[activeDeploy.status] ?? activeDeploy.status}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 text-xs">
                    <button
                      type="button"
                      onClick={() => onOpenDeployLog(activeDeploy)}
                      className="rounded-lg border border-[#2e3746] px-2.5 py-1.5 text-text-secondary hover:bg-hover hover:text-text-primary"
                    >
                      显示日志
                    </button>
                    <button
                      type="button"
                      onClick={() => void cancelDeployment(activeDeploy.deployId)}
                      className="rounded-lg border border-[#2e3746] px-2.5 py-1.5 text-text-secondary hover:bg-danger-soft hover:text-danger"
                    >
                      取消
                    </button>
                  </div>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-canvas">
                  <div className="h-full w-2/3 animate-pulse rounded-full bg-amber-accent" />
                </div>
                <div className="flex items-center justify-between text-xs text-text-muted">
                  <span className="truncate">{activeDeploy.phase || '正在执行部署阶段…'}</span>
                  <button
                    type="button"
                    onClick={() => void handleOpenTerminal()}
                    className="shrink-0 text-amber-accent hover:underline"
                  >
                    直接进入终端
                  </button>
                </div>
              </div>
            </div>
          ) : session.remoteOnly ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <div className="w-full max-w-md space-y-3 rounded-2xl border border-[#2e3746] bg-panel p-5 text-center text-xs">
                <div className="font-mono text-sm font-semibold text-text-primary">
                  {sessionName}
                </div>
                <p className="text-text-secondary">
                  该会话由外部创建（云端占用），接管后即可打开 SSH 终端、浏览文件与转发端口。
                </p>
                <button
                  type="button"
                  onClick={() => adoptSession(accountId, session.endpoint ?? sessionName, sessionName)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-accent px-4 font-semibold text-[#111419] hover:opacity-90"
                >
                  接管远端会话
                </button>
              </div>
            </div>
          ) : isDesktopMode && !isLiveMode && !effectivePrimaryTermId ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-xs">
              <RefreshCw className="h-5 w-5 animate-spin text-amber-accent" />
              <div className="font-medium text-text-primary">等待本地后端就绪…</div>
            </div>
          ) : !splitOpen && primaryTerminated && !effectivePrimaryTermId ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-xs">
              <TerminalIcon className="h-7 w-7 text-text-muted opacity-60" />
              <div className="font-medium text-text-primary">终端进程已终止</div>
              <button
                type="button"
                onClick={() => void handleOpenTerminal()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-teal-soft px-4 font-medium text-teal-accent hover:bg-teal-accent/25"
              >
                <TerminalIcon className="h-3.5 w-3.5" />
                打开新终端
              </button>
            </div>
          ) : splitOpen ? (
            <div
              className={`grid min-h-0 flex-1 ${
                splitMode === 'vertical'
                  ? 'grid-rows-2 divide-y divide-[#252c38]'
                  : 'grid-cols-1 divide-y divide-[#252c38] md:grid-cols-2 md:divide-x md:divide-y-0'
              }`}
            >
              <div className="min-h-0 min-w-0 overflow-hidden">
                <TerminalPanel
                  terminalId={effectivePrimaryTermId}
                  pendingSession={{ accountId, sessionName }}
                  connectError={autoConnectFailed ? 'SSH 通道建立失败' : null}
                  onRetryConnect={() => void handleOpenTerminal()}
                  onTerminated={handleTerminated}
                  compactHeader
                  onOpenSessionTerminal={(aid, sname) => {
                    if (aid === accountId && sname === sessionName) void handleOpenTerminal();
                  }}
                />
              </div>
              <div className="min-h-0 min-w-0 overflow-hidden">
                <TerminalPanel
                  terminalId={secondaryTermId}
                  pendingSession={{ accountId, sessionName }}
                  connectError={secondaryConnectFailed ? 'SSH 通道建立失败' : null}
                  onRetryConnect={() => void handleOpenTerminal(splitMode)}
                  onTerminated={handleTerminated}
                  compactHeader
                  onOpenSessionTerminal={(aid, sname) => {
                    if (aid === accountId && sname === sessionName) void handleOpenTerminal(splitMode);
                  }}
                />
              </div>
            </div>
          ) : (
            <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
              <TerminalPanel
                terminalId={effectivePrimaryTermId}
                pendingSession={{ accountId, sessionName }}
                connectError={autoConnectFailed ? 'SSH 通道建立失败' : null}
                onRetryConnect={() => void handleOpenTerminal()}
                onTerminated={handleTerminated}
                compactHeader
                onOpenSessionTerminal={(aid, sname) => {
                  if (aid === accountId && sname === sessionName) void handleOpenTerminal();
                }}
              />
            </div>
          )}
        </div>
      </div>

      {drawerSide === 'right' && drawerNode}
    </div>
  );
}
