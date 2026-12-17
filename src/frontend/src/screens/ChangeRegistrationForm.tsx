import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ApiError } from '../../../shared/api';
import type { Assessment, EngineeringChange } from '../../../shared/types';
import { StateBlock } from '../components/StateBlock';
import { StatusBadge } from '../components/StatusBadge';
import type { PartscopeService } from '../services';

export interface ChangeRegistrationValues {
  supplier: string;
  changeReference: string;
  oldComponentId: string;
  proposedComponentId: string;
  summary: string;
  projectKey?: string;
}

const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,19}$/;

export type ChangeRegistrationErrors = Partial<
  Record<keyof ChangeRegistrationValues, string>
>;

export const EMPTY_REGISTRATION_VALUES: ChangeRegistrationValues = {
  supplier: '',
  changeReference: '',
  oldComponentId: '',
  proposedComponentId: '',
  summary: '',
  projectKey: '',
};

/**
 * Pure validation helper for supplier component change registration.
 */
export function validateChangeRegistration(
  values: ChangeRegistrationValues
): { valid: boolean; errors: ChangeRegistrationErrors } {
  const errors: ChangeRegistrationErrors = {};
  const supplier = values.supplier.trim();
  const changeReference = values.changeReference.trim();
  const oldComponentId = values.oldComponentId.trim();
  const proposedComponentId = values.proposedComponentId.trim();
  const summary = values.summary.trim();

  if (!supplier) {
    errors.supplier = 'Supplier name is required.';
  }
  if (!changeReference) {
    errors.changeReference = 'Change reference is required.';
  }
  if (!oldComponentId) {
    errors.oldComponentId = 'Old part ID or code is required.';
  }
  if (!proposedComponentId) {
    errors.proposedComponentId = 'Proposed part ID or code is required.';
  } else if (
    oldComponentId &&
    oldComponentId.toLowerCase() === proposedComponentId.toLowerCase()
  ) {
    errors.proposedComponentId =
      'Proposed part must differ from the old part.';
  }
  if (!summary) {
    errors.summary = 'Change summary is required.';
  }
  const normalizedProjectKey = (values.projectKey ?? '').trim().toUpperCase();
  if (normalizedProjectKey && !PROJECT_KEY_PATTERN.test(normalizedProjectKey)) {
    errors.projectKey =
      'Project key must be 1–20 uppercase letters, digits, or underscores starting with A–Z.';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  };
}

export async function submitChangeRegistration(
  service: PartscopeService,
  values: ChangeRegistrationValues
): Promise<
  | { kind: 'invalid'; errors: ChangeRegistrationErrors }
  | { kind: 'error'; error: ApiError }
  | { kind: 'ok'; change: EngineeringChange }
> {
  const validation = validateChangeRegistration(values);
  if (!validation.valid) {
    return { kind: 'invalid', errors: validation.errors };
  }

  const normalizedProjectKey = (values.projectKey ?? '').trim().toUpperCase();
  const res = await service.registerChange({
    supplier: values.supplier.trim(),
    changeReference: values.changeReference.trim(),
    oldComponentId: values.oldComponentId.trim(),
    proposedComponentId: values.proposedComponentId.trim(),
    summary: values.summary.trim(),
    ...(normalizedProjectKey ? { projectKey: normalizedProjectKey } : {}),
  });

  if (!res.ok || !res.data) {
    return {
      kind: 'error',
      error: res.error ?? {
        code: 'INTERNAL_ERROR',
        message: 'Unable to register engineering change.',
      },
    };
  }

  return { kind: 'ok', change: res.data.change };
}

export interface ChangeRegistrationFormProps {
  service: PartscopeService;
  initialValues?: ChangeRegistrationValues;
  initialErrors?: ChangeRegistrationErrors;
  onRegistered?: (change: EngineeringChange) => void;
  onAnalyzed?: (change: EngineeringChange, assessment: Assessment) => void;
  onOpenImpact?: (changeId: string) => void;
  onBackToCockpit?: () => void;
}

/**
 * Change Registration screen for registering a supplier component substitution
 * and optionally triggering deterministic impact analysis.
 */
export function ChangeRegistrationForm({
  service,
  initialValues = EMPTY_REGISTRATION_VALUES,
  initialErrors = {},
  onRegistered,
  onAnalyzed,
  onOpenImpact,
  onBackToCockpit,
}: ChangeRegistrationFormProps) {
  const [values, setValues] = useState<ChangeRegistrationValues>(initialValues);
  const [fieldErrors, setFieldErrors] =
    useState<ChangeRegistrationErrors>(initialErrors);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [apiError, setApiError] = useState<ApiError | null>(null);
  const [registeredChange, setRegisteredChange] =
    useState<EngineeringChange | null>(null);
  const [analyzing, setAnalyzing] = useState<boolean>(false);
  const [analysisResult, setAnalysisResult] = useState<Assessment | null>(null);
  const mountedRef = useRef<boolean>(true);
  const inFlightSubmitRef = useRef<boolean>(false);
  const inFlightAnalyzeRef = useRef<boolean>(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const updateField = (field: keyof ChangeRegistrationValues, next: string) => {
    const nextValues = { ...values, [field]: next };
    setValues(nextValues);
    if (fieldErrors[field] || field === 'oldComponentId' || field === 'proposedComponentId') {
      const checked = validateChangeRegistration(nextValues);
      setFieldErrors((prev) => ({
        ...prev,
        [field]: checked.errors[field],
        ...(field === 'oldComponentId' || field === 'proposedComponentId'
          ? { proposedComponentId: checked.errors.proposedComponentId }
          : {}),
      }));
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (inFlightSubmitRef.current || submitting) return;
    inFlightSubmitRef.current = true;
    setApiError(null);
    setSubmitting(true);

    try {
      const result = await submitChangeRegistration(service, values);
      if (!mountedRef.current) return;

      if (result.kind === 'invalid') {
        setFieldErrors(result.errors);
        return;
      }

      setFieldErrors({});
      if (result.kind === 'error') {
        setApiError(result.error);
        return;
      }

      setRegisteredChange(result.change);
      setAnalysisResult(null);
      onRegistered?.(result.change);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setApiError({
        code: 'INTERNAL_ERROR',
        message:
          err instanceof Error
            ? err.message
            : 'Unexpected error submitting change registration.',
      });
    } finally {
      inFlightSubmitRef.current = false;
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  const handleRunImpactAnalysis = async () => {
    if (!registeredChange || inFlightAnalyzeRef.current || analyzing) return;
    inFlightAnalyzeRef.current = true;
    setAnalyzing(true);
    setApiError(null);

    try {
      const res = await service.analyzeChange({ changeId: registeredChange.id });
      if (!mountedRef.current) return;

      if (!res.ok || !res.data) {
        setApiError(
          res.error ?? {
            code: 'INTERNAL_ERROR',
            message: 'Impact analysis failed.',
          }
        );
        return;
      }

      setRegisteredChange(res.data.change);
      setAnalysisResult(res.data.assessment);
      onAnalyzed?.(res.data.change, res.data.assessment);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setApiError({
        code: 'INTERNAL_ERROR',
        message:
          err instanceof Error ? err.message : 'Unexpected error running analysis.',
      });
    } finally {
      inFlightAnalyzeRef.current = false;
      if (mountedRef.current) {
        setAnalyzing(false);
      }
    }
  };

  const applySample = (
    sample: ChangeRegistrationValues
  ) => {
    setValues(sample);
    setFieldErrors({});
    setApiError(null);
    setRegisteredChange(null);
    setAnalysisResult(null);
  };

  return (
    <section className="ps-card" aria-label="Change Registration">
      <div className="ps-section-header">
        <div>
          <h2 className="ps-section-header__title">Register Supplier Change</h2>
          <p className="ps-section-header__desc">
            Submit a synthetic component change notice to run deterministic impact and evidence analysis.
          </p>
        </div>
        {onBackToCockpit && (
          <button type="button" className="ps-btn" onClick={onBackToCockpit}>
            Back to Cockpit
          </button>
        )}
      </div>

      <div className="ps-row-actions" style={{ marginBottom: '14px' }}>
        <button
          type="button"
          className="ps-btn"
          onClick={() =>
            applySample({
              supplier: 'Kestrel Connect Systems',
              changeReference: 'PCN-2026-204B-NEW',
              oldComponentId: 'P-204',
              proposedComponentId: 'P-204B',
              summary:
                'Replacement connector P-204B with updated housing retention latch.',
            })
          }
        >
          Fill P-204 → P-204B example
        </button>
        <button
          type="button"
          className="ps-btn"
          onClick={() =>
            applySample({
              supplier: 'Meridian Fasteners',
              changeReference: 'PCN-2026-999B-NEW',
              oldComponentId: 'P-999',
              proposedComponentId: 'P-999B',
              summary:
                'Surface finish revision on isolated bracket clip P-999 (no-impact check).',
            })
          }
        >
          Fill P-999 → P-999B (no-impact) example
        </button>
      </div>

      {apiError && (
        <div style={{ marginBottom: '14px' }}>
          <StateBlock kind="error" error={apiError} />
        </div>
      )}

      <form className="ps-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
        <div className="ps-form-grid">
          <div className="ps-field">
            <label className="ps-field__label" htmlFor="reg-supplier">
              Supplier *
            </label>
            <input
              id="reg-supplier"
              name="supplier"
              type="text"
              className="ps-input"
              value={values.supplier}
              onChange={(e) => updateField('supplier', e.target.value)}
              aria-invalid={Boolean(fieldErrors.supplier)}
              aria-describedby={
                fieldErrors.supplier ? 'reg-supplier-error' : undefined
              }
              placeholder="e.g. Kestrel Connect Systems"
            />
            {fieldErrors.supplier && (
              <p id="reg-supplier-error" className="ps-field__error" role="alert">
                {fieldErrors.supplier}
              </p>
            )}
          </div>

          <div className="ps-field">
            <label className="ps-field__label" htmlFor="reg-change-reference">
              Change reference *
            </label>
            <input
              id="reg-change-reference"
              name="changeReference"
              type="text"
              className="ps-input"
              value={values.changeReference}
              onChange={(e) => updateField('changeReference', e.target.value)}
              aria-invalid={Boolean(fieldErrors.changeReference)}
              aria-describedby={
                fieldErrors.changeReference
                  ? 'reg-change-reference-error'
                  : undefined
              }
              placeholder="e.g. PCN-2026-204B"
            />
            {fieldErrors.changeReference && (
              <p
                id="reg-change-reference-error"
                className="ps-field__error"
                role="alert"
              >
                {fieldErrors.changeReference}
              </p>
            )}
          </div>
        </div>

        <div className="ps-form-grid">
          <div className="ps-field">
            <label className="ps-field__label" htmlFor="reg-old-part">
              Old part *
            </label>
            <input
              id="reg-old-part"
              name="oldComponentId"
              type="text"
              className="ps-input ps-mono"
              value={values.oldComponentId}
              onChange={(e) => updateField('oldComponentId', e.target.value)}
              aria-invalid={Boolean(fieldErrors.oldComponentId)}
              aria-describedby={
                fieldErrors.oldComponentId
                  ? 'reg-old-part-error reg-old-part-hint'
                  : 'reg-old-part-hint'
              }
              placeholder="e.g. P-204 or P-999"
            />
            <span id="reg-old-part-hint" className="ps-field__hint">
              Enter component code or ID (synthetic demo parts: P-204, P-999).
            </span>
            {fieldErrors.oldComponentId && (
              <p id="reg-old-part-error" className="ps-field__error" role="alert">
                {fieldErrors.oldComponentId}
              </p>
            )}
          </div>

          <div className="ps-field">
            <label className="ps-field__label" htmlFor="reg-proposed-part">
              Proposed part *
            </label>
            <input
              id="reg-proposed-part"
              name="proposedComponentId"
              type="text"
              className="ps-input ps-mono"
              value={values.proposedComponentId}
              onChange={(e) => updateField('proposedComponentId', e.target.value)}
              aria-invalid={Boolean(fieldErrors.proposedComponentId)}
              aria-describedby={
                fieldErrors.proposedComponentId
                  ? 'reg-proposed-part-error reg-proposed-part-hint'
                  : 'reg-proposed-part-hint'
              }
              placeholder="e.g. P-204B or P-999B"
            />
            <span id="reg-proposed-part-hint" className="ps-field__hint">
              Must differ from old part (synthetic replacements: P-204B, P-999B).
            </span>
            {fieldErrors.proposedComponentId && (
              <p
                id="reg-proposed-part-error"
                className="ps-field__error"
                role="alert"
              >
                {fieldErrors.proposedComponentId}
              </p>
            )}
          </div>
        </div>

        <div className="ps-field">
          <label className="ps-field__label" htmlFor="reg-project-key">
            Target Jira project key (optional)
          </label>
          <input
            id="reg-project-key"
            name="projectKey"
            type="text"
            className="ps-input ps-mono"
            style={{ maxWidth: '320px' }}
            value={values.projectKey ?? ''}
            onChange={(e) => updateField('projectKey', e.target.value.toUpperCase())}
            aria-invalid={Boolean(fieldErrors.projectKey)}
            aria-describedby={
              fieldErrors.projectKey
                ? 'reg-project-key-error reg-project-key-hint'
                : 'reg-project-key-hint'
            }
            placeholder="e.g. ENG, KAN"
          />
          <span id="reg-project-key-hint" className="ps-field__hint">
            Leave blank to specify an existing Jira project key later in Decision Room.
          </span>
          {fieldErrors.projectKey && (
            <p id="reg-project-key-error" className="ps-field__error" role="alert">
              {fieldErrors.projectKey}
            </p>
          )}
        </div>

        <div className="ps-field">
          <label className="ps-field__label" htmlFor="reg-summary">
            Summary *
          </label>
          <textarea
            id="reg-summary"
            name="summary"
            rows={3}
            className="ps-textarea"
            value={values.summary}
            onChange={(e) => updateField('summary', e.target.value)}
            aria-invalid={Boolean(fieldErrors.summary)}
            aria-describedby={
              fieldErrors.summary ? 'reg-summary-error' : undefined
            }
            placeholder="Describe the supplier component change and technical context."
          />
          {fieldErrors.summary && (
            <p id="reg-summary-error" className="ps-field__error" role="alert">
              {fieldErrors.summary}
            </p>
          )}
        </div>

        <div className="ps-row-actions">
          <button
            type="submit"
            className="ps-btn ps-btn-primary"
            disabled={submitting}
          >
            {submitting ? 'Registering…' : 'Register change'}
          </button>
        </div>
      </form>

      {registeredChange && (
        <div
          className="ps-success-banner"
          role="status"
          style={{ marginTop: '18px' }}
        >
          <div className="ps-finding-row__header">
            <strong>
              Registered {registeredChange.changeReference} ({registeredChange.id})
            </strong>
            <StatusBadge status={registeredChange.status} prefix="Change status" />
          </div>
          <p className="ps-state-block__message">
            Substitution: <span className="ps-mono">{registeredChange.oldComponentId}</span>{' '}
            → <span className="ps-mono">{registeredChange.proposedComponentId}</span>
          </p>

          {!analysisResult ? (
            <div className="ps-row-actions">
              <button
                type="button"
                className="ps-btn ps-btn-primary"
                disabled={analyzing}
                onClick={() => void handleRunImpactAnalysis()}
              >
                {analyzing ? 'Running impact analysis…' : 'Run impact analysis'}
              </button>
            </div>
          ) : (
            <div>
              <p className="ps-state-block__message">
                <strong>Analysis complete:</strong>{' '}
                {analysisResult.summaryCounts.totalFindings} downstream finding(s) ·{' '}
                {analysisResult.summaryCounts.evidenceGapCount} evidence gap(s).
              </p>
              {analysisResult.findings.length === 0 && (
                <p className="ps-state-block__message">
                  No downstream dependencies detected for this part.
                </p>
              )}
              {onOpenImpact && (
                <div className="ps-row-actions" style={{ marginTop: '8px' }}>
                  <button
                    type="button"
                    className="ps-btn ps-btn-primary"
                    onClick={() => onOpenImpact(registeredChange.id)}
                  >
                    Open Impact Explorer
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
