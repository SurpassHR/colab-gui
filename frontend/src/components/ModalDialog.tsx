import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { useT } from '../i18n';

interface ModalDialogProps {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
  widthClass?: string;
  wide?: boolean;
}

export function ModalDialog({
  open,
  title,
  subtitle,
  onClose,
  children,
  widthClass,
  wide = false,
}: ModalDialogProps) {
  const t = useT();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = React.useId();

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  // Light-dismiss fallback for browsers without native closedby support
  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if ('closedBy' in HTMLDialogElement.prototype) return;

    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        el.close();
      }
      pressedOutside = false;
    };
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointerup', onUp);
    return () => {
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointerup', onUp);
    };
  }, []);

  const handleClose = () => {
    const el = dialogRef.current;
    if (el) el.returnValue = '';
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onClose={handleClose}
      {...({ closedby: 'any' } as Record<string, string>)}
      className={`colab-dialog ${wide ? 'colab-dialog-wide' : ''} ${widthClass ?? ''}`}
    >
      <div className="flex items-start justify-between gap-4 rounded-t-[10px] bg-[#151920] px-5 py-4">
        <div className="min-w-0">
          <h1 id={titleId} className="text-[15px] font-semibold text-text-primary leading-snug">
            {title}
          </h1>
          {subtitle && <p className="mt-1 text-xs text-text-secondary">{subtitle}</p>}
        </div>
        <button
          type="button"
          onClick={() => dialogRef.current?.close()}
          aria-label={t('modals.dialog.close')}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-hover hover:text-text-primary focus-visible:outline-2 focus-visible:outline-amber-accent"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="px-5 py-4">{children}</div>
    </dialog>
  );
}
