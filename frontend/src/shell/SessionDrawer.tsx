import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Clock,
  Columns2,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileText,
  Folder,
  FolderDown,
  FolderPlus,
  Globe,
  Home,
  List,
  ListTree,
  Maximize2,
  RefreshCw,
  Rocket,
  Rows2,
  Search,
  Terminal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { DeploymentInfo, FileEntry } from '../api/types';
import { useDemo } from '../demo/mockStore';
import { PortsPanel } from '../panels/PortsPanel';
import { TelemetryPanel } from '../panels/TelemetryPanel';
import { DEPLOY_STATUS_LABELS, isTerminalDeploymentStatus } from '../panels/DeployLogPanel';
import { NewFolderModal } from '../modals/NewFolderModal';
import { FileTypeBadge, findDirEntries, formatBytes, getFileTypeMeta } from './fileMeta';
import { useT } from '../i18n';

export type DrawerTabId = 'files' | 'ports' | 'deploy' | 'history' | 'monitor' | 'notes';
export type TerminalSplitMode = 'none' | 'horizontal' | 'vertical';

interface SessionDrawerProps {
  accountId: string;
  sessionName: string;
  activeTab: DrawerTabId;
  side: 'left' | 'right';
  width: number;
  splitMode: TerminalSplitMode;
  onWidthChange: (width: number) => void;
  onResizingChange?: (resizing: boolean) => void;
  onTabChange: (tab: DrawerTabId) => void;
  onToggleSide: () => void;
  onSelectSplitMode: (mode: TerminalSplitMode) => void;
  onClose: () => void;
  onExpandSftp: () => void;
  onSyncFromTerminal?: () => void;
  onCdInTerminal?: (path: string) => void;
  externalPath?: { path: string; seq: number } | null;
  onOpenPreview: (entry: FileEntry) => void;
  onOpenDeployLog: (deploy: DeploymentInfo) => void;
  onOpenNewSession: (accountId: string, templateId?: string) => void;
}

export function SessionDrawer({
  accountId,
  sessionName,
  activeTab,
  side,
  width,
  splitMode,
  onWidthChange,
  onResizingChange,
  onTabChange,
  onToggleSide,
  onSelectSplitMode,
  onClose,
  onExpandSftp,
  onSyncFromTerminal,
  onCdInTerminal,
  externalPath,
  onOpenPreview,
  onOpenDeployLog,
  onOpenNewSession,
}: SessionDrawerProps) {
  const {
    isLiveMode,
    apiClient,
    activeAccount,
    activeSession,
    fileTree,
    deployments,
    templates,
    telemetry,
    loadDir,
    uploadFiles,
    deleteFiles,
    mkdir,
    moveFiles,
    refreshFiles,
    pushToast,
  } = useDemo();
  const t = useT();

  const [currentPath, setCurrentPath] = useState('/content');
  const [history, setHistory] = useState<string[]>(['/content']);
  const [histIdx, setHistIdx] = useState(0);
  const histIdxRef = useRef(0);
  histIdxRef.current = histIdx;
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set());
  const selectionAnchorRef = useRef<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    entry: FileEntry;
  } | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);
  const dragPathsRef = useRef<string[]>([]);
  const [viewMode, setViewMode] = useState<'list' | 'tree'>('list');
  const [expandedTreePaths, setExpandedTreePaths] = useState<Set<string>>(() => new Set());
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
    setViewMode('list');
    setExpandedTreePaths(new Set());
    setSelectedPaths(new Set());
    selectionAnchorRef.current = null;
    setContextMenu(null);
    dragPathsRef.current = [];
    setDropTargetPath(null);
  }, [accountId, sessionName]);

  useEffect(() => {
    if (!contextMenu) return;
    const closeOnPointerDown = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest('[data-drawer-context-menu]')) return;
      setContextMenu(null);
    };
    const closeOnKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    document.addEventListener('pointerdown', closeOnPointerDown, true);
    document.addEventListener('keydown', closeOnKeyDown);
    return () => {
      document.removeEventListener('pointerdown', closeOnPointerDown, true);
      document.removeEventListener('keydown', closeOnKeyDown);
    };
  }, [contextMenu]);

  const navigateTo = (nextPath: string) => {
    setCurrentPath(nextPath);
    setSelectedPaths(new Set());
    selectionAnchorRef.current = null;
    setContextMenu(null);
    dragPathsRef.current = [];
    setDropTargetPath(null);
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

  useEffect(() => {
    if (!externalPath?.path) return;
    navigateTo(externalPath.path);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalPath?.seq]);

  const handleResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartRef.current = { x: e.clientX, startWidth: width };
    setIsResizing(true);
    onResizingChange?.(true);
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
    onResizingChange?.(false);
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
    setDropTargetPath(null);
    if (dragPathsRef.current.length > 0) {
      const paths = [...dragPathsRef.current];
      dragPathsRef.current = [];
      void moveFiles(paths, currentPath).then(() => setSelectedPaths(new Set()));
      return;
    }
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
      else if (sortBy === 'type') {
        cmp = getFileTypeMeta(a.name, a.type === 'directory', a.isDriveRoot).label.localeCompare(
          getFileTypeMeta(b.name, b.type === 'directory', b.isDriveRoot).label,
        );
      }
      return sortAsc ? cmp : -cmp;
    });
  }, [rawEntries, showHidden, searchQuery, sortBy, sortAsc]);

  const allVisibleTreeEntries = useMemo(() => {
    const out: FileEntry[] = [];
    const walk = (entries: FileEntry[]) => {
      for (const entry of entries) {
        if (!showHidden && entry.name.startsWith('.')) continue;
        out.push(entry);
        if (
          entry.type === 'directory' &&
          entry.children &&
          (viewMode === 'list' || expandedTreePaths.has(entry.path))
        ) {
          walk(entry.children);
        }
      }
    };
    walk(fileTree);
    return out;
  }, [expandedTreePaths, fileTree, showHidden, viewMode]);

  const selectedEntries = useMemo(
    () => allVisibleTreeEntries.filter((entry) => selectedPaths.has(entry.path)),
    [allVisibleTreeEntries, selectedPaths],
  );

  const toggleSelectPath = (path: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const selectOnlyPath = (path: string) => {
    setSelectedPaths(new Set([path]));
    selectionAnchorRef.current = path;
  };

  const handleEntrySelectionClick = (
    e: React.MouseEvent,
    entry: FileEntry,
    orderedEntries: FileEntry[],
  ) => {
    if (e.shiftKey) {
      const anchor = selectionAnchorRef.current;
      const paths = orderedEntries.map((item) => item.path);
      const anchorIdx = anchor ? paths.indexOf(anchor) : -1;
      const targetIdx = paths.indexOf(entry.path);
      if (anchorIdx >= 0 && targetIdx >= 0) {
        const start = Math.min(anchorIdx, targetIdx);
        const end = Math.max(anchorIdx, targetIdx);
        const range = paths.slice(start, end + 1);
        setSelectedPaths((prev) => (e.metaKey || e.ctrlKey ? new Set([...prev, ...range]) : new Set(range)));
        return;
      }
    }
    if (e.metaKey || e.ctrlKey) {
      toggleSelectPath(entry.path);
      selectionAnchorRef.current = entry.path;
      return;
    }
    selectOnlyPath(entry.path);
  };

  const handleDeletePaths = (paths: string[]) => {
    const eligible = paths.filter((path) => {
      if (path === '/content' || path === '/content/drive') return false;
      const entry = allVisibleTreeEntries.find((item) => item.path === path);
      return !entry?.isDriveRoot;
    });
    setContextMenu(null);
    if (eligible.length === 0) return;
    void deleteFiles(eligible).then(() => {
      setSelectedPaths((prev) => {
        const next = new Set(prev);
        for (const path of eligible) next.delete(path);
        return next;
      });
    });
  };

  const handleDownloadEntry = (entry: FileEntry) => {
    setContextMenu(null);
    if (entry.type !== 'file') {
      pushToast({ title: t('shell.drawer.downloadDirUnsupported'), detail: entry.path, tone: 'warning' });
      return;
    }
    if (isLiveMode && apiClient && activeAccount && activeSession) {
      const url = apiClient.buildDownloadUrl(activeAccount.id, activeSession.name, entry.path);
      void fetch(url)
        .then(async (resp) => {
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const blob = await resp.blob();
          const objUrl = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = objUrl;
          a.download = entry.name;
          a.click();
          URL.revokeObjectURL(objUrl);
          pushToast({ title: t('shell.drawer.downloadStarted', { name: entry.name }), detail: entry.path, tone: 'success' });
        })
        .catch((err) => {
          pushToast({ title: t('shell.drawer.downloadFailed', { name: entry.name }), detail: String(err), tone: 'error' });
        });
      return;
    }
    const content = `Mock download from Colab session ${activeSession?.name ?? 'runtime'}\nPath: ${entry.path}\n`;
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = entry.name;
    a.click();
    URL.revokeObjectURL(url);
    pushToast({ title: t('shell.drawer.downloadStarted', { name: entry.name }), detail: entry.path, tone: 'success' });
  };

  const handleCopyEntryPath = (entry: FileEntry) => {
    void navigator.clipboard?.writeText(entry.path).catch(() => {});
    pushToast({ title: t('shell.drawer.copiedRemotePath'), detail: entry.path, tone: 'info' });
    setContextMenu(null);
  };

  const openContextMenu = (entry: FileEntry, clientX: number, clientY: number) => {
    if (!selectedPaths.has(entry.path)) selectOnlyPath(entry.path);
    setContextMenu({ x: clientX, y: clientY, entry });
  };

  const startDraggingEntry = (e: React.DragEvent, entry: FileEntry) => {
    if (entry.isDriveRoot || entry.path === '/content' || entry.path === '/content/drive') {
      e.preventDefault();
      return;
    }
    const entries = selectedPaths.has(entry.path) && selectedEntries.length > 0 ? selectedEntries : [entry];
    const paths = entries
      .filter((item) => !item.isDriveRoot && item.path !== '/content' && item.path !== '/content/drive')
      .map((item) => item.path);
    dragPathsRef.current = paths;
    e.dataTransfer.effectAllowed = 'move';
    try {
      e.dataTransfer.setData('application/x-colab-gui-paths', JSON.stringify(paths));
      e.dataTransfer.setData('text/plain', paths.join('\n'));
    } catch {
      // Ignore restricted dataTransfer writes
    }
  };

  const canDropOnDirectory = (paths: string[], targetDir: string) =>
    paths.some((path) => {
      if (path === targetDir) return false;
      const parent = path.slice(0, path.lastIndexOf('/')) || '/content';
      if (parent === targetDir) return false;
      const source = allVisibleTreeEntries.find((item) => item.path === path);
      if (source?.type === 'directory' && targetDir.startsWith(path + '/')) return false;
      return true;
    });

  const handleDirectoryDragOver = (e: React.DragEvent, entry: FileEntry) => {
    if (entry.type !== 'directory') return;
    const paths = dragPathsRef.current;
    if (paths.length === 0) {
      try {
        const raw = e.dataTransfer.getData('application/x-colab-gui-paths');
        if (raw) paths.push(...(JSON.parse(raw) as string[]));
      } catch {
        // Ignore malformed drag payloads
      }
    }
    e.preventDefault();
    e.stopPropagation();
    if (!canDropOnDirectory(paths, entry.path)) {
      setDropTargetPath(null);
      return;
    }
    e.dataTransfer.dropEffect = 'move';
    setIsDragOver(false);
    setDropTargetPath(entry.path);
  };

  const handleDirectoryDrop = (e: React.DragEvent, entry: FileEntry) => {
    if (entry.type !== 'directory') return;
    let paths = dragPathsRef.current;
    if (paths.length === 0) {
      try {
        const raw = e.dataTransfer.getData('application/x-colab-gui-paths');
        if (raw) paths = JSON.parse(raw) as string[];
      } catch {
        paths = [];
      }
    }
    if (!canDropOnDirectory(paths, entry.path)) return;
    e.preventDefault();
    e.stopPropagation();
    dragPathsRef.current = [];
    setDropTargetPath(null);
    if (paths.length === 0) return;
    void moveFiles(paths, entry.path).then(() => setSelectedPaths(new Set()));
  };

  const contextTargets =
    contextMenu && selectedPaths.has(contextMenu.entry.path)
      ? selectedEntries
      : contextMenu
        ? [contextMenu.entry]
        : [];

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
    pushToast({ title: t('shell.drawer.copiedRemotePath'), detail: currentPath, tone: 'info' });
  };

  const drawerTabs: Array<{ id: DrawerTabId; icon: React.ReactNode; label: string }> = [
    { id: 'files', icon: <Folder className="h-3.5 w-3.5" />, label: t('shell.common.sftpFiles') },
    { id: 'ports', icon: <Globe className="h-3.5 w-3.5" />, label: t('shell.common.portsForwarding') },
    { id: 'deploy', icon: <Rocket className="h-3.5 w-3.5" />, label: t('shell.common.templates') },
    { id: 'history', icon: <Clock className="h-3.5 w-3.5" />, label: t('shell.drawer.historyTab') },
    { id: 'monitor', icon: <Activity className="h-3.5 w-3.5" />, label: t('shell.drawer.monitorTab') },
    { id: 'notes', icon: <FileText className="h-3.5 w-3.5" />, label: t('shell.drawer.notesTab') },
  ];

  const toggleTreeDirectory = (entry: FileEntry) => {
    if (entry.type !== 'directory') return;
    const willExpand = !expandedTreePaths.has(entry.path);
    setExpandedTreePaths((prev) => {
      const next = new Set(prev);
      if (next.has(entry.path)) next.delete(entry.path);
      else next.add(entry.path);
      return next;
    });
    if (willExpand && isLiveMode && entry.children === undefined) {
      void loadDir(entry.path);
    }
  };

  const renderTree = (entries: FileEntry[], depth: number) =>
    entries
      .filter((e) => showHidden || !e.name.startsWith('.'))
      .map((entry) => {
        const isDir = entry.type === 'directory';
        const isSelected = selectedPaths.has(entry.path);
        const isExpanded = isDir && expandedTreePaths.has(entry.path);
        return (
          <div key={entry.path}>
            <div
              draggable={!entry.isDriveRoot}
              onDragStart={(e) => startDraggingEntry(e, entry)}
              onDragEnd={() => {
                dragPathsRef.current = [];
                setDropTargetPath(null);
              }}
              onDragOver={(e) => handleDirectoryDragOver(e, entry)}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  setDropTargetPath((prev) => (prev === entry.path ? null : prev));
                }
              }}
              onDrop={(e) => handleDirectoryDrop(e, entry)}
              onClick={(e) => {
                handleEntrySelectionClick(e, entry, allVisibleTreeEntries);
                if (isDir && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
                  toggleTreeDirectory(entry);
                }
              }}
              onDoubleClick={() => {
                if (isDir) navigateTo(entry.path);
                else onOpenPreview(entry);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                openContextMenu(entry, e.clientX, e.clientY);
              }}
              style={{ paddingLeft: `${depth * 14 + 8}px` }}
              className={`flex cursor-pointer items-center justify-between gap-2 rounded-md py-1.5 pr-2 text-xs transition-colors ${
                dropTargetPath === entry.path
                  ? 'bg-amber-soft ring-1 ring-amber-accent/70 text-text-primary'
                  : isSelected
                    ? 'bg-amber-soft text-text-primary'
                    : 'text-text-primary hover:bg-hover/70'
              }`}
            >
              <span className="flex min-w-0 items-center gap-2">
                {isDir ? (
                  <ChevronRight
                    className={`h-3 w-3 shrink-0 text-text-muted transition-transform ${
                      isExpanded ? 'rotate-90' : ''
                    }`}
                  />
                ) : (
                  <span className="h-3 w-3 shrink-0" />
                )}
                <FileTypeBadge name={entry.name} isDir={isDir} isDriveRoot={entry.isDriveRoot} />
                <span className="truncate font-medium">{entry.name}</span>
              </span>
              <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-text-muted">
                {isDir ? '' : formatBytes(entry.size)}
              </span>
            </div>
            {isDir && isExpanded && entry.children && renderTree(entry.children, depth + 1)}
          </div>
        );
      });

  return (
    <aside
      style={{ width }}
      className={`relative flex h-full max-w-[55vw] shrink-0 flex-col overflow-hidden bg-panel ${
        side === 'left' ? 'border-r border-[#252c38]' : 'border-l border-[#252c38]'
      }`}
    >
      {/* Draggable resize handle */}
      <div
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label={t('shell.drawer.resizeLabel')}
        aria-valuemin={280}
        aria-valuemax={620}
        aria-valuenow={width}
        title={t('shell.drawer.resizeTitle')}
        onPointerDown={handleResizePointerDown}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerUp}
        onPointerCancel={handleResizePointerUp}
        onDoubleClick={() => onWidthChange(392)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          const step = e.shiftKey ? 32 : 16;
          const delta = e.key === 'ArrowRight' ? step : -step;
          const signed = side === 'left' ? delta : -delta;
          onWidthChange(Math.min(620, Math.max(280, width + signed)));
        }}
        className={`absolute inset-y-0 z-30 w-1.5 cursor-col-resize transition-colors focus-visible:bg-amber-accent/60 focus-visible:outline-none ${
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
            title={t('shell.drawer.expandFullSftp')}
            aria-label={t('shell.drawer.expandFullSftp')}
            className="flex h-7 w-7 items-center justify-center rounded hover:bg-hover hover:text-text-primary"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onSelectSplitMode(splitMode === 'horizontal' ? 'none' : 'horizontal')}
            title={t('shell.drawer.splitHorizontal')}
            aria-label={t('shell.drawer.splitHorizontal')}
            className={`flex h-7 w-7 items-center justify-center rounded transition-colors ${
              splitMode === 'horizontal'
                ? 'bg-amber-soft text-amber-accent'
                : 'hover:bg-hover hover:text-text-primary'
            }`}
          >
            <Columns2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onSelectSplitMode(splitMode === 'vertical' ? 'none' : 'vertical')}
            title={t('shell.drawer.splitVertical')}
            aria-label={t('shell.drawer.splitVertical')}
            className={`flex h-7 w-7 items-center justify-center rounded transition-colors ${
              splitMode === 'vertical'
                ? 'bg-amber-soft text-amber-accent'
                : 'hover:bg-hover hover:text-text-primary'
            }`}
          >
            <Rows2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onToggleSide}
            title={t('shell.drawer.toggleDockTo', { side: side === 'left' ? t('shell.drawer.right') : t('shell.drawer.left') })}
            aria-label={t('shell.drawer.toggleSideAria')}
            className="flex h-7 w-7 items-center justify-center rounded hover:bg-hover hover:text-text-primary"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            title={t('shell.drawer.collapseSidebar')}
            aria-label={t('shell.drawer.collapseSidebar')}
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
              title={t('shell.drawer.back')}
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
              title={t('shell.drawer.forward')}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-secondary hover:bg-hover disabled:opacity-35"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => navigateTo('/content')}
              title={t('shell.drawer.homeContent')}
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
          <div className="flex h-9 shrink-0 items-center justify-between gap-1 overflow-hidden border-b border-[#252c38] bg-[#151920] px-2 text-text-secondary">
            <div className="workbench-scroll flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
              {onSyncFromTerminal && (
                <button
                  type="button"
                  onClick={onSyncFromTerminal}
                  title={t('shell.drawer.syncTerminalTitle')}
                  aria-label={t('shell.drawer.syncTerminalAria')}
                  className="flex h-7 w-7 items-center justify-center rounded hover:bg-hover hover:text-text-primary"
                >
                  <FolderDown className="h-3.5 w-3.5" />
                </button>
              )}
              {onCdInTerminal && (
                <button
                  type="button"
                  onClick={() => onCdInTerminal(currentPath)}
                  title={t('shell.drawer.cdTerminalTitle')}
                  aria-label={t('shell.drawer.cdTerminalAria')}
                  className="flex h-7 w-7 items-center justify-center rounded hover:bg-hover hover:text-text-primary"
                >
                  <Terminal className="h-3.5 w-3.5" />
                </button>
              )}
              {(onSyncFromTerminal || onCdInTerminal) && (
                <span className="mx-0.5 h-3.5 w-px bg-[#2e3746]" />
              )}
              <button
                type="button"
                onClick={handleCopyPath}
                title={t('shell.drawer.copyPath')}
                aria-label={t('shell.drawer.copyPath')}
                className="flex h-7 w-7 items-center justify-center rounded hover:bg-hover hover:text-text-primary"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
              <span className="mx-0.5 h-3.5 w-px bg-[#2e3746]" />
              <button
                type="button"
                onClick={() => setViewMode('list')}
                title={t('shell.drawer.listView')}
                aria-label={t('shell.drawer.listView')}
                className={`flex h-7 w-7 items-center justify-center rounded ${
                  viewMode === 'list' ? 'bg-amber-soft text-amber-accent' : 'hover:bg-hover hover:text-text-primary'
                }`}
              >
                <List className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('tree')}
                title={t('shell.drawer.treeView')}
                aria-label={t('shell.drawer.treeView')}
                className={`flex h-7 w-7 items-center justify-center rounded ${
                  viewMode === 'tree' ? 'bg-amber-soft text-amber-accent' : 'hover:bg-hover hover:text-text-primary'
                }`}
              >
                <ListTree className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setSearchOpen((v) => !v)}
                title={t('shell.drawer.filterDir')}
                aria-label={t('shell.drawer.filterDir')}
                className={`flex h-7 w-7 items-center justify-center rounded ${
                  searchOpen ? 'bg-amber-soft text-amber-accent' : 'hover:bg-hover hover:text-text-primary'
                }`}
              >
                <Search className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setCreatingFolder(true)}
                title={t('shell.drawer.newFolder')}
                aria-label={t('shell.drawer.newFolder')}
                className="flex h-7 w-7 items-center justify-center rounded hover:bg-hover hover:text-text-primary"
              >
                <FolderPlus className="h-3.5 w-3.5" />
              </button>
              {selectedEntries.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleDeletePaths(selectedEntries.map((entry) => entry.path))}
                  title={t('shell.drawer.deleteSelected', { count: selectedEntries.length })}
                  aria-label={t('shell.drawer.deleteSelected', { count: selectedEntries.length })}
                  className="flex h-7 w-7 items-center justify-center rounded text-danger hover:bg-danger-soft"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title={t('shell.drawer.uploadToDir')}
                aria-label={t('shell.drawer.uploadToDir')}
                className="flex h-7 w-7 items-center justify-center rounded hover:bg-hover hover:text-text-primary"
              >
                <Upload className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setShowHidden((v) => !v)}
                title={showHidden ? t('shell.drawer.hideDotfiles') : t('shell.drawer.showHidden')}
                aria-label={showHidden ? t('shell.drawer.hideDotfiles') : t('shell.drawer.showHidden')}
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
                title={t('shell.drawer.refreshDir')}
                aria-label={t('shell.drawer.refreshDir')}
                className="flex h-7 w-7 items-center justify-center rounded hover:bg-hover hover:text-text-primary"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            </div>
            <button
              type="button"
              onClick={onExpandSftp}
              className="shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-medium text-amber-accent hover:bg-amber-soft"
            >
              {t('shell.drawer.dualPane')}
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
                placeholder={t('shell.drawer.filterFilesPlaceholder')}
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
              if (dragPathsRef.current.length > 0) {
                e.dataTransfer.dropEffect = 'move';
                setDropTargetPath(currentPath);
                if (!isDragOver) setIsDragOver(true);
              } else if (Array.from(e.dataTransfer.types).includes('Files')) {
                if (!isDragOver) setIsDragOver(true);
              }
            }}
            onDragLeave={(e) => {
              if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
              setIsDragOver(false);
              setDropTargetPath(null);
            }}
            onDrop={handleFileDrop}
          >
            {isDragOver && (
              <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-canvas/75 text-xs font-medium text-amber-accent">
                {dragPathsRef.current.length > 0 ? t('shell.drawer.dropToMove') : t('shell.drawer.dropToUpload')}
                {currentPath}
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
                      {t('shell.drawer.colName')}{sortArrow('name')}
                    </th>
                    <th
                      onClick={() => toggleSort('mtime')}
                      className="df-mtime cursor-pointer whitespace-nowrap px-1.5 py-2 font-medium hover:text-text-primary"
                    >
                      {t('shell.drawer.colMtime')}{sortArrow('mtime')}
                    </th>
                    <th
                      onClick={() => toggleSort('size')}
                      className="df-size cursor-pointer whitespace-nowrap px-1.5 py-2 text-right font-medium hover:text-text-primary"
                    >
                      {t('shell.drawer.colSize')}{sortArrow('size')}
                    </th>
                    <th
                      onClick={() => toggleSort('type')}
                      className="df-type cursor-pointer whitespace-nowrap px-1.5 py-2 font-medium hover:text-text-primary"
                    >
                      {t('shell.drawer.colType')}{sortArrow('type')}
                    </th>
                    <th className="df-owner whitespace-nowrap px-2 py-2 font-medium">
                      {t('shell.drawer.colOwner')}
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
                    const meta = getFileTypeMeta(entry.name, isDir, entry.isDriveRoot);
                    const isSelected = selectedPaths.has(entry.path);
                    return (
                      <tr
                        key={entry.path}
                        draggable={!entry.isDriveRoot}
                        onDragStart={(e) => startDraggingEntry(e, entry)}
                        onDragEnd={() => {
                          dragPathsRef.current = [];
                          setDropTargetPath(null);
                        }}
                        onDragOver={(e) => handleDirectoryDragOver(e, entry)}
                        onDragLeave={(e) => {
                          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                            setDropTargetPath((prev) => (prev === entry.path ? null : prev));
                          }
                        }}
                        onDrop={(e) => handleDirectoryDrop(e, entry)}
                        onClick={(e) => handleEntrySelectionClick(e, entry, sortedEntries)}
                        onDoubleClick={() => {
                          if (isDir) navigateTo(entry.path);
                          else onOpenPreview(entry);
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          openContextMenu(entry, e.clientX, e.clientY);
                        }}
                        className={`h-9 cursor-pointer transition-colors ${
                          dropTargetPath === entry.path
                            ? 'bg-amber-soft ring-1 ring-inset ring-amber-accent/70'
                            : isSelected
                              ? 'bg-amber-soft/80'
                              : 'hover:bg-hover/65'
                        } ${entry.name.startsWith('.') ? 'opacity-75' : ''}`}
                      >
                        <td className="overflow-hidden px-2.5 py-1">
                          <span className="flex min-w-0 items-center gap-2">
                            <FileTypeBadge name={entry.name} isDir={isDir} isDriveRoot={entry.isDriveRoot} />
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
                        {t('shell.drawer.emptyDir')}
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
            <span>
              {t('shell.drawer.itemsCount', { count: sortedEntries.length })}
              {selectedEntries.length > 0 ? t('shell.drawer.selectedCount', { count: selectedEntries.length }) : ''}
            </span>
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
          <div className="text-text-muted">{t('shell.drawer.availableTemplates', { count: templates.length })}</div>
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
                onClick={() => onOpenNewSession(accountId, tpl.id)}
                className="h-7 w-full rounded-md bg-amber-soft font-medium text-amber-accent hover:bg-amber-accent/25"
              >
                {t('shell.vaults.newSessionAndDeploy')}
              </button>
            </div>
          ))}
        </div>
      )}

      {activeTab === 'history' && (
        <div className="workbench-scroll flex-1 space-y-3 overflow-y-auto p-3 text-xs">
          <div>
            <div className="mb-1.5 font-medium text-text-primary">
              {t('shell.drawer.sessionDeploymentsTitle', { count: sessionDeploys.length })}
            </div>
            {sessionDeploys.length === 0 ? (
              <div className="rounded-lg bg-canvas px-3 py-4 text-center text-text-muted">
                {t('shell.drawer.noDeployments')}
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
            <div className="mb-1.5 font-medium text-text-primary">{t('shell.drawer.mcpRecentCalls')}</div>
            <div className="rounded-lg bg-canvas p-2.5 font-mono text-[11px] text-text-secondary">
              <div>{t('shell.drawer.lastMethod', { method: telemetry.mcp?.lastMethod ?? '—' })}</div>
              <div className="mt-1 text-text-muted">
                {t('shell.drawer.mcpCounts', {
                  requests: telemetry.mcp?.requestCount ?? 0,
                  tools: telemetry.mcp?.toolCount ?? 0,
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'notes' && (
        <div className="flex flex-1 flex-col gap-2 p-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-medium text-text-primary">{t('shell.drawer.notesTitle', { name: sessionName })}</span>
            <span className="text-[10.5px] text-text-muted">{t('shell.drawer.notesAutosave')}</span>
          </div>
          <textarea
            value={notes}
            onChange={(e) => handleNotesChange(e.target.value)}
            placeholder={t('shell.drawer.notesPlaceholder')}
            className="flex-1 resize-none rounded-lg bg-canvas p-2.5 font-mono text-xs leading-5 text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-amber-accent"
          />
        </div>
      )}

      <NewFolderModal
        open={creatingFolder}
        parentPath={currentPath}
        onClose={() => setCreatingFolder(false)}
        onCreate={(dirName) => mkdir(currentPath, dirName)}
      />

      {contextMenu && (
        <div
          data-drawer-context-menu
          role="menu"
          style={{
            left: Math.min(window.innerWidth - 192, Math.max(8, contextMenu.x)),
            top: Math.min(window.innerHeight - 210, Math.max(8, contextMenu.y)),
          }}
          className="colab-popover fixed z-50 w-44 rounded-lg border border-[#2e3746] bg-[#1b2029] p-1 shadow-2xl"
        >
          {contextTargets.length === 1 && contextTargets[0].type === 'file' && (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const entry = contextTargets[0];
                  setContextMenu(null);
                  onOpenPreview(entry);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-text-primary transition-colors hover:bg-hover"
              >
                <Eye className="h-3.5 w-3.5 text-amber-accent" />
                {t('shell.drawer.openFile')}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => handleDownloadEntry(contextTargets[0])}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-text-primary transition-colors hover:bg-hover"
              >
                <Download className="h-3.5 w-3.5 text-teal-accent" />
                {t('shell.drawer.downloadFile')}
              </button>
            </>
          )}
          {contextTargets.length === 1 && contextTargets[0].type === 'directory' && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const entry = contextTargets[0];
                setContextMenu(null);
                navigateTo(entry.path);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-text-primary transition-colors hover:bg-hover"
            >
              <Folder className="h-3.5 w-3.5 text-amber-accent" />
              {t('shell.drawer.openFolder')}
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => handleCopyEntryPath(contextMenu.entry)}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-text-primary transition-colors hover:bg-hover"
          >
            <Copy className="h-3.5 w-3.5 text-text-secondary" />
            {t('shell.drawer.copyEntryPath')}
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={
              contextTargets.length === 0 ||
              contextTargets.every((entry) => entry.isDriveRoot)
            }
            onClick={() => handleDeletePaths(contextTargets.map((entry) => entry.path))}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-danger transition-colors hover:bg-danger-soft disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {contextTargets.length > 1 ? t('shell.drawer.deleteSelected', { count: contextTargets.length }) : t('shell.drawer.delete')}
          </button>
        </div>
      )}
    </aside>
  );
}
