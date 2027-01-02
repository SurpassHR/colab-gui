import { useEffect, useMemo, useState } from 'react';
import { Loader2, Power } from 'lucide-react';
import { ModalDialog } from '../components/ModalDialog';
import { useDemo } from '../demo/mockStore';
import { getPlatformBridge } from '../platform/bridge';
import { useT } from '../i18n';

interface QuitConfirmModalProps {
  open: boolean;
  onClose: () => void;
  onBeforeQuit?: () => void;
}

export function QuitConfirmModal({ open, onClose, onBeforeQuit }: QuitConfirmModalProps) {
  const t = useT();
  const { accounts, apiClient, stopSession, flushPersistedState } = useDemo();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sessions = useMemo(
    () =>
      accounts.flatMap((account) =>
        account.sessions.map((session) => ({
          key: `${account.id}::${session.name}`,
          accountId: account.id,
          sessionName: session.name,
          email: account.email,
          accelerator: session.accelerator,
          remoteOnly: Boolean(session.remoteOnly),
        })),
      ),
    [accounts],
  );

  useEffect(() => {
    if (open) {
      setSelected(new Set());
      setBusy(false);
      setError(null);
    }
  }, [open]);

  const toggle = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const cancelAndClose = () => {
    void getPlatformBridge().cancelQuit();
    onClose();
  };

  const confirmAndQuit = (stoppedTargets?: Array<{ accountId: string; sessionName: string }>) => {
    onBeforeQuit?.();
    flushPersistedState(stoppedTargets?.length ? { excludeSessions: stoppedTargets } : undefined);
    void getPlatformBridge().confirmQuit();
    onClose();
  };

  const stopAndQuit = async (
    targets: Array<{ accountId: string; sessionName: string }>,
  ) => {
    if (busy) return;
    if (targets.length === 0) {
      confirmAndQuit();
      return;
    }
    setBusy(true);
    setError(null);
    const failures: string[] = [];
    if (apiClient) {
      const results = await Promise.allSettled(
        targets.map((s) => apiClient.stopSession(s.accountId, s.sessionName)),
      );
      results.forEach((result, index) => {
        if (result.status === 'rejected') {
          failures.push(`${targets[index].sessionName}: ${String(result.reason)}`);
        }
      });
    } else {
      targets.forEach((s) => stopSession(s.accountId, s.sessionName));
    }
    if (failures.length > 0) {
      setError(t('modals.quitConfirm.partialCloseFailed', { failures: failures.join('；') }));
      setBusy(false);
      return;
    }
    confirmAndQuit(targets);
  };

  const allSelected = sessions.length > 0 && selected.size === sessions.length;
  const selectedSessions = sessions.filter((s) => selected.has(s.key));

  return (
    <ModalDialog
      open={open}
      title={t('modals.quitConfirm.title')}
      subtitle={
        sessions.length > 0
          ? t('modals.quitConfirm.subtitleWithSessions')
          : t('modals.quitConfirm.subtitleNoSessions')
      }
      onClose={cancelAndClose}
    >
      <div className="space-y-4">
        {sessions.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-text-secondary">
              <span>{t('modals.quitConfirm.runningSessions', { count: sessions.length })}</span>
              <button
                type="button"
                onClick={() =>
                  setSelected(
                    allSelected ? new Set() : new Set(sessions.map((s) => s.key)),
                  )
                }
                className="text-[11px] font-medium text-amber-accent hover:underline"
              >
                {allSelected ? t('modals.quitConfirm.deselectAll') : t('modals.quitConfirm.selectAll')}
              </button>
            </div>
            <div className="workbench-scroll max-h-64 space-y-2 overflow-y-auto">
              {sessions.map((session) => (
                <label
                  key={session.key}
                  className="flex cursor-pointer items-center gap-2.5 rounded-md bg-canvas/70 px-3 py-2 text-xs"
                >
                  <input
                    type="checkbox"
                    checked={selected.has(session.key)}
                    onChange={() => toggle(session.key)}
                    className="h-4 w-4 accent-amber-accent"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-text-primary">
                      {session.sessionName}
                    </div>
                    <div className="truncate text-[11px] text-text-muted">
                      {session.email} · {session.accelerator}
                      {session.remoteOnly ? ` · ${t('modals.quitConfirm.remoteOccupied')}` : ''}
                    </div>
                  </div>
                </label>
              ))}
            </div>
          </div>
        )}

        {error && (
          <div className="rounded-md bg-danger-soft px-3 py-2 text-[11.5px] text-danger">
            {error}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={cancelAndClose}
            className="h-8 rounded-md px-3 text-xs text-text-secondary transition-colors hover:bg-hover hover:text-text-primary disabled:opacity-50"
          >
            {t('modals.quitConfirm.cancel')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void stopAndQuit([])}
            className="h-8 rounded-md bg-raised px-3 text-xs font-medium text-text-secondary transition-colors hover:bg-hover hover:text-text-primary disabled:opacity-50"
          >
            {t('modals.quitConfirm.quitWithoutClosing')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void stopAndQuit(selectedSessions)}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-amber-soft px-3 text-xs font-medium text-amber-accent transition-colors hover:bg-amber-accent/25 disabled:opacity-50"
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Power className="h-3.5 w-3.5" />
            )}
            {selected.size > 0
              ? t('modals.quitConfirm.closeSelectedAndQuitCount', { count: selected.size })
              : t('modals.quitConfirm.closeSelectedAndQuit')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void stopAndQuit(sessions)}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-teal-soft px-3 text-xs font-semibold text-teal-accent transition-colors hover:bg-teal-accent/25 disabled:opacity-50"
          >
            {t('modals.quitConfirm.closeAllAndQuit')}
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}
