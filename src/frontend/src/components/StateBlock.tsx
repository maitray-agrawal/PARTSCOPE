import type { ApiError } from '../../../shared/api';
import { describeApiError } from '../utils/assessmentSelectors';

export type StateBlockKind = 'loading' | 'empty' | 'error';

export interface StateBlockProps {
  kind: StateBlockKind;
  title?: string;
  message?: string;
  error?: ApiError;
  actionLabel?: string;
  onAction?: () => void;
}

/**
 * Reusable accessible state container for loading, empty, and error/permission states.
 */
export function StateBlock({
  kind,
  title,
  message,
  error,
  actionLabel,
  onAction,
}: StateBlockProps) {
  if (kind === 'loading') {
    return (
      <section
        className="ps-state-block"
        role="status"
        aria-live="polite"
        aria-busy="true"
      >
        <h3 className="ps-state-block__title">{title ?? 'Loading PARTSCOPE data…'}</h3>
        <p className="ps-state-block__message">
          {message ?? 'Retrieving deterministic assessment and evidence records.'}
        </p>
      </section>
    );
  }

  if (kind === 'error') {
    const described = describeApiError(error);
    return (
      <section className="ps-state-block ps-state-block--error" role="alert">
        <div className="ps-state-block__code">[{error?.code ?? described.code}]</div>
        <h3 className="ps-state-block__title">{title ?? described.title}</h3>
        <p className="ps-state-block__message">{message ?? described.message}</p>
        {onAction && (
          <div>
            <button type="button" className="ps-btn" onClick={onAction}>
              {actionLabel ?? 'Retry'}
            </button>
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="ps-state-block ps-state-block--empty" role="status">
      <h3 className="ps-state-block__title">{title ?? 'No records available'}</h3>
      <p className="ps-state-block__message">
        {message ?? 'Select or register an engineering change to begin assessment.'}
      </p>
      {onAction && actionLabel && (
        <div>
          <button type="button" className="ps-btn ps-btn-primary" onClick={onAction}>
            {actionLabel}
          </button>
        </div>
      )}
    </section>
  );
}
