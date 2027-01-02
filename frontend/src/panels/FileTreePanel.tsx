import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Eye,
  File as FileIcon,
  Folder,
  FolderOpen,
  HardDrive,
  MoreHorizontal,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import type { FileEntry } from '../api/types';
import { useDemo } from '../demo/mockStore';
import { useT } from '../i18n';

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

interface FileTreePanelProps {
  onOpenPreview: (entry: FileEntry) => void;
}

export function FileTreePanel({ onOpenPreview }: FileTreePanelProps) {
  const t = useT();
  const {
    isLiveMode,
    isDesktopMode,
    apiClient,
    activeAccount,
    activeSession,
    fileTree,
    uploads,
    loadDir,
    uploadFiles,
    deleteFile,
    refreshFiles,
    pushToast,
  } = useDemo();
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['/content', '/content/drive', '/content/drive/MyDrive', '/content/workspace']));
  const loadingDirsRef = useRef<Set<string>>(new Set());
  const attemptedDirsRef = useRef<Set<string>>(new Set());
  const [dragTarget, setDragTarget] = useState<string | null>(null);
  const [menuEntry, setMenuEntry] = useState<FileEntry | null>(null);

  const popoverRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const pop = popoverRef.current;
    if (!pop) return;
    const onToggle = (e: Event) => {
      const te = e as ToggleEvent;
      if (te.newState === 'closed') setMenuEntry(null);
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!pop.matches(':popover-open')) return;
      if (e.target instanceof Node && pop.contains(e.target)) return;
      pop.hidePopover();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && pop.matches(':popover-open')) {
        pop.hidePopover();
      }
    };
    pop.addEventListener('toggle', onToggle);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      pop.removeEventListener('toggle', onToggle);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const toggleDir = (dirPath: string) => {
    const willOpen = !expanded.has(dirPath);
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
    if (willOpen && isLiveMode) {
      const key = `${activeAccount?.id ?? ''}::${activeSession?.name ?? ''}::${dirPath}`;
      attemptedDirsRef.current.delete(key);
      void loadDir(dirPath);
    }
  };

  useEffect(() => {
    if (!isLiveMode) return;
    const sessionKey = `${activeAccount?.id ?? ''}::${activeSession?.name ?? ''}`;
    const dirsToLoad: string[] = [];
    const walk = (entries: FileEntry[]) => {
      for (const entry of entries) {
        if (entry.type !== 'directory' || !expanded.has(entry.path)) continue;
        const key = `${sessionKey}::${entry.path}`;
        if (
          entry.children === undefined &&
          !loadingDirsRef.current.has(key) &&
          !attemptedDirsRef.current.has(key)
        ) {
          dirsToLoad.push(entry.path);
        }
        if (entry.children) walk(entry.children);
      }
    };
    walk(fileTree);
    for (const dir of dirsToLoad) {
      const key = `${sessionKey}::${dir}`;
      loadingDirsRef.current.add(key);
      attemptedDirsRef.current.add(key);
      void loadDir(dir).finally(() => loadingDirsRef.current.delete(key));
    }
  }, [activeAccount?.id, activeSession?.name, expanded, fileTree, isLiveMode, loadDir]);

  const openMenuAt = (entry: FileEntry, clientX: number, clientY: number) => {
    setMenuEntry(entry);
    const pop = popoverRef.current;
    const anchor = anchorRef.current;
    if (!pop || !anchor) return;
    const clampedX = Math.min(window.innerWidth - 184, Math.max(8, clientX));
    const clampedY = Math.min(window.innerHeight - 160, Math.max(8, clientY));
    pop.style.left = `${clampedX}px`;
    pop.style.top = `${clampedY}px`;
    try {
      if (!pop.matches(':popover-open')) pop.showPopover();
    } catch {
      pop.classList.add(':popover-open');
    }
  };

  const closeMenu = () => {
    const pop = popoverRef.current;
    if (!pop) return;
    try {
      pop.hidePopover();
    } catch {
      pop.classList.remove(':popover-open');
    }
    setMenuEntry(null);
  };

  const handleDownload = (entry: FileEntry) => {
    if (isLiveMode && apiClient && activeAccount && activeSession) {
      const url = apiClient.buildDownloadUrl(activeAccount.id, activeSession.name, entry.path);
      closeMenu();
      void fetch(url)
        .then(async (resp) => {
          if (!resp.ok) {
            throw new Error(`HTTP ${resp.status}`);
          }
          const blob = await resp.blob();
          const objUrl = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = objUrl;
          a.download = entry.name;
          a.click();
          URL.revokeObjectURL(objUrl);
          pushToast({ title: t('panels.fileTree.downloadStarted', { name: entry.name }), detail: entry.path, tone: 'success' });
        })
        .catch((err) => {
          pushToast({ title: t('panels.fileTree.downloadFailed', { name: entry.name }), detail: String(err), tone: 'error' });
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
    pushToast({ title: t('panels.fileTree.downloadStarted', { name: entry.name }), detail: entry.path, tone: 'success' });
    closeMenu();
  };

  const handleCopyPath = (entry: FileEntry) => {
    navigator.clipboard?.writeText(entry.path).catch(() => {});
    pushToast({ title: t('panels.fileTree.pathCopied'), detail: entry.path, tone: 'info' });
    closeMenu();
  };

  const handleDropOnDir = (e: React.DragEvent, targetDir: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDragTarget(null);
    const raw = Array.from(e.dataTransfer.files);
    const dropped = raw.map((f) => ({ name: f.name, size: f.size }));
    if (dropped.length === 0) return;
    setExpanded((prev) => new Set(prev).add(targetDir));
    uploadFiles(targetDir, dropped, raw);
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (raw.length === 0) return;
    uploadFiles(
      '/content',
      raw.map((f) => ({ name: f.name, size: f.size })),
      raw,
    );
  };

  const simulateUpload = () => {
    const samples = [
      { name: 'dataset_sample.csv', size: 248_120 },
      { name: 'prompt_notes.md', size: 3_840 },
    ];
    uploadFiles('/content/workspace', samples);
    setExpanded((prev) => new Set(prev).add('/content/workspace'));
  };

  const renderNode = (entry: FileEntry, depth: number) => {
    const isDir = entry.type === 'directory';
    const isOpen = expanded.has(entry.path);
    const isDropHere = dragTarget === entry.path;

    return (
      <div key={entry.path}>
        <div
          onClick={() => (isDir ? toggleDir(entry.path) : onOpenPreview(entry))}
          onContextMenu={(e) => {
            e.preventDefault();
            openMenuAt(entry, e.clientX, e.clientY);
          }}
          onDragOver={(e) => {
            e.preventDefault();
            if (isDir) setDragTarget(entry.path);
          }}
          onDragLeave={() => {
            if (isDropHere) setDragTarget(null);
          }}
          onDrop={(e) => isDir && handleDropOnDir(e, entry.path)}
          style={{ paddingLeft: `${depth * 14 + 8}px` }}
          className={`group flex cursor-pointer items-center gap-1.5 rounded-md py-1 pr-1 text-xs transition-colors ${
            isDropHere
              ? 'bg-amber-soft text-text-primary'
              : 'text-text-primary hover:bg-hover/70'
          }`}
        >
          <span className="flex h-4 w-4 shrink-0 items-center justify-center text-text-muted">
            {isDir ? (isOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />) : null}
          </span>
          {isDir ? (
            entry.isDriveRoot ? (
              <HardDrive className="h-3.5 w-3.5 shrink-0 text-teal-accent" />
            ) : isOpen ? (
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-accent/90" />
            ) : (
              <Folder className="h-3.5 w-3.5 shrink-0 text-amber-accent/80" />
            )
          ) : (
            <FileIcon className="h-3.5 w-3.5 shrink-0 text-text-secondary" />
          )}
          <span className="min-w-0 flex-1 truncate text-[12px]">{entry.name}</span>
          {entry.isDriveRoot && (
            <span className="shrink-0 rounded bg-teal-soft px-1 py-0.5 text-[9.5px] font-medium text-teal-accent">
              Drive
            </span>
          )}
          {!isDir && entry.size !== undefined && (
            <span className="hidden shrink-0 text-[10px] tabular-nums text-text-muted group-hover:hidden sm:inline">
              {formatBytes(entry.size)}
            </span>
          )}
          <button
            type="button"
            aria-label={t('panels.fileTree.actionsMenu', { name: entry.name })}
            onClick={(e) => {
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              openMenuAt(entry, rect.left - 130, rect.bottom + 4);
            }}
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-text-muted transition-colors hover:bg-raised hover:text-text-primary"
          >
            <MoreHorizontal className="h-3.5 w-3.5" />
          </button>
        </div>
        {isDir && isOpen && entry.children?.map((child) => renderNode(child, depth + 1))}
      </div>
    );
  };

  return (
    <div
      className={`flex h-full flex-col bg-panel transition-colors ${
        dragTarget === '/content' ? 'bg-amber-soft/30' : ''
      }`}
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragTarget) setDragTarget('/content');
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragTarget(null);
      }}
      onDrop={(e) => handleDropOnDir(e, '/content')}
    >
      <div className="flex items-center justify-between gap-2 bg-[#151920] px-3 py-2">
        <span className="truncate font-mono text-xs text-text-secondary">/content</span>
        <div className="flex shrink-0 items-center gap-1">
          {isLiveMode || isDesktopMode ? (
            <>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={handleFileInputChange}
              />
              <button
                type="button"
                disabled={!isLiveMode || !activeSession || activeSession.remoteOnly}
                onClick={() => fileInputRef.current?.click()}
                title={t('panels.fileTree.uploadToContent')}
                aria-label={t('panels.fileTree.uploadToContent')}
                className="flex h-6 w-6 items-center justify-center rounded text-text-secondary transition-colors hover:bg-hover hover:text-amber-accent disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Upload className="h-3 w-3" />
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={simulateUpload}
              title={t('panels.fileTree.simulateUpload')}
              aria-label={t('panels.fileTree.simulateUpload')}
              className="flex h-6 w-6 items-center justify-center rounded text-text-secondary transition-colors hover:bg-hover hover:text-amber-accent"
            >
              <Upload className="h-3 w-3" />
            </button>
          )}
          <button
            type="button"
            onClick={refreshFiles}
            title={t('panels.fileTree.refreshDir')}
            className="flex h-6 w-6 items-center justify-center rounded text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          >
            <RefreshCw className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Upload progress bars */}
      {uploads.length > 0 && (
        <div className="space-y-1.5 bg-raised/60 px-3 py-2">
          {uploads.map((u) => (
            <div key={u.id} className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="truncate font-mono text-text-primary">{u.fileName}</span>
                <span className="tabular-nums text-amber-accent">{u.percent}%</span>
              </div>
              <div className="h-1 w-full overflow-hidden rounded-full bg-canvas">
                <div className="h-full rounded-full bg-amber-accent transition-all duration-200" style={{ width: `${u.percent}%` }} />
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="workbench-scroll flex-1 overflow-y-auto p-1.5">
        {fileTree.length === 0 ? (
          <div className="px-3 py-6 text-center text-[11px] text-text-muted">
            {(isLiveMode || isDesktopMode) && (!activeSession || activeSession.remoteOnly)
              ? t('panels.fileTree.selectSessionHint')
              : t('panels.fileTree.emptyHint')}
          </div>
        ) : (
          fileTree.map((entry) => renderNode(entry, 0))
        )}
      </div>

      <div className="bg-[#151920] px-3 py-2 text-center text-[11px] text-text-muted">
        {t('panels.fileTree.dropFooter')}
      </div>

      {/* Invisible anchor + native popover context menu */}
      <span ref={anchorRef} className="pointer-events-none fixed h-0 w-0" />
      <div ref={popoverRef} popover="manual" className="colab-popover fixed">
        {menuEntry?.type === 'file' && (
          <>
            <button
              type="button"
              onClick={() => {
                if (menuEntry) onOpenPreview(menuEntry);
                closeMenu();
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-text-primary transition-colors hover:bg-hover"
            >
              <Eye className="h-3.5 w-3.5 text-amber-accent" />
              {t('panels.fileTree.previewFile')}
            </button>
            <button
              type="button"
              onClick={() => menuEntry && handleDownload(menuEntry)}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-text-primary transition-colors hover:bg-hover"
            >
              <Download className="h-3.5 w-3.5 text-teal-accent" />
              {t('panels.fileTree.downloadFile')}
            </button>
          </>
        )}
        <button
          type="button"
          onClick={() => menuEntry && handleCopyPath(menuEntry)}
          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-text-primary transition-colors hover:bg-hover"
        >
          <Copy className="h-3.5 w-3.5 text-text-secondary" />
          {t('panels.fileTree.copyPath')}
        </button>
        <button
          type="button"
          onClick={() => {
            refreshFiles();
            closeMenu();
          }}
          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-text-primary transition-colors hover:bg-hover"
        >
          <RefreshCw className="h-3.5 w-3.5 text-text-secondary" />
          {t('panels.fileTree.refreshDir')}
        </button>
        {menuEntry && !menuEntry.isDriveRoot && (
          <>
            <div className="my-1" />
            <button
              type="button"
              onClick={() => {
                deleteFile(menuEntry.path);
                closeMenu();
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-danger transition-colors hover:bg-danger-soft"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t('panels.fileTree.delete')}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
