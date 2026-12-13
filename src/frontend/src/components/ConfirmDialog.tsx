import { useEffect, type ReactNode } from 'react';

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

/**
 * Accessible confirmation dialog for human-gated remediation approval,
 * rejection, and Jira issue creation confirmation.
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
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, busy, onCancel]);

  if (!open) return null;

  return (
    <div className="ps-dialog-backdrop" role="presentation">
      <div
        className="ps-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ps-confirm-dialog-title"
        aria-describedby="ps-confirm-dialog-desc"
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
