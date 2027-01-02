import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { ModalDialog } from '../components/ModalDialog';
import { useT } from '../i18n';

interface NewFolderModalProps {
  open: boolean;
  parentPath: string;
  onClose: () => void;
  onCreate: (name: string) => Promise<void> | void;
}

export function NewFolderModal({ open, parentPath, onClose, onCreate }: NewFolderModalProps) {
  const t = useT();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setName('');
      setError(null);
      setBusy(false);
    }
  }, [open]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = name.trim();
    if (!clean) {
      setError(t('modals.newFolder.nameRequired'));
      return;
    }
    if (clean === '.' || clean === '..' || clean.includes('/')) {
      setError(t('modals.newFolder.invalidName'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onCreate(clean);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      title={t('modals.newFolder.title')}
      subtitle={t('modals.newFolder.subtitle', { path: parentPath })}
      onClose={onClose}
    >
      <form onSubmit={(e) => void submit(e)} className="space-y-3">
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-text-secondary">{t('modals.newFolder.nameLabel')}</label>
          <input
            autoFocus
            type="text"
            value={name}
            disabled={busy}
            onChange={(e) => {
              setName(e.target.value);
              if (error) setError(null);
            }}
            placeholder={t('modals.newFolder.namePlaceholder')}
            className="h-9 w-full rounded-md bg-canvas px-3 font-mono text-xs text-text-primary focus:bg-raised focus:outline-none"
          />
        </div>
        {error && (
          <div role="alert" className="rounded-md bg-red-500/10 px-3 py-2 text-xs text-red-400">
            {error}
          </div>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="h-8 rounded-md px-3 text-xs text-text-secondary transition-colors hover:bg-hover hover:text-text-primary disabled:opacity-50"
          >
            {t('modals.newFolder.cancel')}
          </button>
          <button
            type="submit"
            disabled={busy}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-amber-accent px-3.5 text-xs font-semibold text-[#111419] transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {t('modals.newFolder.create')}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
