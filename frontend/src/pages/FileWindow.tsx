import type { FileEntry } from '../api/types';
import { DemoProvider } from '../demo/mockStore';
import { useT } from '../i18n';
import { FilePreviewPanel } from '../panels/FilePreviewPanel';

function parseEntry(params: URLSearchParams): FileEntry | null {
  const path = params.get('path') ?? '';
  const name = params.get('name') || path.split('/').pop() || '';
  if (!path || !name) return null;
  const sizeRaw = params.get('size');
  const size = sizeRaw !== null && sizeRaw !== '' ? Number(sizeRaw) : undefined;
  return {
    name,
    path,
    type: 'file',
    ...(size !== undefined && Number.isFinite(size) ? { size } : {}),
    ...(params.get('modifiedAt') ? { modifiedAt: params.get('modifiedAt') ?? undefined } : {}),
  };
}

export function FileWindow() {
  const t = useT();
  const params = new URLSearchParams(window.location.search);
  const accountId = params.get('accountId') ?? '';
  const sessionName = params.get('sessionName') ?? '';
  const entry = parseEntry(params);
  const isMac = /Mac/i.test(navigator.platform);

  return (
    <DemoProvider>
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#101318] text-text-primary">
        <div
          className={`app-drag flex h-8 shrink-0 items-center gap-3 border-b border-[#252c38] bg-[#151920] text-[11px] text-text-muted ${
            isMac ? 'pl-20' : 'pl-3'
          } pr-3`}
        >
          <span className="truncate font-mono text-text-secondary">{entry?.name ?? t('panels.fileWindow.title')}</span>
          {entry && <span className="truncate font-mono">{entry.path}</span>}
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">
          {entry && accountId && sessionName ? (
            <FilePreviewPanel entry={entry} accountId={accountId} sessionName={sessionName} />
          ) : (
            <div className="flex h-full items-center justify-center px-4 text-xs text-text-muted">
              {t('panels.fileWindow.missingParams')}
            </div>
          )}
        </div>
      </div>
    </DemoProvider>
  );
}
