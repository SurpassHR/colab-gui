import { lazy, Suspense, useEffect, useState } from 'react';
import { Download, Loader2, Save, X } from 'lucide-react';
import type { FileEntry } from '../api/types';
import { useDemo } from '../demo/mockStore';

const CodeMirrorTextEditor = lazy(() => import('../components/CodeMirrorTextEditor'));

type PreviewKind = 'text' | 'image' | 'audio' | 'video' | 'pdf' | 'unsupported';

const TEXT_EXTS = new Set([
  'txt', 'log', 'md', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml', 'xml', 'html', 'htm',
  'css', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'py', 'ipynb', 'go', 'rs', 'c', 'cc',
  'cpp', 'h', 'hpp', 'java', 'kt', 'rb', 'sh', 'bash', 'zsh', 'sql', 'ini', 'cfg', 'conf',
  'toml', 'env', 'gitignore', 'dockerfile',
]);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico', 'avif', 'tif', 'tiff']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus', 'weba']);
const VIDEO_EXTS = new Set(['mp4', 'webm', 'ogv', 'mov', 'm4v', 'mkv', 'avi']);

const demoTextOverrides = new Map<string, string>();

function fileExt(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx + 1).toLowerCase() : '';
}

function editorLanguageFor(name: string): string {
  const lower = name.toLowerCase();
  if (lower === 'dockerfile') return 'dockerfile';
  const ext = fileExt(name);
  switch (ext) {
    case 'js':
    case 'mjs':
    case 'cjs':
    case 'jsx':
      return 'javascript';
    case 'ts':
    case 'tsx':
      return 'typescript';
    case 'py':
      return 'python';
    case 'md':
      return 'markdown';
    case 'json':
    case 'jsonl':
    case 'ipynb':
      return 'javascript';
    case 'yaml':
    case 'yml':
      return 'yaml';
    case 'xml':
      return 'xml';
    case 'html':
    case 'htm':
      return 'html';
    case 'css':
      return 'css';
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'env':
      return 'shell';
    case 'go':
      return 'go';
    case 'rs':
      return 'rust';
    case 'c':
    case 'cc':
    case 'cpp':
    case 'h':
    case 'hpp':
      return 'cpp';
    case 'java':
      return 'java';
    case 'kt':
      return 'kotlin';
    case 'rb':
      return 'ruby';
    case 'sql':
      return 'sql';
    case 'ini':
    case 'cfg':
    case 'conf':
    case 'toml':
      return 'ini';
    default:
      return 'plaintext';
  }
}

function previewKind(name: string): PreviewKind {
  const lower = name.toLowerCase();
  if (lower === 'dockerfile' || lower === 'makefile' || lower === '.gitignore') return 'text';
  const ext = fileExt(name);
  if (TEXT_EXTS.has(ext)) return 'text';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (ext === 'pdf') return 'pdf';
  return 'unsupported';
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function demoTextFor(entry: FileEntry): string {
  const saved = demoTextOverrides.get(entry.path);
  if (saved !== undefined) return saved;
  const name = entry.name.toLowerCase();
  if (name.endsWith('.py')) {
    return `import torch\n\n\ndef main():\n    print("Demo preview for ${entry.name}")\n    \n\nif __name__ == "__main__":\n    main()\n`;
  }
  if (name.endsWith('.yaml') || name.endsWith('.yml')) {
    return `model: resnet50\nepochs: 30\nbatch_size: 64\nlearning_rate: 0.001\n`;
  }
  if (name.endsWith('.json')) {
    return `{\n  "accuracy": 0.94,\n  "loss": 0.16,\n  "epochs": 30\n}\n`;
  }
  if (name.endsWith('.csv')) {
    return `id,label,score\n1,cat,0.98\n2,dog,0.95\n3,bird,0.91\n`;
  }
  return `# ${entry.name}\n\n这是 Demo 模式下的示例文本内容，可直接编辑并点击保存。\n\n路径：${entry.path}\n`;
}

interface FilePreviewPanelProps {
  entry: FileEntry;
  onClose?: () => void;
}

export function FilePreviewPanel({ entry, onClose }: FilePreviewPanelProps) {
  const { isLiveMode, apiClient, activeAccount, activeSession, loadDir, pushToast } = useDemo();
  const kind = previewKind(entry.name);
  const [content, setContent] = useState('');
  const [original, setOriginal] = useState('');
  const [loading, setLoading] = useState(kind === 'text');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const liveUrl =
    isLiveMode && apiClient && activeAccount && activeSession
      ? apiClient.buildPreviewUrl(activeAccount.id, activeSession.name, entry.path)
      : '';
  const downloadUrl =
    isLiveMode && apiClient && activeAccount && activeSession
      ? apiClient.buildDownloadUrl(activeAccount.id, activeSession.name, entry.path)
      : '';
  const meta = [entry.path, formatBytes(entry.size)].filter(Boolean).join(' · ');

  useEffect(() => {
    setError(null);
    if (kind !== 'text') {
      setLoading(false);
      return;
    }
    if (!isLiveMode) {
      const text = demoTextFor(entry);
      setContent(text);
      setOriginal(text);
      setLoading(false);
      return;
    }
    if (!liveUrl) {
      setLoading(false);
      setError('当前没有可用会话');
      return;
    }
    if (entry.size !== undefined && entry.size > 2 * 1024 * 1024) {
      setLoading(false);
      setError('文本文件超过 2 MB，请下载后查看');
      return;
    }
    let cancelled = false;
    setLoading(true);
    void fetch(liveUrl)
      .then(async (resp) => {
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        return resp.text();
      })
      .then((text) => {
        if (cancelled) return;
        setContent(text);
        setOriginal(text);
      })
      .catch((err) => {
        if (!cancelled) setError(String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [entry, entry.path, entry.size, isLiveMode, kind, liveUrl]);

  const dirty = kind === 'text' && content !== original;

  const handleSave = async () => {
    if (kind !== 'text' || saving || !dirty) return;
    if (!isLiveMode) {
      demoTextOverrides.set(entry.path, content);
      setOriginal(content);
      pushToast({ title: `已保存 ${entry.name}`, detail: entry.path, tone: 'success' });
      return;
    }
    if (!apiClient || !activeAccount || !activeSession) return;
    const parentDir = entry.path.slice(0, entry.path.lastIndexOf('/')) || '/content';
    setSaving(true);
    try {
      const file = new File([content], entry.name, { type: 'text/plain;charset=utf-8' });
      await apiClient.uploadFile(activeAccount.id, activeSession.name, parentDir, file);
      setOriginal(content);
      pushToast({ title: `已保存 ${entry.name}`, detail: entry.path, tone: 'success' });
      void loadDir(parentDir);
    } catch (err) {
      pushToast({ title: `保存失败：${entry.name}`, detail: String(err), tone: 'error' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex h-full flex-col bg-[#101318] text-text-primary">
      <div className="flex shrink-0 items-center justify-between gap-2 bg-[#151920] px-3 py-1.5 text-[11px]">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono text-text-secondary">{meta}</span>
          {dirty && (
            <span className="shrink-0 rounded bg-amber-soft px-1.5 py-0.5 text-[10px] font-medium text-amber-accent">
              未保存
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {kind === 'text' && !loading && !error && (
            <button
              type="button"
              disabled={!dirty || saving}
              onClick={() => void handleSave()}
              className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded px-2 text-text-secondary transition-colors hover:bg-hover hover:text-amber-accent disabled:cursor-not-allowed disabled:opacity-40"
            >
              {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
              {saving ? '正在保存…' : '保存'}
            </button>
          )}
          {downloadUrl && (
            <a
              href={downloadUrl}
              download={entry.name}
              className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded px-2 text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
            >
              <Download className="h-3 w-3" />
              下载
            </a>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭预览"
              className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded px-2 text-text-secondary transition-colors hover:bg-danger-soft hover:text-danger"
            >
              <X className="h-3 w-3" />
              关闭
            </button>
          )}
        </div>
      </div>

      <div className="relative min-h-0 flex-1 overflow-hidden">
        {kind === 'text' && (
          <>
            {loading ? (
              <div className="flex h-full items-center justify-center gap-2 text-xs text-text-secondary">
                <Loader2 className="h-4 w-4 animate-spin" />
                正在加载文本…
              </div>
            ) : error ? (
              <div className="m-3 rounded-md bg-danger-soft px-3 py-4 text-xs text-danger">{error}</div>
            ) : (
              <Suspense
                fallback={
                  <div className="flex h-full items-center justify-center gap-2 text-xs text-text-secondary">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    正在加载编辑器…
                  </div>
                }
              >
                <CodeMirrorTextEditor
                  value={content}
                  language={editorLanguageFor(entry.name)}
                  path={entry.path}
                  onChange={setContent}
                  onSave={() => void handleSave()}
                />
              </Suspense>
            )}
          </>
        )}

        {kind === 'image' && (
          <div className="workbench-scroll flex h-full items-center justify-center overflow-auto p-3">
            {liveUrl ? (
              <img
                src={liveUrl}
                alt={entry.name}
                onError={() => setError('无法加载图像')}
                className="max-h-full max-w-full rounded object-contain"
              />
            ) : (
              <p className="text-xs text-text-muted">Demo 模式未连接远端服务器，无法加载图像文件。</p>
            )}
          </div>
        )}

        {kind === 'audio' && (
          <div className="flex h-full items-center justify-center p-6">
            {liveUrl ? (
              <audio
                controls
                src={liveUrl}
                onError={() => setError('无法播放音频')}
                className="w-full max-w-xl"
              />
            ) : (
              <p className="text-xs text-text-muted">Demo 模式未连接远端服务器，无法播放音频文件。</p>
            )}
          </div>
        )}

        {kind === 'video' && (
          <div className="flex h-full items-center justify-center overflow-hidden bg-black">
            {liveUrl ? (
              <video
                controls
                src={liveUrl}
                onError={() => setError('无法播放视频')}
                className="max-h-full max-w-full"
              />
            ) : (
              <p className="px-3 py-10 text-center text-xs text-text-muted">
                Demo 模式未连接远端服务器，无法播放视频文件。
              </p>
            )}
          </div>
        )}

        {kind === 'pdf' && (
          <div className="h-full overflow-hidden">
            {liveUrl ? (
              <iframe src={liveUrl} title={entry.name} className="h-full w-full" />
            ) : (
              <p className="px-3 py-10 text-center text-xs text-text-muted">
                Demo 模式未连接远端服务器，无法预览 PDF 文件。
              </p>
            )}
          </div>
        )}

        {kind === 'unsupported' && (
          <div className="flex h-full items-center justify-center px-3">
            <p className="text-xs text-text-secondary">暂不支持预览该文件格式，可下载后在本地打开。</p>
          </div>
        )}

        {error && kind !== 'text' && (
          <div className="absolute bottom-3 left-3 right-3 rounded-md bg-danger-soft px-3 py-2 text-xs text-danger">
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
