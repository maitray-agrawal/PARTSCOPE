import { Component, useCallback, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import type {
  ApiError,
  AppHealthResponse,
  LiveJiraProjectSummary,
  ScanLiveProjectRequest,
  ScanLiveProjectResponse,
} from '../../shared/api';
import type {
  AnalysisDataMode,
  Assessment,
  EngineeringChange,
} from '../../shared/types';
import { ChangeRegistrationForm } from './screens/ChangeRegistrationForm';
import { DecisionRoom } from './screens/DecisionRoom';
import { EngineeringCockpit } from './screens/EngineeringCockpit';
import { EvidenceMatrix } from './screens/EvidenceMatrix';
import { ImpactExplorer } from './screens/ImpactExplorer';
import {
  DEFAULT_SERVICE_MODE,
  enableHostTheme,
  partscopeService,
  type PartscopeService,
  type ServiceMode,
} from './services';
import './styles/partscope.css';

export type ScreenId =
  | 'cockpit'
  | 'register'
  | 'impact'
  | 'evidence'
  | 'decision';

const ASSESSMENT_LOAD_CONCURRENCY = 3;

const NAV_ITEMS: Array<{ id: ScreenId; label: string }> = [
  { id: 'cockpit', label: 'Engineering Cockpit' },
  { id: 'register', label: 'Register Change' },
  { id: 'impact', label: 'Impact Explorer' },
  { id: 'evidence', label: 'Evidence Matrix' },
  { id: 'decision', label: 'Decision Room' },
];

function readHashScreen(fallback: ScreenId): ScreenId {
  if (typeof window === 'undefined') return fallback;
  const raw = window.location.hash.replace(/^#/, '');
  const match = NAV_ITEMS.find((item) => item.id === raw);
  return match ? match.id : fallback;
}

async function fetchAssessmentsBounded(
  service: PartscopeService,
  changes: EngineeringChange[],
  concurrency: number,
  isStale: () => boolean
): Promise<Record<string, Assessment | undefined>> {
  const results: Record<string, Assessment | undefined> = {};
  let cursor = 0;

  async function worker() {
    while (cursor < changes.length && !isStale()) {
      const change = changes[cursor];
      cursor += 1;
      try {
        const res = await service.getAssessment({ changeId: change.id });
        if (isStale()) return;
        results[change.id] =
          res.ok && res.data ? res.data.assessment : undefined;
      } catch {
        if (isStale()) return;
        results[change.id] = undefined;
      }
    }
  }

  const workerCount = Math.min(concurrency, Math.max(changes.length, 0));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

export interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

/**
 * Root React error boundary so unexpected render crashes or corrupt legacy
 * records show a friendly recovery card instead of a blank screen.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = { hasError: false, message: '' };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected UI error occurred.',
    };
  }

  public componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error details stay inside the fallback card; no tenant data logged.
  }

  private handleReset = () => {
    this.setState({ hasError: false, message: '' });
  };

  public render() {
    if (this.state.hasError) {
      return (
        <div className="ps-app-shell">
          <section className="ps-state-block ps-state-block--error" role="alert">
            <h1 className="ps-state-block__title">Something went wrong</h1>
            <p className="ps-state-block__message">
              PARTSCOPE encountered an unexpected display error ({this.state.message}). Click Retry to reload the screen.
            </p>
            <div>
              <button type="button" className="ps-btn ps-btn-primary" onClick={this.handleReset}>
                Retry
              </button>
            </div>
          </section>
        </div>
      );
    }
    return this.props.children;
  }
}

export interface AppProps {
  service?: PartscopeService;
  serviceMode?: ServiceMode;
  initialScreen?: ScreenId;
  initialDataMode?: AnalysisDataMode;
}

export function App({
  service = partscopeService,
  serviceMode = DEFAULT_SERVICE_MODE,
  initialScreen = 'cockpit',
  initialDataMode,
}: AppProps) {
  const [activeScreen, setActiveScreen] = useState<ScreenId>(() =>
    readHashScreen(initialScreen)
  );
  const [dataMode, setDataMode] = useState<AnalysisDataMode>(
    initialDataMode ?? (serviceMode === 'forge' ? 'LIVE' : 'DEMO')
  );
  const [health, setHealth] = useState<AppHealthResponse | null>(null);
  const [healthError, setHealthError] = useState<ApiError | null>(null);
  const [changes, setChanges] = useState<EngineeringChange[]>([]);
  const [assessmentsByChangeId, setAssessmentsByChangeId] = useState<
    Record<string, Assessment | undefined>
  >({});
  const [selectedChangeId, setSelectedChangeId] = useState<string | null>(null);
  const [loadingCockpit, setLoadingCockpit] = useState<boolean>(true);
  const [cockpitError, setCockpitError] = useState<ApiError | null>(null);
  const [actionError, setActionError] = useState<ApiError | null>(null);
  const [analyzingChangeId, setAnalyzingChangeId] = useState<string | null>(null);
  const [evidenceSearchPreset, setEvidenceSearchPreset] = useState<string>('');

  const [projects, setProjects] = useState<LiveJiraProjectSummary[]>([]);
  const [hostProjectKey, setHostProjectKey] = useState<string | null>(null);
  const [loadingProjects, setLoadingProjects] = useState<boolean>(false);
  const [projectsError, setProjectsError] = useState<ApiError | null>(null);
  const [scanResultsByProject, setScanResultsByProject] = useState<
    Record<string, ScanLiveProjectResponse>
  >({});
  const [activeLiveProjectKey, setActiveLiveProjectKey] = useState<string | null>(
    null
  );
  const [scanningProject, setScanningProject] = useState<boolean>(false);
  const [scanError, setScanError] = useState<ApiError | null>(null);

  const mountedRef = useRef<boolean>(true);
  const workspaceReqSeqRef = useRef<number>(0);
  const projectsReqSeqRef = useRef<number>(0);
  const scanReqSeqRef = useRef<number>(0);
  const analyzeInFlightRef = useRef<boolean>(false);
  const projectsLoadedRef = useRef<boolean>(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const navigate = useCallback((screen: ScreenId) => {
    setActiveScreen(screen);
    setActionError(null);
    if (screen !== 'evidence') {
      setEvidenceSearchPreset('');
    }
    if (typeof window !== 'undefined') {
      window.location.hash = screen;
    }
  }, []);

  const handleChangeDataMode = useCallback(
    (nextMode: AnalysisDataMode) => {
      setDataMode(nextMode);
      setActionError(null);
      setSelectedChangeId((prev) => {
        const current = changes.find((c) => c.id === prev);
        if (current && (current.mode ?? 'DEMO') === nextMode) {
          return prev;
        }
        return (
          changes.find((c) => (c.mode ?? 'DEMO') === nextMode)?.id ?? null
        );
      });
    },
    [changes]
  );

  const loadProjects = useCallback(async () => {
    const seq = ++projectsReqSeqRef.current;
    setLoadingProjects(true);
    setProjectsError(null);

    try {
      const res = await service.listProjects();
      if (!mountedRef.current || projectsReqSeqRef.current !== seq) return;
      if (!res.ok || !res.data) {
        setProjectsError(
          res.error ?? {
            code: 'JIRA_API_ERROR',
            message: 'Unable to list accessible Jira projects.',
          }
        );
        return;
      }
      setProjects(res.data.projects);
      setHostProjectKey(res.data.hostProjectKey ?? null);
    } catch (err: unknown) {
      if (!mountedRef.current || projectsReqSeqRef.current !== seq) return;
      setProjectsError({
        code: 'INTERNAL_ERROR',
        message:
          err instanceof Error
            ? err.message
            : 'Unexpected error loading Jira projects.',
      });
    } finally {
      if (mountedRef.current && projectsReqSeqRef.current === seq) {
        setLoadingProjects(false);
      }
    }
  }, [service]);

  const handleScanProject = useCallback(
    async (req: ScanLiveProjectRequest) => {
      const normalizedKey = req.projectKey.trim().toUpperCase();
      setActiveLiveProjectKey(normalizedKey || null);
      const seq = ++scanReqSeqRef.current;
      setScanningProject(true);
      setScanError(null);
      try {
        const res = await service.scanLiveProject(req);
        if (!mountedRef.current || scanReqSeqRef.current !== seq) return;
        if (!res.ok || !res.data) {
          setScanError(
            res.error ?? {
              code: 'JIRA_API_ERROR',
              message: `Failed to scan Jira project ${req.projectKey}.`,
            }
          );
          return;
        }
        const scannedData = res.data;
        setActiveLiveProjectKey(scannedData.project.key);
        setScanResultsByProject((prev) => ({
          ...prev,
          [scannedData.project.key]: scannedData,
        }));
      } catch (err: unknown) {
        if (!mountedRef.current || scanReqSeqRef.current !== seq) return;
        setScanError({
          code: 'INTERNAL_ERROR',
          message:
            err instanceof Error
              ? err.message
              : 'Unexpected error scanning Jira project.',
        });
      } finally {
        if (mountedRef.current && scanReqSeqRef.current === seq) {
          setScanningProject(false);
        }
      }
    },
    [service]
  );

  useEffect(() => {
    if (dataMode === 'LIVE' && !projectsLoadedRef.current) {
      projectsLoadedRef.current = true;
      void loadProjects();
    }
  }, [dataMode, loadProjects]);

  const handleAssessmentLoaded = useCallback(
    (changeId: string, assessment: Assessment) => {
      setAssessmentsByChangeId((prev) => {
        const current = prev[changeId];
        if (
          current &&
          current.id === assessment.id &&
          current.analyzedAt === assessment.analyzedAt &&
          current.approvalStatus === assessment.approvalStatus &&
          (current.createdJiraIssueKeys?.length ?? 0) ===
            (assessment.createdJiraIssueKeys?.length ?? 0)
        ) {
          return prev;
        }
        return {
          ...prev,
          [changeId]: assessment,
        };
      });
    },
    []
  );

  const handleRunAnalysis = useCallback(
    async (changeId: string) => {
      if (analyzeInFlightRef.current) return;
      analyzeInFlightRef.current = true;
      setAnalyzingChangeId(changeId);
      setActionError(null);

      try {
        const res = await service.analyzeChange({ changeId });
        if (!mountedRef.current) return;

        if (!res.ok || !res.data) {
          setActionError(
            res.error ?? {
              code: 'INTERNAL_ERROR',
              message: 'Impact analysis failed.',
            }
          );
          return;
        }
        const updatedChange = res.data.change;
        const updatedAssessment = res.data.assessment;
        setChanges((prev) =>
          prev.map((c) => (c.id === updatedChange.id ? updatedChange : c))
        );
        handleAssessmentLoaded(updatedChange.id, updatedAssessment);
        setSelectedChangeId(updatedChange.id);
      } catch (err: unknown) {
        if (!mountedRef.current) return;
        setActionError({
          code: 'INTERNAL_ERROR',
          message:
            err instanceof Error
              ? err.message
              : 'Unexpected error running impact analysis.',
        });
      } finally {
        analyzeInFlightRef.current = false;
        if (mountedRef.current) {
          setAnalyzingChangeId(null);
        }
      }
    },
    [handleAssessmentLoaded, service]
  );

  const loadWorkspaceData = useCallback(async () => {
    const reqSeq = ++workspaceReqSeqRef.current;
    const isStale = () =>
      !mountedRef.current || workspaceReqSeqRef.current !== reqSeq;

    setLoadingCockpit(true);
    setCockpitError(null);

    try {
      const [healthRes, changesRes] = await Promise.all([
        service.getHealth(),
        service.listChanges(),
      ]);
      if (isStale()) return;

      if (healthRes.ok && healthRes.data) {
        setHealth(healthRes.data);
        setHealthError(null);
      } else if (healthRes.error) {
        setHealthError(healthRes.error);
      }

      if (!changesRes.ok || !changesRes.data) {
        setChanges([]);
        setCockpitError(
          changesRes.error ?? {
            code: 'INTERNAL_ERROR',
            message: 'Unable to load engineering changes.',
          }
        );
        return;
      }

      const loadedChanges = changesRes.data.changes;
      setChanges(loadedChanges);
      setSelectedChangeId((prev) =>
        prev && loadedChanges.some((c) => c.id === prev)
          ? prev
          : (loadedChanges[0]?.id ?? null)
      );

      const prioritized = [...loadedChanges].sort((a, b) =>
        a.id === selectedChangeId ? -1 : b.id === selectedChangeId ? 1 : 0
      );
      const nextAssessments = await fetchAssessmentsBounded(
        service,
        prioritized,
        ASSESSMENT_LOAD_CONCURRENCY,
        isStale
      );
      if (isStale()) return;
      setAssessmentsByChangeId(nextAssessments);
    } catch (err: unknown) {
      if (isStale()) return;
      setChanges([]);
      setCockpitError({
        code: 'INTERNAL_ERROR',
        message:
          err instanceof Error
            ? err.message
            : 'Unexpected error loading PARTSCOPE workspace.',
      });
    } finally {
      if (!isStale()) {
        setLoadingCockpit(false);
      }
    }
  }, [selectedChangeId, service]);

  const initialLoadTriggeredRef = useRef(false);
  useEffect(() => {
    void enableHostTheme();
    if (!initialLoadTriggeredRef.current) {
      initialLoadTriggeredRef.current = true;
      void loadWorkspaceData();
    }
  }, [loadWorkspaceData]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onHashChange = () => {
      const raw = window.location.hash.replace(/^#/, '');
      if (!raw) return;
      const match = NAV_ITEMS.find((item) => item.id === raw);
      if (match) {
        setActiveScreen(match.id);
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const handleRegistered = useCallback((change: EngineeringChange) => {
    setChanges((prev) => [...prev, change]);
    setSelectedChangeId(change.id);
  }, []);

  const handleAnalyzed = useCallback(
    (change: EngineeringChange, assessment: Assessment) => {
      setChanges((prev) =>
        prev.map((c) => (c.id === change.id ? change : c))
      );
      handleAssessmentLoaded(change.id, assessment);
      setSelectedChangeId(change.id);
    },
    [handleAssessmentLoaded]
  );

  const handleRemediationUpdated = useCallback(
    (change: EngineeringChange, assessment?: Assessment) => {
      setChanges((prev) =>
        prev.map((c) => (c.id === change.id ? change : c))
      );
      if (assessment) {
        handleAssessmentLoaded(change.id, assessment);
      }
    },
    [handleAssessmentLoaded]
  );

  const handleOpenImpact = useCallback(
    (changeId: string) => {
      setSelectedChangeId(changeId);
      navigate('impact');
    },
    [navigate]
  );

  const handleInspectEvidence = useCallback(
    (
      changeId: string,
      finding?: Parameters<
        NonNullable<Parameters<typeof ImpactExplorer>[0]['onInspectEvidence']>
      >[1]
    ) => {
      setSelectedChangeId(changeId);
      setEvidenceSearchPreset(finding ? finding.node.code : '');
      setActiveScreen('evidence');
      if (typeof window !== 'undefined') {
        window.location.hash = 'evidence';
      }
    },
    []
  );

  const handleOpenDecisionRoom = useCallback(
    (changeId: string) => {
      setSelectedChangeId(changeId);
      navigate('decision');
    },
    [navigate]
  );

  const handleBackToCockpit = useCallback(() => navigate('cockpit'), [navigate]);
  const handleBackToImpact = useCallback(() => navigate('impact'), [navigate]);

  const currentModeChanges = changes.filter(
    (c) => (c.mode ?? 'DEMO') === dataMode
  );
  const activeChangeCandidate =
    changes.find((c) => c.id === selectedChangeId) ?? null;
  const activeChange =
    activeChangeCandidate && (activeChangeCandidate.mode ?? 'DEMO') === dataMode
      ? activeChangeCandidate
      : currentModeChanges[0] ?? null;
  const activeCachedAssessment = activeChange
    ? assessmentsByChangeId[activeChange.id]
    : undefined;
  const activeScanResult =
    (activeLiveProjectKey
      ? scanResultsByProject[activeLiveProjectKey]
      : undefined) ??
    (hostProjectKey ? scanResultsByProject[hostProjectKey] : undefined) ??
    null;

  const projectSelected =
    dataMode === 'DEMO'
      ? true
      : Boolean(activeScanResult) || activeChange?.mode === 'LIVE';
  const partSelected = Boolean(activeChange);
  const findingsReviewed = Boolean(activeCachedAssessment);
  const remediationDone = Boolean(
    activeCachedAssessment &&
      (activeCachedAssessment.createdJiraIssueKeys?.length ?? 0) > 0
  );

  const currentStep =
    activeScreen === 'decision'
      ? 4
      : activeScreen === 'impact' || activeScreen === 'evidence'
        ? 3
        : activeScreen === 'register'
          ? projectSelected && dataMode === 'LIVE'
            ? 2
            : 1
          : partSelected
            ? 3
            : 1;

  return (
    <div className="ps-app-shell">
      <a className="ps-skip-link" href="#main-content">
        Skip to main content
      </a>

      <header className="ps-header">
        <div className="ps-header__brand">
          <div className="ps-header__title-row">
            <h1 className="ps-header__title">PARTSCOPE</h1>
            <div
              className="ps-mode-switcher"
              role="group"
              aria-label="Analysis data mode"
            >
              <button
                type="button"
                className="ps-mode-switcher__btn"
                aria-pressed={dataMode === 'LIVE'}
                onClick={() => handleChangeDataMode('LIVE')}
              >
                LIVE Jira Project
              </button>
              <button
                type="button"
                className="ps-mode-switcher__btn"
                aria-pressed={dataMode === 'DEMO'}
                onClick={() => handleChangeDataMode('DEMO')}
              >
                DEMO (Seeded Data)
              </button>
            </div>
          </div>
          <p className="ps-header__subtitle">
            Automotive Engineering Change Intelligence — Evidence-Backed Decision Support
          </p>
        </div>

        <div className="ps-header__status">
          {dataMode === 'LIVE' && (activeScanResult?.project.key || hostProjectKey) && (
            <span className="ps-health-pill ps-mono">
              Project: {activeScanResult?.project.key ?? hostProjectKey}
            </span>
          )}
          {dataMode === 'DEMO' && (
            <span className="ps-badge ps-badge--potential">
              DEMO — Synthetic Catalog
            </span>
          )}
          {activeChange && (
            <span className="ps-health-pill ps-mono">
              Active: {activeChange.changeReference}
            </span>
          )}
        </div>
      </header>

      <nav aria-label="Guided workflow steps">
        <ol className="ps-stepper">
          <li>
            <button
              type="button"
              className="ps-stepper__btn"
              aria-current={currentStep === 1 ? 'step' : undefined}
              data-complete={projectSelected ? 'true' : 'false'}
              onClick={() => navigate('register')}
            >
              <span className="ps-stepper__num">1</span>
              <span>Select project</span>
            </button>
          </li>
          <li>
            <button
              type="button"
              className="ps-stepper__btn"
              aria-current={currentStep === 2 ? 'step' : undefined}
              data-complete={partSelected ? 'true' : 'false'}
              onClick={() => navigate('register')}
            >
              <span className="ps-stepper__num">2</span>
              <span>Choose changed part</span>
            </button>
          </li>
          <li>
            <button
              type="button"
              className="ps-stepper__btn"
              aria-current={currentStep === 3 ? 'step' : undefined}
              data-complete={findingsReviewed ? 'true' : 'false'}
              onClick={() => navigate('impact')}
            >
              <span className="ps-stepper__num">3</span>
              <span>Review findings</span>
            </button>
          </li>
          <li>
            <button
              type="button"
              className="ps-stepper__btn"
              aria-current={currentStep === 4 ? 'step' : undefined}
              data-complete={remediationDone ? 'true' : 'false'}
              onClick={() => navigate('decision')}
            >
              <span className="ps-stepper__num">4</span>
              <span>Approve &amp; create Jira tasks</span>
            </button>
          </li>
        </ol>
      </nav>

      <nav className="ps-nav" aria-label="PARTSCOPE screens">
        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            className="ps-nav__tab"
            aria-current={activeScreen === item.id ? 'page' : undefined}
            onClick={() => navigate(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      <p className="ps-boundary-banner">
        Decision support only: PARTSCOPE surfaces deterministic dependency and evidence records. It never certifies vehicle safety or approves engineering substitutions automatically.
      </p>

      <main id="main-content" tabIndex={-1}>
        {activeScreen === 'cockpit' && (
          <EngineeringCockpit
            changes={changes}
            assessmentsByChangeId={assessmentsByChangeId}
            selectedChangeId={selectedChangeId}
            dataMode={dataMode}
            loading={loadingCockpit}
            error={cockpitError}
            actionError={actionError}
            analyzingChangeId={analyzingChangeId}
            onRegisterChange={() => navigate('register')}
            onStartDemo={() => {
              handleChangeDataMode('DEMO');
              navigate('register');
            }}
            onStartLive={() => {
              handleChangeDataMode('LIVE');
              navigate('register');
            }}
            onSelectChange={(id) => setSelectedChangeId(id)}
            onRunAnalysis={(id) => void handleRunAnalysis(id)}
            onOpenImpact={handleOpenImpact}
            onRetry={() => void loadWorkspaceData()}
          />
        )}

        {activeScreen === 'register' && (
          <ChangeRegistrationForm
            service={service}
            dataMode={dataMode}
            onChangeDataMode={handleChangeDataMode}
            projects={projects}
            hostProjectKey={hostProjectKey}
            loadingProjects={loadingProjects}
            projectsError={projectsError}
            onReloadProjects={() => void loadProjects()}
            scanResult={activeScanResult}
            scanResultsByProject={scanResultsByProject}
            scanningProject={scanningProject}
            scanError={scanError}
            onSelectProjectKey={(nextKey) => {
              setActiveLiveProjectKey(nextKey || null);
              setScanError(null);
            }}
            onScanProject={handleScanProject}
            onRegistered={handleRegistered}
            onAnalyzed={handleAnalyzed}
            onOpenImpact={handleOpenImpact}
            onBackToCockpit={handleBackToCockpit}
          />
        )}

        {activeScreen === 'impact' && (
          <ImpactExplorer
            service={service}
            change={activeChange}
            initialAssessment={activeCachedAssessment}
            onAssessmentLoaded={handleAssessmentLoaded}
            onInspectEvidence={handleInspectEvidence}
            onOpenDecisionRoom={handleOpenDecisionRoom}
          />
        )}

        {activeScreen === 'evidence' && (
          <EvidenceMatrix
            service={service}
            change={activeChange}
            initialAssessment={activeCachedAssessment}
            initialFilter={
              evidenceSearchPreset ? { search: evidenceSearchPreset } : undefined
            }
            onAssessmentLoaded={handleAssessmentLoaded}
            onBackToImpact={handleBackToImpact}
          />
        )}

        {activeScreen === 'decision' && (
          <DecisionRoom
            service={service}
            change={activeChange}
            assessment={activeCachedAssessment}
            onAssessmentLoaded={handleAssessmentLoaded}
            onRemediationUpdated={handleRemediationUpdated}
            onBackToImpact={handleBackToImpact}
          />
        )}

        <details className="ps-diagnostics">
          <summary>Diagnostics</summary>
          <div style={{ marginTop: '8px', display: 'grid', gap: '4px' }}>
            <div>
              Service adapter: <span className="ps-mono">{serviceMode.toUpperCase()}</span> · Active mode:{' '}
              <span className="ps-mono">{dataMode}</span>
            </div>
            {health ? (
              <div>
                Seeded demo catalog:{' '}
                <span className="ps-mono">
                  {health.activeDatasetId ?? 'demo'} v{health.activeDatasetVersion ?? '1.0.0'}
                </span>{' '}
                — {health.datasetNodeCount} nodes ({health.datasetValidationStatus ?? 'READY'}) · Rovo bridge:{' '}
                <span className="ps-mono">{health.rovoAvailabilityMode}</span>
              </div>
            ) : healthError ? (
              <div role="status">
                Health error: <span className="ps-mono">{healthError.code}</span>
              </div>
            ) : (
              <div>Checking backend diagnostics…</div>
            )}
            {activeScanResult && (
              <div>
                Last live scan: <span className="ps-mono">{activeScanResult.project.key}</span> ({activeScanResult.issueCount} issues,{' '}
                {activeScanResult.cacheHit ? 'cache hit' : 'fresh API read'} at {activeScanResult.scannedAt})
              </div>
            )}
          </div>
        </details>
      </main>
    </div>
  );
}

export default App;
