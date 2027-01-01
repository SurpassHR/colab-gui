import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  Clock,
  Columns2,
  Copy,
  Eye,
  EyeOff,
  File as FileIcon,
  FileText,
  Folder,
  Globe,
  HardDrive,
  Home,
  KeyRound,
  List,
  ListTree,
  Maximize2,
  PanelLeft,
  RefreshCw,
  Rocket,
  Search,
  Terminal,
  Upload,
  X,
} from 'lucide-react';
import type { DeploymentInfo, FileEntry } from '../api/types';
import { useDemo } from '../demo/mockStore';
import { PortsPanel } from '../panels/PortsPanel';
import { TelemetryPanel } from '../panels/TelemetryPanel';
import { DEPLOY_STATUS_LABELS, isTerminalDeploymentStatus } from '../panels/DeployLogPanel';

export type DrawerTabId = 'files' | 'ports' | 'deploy' | 'history' | 'monitor' | 'notes';

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '--';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function getFileTypeMeta(entry: FileEntry): {
  label: string;
  color: string;
  bg: string;
  icon: 'drive' | 'folder' | 'key' | 'term' | 'file';
} {
  if (entry.type === 'directory') {
    if (entry.isDriveRoot) {
      return { label: 'Drive', color: '#2dd4bf', bg: 'rgba(45,212,191,0.14)', icon: 'drive' };
    }
    return { label: 'Folder', color: '#38bdf8', bg: 'rgba(56,189,248,0.14)', icon: 'folder' };
  }
  const lower = entry.name.toLowerCase();
  if (lower.endsWith('.py')) return { label: 'Python', color: '#818cf8', bg: 'rgba(129,140,248,0.16)', icon: 'file' };
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return { label: 'YAML', color: '#f472b6', bg: 'rgba(244,114,182,0.16)', icon: 'file' };
  if (lower.endsWith('.sh') || lower.endsWith('.zsh')) return { label: 'Shell', color: '#34d399', bg: 'rgba(52,211,153,0.16)', icon: 'term' };
  if (lower.endsWith('.pem') || lower.endsWith('.key') || lower === '.env' || lower.startsWith('.env.')) {
    return { label: 'Key', color: '#fbbf24', bg: 'rgba(251,191,36,0.16)', icon: 'key' };
  }
  if (lower.endsWith('.json') || lower.endsWith('.jsonl')) return { label: 'JSON', color: '#fbbf24', bg: 'rgba(251,191,36,0.14)', icon: 'file' };
  if (lower.endsWith('.pt') || lower.endsWith('.safetensors') || lower.endsWith('.bin')) {
    return { label: 'Model', color: '#c084fc', bg: 'rgba(192,132,252,0.16)', icon: 'file' };
  }
  if (lower.endsWith('.log')) return { label: 'Log', color: '#34d399', bg: 'rgba(52,211,153,0.14)', icon: 'file' };
  if (lower.endsWith('.md')) return { label: 'MD', color: '#94a3b8', bg: 'rgba(148,163,184,0.14)', icon: 'file' };
  if (lower.endsWith('.csv') || lower.endsWith('.tsv')) return { label: 'CSV', color: '#60a5fa', bg: 'rgba(96,165,250,0.14)', icon: 'file' };
  const ext = lower.includes('.') ? lower.split('.').pop()?.toUpperCase() ?? 'File' : 'File';
  return { label: ext.slice(0, 8), color: '#94a3b8', bg: 'rgba(148,163,184,0.14)', icon: 'file' };
}

function findDirEntries(tree: FileEntry[], targetPath: string): FileEntry[] {
  if (targetPath === '/content') return tree;
  for (const entry of tree) {
    if (entry.path === targetPath && entry.type === 'directory') {
      return entry.children ?? [];
    }
    if (entry.children) {
      const found = findDirEntries(entry.children, targetPath);
      if (found.length > 0 || containsPath(entry.children, targetPath)) {
        return found;
      }
    }
  }
  return [];
}

function containsPath(tree: FileEntry[], targetPath: string): boolean {
  for (const entry of tree) {
    if (entry.path === targetPath) return true;
    if (entry.children && containsPath(entry.children, targetPath)) return true;
  }
  return false;
}

function FileBadge({ entry }: { entry: FileEntry }) {
  const meta = getFileTypeMeta(entry);
  return (
    <span
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md"
      style={{ backgroundColor: meta.bg, color: meta.color }}
    >
      {meta.icon === 'drive' && <HardDrive className="h-3.5 w-3.5" />}
      {meta.icon === 'folder' && <Folder className="h-3.5 w-3.5" />}
      {meta.icon === 'key' && <KeyRound className="h-3.5 w-3.5" />}
      {meta.icon === 'term' && <Terminal className="h-3.5 w-3.5" />}
      {meta.icon === 'file' && <FileIcon className="h-3.5 w-3.5" />}
    </span>
  );
}

interface SessionDrawerProps {
  accountId: string;
  sessionName: string;
  activeTab: DrawerTabId;
  side: 'left' | 'right';
  width: number;
  splitActive: boolean;
  onWidthChange: (width: number) => void;
  onTabChange: (tab: DrawerTabId) => void;
  onToggleSide: () => void;
  onToggleSplit: () => void;
  onClose: () => void;
  onExpandSftp: () => void;
  onOpenPreview: (entry: FileEntry) => void;
  onOpenDeployLog: (deploy: DeploymentInfo) => void;
  onOpenNewSession: (accountId: string) => void;
}

export function SessionDrawer({
  accountId,
  sessionName,
  activeTab,
  side,
  width,
  splitActive,
  onWidthChange,
  onTabChange,
  onToggleSide,
  onToggleSplit,
  onClose,
  onExpandSftp,
  onOpenPreview,
  onOpenDeployLog,
  onOpenNewSession,
}: SessionDrawerProps) {
  const {
    isLiveMode,
    fileTree,
    deployments,
    templates,
    telemetry,
    loadDir,
    uploadFiles,
    refreshFiles,
    pushToast,
  } = useDemo();

  const [currentPath, setCurrentPath] = useState('/content');
  const [history, setHistory] = useState<string[]>(['/content']);
  const [histIdx, setHistIdx] = useState(0);
  const histIdxRef = useRef(0);
  histIdxRef.current = histIdx;
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'list' | 'tree'>('list');
  const [showHidden, setShowHidden] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'name' | 'mtime' | 'size' | 'type'>('name');
  const [sortAsc, setSortAsc] = useState(true);
  const [isDragOver, setIsDragOver] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragStartRef = useRef<{ x: number; startWidth: number } | null>(null);

  const notesKey = `colab-gui:notes:${accountId}::${sessionName}`;
  const [notes, setNotes] = useState<string>(() => {
    try {
      return window.localStorage.getItem(notesKey) ?? '';
    } catch {
      return '';
    }
  });

  useEffect(() => {
    try {
      setNotes(window.localStorage.getItem(notesKey) ?? '');
    } catch {
      setNotes('');
    }
  }, [notesKey]);

  const handleNotesChange = (value: string) => {
    setNotes(value);
    try {
      window.localStorage.setItem(notesKey, value);
    } catch {
      // Ignore quota errors
    }
  };

  useEffect(() => {
    setCurrentPath('/content');
    setHistory(['/content']);
    setHistIdx(0);
    setSelectedPath(null);
  }, [accountId, sessionName]);

  const navigateTo = (nextPath: string) => {
    setCurrentPath(nextPath);
    const idx = histIdxRef.current;
    setHistory((prev) => {
      const sliced = prev.slice(0, idx + 1);
      if (sliced[sliced.length - 1] === nextPath) return sliced;
      const next = [...sliced, nextPath];
      const nextIdx = next.length - 1;
      histIdxRef.current = nextIdx;
      setHistIdx(nextIdx);
      return next;
    });
    if (isLiveMode) {
      void loadDir(nextPath);
    }
  };

  const handleResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartRef.current = { x: e.clientX, startWidth: width };
    setIsResizing(true);
  };

  const handleResizePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = dragStartRef.current;
    if (!start) return;
    const delta = side === 'left' ? e.clientX - start.x : start.x - e.clientX;
    const maxAllowed = Math.min(620, Math.max(320, Math.floor(window.innerWidth * 0.55)));
    const nextWidth = Math.min(maxAllowed, Math.max(280, start.startWidth + delta));
    onWidthChange(nextWidth);
  };

  const handleResizePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    dragStartRef.current = null;
    setIsResizing(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if already released
    }
  };

  const handleFileDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    const raw = Array.from(e.dataTransfer.files);
    if (raw.length === 0) return;
    uploadFiles(
      currentPath,
      raw.map((f) => ({ name: f.name, size: f.size })),
      raw,
    );
  };

  const canBack = histIdx > 0;
  const canFwd = histIdx < history.length - 1;
  const canUp = currentPath !== '/content' && currentPath !== '/';

  const rawEntries = useMemo(
    () => findDirEntries(fileTree, currentPath),
    [fileTree, currentPath],
  );

  const sortedEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = rawEntries.filter((entry) => {
      if (!showHidden && entry.name.startsWith('.')) return false;
      if (q && !entry.name.toLowerCase().includes(q)) return false;
      return true;
    });
    return [...filtered].sort((a, b) => {
      const aDir = a.type === 'directory' ? 0 : 1;
      const bDir = b.type === 'directory' ? 0 : 1;
      if (aDir !== bDir) return aDir - bDir;
      let cmp = 0;
      if (sortBy === 'name') cmp = a.name.localeCompare(b.name);
      else if (sortBy === 'mtime') cmp = (a.modifiedAt ?? '').localeCompare(b.modifiedAt ?? '');
      else if (sortBy === 'size') cmp = (a.size ?? 0) - (b.size ?? 0);
      else if (sortBy === 'type') cmp = getFileTypeMeta(a).label.localeCompare(getFileTypeMeta(b).label);
      return sortAsc ? cmp : -cmp;
    });
  }, [rawEntries, showHidden, searchQuery, sortBy, sortAsc]);

  const toggleSort = (col: 'name' | 'mtime' | 'size' | 'type') => {
    if (sortBy === col) setSortAsc((v) => !v);
    else {
      setSortBy(col);
      setSortAsc(true);
    }
  };

  const sortArrow = (col: 'name' | 'mtime' | 'size' | 'type') =>
    sortBy === col ? (sortAsc ? ' ↑' : ' ↓') : '';

  const pathParts = currentPath.split('/').filter(Boolean);
  const sessionDeploys = deployments.filter(
    (d) => d.accountId === accountId && d.sessionName === sessionName,
  );

  const handleUploadChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (raw.length === 0) return;
    uploadFiles(
      currentPath,
      raw.map((f) => ({ name: f.name, size: f.size })),
      raw,
    );
  };

  const handleCopyPath = () => {
    navigator.clipboard?.writeText(currentPath).catch(() => {});
    pushToast({ title: '已复制远端路径', detail: currentPath, tone: 'info' });
  };

  const drawerTabs: Array<{ id: DrawerTabId; icon: React.ReactNode; label: string }> = [
    { id: 'files', icon: <Folder className="h-3.5 w-3.5" />, label: 'SFTP 文件' },
    { id: 'ports', icon: <Globe className="h-3.5 w-3.5" />, label: '端口转发' },
    { id: 'deploy', icon: <Rocket className="h-3.5 w-3.5" />, label: '应用模板' },
    { id: 'history', icon: <Clock className="h-3.5 w-3.5" />, label: '部署与 MCP 历史' },
    { id: 'monitor', icon: <Activity className="h-3.5 w-3.5" />, label: '系统监控 HUD' },
    { id: 'notes', icon: <FileText className="h-3.5 w-3.5" />, label: '会话笔记' },
  ];

  const renderTree = (entries: FileEntry[], depth: number) =>
    entries
      .filter((e) => showHidden || !e.name.startsWith('.'))
      .map((entry) => {
        const isDir = entry.type === 'directory';
        const isSelected = selectedPath === entry.path;
        return (
          <div key={entry.path}>
            <div
              onClick={() => {
                setSelectedPath(entry.path);
                if (isDir) navigateTo(entry.path);
                else onOpenPreview(entry);
              }}
              style={{ paddingLeft: `${depth * 14 + 8}px` }}
              className={`flex cursor-pointer items-center justify-between gap-2 rounded-md py-1.5 pr-2 text-xs transition-colors ${
                isSelected ? 'bg-amber-soft text-text-primary' : 'text-text-primary hover:bg-hover/70'
              }`}
            >
              <span className="flex min-w-0 items-center gap-2">
                <FileBadge entry={entry} />
                <span className="truncate font-medium">{entry.name}</span>
              </span>
              <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-text-muted">
                {isDir ? '▸' : formatBytes(entry.size)}
              </span>
            </div>
            {isDir && entry.children && depth < 2 && renderTree(entry.children, depth + 1)}
          </div>
        );
      });

  return (
    <aside
      style={{ width }}
      className={`relative flex max-w-[55vw] shrink-0 flex-col overflow-hidden bg-panel ${
        side === 'left' ? 'border-r border-[#252c38]' : 'border-l border-[#252c38]'
      }`}
    >
      {/* Draggable resize handle */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="调整侧边栏宽度"
        title="拖拽调整宽度（双击还原）"
        onPointerDown={handleResizePointerDown}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerUp}
        onPointerCancel={handleResizePointerUp}
        onDoubleClick={() => onWidthChange(392)}
        className={`absolute inset-y-0 z-30 w-1.5 cursor-col-resize transition-colors ${
          side === 'left' ? '-right-0.5' : '-left-0.5'
        } ${isResizing ? 'bg-amber-accent/60' : 'hover:bg-amber-accent/40'}`}
      />
      {/* Row 1: Dual-group Netcatty-matched icon bar */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-1 border-b border-[#252c38] bg-[#151920] px-1.5">
        <div className="flex items-center gap-0.5 overflow-x-auto workbench-scroll">
          {drawerTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange(tab.id)}
              title={tab.label}
              aria-label={tab.label}
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors ${
                activeTab === tab.id
                  ? 'bg-amber-soft text-amber-accent'
                  : 'text-text-secondary hover:bg-hover hover:text-text-primary'
              }`}
            >
              {tab.icon}
            </button>
          ))}
        </div>
        <div className="flex shrink-0 items-center gap-0.5 border-l border-[#252c38] pl-1 text-text-secondary">
          <button
            type="button"
            onClick={onExpandSftp}
            title="展开为全屏 SFTP 视图"
            aria-label="展开为全屏 SFTP 视图"
            className="flex h-7 w-7 items-center justify-center rounded hover:bg-hover hover:text-text-primary"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onToggleSplit}
            title="终端分屏"
            aria-label="终端分屏"
            className={`flex h-7 w-7 items-center justify-center rounded transition-colors ${
              splitActive
                ? 'bg-amber-soft text-amber-accent'
                : 'hover:bg-hover hover:text-text-primary'
            }`}
          >
            <Columns2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onToggleSide}
            title={`切换停靠到${side === 'left' ? '右侧' : '左侧'}`}
            aria-label="切换侧边栏停靠方向"
            className="flex h-7 w-7 items-center justify-center rounded hover:bg-hover hover:text-text-primary"
          >
            <PanelLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            title="收起侧边栏"
            aria-label="收起侧边栏"
            className="flex h-7 w-7 items-center justify-center rounded hover:bg-hover hover:text-text-primary"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Tab Body */}
      {activeTab === 'files' && (
        <>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={handleUploadChange}
          />
          {/* Row 2: Back / Forward / Home / Breadcrumb */}
          <div className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto whitespace-nowrap border-b border-[#252c38] bg-panel px-2 text-xs workbench-scroll">
            <button
              type="button"
              disabled={!canBack}
              onClick={() => {
                const nextIdx = histIdx - 1;
                setHistIdx(nextIdx);
                setCurrentPath(history[nextIdx]);
              }}
              title="后退"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-secondary hover:bg-hover disabled:opacity-35"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={!canFwd}
              onClick={() => {
                const nextIdx = histIdx + 1;
                setHistIdx(nextIdx);
                setCurrentPath(history[nextIdx]);
              }}
              title="前进"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-secondary hover:bg-hover disabled:opacity-35"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => navigateTo('/content')}
              title="回到 /content"
              className="ml-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-secondary hover:bg-hover"
            >
              <Home className="h-3.5 w-3.5" />
            </button>
            <div className="ml-0.5 flex items-center font-mono text-[11.5px]">
              <button
                type="button"
                onClick={() => navigateTo('/content')}
                className="rounded px-1 py-0.5 text-text-muted hover:bg-hover hover:text-text-primary"
              >
                /
              </button>
              {pathParts.map((part, idx) => {
                const full = '/' + pathParts.slice(0, idx + 1).join('/');
                const last = idx === pathParts.length - 1;
                return (
                  <React.Fragment key={full}>
                    <span className="text-text-muted">›</span>
                    <button
                      type="button"
                      onClick={() => navigateTo(full)}
                      className={`rounded px-1 py-0.5 hover:bg-hover ${
                        last ? 'font-medium text-text-primary' : 'text-text-secondary'
                      }`}
                    >
                      {part}
                    </button>
                  </React.Fragment>
                );
              })}
            </div>
          </div>

          {/* Row 3: SFTP action toolbar */}
          <div className="flex h-9 shrink-0 items-center justify-between gap-1 border-b border-[#252c38] bg-[#151920] px-2 text-text-secondary">
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={handleCopyPath}
                title="复制当前路径"
                className="flex h-7 w-7 items-center justify-center rounded hover:bg-hover hover:text-text-primary"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
              <span className="mx-0.5 h-3.5 w-px bg-[#2e3746]" />
              <button
                type="button"
                onClick={() => setViewMode('list')}
                title="列表视图"
                className={`flex h-7 w-7 items-center justify-center rounded ${
                  viewMode === 'list' ? 'bg-amber-soft text-amber-accent' : 'hover:bg-hover hover:text-text-primary'
                }`}
              >
                <List className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('tree')}
                title="树形视图"
                className={`flex h-7 w-7 items-center justify-center rounded ${
                  viewMode === 'tree' ? 'bg-amber-soft text-amber-accent' : 'hover:bg-hover hover:text-text-primary'
                }`}
              >
                <ListTree className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setSearchOpen((v) => !v)}
                title="过滤当前目录"
                className={`flex h-7 w-7 items-center justify-center rounded ${
                  searchOpen ? 'bg-amber-soft text-amber-accent' : 'hover:bg-hover hover:text-text-primary'
                }`}
              >
                <Search className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="上传文件到当前目录"
                className="flex h-7 w-7 items-center justify-center rounded hover:bg-hover hover:text-text-primary"
              >
                <Upload className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setShowHidden((v) => !v)}
                title={showHidden ? '隐藏 dotfile' : '显示隐藏文件'}
                className={`flex h-7 w-7 items-center justify-center rounded ${
                  showHidden ? 'bg-amber-soft text-amber-accent' : 'hover:bg-hover hover:text-text-primary'
                }`}
              >
                {showHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => {
                  refreshFiles();
                  if (isLiveMode) void loadDir(currentPath);
                }}
                title="刷新目录"
                className="flex h-7 w-7 items-center justify-center rounded hover:bg-hover hover:text-text-primary"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            </div>
            <button
              type="button"
              onClick={onExpandSftp}
              className="rounded px-1.5 py-0.5 text-[11px] font-medium text-amber-accent hover:bg-amber-soft"
            >
              全屏
            </button>
          </div>

          {searchOpen && (
            <div className="shrink-0 border-b border-[#252c38] bg-panel px-2.5 py-1.5">
              <input
                type="text"
                autoFocus
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setSearchQuery('');
                    setSearchOpen(false);
                  }
                }}
                placeholder="过滤当前目录文件名… (Esc 关闭)"
                className="h-7 w-full rounded-md bg-canvas px-2.5 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-amber-accent"
              />
            </div>
          )}

          {/* Container-aware file list/tree with OS drag-and-drop upload */}
          <div
            className={`drawer-files workbench-scroll relative flex-1 overflow-y-auto ${
              isDragOver ? 'ring-2 ring-inset ring-amber-accent/70 bg-amber-soft/20' : ''
            }`}
            onDragOver={(e) => {
              e.preventDefault();
              if (!isDragOver) setIsDragOver(true);
            }}
            onDragLeave={(e) => {
              if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
              setIsDragOver(false);
            }}
            onDrop={handleFileDrop}
          >
            {isDragOver && (
              <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-canvas/75 text-xs font-medium text-amber-accent">
                松开上传到 {currentPath}
              </div>
            )}
            {viewMode === 'list' ? (
              <table className="w-full table-fixed border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 bg-panel">
                  <tr className="border-b border-[#252c38] text-[11px] text-text-muted">
                    <th
                      onClick={() => toggleSort('name')}
                      className="df-name cursor-pointer whitespace-nowrap px-2.5 py-2 font-medium hover:text-text-primary"
                    >
                      名称{sortArrow('name')}
                    </th>
                    <th
                      onClick={() => toggleSort('mtime')}
                      className="df-mtime cursor-pointer whitespace-nowrap px-1.5 py-2 font-medium hover:text-text-primary"
                    >
                      修改时间{sortArrow('mtime')}
                    </th>
                    <th
                      onClick={() => toggleSort('size')}
                      className="df-size cursor-pointer whitespace-nowrap px-1.5 py-2 text-right font-medium hover:text-text-primary"
                    >
                      大小{sortArrow('size')}
                    </th>
                    <th
                      onClick={() => toggleSort('type')}
                      className="df-type cursor-pointer whitespace-nowrap px-1.5 py-2 font-medium hover:text-text-primary"
                    >
                      类型{sortArrow('type')}
                    </th>
                    <th className="df-owner whitespace-nowrap px-2 py-2 font-medium">
                      所有者
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {canUp && (
                    <tr
                      onClick={() => {
                        const parts = currentPath.split('/').filter(Boolean);
                        parts.pop();
                        navigateTo(parts.length ? `/${parts.join('/')}` : '/content');
                      }}
                      className="h-9 cursor-pointer transition-colors hover:bg-hover/65"
                    >
                      <td colSpan={5} className="px-2.5 py-1">
                        <span className="flex items-center gap-2">
                          <span
                            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md"
                            style={{ backgroundColor: 'rgba(56,189,248,0.14)', color: '#38bdf8' }}
                          >
                            <Folder className="h-3.5 w-3.5" />
                          </span>
                          <span className="font-mono text-text-secondary">..</span>
                        </span>
                      </td>
                    </tr>
                  )}
                  {sortedEntries.map((entry) => {
                    const isDir = entry.type === 'directory';
                    const meta = getFileTypeMeta(entry);
                    const isSelected = selectedPath === entry.path;
                    return (
                      <tr
                        key={entry.path}
                        onClick={() => {
                          setSelectedPath(entry.path);
                          if (isDir) navigateTo(entry.path);
                          else onOpenPreview(entry);
                        }}
                        className={`h-9 cursor-pointer transition-colors ${
                          isSelected ? 'bg-amber-soft/80' : 'hover:bg-hover/65'
                        } ${entry.name.startsWith('.') ? 'opacity-75' : ''}`}
                      >
                        <td className="overflow-hidden px-2.5 py-1">
                          <span className="flex min-w-0 items-center gap-2">
                            <FileBadge entry={entry} />
                            <span className="truncate font-medium text-text-primary">{entry.name}</span>
                          </span>
                        </td>
                        <td className="df-mtime truncate px-1.5 py-1 font-mono text-[11px] text-text-muted tabular-nums">
                          {entry.modifiedAt ?? '--'}
                        </td>
                        <td className="truncate whitespace-nowrap px-1.5 py-1 text-right font-mono text-[11px] text-text-secondary tabular-nums">
                          {isDir ? '--' : formatBytes(entry.size)}
                        </td>
                        <td className="df-type truncate px-1.5 py-1 text-[11px] text-text-muted">
                          {meta.label}
                        </td>
                        <td className="df-owner truncate px-2 py-1 text-[11px] text-text-muted">
                          root
                        </td>
                      </tr>
                    );
                  })}
                  {sortedEntries.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-3 py-8 text-center text-xs text-text-muted">
                        当前目录为空或没有匹配项
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            ) : (
              <div className="space-y-0.5 p-2">{renderTree(fileTree, 0)}</div>
            )}
          </div>

          <div className="flex h-7 shrink-0 items-center justify-between border-t border-[#252c38] bg-[#151920] px-2.5 font-mono text-[10.5px] text-text-muted">
            <span>{sortedEntries.length} 个项目</span>
            <span className="ml-2 truncate">{currentPath}</span>
          </div>
        </>
      )}

      {activeTab === 'monitor' && (
        <div className="min-h-0 flex-1 overflow-hidden">
          <TelemetryPanel />
        </div>
      )}

      {activeTab === 'ports' && (
        <div className="min-h-0 flex-1 overflow-hidden">
          <PortsPanel />
        </div>
      )}

      {activeTab === 'deploy' && (
        <div className="workbench-scroll flex-1 space-y-2 overflow-y-auto p-3 text-xs">
          <div className="text-text-muted">可用应用模板（{templates.length}）</div>
          {templates.map((tpl) => (
            <div key={tpl.id} className="space-y-1.5 rounded-lg bg-raised/70 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-text-primary">{tpl.name}</span>
                {tpl.runtime?.accelerator && (
                  <span className="rounded bg-amber-soft px-1.5 py-0.5 font-mono text-[10px] text-amber-accent">
                    {tpl.runtime.accelerator}
                  </span>
                )}
              </div>
              {tpl.description && (
                <p className="text-[11px] leading-relaxed text-text-secondary">{tpl.description}</p>
              )}
              <button
                type="button"
                onClick={() => onOpenNewSession(accountId)}
                className="h-7 w-full rounded-md bg-amber-soft font-medium text-amber-accent hover:bg-amber-accent/25"
              >
                新建会话并部署
              </button>
            </div>
          ))}
        </div>
      )}

      {activeTab === 'history' && (
        <div className="workbench-scroll flex-1 space-y-3 overflow-y-auto p-3 text-xs">
          <div>
            <div className="mb-1.5 font-medium text-text-primary">
              当前会话部署记录 ({sessionDeploys.length})
            </div>
            {sessionDeploys.length === 0 ? (
              <div className="rounded-lg bg-canvas px-3 py-4 text-center text-text-muted">
                暂无部署记录
              </div>
            ) : (
              <div className="space-y-1.5">
                {sessionDeploys.map((dep) => (
                  <button
                    key={dep.deployId}
                    type="button"
                    onClick={() => onOpenDeployLog(dep)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg bg-raised/75 px-2.5 py-2 text-left hover:bg-hover"
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-text-primary">
                        {dep.templateName}
                      </span>
                      <span className="block truncate text-[10.5px] text-text-muted">
                        {dep.phase || dep.status}
                      </span>
                    </span>
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                        dep.status === 'failed'
                          ? 'bg-danger-soft text-danger'
                          : isTerminalDeploymentStatus(dep.status)
                            ? 'bg-canvas text-text-muted'
                            : 'bg-teal-soft text-teal-accent'
                      }`}
                    >
                      {DEPLOY_STATUS_LABELS[dep.status] ?? dep.status}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="border-t border-[#252c38] pt-3">
            <div className="mb-1.5 font-medium text-text-primary">MCP 最近调用</div>
            <div className="rounded-lg bg-canvas p-2.5 font-mono text-[11px] text-text-secondary">
              <div>方法: {telemetry.mcp?.lastMethod ?? '—'}</div>
              <div className="mt-1 text-text-muted">
                累计请求: {telemetry.mcp?.requestCount ?? 0} · 工具: {telemetry.mcp?.toolCount ?? 0}
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'notes' && (
        <div className="flex flex-1 flex-col gap-2 p-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-medium text-text-primary">{sessionName} 备忘笔记</span>
            <span className="text-[10.5px] text-text-muted">本地自动保存</span>
          </div>
          <textarea
            value={notes}
            onChange={(e) => handleNotesChange(e.target.value)}
            placeholder="记录训练参数、路径或常用命令…"
            className="flex-1 resize-none rounded-lg bg-canvas p-2.5 font-mono text-xs leading-5 text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-amber-accent"
          />
        </div>
      )}
    </aside>
  );
}
