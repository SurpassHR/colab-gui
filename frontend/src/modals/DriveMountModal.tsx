import { CheckCircle2, ExternalLink, HardDrive, Loader2, Shield } from 'lucide-react';
import { ModalDialog } from '../components/ModalDialog';
import { useDemo } from '../demo/mockStore';
import { getPlatformBridge } from '../platform/bridge';
import { useT } from '../i18n';

export function DriveMountModal() {
  const t = useT();
  const { mountJob, confirmDriveMount, closeDriveMountModal } = useDemo();

  if (!mountJob) return null;

  const isAuthNeeded = mountJob.stage === 'auth_required';
  const isPropagating = mountJob.stage === 'propagating';
  const isMounted = mountJob.stage === 'mounted';

  const reopenAuth = () => {
    if (!mountJob.authUrl) return;
    void getPlatformBridge().openExternalUrl(mountJob.authUrl);
  };

  return (
    <ModalDialog
      open={Boolean(mountJob)}
      title={t('modals.driveMount.title', { session: mountJob.sessionName })}
      subtitle={t('modals.driveMount.subtitle', { email: mountJob.email })}
      onClose={closeDriveMountModal}
      widthClass="max-w-[600px]"
    >
      <div className="space-y-4">
        {/* Bound native Chrome profile banner */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-raised/70 px-3 py-2.5 text-xs">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-teal-accent" />
            <div>
              <div className="font-medium text-text-primary">{t('modals.driveMount.systemBrowserAuth')}</div>
              <div className="text-[11px] text-text-secondary">
                {t('modals.driveMount.mountPathLabel')}<code className="font-mono text-text-primary">{mountJob.mountPath}</code>
              </div>
            </div>
          </div>
          {mountJob.authUrl && (
            <button
              type="button"
              onClick={reopenAuth}
              className="inline-flex h-7 items-center gap-1 rounded-md bg-canvas px-2.5 text-[11px] text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
            >
              <ExternalLink className="h-3 w-3" />
              {t('modals.driveMount.reopenAuthPage')}
            </button>
          )}
        </div>

        {/* Simulated PTY log output */}
        <div className="workbench-scroll select-text max-h-44 overflow-y-auto rounded-lg bg-[#101318] p-3 font-mono text-[11px] leading-relaxed text-text-secondary">
          {mountJob.logs.map((line, idx) => (
            <div
              key={idx}
              className={
                line.startsWith('Mounted')
                  ? 'text-teal-accent'
                  : line.includes('REQUIRED')
                    ? 'text-amber-accent'
                    : ''
              }
            >
              {line}
            </div>
          ))}
        </div>

        {isMounted ? (
          <div className="flex items-center gap-2 rounded-md bg-teal-soft px-3 py-2 text-xs text-teal-accent">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{t('modals.driveMount.mountedDone', { path: mountJob.mountPath })}</span>
          </div>
        ) : mountJob.authUrl ? (
          <div className="flex items-center justify-between gap-2 text-[11.5px] text-text-secondary">
            <span>{t('modals.driveMount.authUrlLabel')}<code className="font-mono text-text-primary">{mountJob.authUrl.slice(0, 56)}…</code></span>
          </div>
        ) : null}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={closeDriveMountModal}
            className="h-8 rounded-md px-3 text-xs text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          >
            {isMounted ? t('modals.driveMount.done') : t('modals.driveMount.cancel')}
          </button>
          {isAuthNeeded && (
            <button
              type="button"
              onClick={confirmDriveMount}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-teal-accent px-3.5 text-xs font-semibold text-[#0d1514] transition-opacity hover:opacity-90"
            >
              <HardDrive className="h-3.5 w-3.5" />
              {t('modals.driveMount.continueMount')}
            </button>
          )}
          {isPropagating && (
            <button
              type="button"
              disabled
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-teal-accent/50 px-3.5 text-xs font-semibold text-[#0d1514]"
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {t('modals.driveMount.propagating')}
            </button>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
