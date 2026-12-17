import { useEffect, useRef, type ReactNode } from 'react';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'primary' | 'danger';
  busy?: boolean;
  boundaryNotice?: string;
  children?: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
}

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/**
 * Accessible confirmation dialog with initial focus placement, focus trap,
 * Escape dismissal when idle, and focus restoration to the invoking control.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  tone = 'primary',
  busy = false,
  boundaryNotice = 'PARTSCOPE is decision support. It never certifies vehicle safety or approves engineering substitutions automatically.',
  children,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const priorFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;

    priorFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const dialogEl = dialogRef.current;
    const focusables = dialogEl
      ? Array.from(dialogEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
      : [];
    const initialTarget = focusables[0] ?? cancelBtnRef.current ?? dialogEl;
    initialTarget?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault();
        onCancel();
        return;
      }

      if (event.key !== 'Tab' || !dialogEl) return;
      const currentFocusables = Array.from(
        dialogEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
      );
      if (currentFocusables.length === 0) {
        event.preventDefault();
        dialogEl.focus();
        return;
      }

      const first = currentFocusables[0];
      const last = currentFocusables[currentFocusables.length - 1];
      const active = document.activeElement;

      if (event.shiftKey && (active === first || !dialogEl.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !dialogEl.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      const returnTarget = priorFocusRef.current;
      if (returnTarget && typeof returnTarget.focus === 'function' && returnTarget.isConnected) {
        returnTarget.focus();
      }
    };
  }, [open, busy, onCancel]);

  if (!open) return null;

  return (
    <div
      className="ps-dialog-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onCancel();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="ps-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ps-confirm-dialog-title"
        aria-describedby="ps-confirm-dialog-desc"
        tabIndex={-1}
      >
        <h2 id="ps-confirm-dialog-title" className="ps-dialog__title">
          {title}
        </h2>
        <p id="ps-confirm-dialog-desc" className="ps-state-block__message">
          {description}
        </p>
        {boundaryNotice && (
          <p className="ps-dialog__boundary">{boundaryNotice}</p>
        )}
        {children}
        <div className="ps-dialog__actions">
          <button
            ref={cancelBtnRef}
            type="button"
            className="ps-btn"
            onClick={onCancel}
            disabled={busy}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`ps-btn ${
              tone === 'danger' ? 'ps-btn-danger' : 'ps-btn-primary'
            }`}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? 'Submitting…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
