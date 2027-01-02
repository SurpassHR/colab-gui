import { Download, ExternalLink, Loader2, RefreshCw, X } from 'lucide-react';
import type { UpdateStatus } from '../api/types';
import { useT } from '../i18n';

interface UpdatePromptProps {
  status: UpdateStatus | null;
  onUpdate: () => void;
  onOpenRelease: (url: string) => void;
  onDismiss: () => void;
  onRetry: () => void;
}

export function UpdatePrompt({
  status,
  onUpdate,
  onOpenRelease,
  onDismiss,
  onRetry,
}: UpdatePromptProps) {
  const t = useT();
  if (!status || status.state === 'not-available') return null;

  const normalizedReleaseName = status.state === 'available' ? (status.releaseName ?? '').trim() : '';
  const showReleaseName =
    status.state === 'available' &&
    Boolean(normalizedReleaseName) &&
    normalizedReleaseName !== status.version &&
    normalizedReleaseName !== `v${status.version}`;
  const manualDownloadOnly = status.state === 'available' && status.canAutoInstall === false;
  const releaseUrl =
    status.state === 'available' && status.releaseUrl
      ? status.releaseUrl
      : 'https://github.com/SurpassHR/colab-gui/releases/latest';

  return (
    <div className="fixed right-3 top-14 z-40 w-80 max-w-[calc(100vw-24px)] rounded-lg bg-raised p-3 shadow-2xl">
      {status.state === 'available' && (
        <div className="space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-text-primary">
              <Download className="h-4 w-4 text-teal-accent" />
              {t('modals.updatePrompt.newVersionAvailable', { version: status.version })}
            </div>
            <button
              type="button"
              onClick={onDismiss}
              aria-label={t('modals.updatePrompt.dismissAria')}
              className="rounded p-0.5 text-text-muted hover:bg-hover hover:text-text-primary"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {showReleaseName && (
            <div className="text-[11px] text-text-secondary">{normalizedReleaseName}</div>
          )}
          {status.releaseNotes && (
            <div className="workbench-scroll select-text max-h-28 overflow-y-auto whitespace-pre-wrap rounded-md bg-canvas/70 px-2.5 py-2 text-[11px] leading-relaxed text-text-secondary">
              {status.releaseNotes}
            </div>
          )}
          {manualDownloadOnly && (
            <div className="text-[11px] text-text-muted">
              {t('modals.updatePrompt.manualDownloadNotice')}
            </div>
          )}
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={onDismiss}
              className="h-7 rounded-md px-2.5 text-[11px] text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
            >
              {t('modals.updatePrompt.later')}
            </button>
            {manualDownloadOnly ? (
              <button
                type="button"
                onClick={() => onOpenRelease(releaseUrl)}
                className="inline-flex h-7 items-center gap-1 rounded-md bg-teal-soft px-2.5 text-[11px] font-medium text-teal-accent transition-colors hover:bg-teal-accent/25"
              >
                <ExternalLink className="h-3 w-3" />
                {t('modals.updatePrompt.goToDownload')}
              </button>
            ) : (
              <button
                type="button"
                onClick={onUpdate}
                className="inline-flex h-7 items-center gap-1 rounded-md bg-teal-soft px-2.5 text-[11px] font-medium text-teal-accent transition-colors hover:bg-teal-accent/25"
              >
                <Download className="h-3 w-3" />
                {t('modals.updatePrompt.updateNow')}
              </button>
            )}
          </div>
        </div>
      )}

      {status.state === 'downloading' && (
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-xs font-medium text-text-primary">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-accent" />
            {t('modals.updatePrompt.downloading', { percent: status.percent })}
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-canvas">
            <div
              className="h-full rounded-full bg-teal-accent transition-all duration-200"
              style={{ width: `${status.percent}%` }}
            />
          </div>
        </div>
      )}

      {status.state === 'downloaded' && (
        <div className="space-y-2">
          <div className="text-xs font-medium text-text-primary">
            {t('modals.updatePrompt.downloaded', { version: status.version })}
          </div>
          <div className="flex items-center gap-2 text-[11px] text-text-secondary">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-accent" />
            {t('modals.updatePrompt.restarting')}
          </div>
        </div>
      )}

      {status.state === 'error' && (
        <div className="space-y-2">
          <div className="text-xs font-medium text-danger">{t('modals.updatePrompt.updateFailed')}</div>
          <div className="break-all text-[11px] text-text-secondary">{status.message}</div>
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={onDismiss}
              className="h-7 rounded-md px-2.5 text-[11px] text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
            >
              {t('modals.updatePrompt.close')}
            </button>
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex h-7 items-center gap-1 rounded-md bg-teal-soft px-2.5 text-[11px] font-medium text-teal-accent transition-colors hover:bg-teal-accent/25"
            >
              <RefreshCw className="h-3 w-3" />
              {t('modals.updatePrompt.retry')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
