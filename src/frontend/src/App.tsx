import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiError, AppHealthResponse } from '../../shared/api';
import type { Assessment, EngineeringChange } from '../../shared/types';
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

export interface AppProps {
  service?: PartscopeService;
  serviceMode?: ServiceMode;
  initialScreen?: ScreenId;
}

export function App({
  service = partscopeService,
  serviceMode = DEFAULT_SERVICE_MODE,
  initialScreen = 'cockpit',
}: AppProps) {
  const [activeScreen, setActiveScreen] = useState<ScreenId>(() =>
    readHashScreen(initialScreen)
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

  const mountedRef = useRef<boolean>(true);
  const workspaceReqSeqRef = useRef<number>(0);
  const analyzeInFlightRef = useRef<boolean>(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const navigate = useCallback((screen: ScreenId) => {
    setActiveScreen(screen);
    if (screen !== 'evidence') {
      setEvidenceSearchPreset('');
    }
    if (typeof window !== 'undefined') {
      window.location.hash = screen;
    }
  }, []);

  const handleAssessmentLoaded = useCallback(
    (changeId: string, assessment: Assessment) => {
      setAssessmentsByChangeId((prev) => {
        const current = prev[changeId];
        if (
          current &&
          current.id === assessment.id &&
          current.analyzedAt === assessment.analyzedAt &&
          current.approvalStatus === assessment.approvalStatus &&
          current.createdJiraIssueKeys.length ===
            assessment.createdJiraIssueKeys.length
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
      setActiveScreen(readHashScreen('cockpit'));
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

  const activeChange =
    changes.find((c) => c.id === selectedChangeId) ?? null;
  const activeCachedAssessment = activeChange
    ? assessmentsByChangeId[activeChange.id]
    : undefined;

  return (
    <div className="ps-app-shell">
      <a className="ps-skip-link" href="#main-content">
        Skip to main content
      </a>

      <header className="ps-header">
        <div className="ps-header__brand">
          <div className="ps-header__title-row">
            <h1 className="ps-header__title">PARTSCOPE</h1>
            <span
              className={`ps-badge ${
                serviceMode === 'forge' ? 'ps-badge--confirmed' : 'ps-badge--potential'
              }`}
              aria-label={`Active service mode: ${serviceMode}`}
            >
              Mode: {serviceMode.toUpperCase()}
            </span>
          </div>
          <p className="ps-header__subtitle">
            Automotive Engineering Change Intelligence — Evidence-Backed Decision Support
          </p>
        </div>

        <div className="ps-header__status">
          {health ? (
            <span
              className="ps-health-pill"
              title={
                health.activeDatasetId
                  ? `${health.activeDatasetId} v${health.activeDatasetVersion ?? '1.0.0'}`
                  : health.service
              }
            >
              Dataset: {health.datasetNodeCount} nodes ({health.datasetValidationStatus ?? 'READY'})
            </span>
          ) : healthError ? (
            <span className="ps-health-pill" role="status">
              Health: {healthError.code}
            </span>
          ) : (
            <span className="ps-health-pill">Checking service…</span>
          )}
          {activeChange && (
            <span className="ps-health-pill ps-mono">
              Active: {activeChange.changeReference}
            </span>
          )}
        </div>
      </header>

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
            loading={loadingCockpit}
            error={cockpitError}
            actionError={actionError}
            analyzingChangeId={analyzingChangeId}
            onRegisterChange={() => navigate('register')}
            onSelectChange={(id) => setSelectedChangeId(id)}
            onRunAnalysis={(id) => void handleRunAnalysis(id)}
            onOpenImpact={handleOpenImpact}
            onRetry={() => void loadWorkspaceData()}
          />
        )}

        {activeScreen === 'register' && (
          <ChangeRegistrationForm
            service={service}
            onRegistered={handleRegistered}
            onAnalyzed={handleAnalyzed}
            onOpenImpact={handleOpenImpact}
            onBackToCockpit={handleBackToCockpit}
          />
        )}

        {activeScreen === 'impact' && (
          <ImpactExplorer
            key={activeChange?.id ?? 'none'}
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
            key={`${activeChange?.id ?? 'none'}:${evidenceSearchPreset}`}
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
            key={activeChange?.id ?? 'none'}
            service={service}
            change={activeChange}
            assessment={activeCachedAssessment}
            onAssessmentLoaded={handleAssessmentLoaded}
            onRemediationUpdated={handleRemediationUpdated}
            onBackToImpact={handleBackToImpact}
          />
        )}
      </main>
    </div>
  );
}

export default App;
