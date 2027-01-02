import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  EyeOff,
  Folder,
  FolderPlus,
  Home,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import type { FileEntry } from '../api/types';
import { useDemo } from '../demo/mockStore';
import { getPlatformBridge, type LocalFsEntry } from '../platform/bridge';
import { NewFolderModal } from '../modals/NewFolderModal';
import { FileTypeBadge as TypeBadge, findDirEntries, formatBytes, getFileTypeMeta } from './fileMeta';

type SortCol = 'name' | 'mtime' | 'size' | 'type';

interface SftpWorkspaceProps {
  onOpenPreview: (entry: FileEntry) => void;
}

export function SftpWorkspace({ onOpenPreview }: SftpWorkspaceProps) {
  const bridge = getPlatformBridge();
  const isDesktop = bridge.isDesktop;
  const {
    isLiveMode,
    apiClient,
    accounts,
    activeAccount,
    activeSession,
    fileTree,
    selectSession,
    loadDir,
    uploadFiles,
    deleteFiles,
    mkdir,
    moveFiles,
    refreshFiles,
    pushToast,
  } = useDemo();

  // Local pane state (Electron desktop)
  const [localHome, setLocalHome] = useState('');
  const [localPath, setLocalPath] = useState('');
  const [localParent, setLocalParent] = useState<string | null>(null);
  const [localEntries, setLocalEntries] = useState<LocalFsEntry[]>([]);
  const [localHistory, setLocalHistory] = useState<string[]>([]);
  const [localHistIdx, setLocalHistIdx] = useState(-1);
  const localHistIdxRef = useRef(-1);
  localHistIdxRef.current = localHistIdx;
  const [localSelected, setLocalSelected] = useState<LocalFsEntry | null>(null);
  const [localShowHidden, setLocalShowHidden] = useState(false);
  const [localSearch, setLocalSearch] = useState('');
  const [localSort, setLocalSort] = useState<{ col: SortCol; asc: boolean }>({ col: 'name', asc: true });
  const [localError, setLocalError] = useState<string | null>(null);
  const [localLoading, setLocalLoading] = useState(false);

  // Remote pane state
  const [remotePath, setRemotePath] = useState('/content');
  const [remoteHistory, setRemoteHistory] = useState<string[]>(['/content']);
  const [remoteHistIdx, setRemoteHistIdx] = useState(0);
  const remoteHistIdxRef = useRef(0);
  remoteHistIdxRef.current = remoteHistIdx;
  const [remoteSelected, setRemoteSelected] = useState<FileEntry | null>(null);
  const [remoteSelectedPaths, setRemoteSelectedPaths] = useState<Set<string>>(() => new Set());
  const remoteAnchorRef = useRef<string | null>(null);
  const [remoteMenu, setRemoteMenu] = useState<{
    x: number;
    y: number;
    entry: FileEntry;
  } | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [remoteDropTarget, setRemoteDropTarget] = useState<string | null>(null);
  const dragPathsRef = useRef<string[]>([]);
  const [remoteShowHidden, setRemoteShowHidden] = useState(false);
  const [remoteSearch, setRemoteSearch] = useState('');
  const [remoteSort, setRemoteSort] = useState<{ col: SortCol; asc: boolean }>({ col: 'name', asc: true });
  const [remoteDragOver, setRemoteDragOver] = useState(false);
  const draggedLocalRef = useRef<LocalFsEntry | null>(null);

  const [transferring, setTransferring] = useState(false);

  const webFileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!remoteMenu) return;
    const closeOnPointerDown = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest('[data-sftp-context-menu]')) return;
      setRemoteMenu(null);
    };
    const closeOnKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRemoteMenu(null);
    };
    document.addEventListener('pointerdown', closeOnPointerDown, true);
    document.addEventListener('keydown', closeOnKeyDown);
    return () => {
      document.removeEventListener('pointerdown', closeOnPointerDown, true);
      document.removeEventListener('keydown', closeOnKeyDown);
    };
  }, [remoteMenu]);

  const loadLocal = useCallback(
    async (dirPath: string, pushHistory = true) => {
      if (!isDesktop) return;
      setLocalLoading(true);
      setLocalError(null);
      try {
        const listing = await bridge.listLocalDir(dirPath);
        setLocalPath(listing.path);
        setLocalParent(listing.parent);
        setLocalEntries(listing.entries);
        setLocalSelected(null);
        if (pushHistory) {
          const idx = localHistIdxRef.current;
          setLocalHistory((prev) => {
            const next = [...prev.slice(0, idx + 1), listing.path];
            const nextIdx = next.length - 1;
            localHistIdxRef.current = nextIdx;
            setLocalHistIdx(nextIdx);
            return next;
          });
        }
      } catch (err) {
        setLocalError(err instanceof Error ? err.message : '无法读取本地目录');
      } finally {
        setLocalLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isDesktop],
  );

  useEffect(() => {
    if (!isDesktop) return;
    void bridge
      .getHomeDir()
      .then((home) => {
        if (!home) return;
        setLocalHome(home);
        void loadLocal(home, true);
      })
      .catch(() => {});
    // Run once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDesktop]);

  const clearRemoteSelection = () => {
    setRemoteSelected(null);
    setRemoteSelectedPaths(new Set());
    remoteAnchorRef.current = null;
    setRemoteMenu(null);
    dragPathsRef.current = [];
    setRemoteDropTarget(null);
  };

  const selectRemoteOnly = (entry: FileEntry) => {
    setRemoteSelected(entry);
    setRemoteSelectedPaths(new Set([entry.path]));
    remoteAnchorRef.current = entry.path;
  };

  const toggleRemoteSelection = (entry: FileEntry) => {
    setRemoteSelected(entry);
    setRemoteSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(entry.path)) next.delete(entry.path);
      else next.add(entry.path);
      return next;
    });
    remoteAnchorRef.current = entry.path;
  };

  const handleRemoteEntryClick = (
    e: React.MouseEvent,
    entry: FileEntry,
    orderedEntries: FileEntry[],
  ) => {
    if (e.shiftKey) {
      const anchor = remoteAnchorRef.current;
      const paths = orderedEntries.map((item) => item.path);
      const anchorIdx = anchor ? paths.indexOf(anchor) : -1;
      const targetIdx = paths.indexOf(entry.path);
      if (anchorIdx >= 0 && targetIdx >= 0) {
        const start = Math.min(anchorIdx, targetIdx);
        const end = Math.max(anchorIdx, targetIdx);
        const range = paths.slice(start, end + 1);
        setRemoteSelected(entry);
        setRemoteSelectedPaths((prev) =>
          e.metaKey || e.ctrlKey ? new Set([...prev, ...range]) : new Set(range),
        );
        return;
      }
    }
    if (e.metaKey || e.ctrlKey) {
      toggleRemoteSelection(entry);
      return;
    }
    selectRemoteOnly(entry);
  };

  const navigateRemote = (nextPath: string) => {
    setRemotePath(nextPath);
    clearRemoteSelection();
    const idx = remoteHistIdxRef.current;
    setRemoteHistory((prev) => {
      const sliced = prev.slice(0, idx + 1);
      if (sliced[sliced.length - 1] === nextPath) return sliced;
      const next = [...sliced, nextPath];
      const nextIdx = next.length - 1;
      remoteHistIdxRef.current = nextIdx;
      setRemoteHistIdx(nextIdx);
      return next;
    });
    if (isLiveMode) void loadDir(nextPath);
  };

  const sessionOptions = useMemo(
    () =>
      accounts.flatMap((acct) =>
        acct.sessions
          .filter((s) => !s.remoteOnly)
          .map((session) => ({ acct, session })),
      ),
    [accounts],
  );

  const rawRemoteEntries = useMemo(
    () => findDirEntries(fileTree, remotePath),
    [fileTree, remotePath],
  );

  const filteredLocal = useMemo(() => {
    const q = localSearch.trim().toLowerCase();
    const list = localEntries.filter((e) => {
      if (!localShowHidden && e.name.startsWith('.')) return false;
      if (q && !e.name.toLowerCase().includes(q)) return false;
      return true;
    });
    return [...list].sort((a, b) => {
      const ad = a.type === 'directory' ? 0 : 1;
      const bd = b.type === 'directory' ? 0 : 1;
      if (ad !== bd) return ad - bd;
      let cmp = 0;
      if (localSort.col === 'name') cmp = a.name.localeCompare(b.name);
      else if (localSort.col === 'mtime') cmp = a.modifiedAt.localeCompare(b.modifiedAt);
      else if (localSort.col === 'size') cmp = a.size - b.size;
      else cmp = getFileTypeMeta(a.name, a.type === 'directory').label.localeCompare(
        getFileTypeMeta(b.name, b.type === 'directory').label,
      );
      return localSort.asc ? cmp : -cmp;
    });
  }, [localEntries, localSearch, localShowHidden, localSort]);

  const filteredRemote = useMemo(() => {
    const q = remoteSearch.trim().toLowerCase();
    const list = rawRemoteEntries.filter((e) => {
      if (!remoteShowHidden && e.name.startsWith('.')) return false;
      if (q && !e.name.toLowerCase().includes(q)) return false;
      return true;
    });
    return [...list].sort((a, b) => {
      const ad = a.type === 'directory' ? 0 : 1;
      const bd = b.type === 'directory' ? 0 : 1;
      if (ad !== bd) return ad - bd;
      let cmp = 0;
      if (remoteSort.col === 'name') cmp = a.name.localeCompare(b.name);
      else if (remoteSort.col === 'mtime') cmp = (a.modifiedAt ?? '').localeCompare(b.modifiedAt ?? '');
      else if (remoteSort.col === 'size') cmp = (a.size ?? 0) - (b.size ?? 0);
      else cmp = getFileTypeMeta(a.name, a.type === 'directory', a.isDriveRoot).label.localeCompare(
        getFileTypeMeta(b.name, b.type === 'directory', b.isDriveRoot).label,
      );
      return remoteSort.asc ? cmp : -cmp;
    });
  }, [rawRemoteEntries, remoteSearch, remoteShowHidden, remoteSort]);

  const selectedRemoteEntries = useMemo(
    () => rawRemoteEntries.filter((entry) => remoteSelectedPaths.has(entry.path)),
    [rawRemoteEntries, remoteSelectedPaths],
  );
  const remoteMenuTargets =
    remoteMenu && remoteSelectedPaths.has(remoteMenu.entry.path)
      ? selectedRemoteEntries
      : remoteMenu
        ? [remoteMenu.entry]
        : [];

  const handleDeleteRemotePaths = async (paths: string[]) => {
    const eligible = paths.filter((path) => {
      if (path === '/content' || path === '/content/drive') return false;
      const entry = rawRemoteEntries.find((item) => item.path === path);
      return !entry?.isDriveRoot;
    });
    setRemoteMenu(null);
    if (eligible.length === 0) return;
    await deleteFiles(eligible);
    setRemoteSelectedPaths(new Set());
    setRemoteSelected(null);
  };

  const handleCopyRemotePath = (entry: FileEntry) => {
    void navigator.clipboard?.writeText(entry.path).catch(() => {});
    pushToast({ title: '已复制远端路径', detail: entry.path, tone: 'info' });
    setRemoteMenu(null);
  };

  const startDraggingRemoteEntry = (e: React.DragEvent, entry: FileEntry) => {
    if (entry.isDriveRoot || entry.path === '/content' || entry.path === '/content/drive') {
      e.preventDefault();
      return;
    }
    const entries =
      remoteSelectedPaths.has(entry.path) && selectedRemoteEntries.length > 0
        ? selectedRemoteEntries
        : [entry];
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

  const canDropRemoteOnDirectory = (paths: string[], targetDir: string) =>
    paths.some((path) => {
      if (path === targetDir) return false;
      const parent = path.slice(0, path.lastIndexOf('/')) || '/content';
      if (parent === targetDir) return false;
      const source = rawRemoteEntries.find((item) => item.path === path);
      if (source?.type === 'directory' && targetDir.startsWith(path + '/')) return false;
      return true;
    });

  const handleRemoteDirDragOver = (e: React.DragEvent, entry: FileEntry) => {
    if (entry.type !== 'directory' || !canDropRemoteOnDirectory(dragPathsRef.current, entry.path)) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    setRemoteDropTarget(entry.path);
  };

  const handleRemoteDirDrop = (e: React.DragEvent, entry: FileEntry) => {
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
    if (!canDropRemoteOnDirectory(paths, entry.path)) return;
    e.preventDefault();
    e.stopPropagation();
    dragPathsRef.current = [];
    setRemoteDropTarget(null);
    if (paths.length === 0) return;
    void moveFiles(paths, entry.path).then(() => {
      setRemoteSelectedPaths(new Set());
      setRemoteSelected(null);
    });
  };

  const uploadLocalEntry = async (entry: LocalFsEntry) => {
    if (entry.type !== 'file') {
      pushToast({ title: '暂仅支持上传单个文件', tone: 'warning' });
      return;
    }
    if (!activeAccount || !activeSession) {
      pushToast({ title: '请先在右侧选择一个活动会话', tone: 'warning' });
      return;
    }
    setTransferring(true);
    try {
      const res = await bridge.readLocalFile(entry.path);
      const copy = new Uint8Array(res.bytes.byteLength);
      copy.set(res.bytes);
      const file = new File([copy.buffer], res.name);
      uploadFiles(remotePath, [{ name: res.name, size: res.size }], [file]);
      pushToast({ title: `已加入上传队列：${res.name}`, detail: remotePath, tone: 'info' });
    } catch (err) {
      pushToast({
        title: `上传失败：${entry.name}`,
        detail: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    } finally {
      setTransferring(false);
    }
  };

  const handleUploadSelected = async () => {
    if (!localSelected || localSelected.type !== 'file') {
      pushToast({ title: '请先在左侧选择一个本地文件', tone: 'warning' });
      return;
    }
    await uploadLocalEntry(localSelected);
  };

  const handleRemoteDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setRemoteDragOver(false);
    const localDragged = draggedLocalRef.current;
    draggedLocalRef.current = null;
    if (localDragged) {
      void uploadLocalEntry(localDragged);
      return;
    }
    if (dragPathsRef.current.length > 0) {
      const paths = [...dragPathsRef.current];
      dragPathsRef.current = [];
      setRemoteDropTarget(null);
      void moveFiles(paths, remotePath).then(() => {
        setRemoteSelectedPaths(new Set());
        setRemoteSelected(null);
      });
      return;
    }
    const raw = Array.from(e.dataTransfer.files);
    if (raw.length === 0) return;
    uploadFiles(
      remotePath,
      raw.map((f) => ({ name: f.name, size: f.size })),
      raw,
    );
  };

  const downloadRemoteEntry = async (entry: FileEntry) => {
    if (entry.type !== 'file') return;
    setRemoteMenu(null);
    setTransferring(true);
    try {
      let bytes: Uint8Array;
      if (isLiveMode && apiClient && activeAccount && activeSession) {
        const url = apiClient.buildDownloadUrl(activeAccount.id, activeSession.name, entry.path);
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        bytes = new Uint8Array(await resp.arrayBuffer());
      } else {
        bytes = new TextEncoder().encode(
          `Demo download from ${activeSession?.name ?? 'runtime'}\nPath: ${entry.path}\n`,
        );
      }

      if (isDesktop && localPath) {
        const saved = await bridge.saveLocalFile({
          targetDir: localPath,
          fileName: entry.name,
          bytes,
        });
        pushToast({ title: `已下载到本地`, detail: saved.path, tone: 'success' });
        void loadLocal(localPath, false);
      } else {
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const url = URL.createObjectURL(new Blob([copy.buffer]));
        const a = document.createElement('a');
        a.href = url;
        a.download = entry.name;
        a.click();
        URL.revokeObjectURL(url);
        pushToast({ title: `已开始浏览器下载：${entry.name}`, tone: 'success' });
      }
    } catch (err) {
      pushToast({
        title: `下载失败：${entry.name}`,
        detail: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    } finally {
      setTransferring(false);
    }
  };

  const handleDownloadSelected = async () => {
    if (!remoteSelected || remoteSelected.type !== 'file') {
      pushToast({ title: '请先在右侧选择一个远端文件', tone: 'warning' });
      return;
    }
    await downloadRemoteEntry(remoteSelected);
  };

  const handleWebFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (raw.length === 0) return;
    uploadFiles(
      remotePath,
      raw.map((f) => ({ name: f.name, size: f.size })),
      raw,
    );
  };

  const localParts = localPath.split(/[\\/]/).filter(Boolean);
  const isWinLocal = /^[a-zA-Z]:/.test(localPath);
  const remoteParts = remotePath.split('/').filter(Boolean);

  const toggleSort = (
    current: { col: SortCol; asc: boolean },
    setter: (next: { col: SortCol; asc: boolean }) => void,
    col: SortCol,
  ) => {
    if (current.col === col) setter({ col, asc: !current.asc });
    else setter({ col, asc: true });
  };

  const sortArrow = (current: { col: SortCol; asc: boolean }, col: SortCol) =>
    current.col === col ? (current.asc ? ' ↑' : ' ↓') : '';

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden bg-canvas text-text-primary">
      <input
        ref={webFileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={handleWebFileUpload}
      />

      {/* Dual-panel SFTP main split */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden md:flex-row">
        {/* LEFT PANE: Local filesystem */}
        <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[#252c38] bg-[#151920] px-3">
            <div className="flex items-center gap-2">
              <span className="rounded bg-[#60a5fa]/15 px-2 py-0.5 text-xs font-semibold text-[#60a5fa]">
                本地 Local
              </span>
              {localLoading && <span className="text-[11px] text-text-muted">加载中…</span>}
            </div>
            {isDesktop && (
              <div className="flex items-center gap-1 text-text-secondary">
                <button
                  type="button"
                  onClick={() => setLocalShowHidden((v) => !v)}
                  title={localShowHidden ? '隐藏 dotfile' : '显示隐藏文件'}
                  className={`flex h-7 w-7 items-center justify-center rounded ${
                    localShowHidden ? 'bg-amber-soft text-amber-accent' : 'hover:bg-hover hover:text-text-primary'
                  }`}
                >
                  {localShowHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={() => localPath && void loadLocal(localPath, false)}
                  title="刷新本地目录"
                  className="flex h-7 w-7 items-center justify-center rounded hover:bg-hover hover:text-text-primary"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>

          {!isDesktop ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-xs text-text-muted">
              <Folder className="h-8 w-8 opacity-40" />
              <div className="max-w-xs leading-relaxed">
                浏览器模式下无法直接浏览本地磁盘，请使用桌面端体验完整双栏 SFTP，或点击下方直接上传文件到远端。
              </div>
              <button
                type="button"
                onClick={() => webFileInputRef.current?.click()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-accent px-3.5 font-semibold text-[#111419] hover:opacity-90"
              >
                <Upload className="h-3.5 w-3.5" />
                选择文件上传
              </button>
            </div>
          ) : (
            <>
              <div className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto whitespace-nowrap border-b border-[#252c38] bg-panel px-2 text-xs workbench-scroll">
                <button
                  type="button"
                  disabled={localHistIdx <= 0}
                  onClick={() => {
                    const nextIdx = localHistIdx - 1;
                    setLocalHistIdx(nextIdx);
                    void loadLocal(localHistory[nextIdx], false);
                  }}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-secondary hover:bg-hover disabled:opacity-35"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={localHistIdx >= localHistory.length - 1}
                  onClick={() => {
                    const nextIdx = localHistIdx + 1;
                    setLocalHistIdx(nextIdx);
                    void loadLocal(localHistory[nextIdx], false);
                  }}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-secondary hover:bg-hover disabled:opacity-35"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => localHome && void loadLocal(localHome, true)}
                  title="主目录"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-secondary hover:bg-hover"
                >
                  <Home className="h-3.5 w-3.5" />
                </button>
                <div className="ml-1 flex items-center font-mono text-[11px]">
                  {!isWinLocal && <span className="text-text-muted">/</span>}
                  {localParts.map((part, idx) => {
                    const joined = localParts.slice(0, idx + 1);
                    const full = isWinLocal
                      ? idx === 0
                        ? `${part}\\`
                        : joined.join('\\')
                      : `/${joined.join('/')}`;
                    const last = idx === localParts.length - 1;
                    return (
                      <React.Fragment key={full}>
                        <button
                          type="button"
                          onClick={() => void loadLocal(full, true)}
                          className={`rounded px-1 py-0.5 hover:bg-hover ${
                            last ? 'font-medium text-text-primary' : 'text-text-secondary'
                          }`}
                        >
                          {part}
                        </button>
                        {!last && <span className="text-text-muted">{isWinLocal ? '\\' : '/'}</span>}
                      </React.Fragment>
                    );
                  })}
                </div>
                <div className="relative ml-auto shrink-0">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-text-muted" />
                  <input
                    type="text"
                    value={localSearch}
                    onChange={(e) => setLocalSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') setLocalSearch('');
                    }}
                    placeholder="过滤"
                    className="h-6 w-28 rounded bg-canvas pl-6 pr-2 text-[11px] text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-amber-accent"
                  />
                </div>
              </div>

              <div className="workbench-scroll flex-1 overflow-y-auto">
                {localError ? (
                  <div className="p-6 text-center text-xs text-danger">{localError}</div>
                ) : (
                  <table className="w-full table-fixed border-collapse text-left text-xs">
                    <thead className="sticky top-0 z-10 bg-panel">
                      <tr className="border-b border-[#252c38] text-[11px] text-text-muted">
                        <th
                          onClick={() => toggleSort(localSort, setLocalSort, 'name')}
                          className="w-[46%] cursor-pointer px-3 py-2 font-medium hover:text-text-primary"
                        >
                          名称{sortArrow(localSort, 'name')}
                        </th>
                        <th
                          onClick={() => toggleSort(localSort, setLocalSort, 'mtime')}
                          className="hidden w-[26%] cursor-pointer px-2 py-2 font-medium hover:text-text-primary lg:table-cell"
                        >
                          修改时间{sortArrow(localSort, 'mtime')}
                        </th>
                        <th
                          onClick={() => toggleSort(localSort, setLocalSort, 'size')}
                          className="w-[16%] cursor-pointer px-2 py-2 text-right font-medium hover:text-text-primary"
                        >
                          大小{sortArrow(localSort, 'size')}
                        </th>
                        <th
                          onClick={() => toggleSort(localSort, setLocalSort, 'type')}
                          className="hidden w-[12%] cursor-pointer px-2 py-2 font-medium hover:text-text-primary sm:table-cell"
                        >
                          类型{sortArrow(localSort, 'type')}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {localParent && (
                        <tr
                          onClick={() => void loadLocal(localParent, true)}
                          className="h-9 cursor-pointer hover:bg-hover/65"
                        >
                          <td colSpan={4} className="px-3 py-1">
                            <span className="flex items-center gap-2 font-mono text-text-secondary">
                              <TypeBadge name=".." isDir />
                              ..
                            </span>
                          </td>
                        </tr>
                      )}
                      {filteredLocal.map((entry) => {
                        const isDir = entry.type === 'directory';
                        const isSel = localSelected?.path === entry.path;
                        return (
                          <tr
                            key={entry.path}
                            draggable={!isDir}
                            onDragStart={(e) => {
                              if (isDir) return;
                              draggedLocalRef.current = entry;
                              e.dataTransfer.effectAllowed = 'copy';
                              e.dataTransfer.setData('text/plain', entry.path);
                            }}
                            onDragEnd={() => {
                              draggedLocalRef.current = null;
                            }}
                            onClick={() => setLocalSelected(entry)}
                            onDoubleClick={() => {
                              if (isDir) void loadLocal(entry.path, true);
                              else void handleUploadSelected();
                            }}
                            className={`h-9 cursor-pointer transition-colors ${
                              isSel ? 'bg-amber-soft/80' : 'hover:bg-hover/65'
                            } ${entry.name.startsWith('.') ? 'opacity-75' : ''}`}
                          >
                            <td className="overflow-hidden px-3 py-1">
                              <span className="flex min-w-0 items-center gap-2">
                                <TypeBadge name={entry.name} isDir={isDir} />
                                <span className="truncate font-medium text-text-primary">
                                  {entry.name}
                                </span>
                              </span>
                            </td>
                            <td className="hidden truncate px-2 py-1 font-mono text-[11px] tabular-nums text-text-muted lg:table-cell">
                              {entry.modifiedAt || '--'}
                            </td>
                            <td className="truncate px-2 py-1 text-right font-mono text-[11px] tabular-nums text-text-secondary">
                              {isDir ? '--' : formatBytes(entry.size)}
                            </td>
                            <td className="hidden truncate px-2 py-1 text-[11px] text-text-muted sm:table-cell">
                              {getFileTypeMeta(entry.name, isDir).label}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>

              <div className="flex h-7 shrink-0 items-center justify-between border-t border-[#252c38] bg-[#151920] px-3 font-mono text-[10.5px] text-text-muted">
                <span>{filteredLocal.length} 个项目</span>
                <span className="ml-2 truncate">{localPath}</span>
              </div>
            </>
          )}
        </section>

        {/* CENTER TRANSFER RAIL */}
        <div className="flex shrink-0 items-center justify-center gap-2 border-y border-[#252c38] bg-[#151920] p-2 md:flex-col md:border-x md:border-y-0">
          <button
            type="button"
            disabled={transferring || !isDesktop || !localSelected || localSelected.type !== 'file'}
            onClick={() => void handleUploadSelected()}
            title="上传选中本地文件到当前远端目录"
            className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-soft text-amber-accent transition-opacity hover:bg-amber-accent/25 disabled:cursor-not-allowed disabled:opacity-35"
          >
            <ArrowRight className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={transferring || !remoteSelected || remoteSelected.type !== 'file'}
            onClick={() => void handleDownloadSelected()}
            title="下载选中远端文件到当前本地目录"
            className="flex h-8 w-8 items-center justify-center rounded-lg bg-teal-soft text-teal-accent transition-opacity hover:bg-teal-accent/25 disabled:cursor-not-allowed disabled:opacity-35"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
        </div>

        {/* RIGHT PANE: Remote Colab filesystem */}
        <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[#252c38] bg-[#151920] px-3">
            <div className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 rounded bg-amber-soft px-2 py-0.5 text-xs font-semibold text-amber-accent">
                远端 Colab
              </span>
              <select
                value={activeAccount && activeSession ? `${activeAccount.id}::${activeSession.name}` : ''}
                onChange={(e) => {
                  const [aid, sname] = e.target.value.split('::');
                  if (aid && sname) {
                    selectSession(aid, sname);
                    setRemotePath('/content');
                    setRemoteHistory(['/content']);
                    setRemoteHistIdx(0);
                    clearRemoteSelection();
                  }
                }}
                aria-label="选择远端会话"
                className="h-7 max-w-[180px] rounded border border-[#2e3746] bg-panel px-2 font-mono text-xs text-text-primary focus:outline-none"
              >
                {sessionOptions.map(({ acct, session }) => (
                  <option key={`${acct.id}::${session.name}`} value={`${acct.id}::${session.name}`}>
                    {session.name} ({session.accelerator})
                  </option>
                ))}
              </select>
            </div>
            <div className="flex shrink-0 items-center gap-1 text-text-secondary">
              <button
                type="button"
                onClick={() => setCreatingFolder(true)}
                title="新建目录"
                aria-label="新建目录"
                className="flex h-7 w-7 items-center justify-center rounded hover:bg-hover hover:text-text-primary"
              >
                <FolderPlus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => webFileInputRef.current?.click()}
                title="上传文件"
                className="flex h-7 w-7 items-center justify-center rounded hover:bg-hover hover:text-text-primary"
              >
                <Upload className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={!remoteSelected || remoteSelected.type !== 'file'}
                onClick={() => void handleDownloadSelected()}
                title="下载选中文件"
                className="flex h-7 w-7 items-center justify-center rounded hover:bg-hover hover:text-text-primary disabled:opacity-35"
              >
                <Download className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={selectedRemoteEntries.length === 0}
                onClick={() =>
                  void handleDeleteRemotePaths(selectedRemoteEntries.map((entry) => entry.path))
                }
                title={
                  selectedRemoteEntries.length > 1
                    ? `删除选中的 ${selectedRemoteEntries.length} 项`
                    : '删除选中项'
                }
                aria-label={
                  selectedRemoteEntries.length > 1
                    ? `删除选中的 ${selectedRemoteEntries.length} 项`
                    : '删除选中项'
                }
                className="flex h-7 w-7 items-center justify-center rounded text-danger hover:bg-danger-soft disabled:opacity-35"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setRemoteShowHidden((v) => !v)}
                title={remoteShowHidden ? '隐藏 dotfile' : '显示隐藏文件'}
                className={`flex h-7 w-7 items-center justify-center rounded ${
                  remoteShowHidden ? 'bg-amber-soft text-amber-accent' : 'hover:bg-hover hover:text-text-primary'
                }`}
              >
                {remoteShowHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => {
                  refreshFiles();
                  if (isLiveMode) void loadDir(remotePath);
                }}
                title="刷新远端目录"
                className="flex h-7 w-7 items-center justify-center rounded hover:bg-hover hover:text-text-primary"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto whitespace-nowrap border-b border-[#252c38] bg-panel px-2 text-xs workbench-scroll">
            <button
              type="button"
              disabled={remoteHistIdx <= 0}
              onClick={() => {
                const nextIdx = remoteHistIdx - 1;
                setRemoteHistIdx(nextIdx);
                setRemotePath(remoteHistory[nextIdx]);
              }}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-secondary hover:bg-hover disabled:opacity-35"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={remoteHistIdx >= remoteHistory.length - 1}
              onClick={() => {
                const nextIdx = remoteHistIdx + 1;
                setRemoteHistIdx(nextIdx);
                setRemotePath(remoteHistory[nextIdx]);
              }}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-secondary hover:bg-hover disabled:opacity-35"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => navigateRemote('/content')}
              title="/content"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-secondary hover:bg-hover"
            >
              <Home className="h-3.5 w-3.5" />
            </button>
            <div className="ml-1 flex items-center font-mono text-[11px]">
              <button
                type="button"
                onClick={() => navigateRemote('/content')}
                className="rounded px-1 py-0.5 text-text-muted hover:bg-hover"
              >
                /
              </button>
              {remoteParts.map((part, idx) => {
                const full = '/' + remoteParts.slice(0, idx + 1).join('/');
                const last = idx === remoteParts.length - 1;
                return (
                  <React.Fragment key={full}>
                    <button
                      type="button"
                      onClick={() => navigateRemote(full)}
                      className={`rounded px-1 py-0.5 hover:bg-hover ${
                        last ? 'font-medium text-text-primary' : 'text-text-secondary'
                      }`}
                    >
                      {part}
                    </button>
                    {!last && <span className="text-text-muted">/</span>}
                  </React.Fragment>
                );
              })}
            </div>
            <div className="relative ml-auto shrink-0">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-text-muted" />
              <input
                type="text"
                value={remoteSearch}
                onChange={(e) => setRemoteSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setRemoteSearch('');
                }}
                placeholder="过滤"
                className="h-6 w-28 rounded bg-canvas pl-6 pr-2 text-[11px] text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-amber-accent"
              />
            </div>
          </div>

          <div
            className={`workbench-scroll relative flex-1 overflow-y-auto ${
              remoteDragOver ? 'ring-2 ring-inset ring-amber-accent/70 bg-amber-soft/15' : ''
            }`}
            onDragOver={(e) => {
              e.preventDefault();
              if (!remoteDragOver) setRemoteDragOver(true);
            }}
            onDragLeave={(e) => {
              if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
              setRemoteDragOver(false);
            }}
            onDrop={handleRemoteDrop}
          >
            {remoteDragOver && (
              <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-canvas/75 text-xs font-medium text-amber-accent">
                松开上传到 {remotePath}
              </div>
            )}
            <table className="w-full table-fixed border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 bg-panel">
                <tr className="border-b border-[#252c38] text-[11px] text-text-muted">
                  <th
                    onClick={() => toggleSort(remoteSort, setRemoteSort, 'name')}
                    className="w-[46%] cursor-pointer px-3 py-2 font-medium hover:text-text-primary"
                  >
                    名称{sortArrow(remoteSort, 'name')}
                  </th>
                  <th
                    onClick={() => toggleSort(remoteSort, setRemoteSort, 'mtime')}
                    className="hidden w-[26%] cursor-pointer px-2 py-2 font-medium hover:text-text-primary lg:table-cell"
                  >
                    修改时间{sortArrow(remoteSort, 'mtime')}
                  </th>
                  <th
                    onClick={() => toggleSort(remoteSort, setRemoteSort, 'size')}
                    className="w-[16%] cursor-pointer px-2 py-2 text-right font-medium hover:text-text-primary"
                  >
                    大小{sortArrow(remoteSort, 'size')}
                  </th>
                  <th
                    onClick={() => toggleSort(remoteSort, setRemoteSort, 'type')}
                    className="hidden w-[12%] cursor-pointer px-2 py-2 font-medium hover:text-text-primary sm:table-cell"
                  >
                    类型{sortArrow(remoteSort, 'type')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {remotePath !== '/content' && (
                  <tr
                    onClick={() => {
                      const parts = remotePath.split('/').filter(Boolean);
                      parts.pop();
                      navigateRemote(parts.length ? `/${parts.join('/')}` : '/content');
                    }}
                    className="h-9 cursor-pointer hover:bg-hover/65"
                  >
                    <td colSpan={4} className="px-3 py-1">
                      <span className="flex items-center gap-2 font-mono text-text-secondary">
                        <TypeBadge name=".." isDir />
                        ..
                      </span>
                    </td>
                  </tr>
                )}
                {filteredRemote.map((entry) => {
                  const isDir = entry.type === 'directory';
                  const isSel = remoteSelectedPaths.has(entry.path);
                  return (
                    <tr
                      key={entry.path}
                      draggable={!entry.isDriveRoot}
                      onDragStart={(e) => startDraggingRemoteEntry(e, entry)}
                      onDragEnd={() => {
                        dragPathsRef.current = [];
                        setRemoteDropTarget(null);
                      }}
                      onDragOver={(e) => handleRemoteDirDragOver(e, entry)}
                      onDragLeave={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                          setRemoteDropTarget((prev) => (prev === entry.path ? null : prev));
                        }
                      }}
                      onDrop={(e) => handleRemoteDirDrop(e, entry)}
                      onClick={(e) => handleRemoteEntryClick(e, entry, filteredRemote)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        if (!remoteSelectedPaths.has(entry.path)) selectRemoteOnly(entry);
                        setRemoteMenu({ x: e.clientX, y: e.clientY, entry });
                      }}
                      onDoubleClick={() => {
                        if (isDir) navigateRemote(entry.path);
                        else onOpenPreview(entry);
                      }}
                      className={`h-9 cursor-pointer transition-colors ${
                        remoteDropTarget === entry.path
                          ? 'bg-amber-soft ring-1 ring-inset ring-amber-accent/70'
                          : isSel
                            ? 'bg-amber-soft/80'
                            : 'hover:bg-hover/65'
                      } ${entry.name.startsWith('.') ? 'opacity-75' : ''}`}
                    >
                      <td className="overflow-hidden px-3 py-1">
                        <span className="flex min-w-0 items-center gap-2">
                          <TypeBadge
                            name={entry.name}
                            isDir={isDir}
                            isDriveRoot={entry.isDriveRoot}
                          />
                          <span className="truncate font-medium text-text-primary">
                            {entry.name}
                          </span>
                        </span>
                      </td>
                      <td className="hidden truncate px-2 py-1 font-mono text-[11px] tabular-nums text-text-muted lg:table-cell">
                        {entry.modifiedAt ?? '--'}
                      </td>
                      <td className="truncate px-2 py-1 text-right font-mono text-[11px] tabular-nums text-text-secondary">
                        {isDir ? '--' : formatBytes(entry.size)}
                      </td>
                      <td className="hidden truncate px-2 py-1 text-[11px] text-text-muted sm:table-cell">
                        {getFileTypeMeta(entry.name, isDir, entry.isDriveRoot).label}
                      </td>
                    </tr>
                  );
                })}
                {filteredRemote.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-3 py-8 text-center text-xs text-text-muted">
                      当前目录为空或没有匹配项
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="flex h-7 shrink-0 items-center justify-between border-t border-[#252c38] bg-[#151920] px-3 font-mono text-[10.5px] text-text-muted">
            <span>
              {filteredRemote.length} 个项目
              {selectedRemoteEntries.length > 0
                ? ` · 已选 ${selectedRemoteEntries.length} 项`
                : ''}
            </span>
            <span className="ml-2 truncate">{remotePath}</span>
          </div>
        </section>
      </div>

      <NewFolderModal
        open={creatingFolder}
        parentPath={remotePath}
        onClose={() => setCreatingFolder(false)}
        onCreate={(dirName) => mkdir(remotePath, dirName)}
      />

      {remoteMenu && (
        <div
          data-sftp-context-menu
          role="menu"
          style={{
            left: Math.min(window.innerWidth - 192, Math.max(8, remoteMenu.x)),
            top: Math.min(window.innerHeight - 180, Math.max(8, remoteMenu.y)),
          }}
          className="colab-popover fixed z-50 w-44 rounded-lg border border-[#2e3746] bg-[#1b2029] p-1 shadow-2xl"
        >
          {remoteMenuTargets.length === 1 && remoteMenuTargets[0].type === 'file' && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const entry = remoteMenuTargets[0];
                setRemoteMenu(null);
                onOpenPreview(entry);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-text-primary transition-colors hover:bg-hover"
            >
              <Eye className="h-3.5 w-3.5 text-amber-accent" />
              打开文件
            </button>
          )}
          {remoteMenuTargets.length === 1 && remoteMenuTargets[0].type === 'directory' && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const entry = remoteMenuTargets[0];
                setRemoteMenu(null);
                navigateRemote(entry.path);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-text-primary transition-colors hover:bg-hover"
            >
              <Folder className="h-3.5 w-3.5 text-amber-accent" />
              打开目录
            </button>
          )}
          {remoteMenuTargets.length === 1 && remoteMenuTargets[0].type === 'file' && (
            <button
              type="button"
              role="menuitem"
              onClick={() => void downloadRemoteEntry(remoteMenuTargets[0])}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-text-primary transition-colors hover:bg-hover"
            >
              <Download className="h-3.5 w-3.5 text-teal-accent" />
              下载文件
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => handleCopyRemotePath(remoteMenu.entry)}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-text-primary transition-colors hover:bg-hover"
          >
            <Copy className="h-3.5 w-3.5 text-text-secondary" />
            复制路径
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={
              remoteMenuTargets.length === 0 ||
              remoteMenuTargets.every((entry) => entry.isDriveRoot)
            }
            onClick={() =>
              void handleDeleteRemotePaths(remoteMenuTargets.map((entry) => entry.path))
            }
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-danger transition-colors hover:bg-danger-soft disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {remoteMenuTargets.length > 1
              ? `删除选中 (${remoteMenuTargets.length})`
              : '删除'}
          </button>
        </div>
      )}
    </div>
  );
}
