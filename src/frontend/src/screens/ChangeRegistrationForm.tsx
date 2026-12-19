import { useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  ApiError,
  LiveJiraProjectSummary,
  LivePartCandidate,
  ScanLiveProjectRequest,
  ScanLiveProjectResponse,
  SeedLiveSampleDataResponse,
} from '../../../shared/api';
import {
  DEFAULT_LIVE_MAX_DEPTH,
  DEMO_CHANGE_PRESETS,
  LIVE_SAMPLE_ISSUE_BLUEPRINTS,
} from '../../../shared/constants';
import type {
  AnalysisDataMode,
  Assessment,
  EngineeringChange,
} from '../../../shared/types';
import { ConfirmDialog } from '../components/ConfirmDialog';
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
  values: ChangeRegistrationValues,
  options?: { requireProjectKey?: boolean }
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
  if (options?.requireProjectKey && !normalizedProjectKey) {
    errors.projectKey = 'Select or enter an accessible Jira project key first.';
  } else if (
    normalizedProjectKey &&
    !PROJECT_KEY_PATTERN.test(normalizedProjectKey)
  ) {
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

export async function submitLiveChangeRegistration(
  service: PartscopeService,
  values: ChangeRegistrationValues,
  options?: {
    maxDepth?: number;
    partNumberPattern?: string;
    forceRefresh?: boolean;
  }
): Promise<
  | { kind: 'invalid'; errors: ChangeRegistrationErrors }
  | { kind: 'error'; error: ApiError }
  | { kind: 'ok'; change: EngineeringChange }
> {
  const validation = validateChangeRegistration(values, {
    requireProjectKey: true,
  });
  if (!validation.valid) {
    return { kind: 'invalid', errors: validation.errors };
  }

  const normalizedProjectKey = (values.projectKey ?? '').trim().toUpperCase();
  const trimmedPattern = options?.partNumberPattern?.trim();
  const res = await service.registerLiveChange({
    projectKey: normalizedProjectKey,
    supplier: values.supplier.trim(),
    changeReference: values.changeReference.trim(),
    oldComponentId: values.oldComponentId.trim(),
    proposedComponentId: values.proposedComponentId.trim(),
    summary: values.summary.trim(),
    ...(options?.maxDepth !== undefined ? { maxDepth: options.maxDepth } : {}),
    ...(trimmedPattern ? { partNumberPattern: trimmedPattern } : {}),
    ...(options?.forceRefresh ? { forceRefresh: true } : {}),
  });

  if (!res.ok || !res.data) {
    return {
      kind: 'error',
      error: res.error ?? {
        code: 'INTERNAL_ERROR',
        message: 'Unable to register live Jira engineering change.',
      },
    };
  }

  return { kind: 'ok', change: res.data.change };
}

export interface ChangeRegistrationFormProps {
  service: PartscopeService;
  dataMode?: AnalysisDataMode;
  onChangeDataMode?: (mode: AnalysisDataMode) => void;
  projects?: LiveJiraProjectSummary[];
  hostProjectKey?: string | null;
  loadingProjects?: boolean;
  projectsError?: ApiError | null;
  onReloadProjects?: () => void;
  scanResult?: ScanLiveProjectResponse | null;
  scanResultsByProject?: Record<string, ScanLiveProjectResponse>;
  scanningProject?: boolean;
  scanError?: ApiError | null;
  onSelectProjectKey?: (projectKey: string) => void;
  onScanProject?: (req: ScanLiveProjectRequest) => Promise<void> | void;
  initialValues?: ChangeRegistrationValues;
  initialErrors?: ChangeRegistrationErrors;
  onRegistered?: (change: EngineeringChange) => void;
  onAnalyzed?: (change: EngineeringChange, assessment: Assessment) => void;
  onOpenImpact?: (changeId: string) => void;
  onBackToCockpit?: () => void;
}

/**
 * Change Registration screen: supports both LIVE Jira project scanning
 * (Steps 1 & 2) and DEMO (Seeded Data) component presets without blurring them.
 */
export function ChangeRegistrationForm({
  service,
  dataMode = 'DEMO',
  onChangeDataMode,
  projects = [],
  hostProjectKey = null,
  loadingProjects = false,
  projectsError = null,
  onReloadProjects,
  scanResult = null,
  scanResultsByProject = {},
  scanningProject = false,
  scanError = null,
  onSelectProjectKey,
  onScanProject,
  initialValues = EMPTY_REGISTRATION_VALUES,
  initialErrors = {},
  onRegistered,
  onAnalyzed,
  onOpenImpact,
  onBackToCockpit,
}: ChangeRegistrationFormProps) {
  const [values, setValues] = useState<ChangeRegistrationValues>(() => ({
    ...initialValues,
    projectKey:
      initialValues.projectKey ||
      (dataMode === 'LIVE' ? hostProjectKey || projects[0]?.key || '' : ''),
  }));
  const [fieldErrors, setFieldErrors] =
    useState<ChangeRegistrationErrors>(initialErrors);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [apiError, setApiError] = useState<ApiError | null>(null);
  const [registeredChange, setRegisteredChange] =
    useState<EngineeringChange | null>(null);
  const [analyzing, setAnalyzing] = useState<boolean>(false);
  const [analysisResult, setAnalysisResult] = useState<Assessment | null>(null);

  const [maxDepth, setMaxDepth] = useState<number>(DEFAULT_LIVE_MAX_DEPTH);
  const [partNumberPattern, setPartNumberPattern] = useState<string>('');
  const [candidateFilter, setCandidateFilter] = useState<string>('');
  const [localScanResultsByProject, setLocalScanResultsByProject] = useState<
    Record<string, ScanLiveProjectResponse>
  >({});
  const [localScanning, setLocalScanning] = useState<boolean>(false);
  const [localScanError, setLocalScanError] = useState<ApiError | null>(null);
  const [seedModalOpen, setSeedModalOpen] = useState<boolean>(false);
  const [seedingSample, setSeedingSample] = useState<boolean>(false);
  const [seedResult, setSeedResult] = useState<SeedLiveSampleDataResponse | null>(
    null
  );
  const [seedError, setSeedError] = useState<ApiError | null>(null);
  const [scanningAndAnalyzingSample, setScanningAndAnalyzingSample] =
    useState<boolean>(false);

  const mountedRef = useRef<boolean>(true);
  const inFlightSubmitRef = useRef<boolean>(false);
  const inFlightAnalyzeRef = useRef<boolean>(false);
  const inFlightSeedRef = useRef<boolean>(false);
  const inFlightSeedAnalyzeRef = useRef<boolean>(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (scanResult?.project.key) {
      setLocalScanResultsByProject((prev) => ({
        ...prev,
        [scanResult.project.key]: scanResult,
      }));
    }
  }, [scanResult]);

  useEffect(() => {
    if (
      dataMode === 'LIVE' &&
      !values.projectKey &&
      (hostProjectKey || projects[0]?.key)
    ) {
      setValues((prev) => ({
        ...prev,
        projectKey: hostProjectKey || projects[0]?.key || '',
      }));
    }
  }, [dataMode, hostProjectKey, projects, values.projectKey]);

  const normalizedActiveProjectKey = (values.projectKey ?? '').trim().toUpperCase();
  const matchedExternalScan =
    (normalizedActiveProjectKey
      ? scanResultsByProject[normalizedActiveProjectKey]
      : undefined) ??
    (scanResult && scanResult.project.key.toUpperCase() === normalizedActiveProjectKey
      ? scanResult
      : null);
  const matchedLocalScan =
    normalizedActiveProjectKey
      ? localScanResultsByProject[normalizedActiveProjectKey] ?? null
      : null;

  const effectiveScan = matchedExternalScan ?? matchedLocalScan;
  const effectiveScanning = scanningProject || localScanning;
  const effectiveScanError = scanError ?? localScanError;

  const updateField = (field: keyof ChangeRegistrationValues, next: string) => {
    if (field === 'projectKey' && dataMode === 'LIVE') {
      const nextProjUpper = next.trim().toUpperCase();
      const prevProjUpper = (values.projectKey ?? '').trim().toUpperCase();
      if (nextProjUpper !== prevProjUpper) {
        onSelectProjectKey?.(nextProjUpper);
        setLocalScanError(null);
        setCandidateFilter('');
        setRegisteredChange(null);
        setAnalysisResult(null);
        setSeedModalOpen(false);
        setSeedResult(null);
        setSeedError(null);
        setValues((prev) => ({
          ...prev,
          projectKey: next,
          oldComponentId: '',
        }));
        setFieldErrors((prev) => ({
          ...prev,
          projectKey: undefined,
          oldComponentId: undefined,
        }));
        return;
      }
    }

    const nextValues = { ...values, [field]: next };
    setValues(nextValues);
    if (
      fieldErrors[field] ||
      field === 'oldComponentId' ||
      field === 'proposedComponentId'
    ) {
      const checked = validateChangeRegistration(nextValues, {
        requireProjectKey: dataMode === 'LIVE',
      });
      setFieldErrors((prev) => ({
        ...prev,
        [field]: checked.errors[field],
        ...(field === 'oldComponentId' || field === 'proposedComponentId'
          ? { proposedComponentId: checked.errors.proposedComponentId }
          : {}),
      }));
    }
  };

  const handleScanProject = async (forceRefresh = false) => {
    const projectKey = (values.projectKey ?? '').trim().toUpperCase();
    if (!PROJECT_KEY_PATTERN.test(projectKey)) {
      setFieldErrors((prev) => ({
        ...prev,
        projectKey:
          'Enter a valid uppercase Jira project key (e.g. ENG, PSQA) before scanning.',
      }));
      return;
    }

    setFieldErrors((prev) => ({ ...prev, projectKey: undefined }));
    const req: ScanLiveProjectRequest = {
      projectKey,
      forceRefresh,
      ...(partNumberPattern.trim()
        ? { partNumberPattern: partNumberPattern.trim() }
        : {}),
    };

    if (onScanProject) {
      await onScanProject(req);
      return;
    }

    setLocalScanning(true);
    setLocalScanError(null);
    try {
      const res = await service.scanLiveProject(req);
      if (!mountedRef.current) return;
      if (!res.ok || !res.data) {
        setLocalScanError(
          res.error ?? {
            code: 'JIRA_API_ERROR',
            message: 'Unable to scan Jira project.',
          }
        );
        return;
      }
      const scanned = res.data;
      setLocalScanResultsByProject((prev) => ({
        ...prev,
        [scanned.project.key]: scanned,
      }));
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setLocalScanError({
        code: 'INTERNAL_ERROR',
        message:
          err instanceof Error
            ? err.message
            : 'Unexpected error scanning Jira project.',
      });
    } finally {
      if (mountedRef.current) {
        setLocalScanning(false);
      }
    }
  };

  const handleOpenSeedConfirm = () => {
    const projectKey = (values.projectKey ?? '').trim().toUpperCase();
    if (!PROJECT_KEY_PATTERN.test(projectKey)) {
      setFieldErrors((prev) => ({
        ...prev,
        projectKey:
          'Enter a valid uppercase Jira project key (e.g. ENG, PSQA) before creating sample data.',
      }));
      return;
    }
    setFieldErrors((prev) => ({ ...prev, projectKey: undefined }));
    setSeedError(null);
    setSeedModalOpen(true);
  };

  const handleConfirmSeedSample = async () => {
    if (inFlightSeedRef.current || seedingSample) return;
    if (!service.seedLiveSampleData) {
      setSeedModalOpen(false);
      setSeedError({
        code: 'INTERNAL_ERROR',
        message: 'Sample data creation is unavailable in the current service adapter.',
      });
      return;
    }

    const projectKey = (values.projectKey ?? '').trim().toUpperCase();
    inFlightSeedRef.current = true;
    setSeedingSample(true);
    setSeedError(null);
    try {
      const res = await service.seedLiveSampleData({ projectKey });
      if (!mountedRef.current) return;
      setSeedModalOpen(false);
      if (!res.ok || !res.data) {
        setSeedError(
          res.error ?? {
            code: 'JIRA_API_ERROR',
            message: 'Unable to create sample engineering data in Jira.',
          }
        );
        return;
      }
      setSeedResult(res.data);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setSeedModalOpen(false);
      setSeedError({
        code: 'INTERNAL_ERROR',
        message:
          err instanceof Error
            ? err.message
            : 'Unexpected error creating sample engineering data.',
      });
    } finally {
      inFlightSeedRef.current = false;
      if (mountedRef.current) {
        setSeedingSample(false);
      }
    }
  };

  const handleScanAndAnalyzeSample = async () => {
    if (inFlightSeedAnalyzeRef.current || scanningAndAnalyzingSample || !seedResult) {
      return;
    }
    const projectKey = seedResult.project.key;
    const rootIssueKey = seedResult.rootIssueKey;
    if (!rootIssueKey) {
      setApiError({
        code: 'VALIDATION_ERROR',
        message: 'No sample root component key was available to analyze.',
      });
      return;
    }

    inFlightSeedAnalyzeRef.current = true;
    setScanningAndAnalyzingSample(true);
    setApiError(null);
    try {
      if (onScanProject) {
        await onScanProject({ projectKey, forceRefresh: true });
      } else {
        const scanRes = await service.scanLiveProject({
          projectKey,
          forceRefresh: true,
        });
        if (!mountedRef.current) return;
        if (!scanRes.ok || !scanRes.data) {
          setLocalScanError(
            scanRes.error ?? {
              code: 'JIRA_API_ERROR',
              message: 'Unable to scan seeded sample Jira project.',
            }
          );
          return;
        }
        const scanned = scanRes.data;
        setLocalScanResultsByProject((prev) => ({
          ...prev,
          [scanned.project.key]: scanned,
        }));
      }

      if (!mountedRef.current) return;
      const sampleValues: ChangeRegistrationValues = {
        projectKey,
        changeReference: 'PCN-SAMPLE-BRK204',
        supplier: 'Apex Sample Systems',
        oldComponentId: rootIssueKey,
        proposedComponentId: 'BRK-204B',
        summary: `Assess sample engineering change BRK-204 (${rootIssueKey}) -> BRK-204B (sample data).`,
      };
      setValues(sampleValues);
      setFieldErrors({});

      const regResult = await submitLiveChangeRegistration(service, sampleValues, {
        maxDepth,
        partNumberPattern: partNumberPattern.trim() || undefined,
      });
      if (!mountedRef.current) return;
      if (regResult.kind === 'invalid') {
        setFieldErrors(regResult.errors);
        return;
      }
      if (regResult.kind === 'error') {
        setApiError(regResult.error);
        return;
      }

      const registered = regResult.change;
      setRegisteredChange(registered);
      setAnalysisResult(null);
      onRegistered?.(registered);

      const analyzeRes = await service.analyzeChange({
        changeId: registered.id,
      });
      if (!mountedRef.current) return;
      if (!analyzeRes.ok || !analyzeRes.data) {
        setApiError(
          analyzeRes.error ?? {
            code: 'INTERNAL_ERROR',
            message: 'Registered sample change, but impact analysis failed.',
          }
        );
        return;
      }

      setRegisteredChange(analyzeRes.data.change);
      setAnalysisResult(analyzeRes.data.assessment);
      onAnalyzed?.(analyzeRes.data.change, analyzeRes.data.assessment);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setApiError({
        code: 'INTERNAL_ERROR',
        message:
          err instanceof Error
            ? err.message
            : 'Unexpected error scanning and analyzing sample data.',
      });
    } finally {
      inFlightSeedAnalyzeRef.current = false;
      if (mountedRef.current) {
        setScanningAndAnalyzingSample(false);
      }
    }
  };

  const handlePickCandidate = (candidate: LivePartCandidate) => {
    setValues((prev) => {
      const next: ChangeRegistrationValues = {
        ...prev,
        oldComponentId: candidate.id,
        changeReference: prev.changeReference.trim()
          ? prev.changeReference
          : `ECN-${candidate.code}`,
        summary: prev.summary.trim()
          ? prev.summary
          : `Assess engineering impact of changing ${candidate.code} (${candidate.name}) in Jira project ${
              (prev.projectKey ?? '').trim().toUpperCase() || 'LIVE'
            }.`,
      };
      const checked = validateChangeRegistration(next, {
        requireProjectKey: dataMode === 'LIVE',
      });
      setFieldErrors((errs) => ({
        ...errs,
        oldComponentId: checked.errors.oldComponentId,
        proposedComponentId: checked.errors.proposedComponentId,
        changeReference: checked.errors.changeReference,
        summary: checked.errors.summary,
      }));
      return next;
    });
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (inFlightSubmitRef.current || submitting) return;
    inFlightSubmitRef.current = true;
    setApiError(null);
    setSubmitting(true);

    try {
      const result =
        dataMode === 'LIVE'
          ? await submitLiveChangeRegistration(service, values, {
              maxDepth,
              partNumberPattern: partNumberPattern.trim() || undefined,
            })
          : await submitChangeRegistration(service, values);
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

  const applySample = (sample: ChangeRegistrationValues) => {
    setValues(sample);
    setFieldErrors({});
    setApiError(null);
    setRegisteredChange(null);
    setAnalysisResult(null);
  };

  const filteredCandidates = (effectiveScan?.candidates ?? [])
    .filter((c) => {
      const q = candidateFilter.trim().toLowerCase();
      if (!q) return true;
      return (
        c.code.toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q) ||
        (c.issueKey ?? '').toLowerCase().includes(q)
      );
    })
    .slice(0, 18);

  return (
    <section className="ps-card" aria-label="Change Registration">
      <div className="ps-section-header">
        <div>
          <div className="ps-finding-row__title">
            <h2 className="ps-section-header__title">
              {dataMode === 'LIVE'
                ? 'Step 1 & 2 — Select Jira Project & Changed Part'
                : 'Register Component Change'}
            </h2>
            <span
              className={`ps-badge ${
                dataMode === 'LIVE' ? 'ps-badge--confirmed' : 'ps-badge--potential'
              }`}
            >
              {dataMode === 'LIVE' ? 'LIVE Jira Project' : 'DEMO (Seeded Data)'}
            </span>
          </div>
          <p className="ps-section-header__desc">
            {dataMode === 'LIVE'
              ? 'Scan your real Jira project issues, links, components, labels, and part numbers to see downstream impact before approving changes.'
              : 'Explore a ready-to-run automotive connector change (P-204 → P-204B or P-999 → P-999B) without modifying any Jira issues.'}
          </p>
        </div>
        <div className="ps-row-actions">
          {onChangeDataMode && (
            <button
              type="button"
              className="ps-btn"
              onClick={() =>
                onChangeDataMode(dataMode === 'LIVE' ? 'DEMO' : 'LIVE')
              }
            >
              Switch to {dataMode === 'LIVE' ? 'DEMO (Seeded Data)' : 'LIVE Jira Project'}
            </button>
          )}
          {onBackToCockpit && (
            <button type="button" className="ps-btn" onClick={onBackToCockpit}>
              Back to Cockpit
            </button>
          )}
        </div>
      </div>

      {dataMode === 'LIVE' && (
        <div
          className="ps-card"
          style={{
            marginBottom: '16px',
            backgroundColor: 'var(--ps-surface-subtle)',
          }}
          aria-label="Live Jira project scanner"
        >
          <h3 className="ps-section-header__title" style={{ fontSize: '15px' }}>
            Step 1 — Select Jira project to inspect
          </h3>

          {loadingProjects && (
            <StateBlock
              kind="loading"
              title="Loading accessible Jira projects…"
              message="Querying Jira projects visible to your signed-in account."
            />
          )}

          {!loadingProjects && projectsError && (
            <div style={{ marginBottom: '10px' }}>
              <StateBlock
                kind="error"
                error={projectsError}
                actionLabel={onReloadProjects ? 'Retry project list' : undefined}
                onAction={onReloadProjects}
              />
            </div>
          )}

          {!loadingProjects && !projectsError && projects.length === 0 && (
            <div
              className="ps-inline-alert ps-inline-alert--warning"
              role="status"
              style={{ marginBottom: '10px' }}
            >
              <div>
                <strong>No accessible Jira projects found for your account.</strong> Check
                that you have <em>Browse Projects</em> access on at least one Jira project
                (or type a project key below), or explore the built-in P-204 example with
                zero Jira writes.
              </div>
              {onChangeDataMode && (
                <div style={{ marginTop: '8px' }}>
                  <button
                    type="button"
                    className="ps-btn ps-btn-primary"
                    onClick={() => onChangeDataMode('DEMO')}
                  >
                    Try built-in DEMO P-204 example
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="ps-form-grid" style={{ marginTop: '8px' }}>
            {projects.length > 0 && (
              <div className="ps-field">
                <label className="ps-field__label" htmlFor="live-project-select">
                  Accessible Jira projects
                </label>
                <select
                  id="live-project-select"
                  className="ps-select"
                  value={values.projectKey ?? ''}
                  onChange={(e) => updateField('projectKey', e.target.value)}
                >
                  <option value="">Select a Jira project…</option>
                  {projects.map((proj) => (
                    <option key={proj.key} value={proj.key}>
                      {proj.key} — {proj.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="ps-field">
              <label className="ps-field__label" htmlFor="reg-project-key">
                Jira project key *
              </label>
              <div className="ps-row-actions">
                <input
                  id="reg-project-key"
                  name="projectKey"
                  type="text"
                  className="ps-input ps-mono"
                  style={{ maxWidth: '220px' }}
                  value={values.projectKey ?? ''}
                  onChange={(e) =>
                    updateField('projectKey', e.target.value.toUpperCase())
                  }
                  aria-invalid={Boolean(fieldErrors.projectKey)}
                  aria-describedby={
                    fieldErrors.projectKey
                      ? 'reg-project-key-error reg-project-key-hint'
                      : 'reg-project-key-hint'
                  }
                  placeholder="e.g. PSQA or ENG"
                />
                <button
                  type="button"
                  className="ps-btn ps-btn-primary"
                  disabled={effectiveScanning}
                  onClick={() => void handleScanProject(false)}
                >
                  {effectiveScanning ? 'Scanning Jira…' : 'Scan Jira project'}
                </button>
                {effectiveScan && (
                  <button
                    type="button"
                    className="ps-btn"
                    disabled={
                      effectiveScanning || seedingSample || scanningAndAnalyzingSample
                    }
                    onClick={() => void handleScanProject(true)}
                  >
                    Refresh
                  </button>
                )}
                <button
                  type="button"
                  className="ps-btn"
                  disabled={
                    effectiveScanning ||
                    seedModalOpen ||
                    seedingSample ||
                    scanningAndAnalyzingSample ||
                    !service.seedLiveSampleData
                  }
                  onClick={handleOpenSeedConfirm}
                >
                  {seedingSample
                    ? 'Creating sample data…'
                    : 'Create sample engineering data'}
                </button>
              </div>
              <span id="reg-project-key-hint" className="ps-field__hint">
                Scan reads issues via Jira REST API using your permissions (zero writes).
                &ldquo;Create sample engineering data&rdquo; asks confirmation before writing up to 10 clearly labeled sample issues.
              </span>
              {fieldErrors.projectKey && (
                <p id="reg-project-key-error" className="ps-field__error" role="alert">
                  {fieldErrors.projectKey}
                </p>
              )}
            </div>
          </div>

          {seedError && (
            <div style={{ marginTop: '10px' }}>
              <StateBlock kind="error" error={seedError} />
            </div>
          )}

          {seedResult && (
            <div
              className="ps-panel"
              data-testid="live-sample-seed-result"
              style={{ marginTop: '10px', padding: '12px' }}
            >
              <div
                className="ps-inline"
                style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}
              >
                <div>
                  <strong>
                    Sample engineering data in {seedResult.project.key}
                  </strong>{' '}
                  <span
                    className="ps-mono"
                    style={{ fontSize: '11px', color: 'var(--ps-text-muted)' }}
                  >
                    (label: {seedResult.correlationLabel})
                  </span>
                </div>
                <span
                  className={`ps-badge ${
                    seedResult.partialFailureError
                      ? 'ps-badge--unknown'
                      : seedResult.alreadyExisted
                      ? 'ps-badge--potential'
                      : 'ps-badge--confirmed'
                  }`}
                >
                  {seedResult.partialFailureError
                    ? 'Partial failure'
                    : seedResult.alreadyExisted
                    ? 'Already present (reused)'
                    : `${seedResult.createdIssueKeys.length} sample issues created`}
                </span>
              </div>

              {seedResult.partialFailureError && (
                <div
                  className="ps-inline-alert ps-inline-alert--danger"
                  role="alert"
                  style={{ marginTop: '8px' }}
                >
                  <strong>Sample creation stopped early:</strong>{' '}
                  {seedResult.partialFailureError} Created issues so far were
                  preserved so you can inspect or delete them in Jira using label{' '}
                  <span className="ps-mono">{seedResult.correlationLabel}</span>.
                </div>
              )}

              <div style={{ fontSize: '12px', marginTop: '8px', lineHeight: 1.5 }}>
                {seedResult.createdIssueKeys.length > 0 && (
                  <div>
                    <strong>Created keys:</strong>{' '}
                    <span className="ps-mono">
                      {seedResult.createdIssueKeys.join(', ')}
                    </span>
                  </div>
                )}
                {seedResult.reusedIssueKeys.length > 0 && (
                  <div>
                    <strong>Reused existing keys:</strong>{' '}
                    <span className="ps-mono">
                      {seedResult.reusedIssueKeys.join(', ')}
                    </span>
                  </div>
                )}
                <div>
                  <strong>Issue links:</strong> {seedResult.linksCreatedCount} created,{' '}
                  {seedResult.linksSkippedCount} skipped
                  {seedResult.linkTypeUsed ? ` (type: ${seedResult.linkTypeUsed})` : ''}.
                </div>
              </div>

              {seedResult.warnings.length > 0 && (
                <ul
                  className="ps-field__hint"
                  style={{ margin: '8px 0 0 18px', color: 'var(--ps-text)' }}
                >
                  {seedResult.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              )}

              {seedResult.rootIssueKey && (
                <div className="ps-inline" style={{ marginTop: '10px', gap: '8px' }}>
                  <button
                    type="button"
                    className="ps-btn ps-btn-primary"
                    disabled={scanningAndAnalyzingSample || effectiveScanning}
                    onClick={() => void handleScanAndAnalyzeSample()}
                  >
                    {scanningAndAnalyzingSample
                      ? 'Scanning & analyzing sample…'
                      : 'Scan and analyze now'}
                  </button>
                </div>
              )}
            </div>
          )}

          <details style={{ marginTop: '8px' }}>
            <summary style={{ cursor: 'pointer', fontSize: '12px', fontWeight: 600 }}>
              Advanced scan options (depth &amp; part-number regex)
            </summary>
            <div className="ps-form-grid" style={{ marginTop: '8px' }}>
              <div className="ps-field">
                <label className="ps-field__label" htmlFor="live-max-depth">
                  Max traversal depth (1–6)
                </label>
                <input
                  id="live-max-depth"
                  type="number"
                  min={1}
                  max={6}
                  className="ps-input"
                  style={{ maxWidth: '140px' }}
                  value={maxDepth}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (Number.isFinite(n)) {
                      setMaxDepth(Math.max(1, Math.min(6, Math.floor(n))));
                    }
                  }}
                />
              </div>
              <div className="ps-field">
                <label className="ps-field__label" htmlFor="live-part-regex">
                  Part-number pattern (optional regex)
                </label>
                <input
                  id="live-part-regex"
                  type="text"
                  className="ps-input ps-mono"
                  value={partNumberPattern}
                  onChange={(e) => setPartNumberPattern(e.target.value)}
                  placeholder="Default extracts P-204, BRK-450, PN1234 tokens"
                />
              </div>
            </div>
          </details>

          {effectiveScanning && (
            <div style={{ marginTop: '10px' }}>
              <StateBlock
                kind="loading"
                title="Scanning Jira project…"
                message={`Fetching issues, links, components, and labels from ${values.projectKey}.`}
              />
            </div>
          )}

          {!effectiveScanning && effectiveScanError && (
            <div style={{ marginTop: '10px' }}>
              <StateBlock
                kind="error"
                error={effectiveScanError}
                actionLabel="Retry scan"
                onAction={() => void handleScanProject(true)}
              />
            </div>
          )}

          {!effectiveScanning && !effectiveScanError && effectiveScan && (
            <div style={{ marginTop: '12px' }}>
              {effectiveScan.issueCount === 0 ? (
                <StateBlock
                  kind="empty"
                  title={`No issues found in ${effectiveScan.project.key}`}
                  message="This Jira project currently has 0 issues (or none visible to your user). Create issues with links/part codes, pick another project, or switch to DEMO mode."
                />
              ) : (
                <>
                  {effectiveScan.truncated && (
                    <div
                      className="ps-alert-banner"
                      role="status"
                      style={{ marginBottom: '10px' }}
                    >
                      <strong>Partial Jira scan:</strong> Only the most recent{' '}
                      {effectiveScan.issueCount} issues in {effectiveScan.project.key}{' '}
                      were scanned due to project size bounds. Verify older or unlinked items directly in Jira.
                    </div>
                  )}

                  <div className="ps-success-banner" role="status">
                    <strong>
                      Scanned {effectiveScan.project.key} ({effectiveScan.project.name}):
                    </strong>{' '}
                    {effectiveScan.issueCount} issue(s) · {effectiveScan.candidates.length}{' '}
                    selectable part/issue candidate(s) · {effectiveScan.dependencyCount}{' '}
                    detected link(s){effectiveScan.truncated ? ' (partial scan)' : ''}.
                    {effectiveScan.warnings.length > 0 && (
                      <ul
                        className="ps-alert-banner__list"
                        style={{ marginTop: '6px', marginBottom: 0 }}
                      >
                        {effectiveScan.warnings.map((warning) => (
                          <li key={warning}>{warning}</li>
                        ))}
                      </ul>
                    )}
                  </div>

                  {effectiveScan.candidates.length > 0 && (
                    <div style={{ marginTop: '10px' }}>
                      <div className="ps-field__label">
                        Step 2 quick-pick — Detected parts, components &amp; Jira issues:
                      </div>
                      <input
                        type="search"
                        aria-label="Filter scanned part candidates"
                        className="ps-input"
                        style={{ maxWidth: '320px', marginTop: '4px' }}
                        value={candidateFilter}
                        onChange={(e) => setCandidateFilter(e.target.value)}
                        placeholder="Filter candidates by key or part code…"
                      />
                      <div className="ps-candidate-list">
                        {filteredCandidates.map((cand) => (
                          <button
                            key={cand.id}
                            type="button"
                            className="ps-candidate-chip"
                            aria-pressed={values.oldComponentId === cand.id}
                            onClick={() => handlePickCandidate(cand)}
                            title={`${cand.sourceKind}: ${cand.name}`}
                          >
                            <span className="ps-mono">{cand.code}</span>
                            <span className="ps-field__hint">
                              ({cand.sourceKind === 'PART_TOKEN'
                                ? 'Part'
                                : cand.sourceKind === 'JIRA_COMPONENT'
                                  ? 'Component'
                                  : 'Issue'}
                              {cand.linkedIssueCount > 0
                                ? ` · ${cand.linkedIssueCount}`
                                : ''}
                              )
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}

      {dataMode === 'DEMO' && (
        <div className="ps-row-actions" style={{ marginBottom: '14px' }}>
          {DEMO_CHANGE_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="ps-btn"
              onClick={() =>
                applySample({
                  supplier: preset.supplier,
                  changeReference: preset.changeReference,
                  oldComponentId: preset.oldComponentId,
                  proposedComponentId: preset.proposedComponentId,
                  summary: preset.summary,
                })
              }
            >
              {preset.buttonLabel}
            </button>
          ))}
        </div>
      )}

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
              {dataMode === 'LIVE' ? 'Old part or Jira issue *' : 'Old part *'}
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
              placeholder={
                dataMode === 'LIVE'
                  ? 'Select above or enter Jira key / part code'
                  : 'e.g. P-204 or P-999'
              }
            />
            <span id="reg-old-part-hint" className="ps-field__hint">
              {dataMode === 'LIVE'
                ? 'Choose a scanned issue key, component, or extracted part code.'
                : 'Enter component code or ID (synthetic demo parts: P-204, P-999).'}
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
              placeholder="e.g. P-204B or NEW-REV-B"
            />
            <span id="reg-proposed-part-hint" className="ps-field__hint">
              {dataMode === 'LIVE'
                ? 'Enter replacement part identifier (need not already exist in Jira).'
                : 'Must differ from old part (synthetic replacements: P-204B, P-999B).'}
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

        {dataMode === 'DEMO' && (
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
              onChange={(e) =>
                updateField('projectKey', e.target.value.toUpperCase())
              }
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
        )}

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
            Substitution:{' '}
            <span className="ps-mono">{registeredChange.oldComponentId}</span> →{' '}
            <span className="ps-mono">{registeredChange.proposedComponentId}</span>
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

      <ConfirmDialog
        open={seedModalOpen}
        title={`Create sample engineering data in ${normalizedActiveProjectKey || 'Jira'}?`}
        description={`You are about to create up to ${LIVE_SAMPLE_ISSUE_BLUEPRINTS.length} fictional automotive engineering issues and dependency links in Jira project ${
          normalizedActiveProjectKey || '(unspecified)'
        } so you can test LIVE scanning, evidence gaps, and Rovo answers immediately. Existing sample issues are reused without duplicating.`}
        confirmLabel={
          seedingSample
            ? 'Creating sample issues…'
            : `Create up to ${LIVE_SAMPLE_ISSUE_BLUEPRINTS.length} sample issues`
        }
        busy={seedingSample}
        boundaryNotice="Confirmation required: PARTSCOPE never writes to Jira automatically. Every created issue carries a project-scoped sample label and (sample data) summary so it can be filtered or deleted in seconds."
        onConfirm={() => void handleConfirmSeedSample()}
        onCancel={() => {
          if (!seedingSample) setSeedModalOpen(false);
        }}
      >
        <ol
          style={{
            margin: 0,
            paddingLeft: '18px',
            fontSize: '12px',
            lineHeight: 1.5,
            maxHeight: '220px',
            overflowY: 'auto',
          }}
        >
          {LIVE_SAMPLE_ISSUE_BLUEPRINTS.map((bp) => (
            <li key={bp.itemSuffix}>
              <strong>[{bp.issueType}]</strong> {bp.summary}{' '}
              <span style={{ color: 'var(--ps-text-muted)' }}>({bp.role})</span>
            </li>
          ))}
        </ol>
      </ConfirmDialog>
    </section>
  );
}
