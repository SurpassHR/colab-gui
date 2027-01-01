import { File as FileIcon, Folder, HardDrive, KeyRound, Terminal } from 'lucide-react';
import type { FileEntry } from '../api/types';

export function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '--';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function getFileTypeMeta(
  name: string,
  isDir: boolean,
  isDriveRoot?: boolean,
): { label: string; color: string; bg: string; icon: 'drive' | 'folder' | 'key' | 'term' | 'file' } {
  if (isDir) {
    if (isDriveRoot) {
      return { label: 'Drive', color: '#2dd4bf', bg: 'rgba(45,212,191,0.14)', icon: 'drive' };
    }
    return { label: 'Folder', color: '#38bdf8', bg: 'rgba(56,189,248,0.14)', icon: 'folder' };
  }
  const lower = name.toLowerCase();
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

export function FileTypeBadge({
  name,
  isDir,
  isDriveRoot,
}: {
  name: string;
  isDir: boolean;
  isDriveRoot?: boolean;
}) {
  const meta = getFileTypeMeta(name, isDir, isDriveRoot);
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

export function containsPath(tree: FileEntry[], targetPath: string): boolean {
  for (const entry of tree) {
    if (entry.path === targetPath) return true;
    if (entry.children && containsPath(entry.children, targetPath)) return true;
  }
  return false;
}

export function findDirEntries(tree: FileEntry[], targetPath: string): FileEntry[] {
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
