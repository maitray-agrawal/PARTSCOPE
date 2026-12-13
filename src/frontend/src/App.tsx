import { useCallback, useEffect, useState } from 'react';
import type { ApiError, AppHealthResponse } from '../../shared/api';
import type { Assessment, EngineeringChange } from '../../shared/types';
import { StateBlock } from './components/StateBlock';
import { ChangeRegistrationForm } from './screens/ChangeRegistrationForm';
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

  const navigate = useCallback((screen: ScreenId) => {
    setActiveScreen(screen);
    if (screen !== 'evidence') {
      setEvidenceSearchPreset('');
    }
    if (typeof window !== 'undefined') {
      window.location.hash = screen;
    }
  }, []);

  const handleRunAnalysis = useCallback(
    async (changeId: string) => {
      setAnalyzingChangeId(changeId);
      setActionError(null);
      const res = await service.analyzeChange({ changeId });
      setAnalyzingChangeId(null);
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
      setAssessmentsByChangeId((prev) => ({
        ...prev,
        [updatedChange.id]: updatedAssessment,
      }));
      setSelectedChangeId(updatedChange.id);
    },
    [service]
  );

  const loadWorkspaceData = useCallback(async () => {
    setLoadingCockpit(true);
    setCockpitError(null);

    const [healthRes, changesRes] = await Promise.all([
      service.getHealth(),
      service.listChanges(),
    ]);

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
      setLoadingCockpit(false);
      return;
    }

    const loadedChanges = changesRes.data.changes;
    setChanges(loadedChanges);
    setSelectedChangeId((prev) =>
      prev && loadedChanges.some((c) => c.id === prev)
        ? prev
        : (loadedChanges[0]?.id ?? null)
    );

    const assessmentEntries = await Promise.all(
      loadedChanges.map(async (change) => {
        const res = await service.getAssessment({ changeId: change.id });
        return [change.id, res.ok && res.data ? res.data.assessment : undefined] as const;
      })
    );

    const nextAssessments: Record<string, Assessment | undefined> = {};
    for (const [id, assessment] of assessmentEntries) {
      nextAssessments[id] = assessment;
    }
    setAssessmentsByChangeId(nextAssessments);
    setLoadingCockpit(false);
  }, [service]);

  useEffect(() => {
    void enableHostTheme();
    void loadWorkspaceData();
  }, [loadWorkspaceData]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onHashChange = () => {
      setActiveScreen(readHashScreen('cockpit'));
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const activeChange =
    changes.find((c) => c.id === selectedChangeId) ?? null;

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
            <span className="ps-health-pill" title={health.service}>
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
            onOpenImpact={(id) => {
              setSelectedChangeId(id);
              navigate('impact');
            }}
            onRetry={() => void loadWorkspaceData()}
          />
        )}

        {activeScreen === 'register' && (
          <ChangeRegistrationForm
            service={service}
            onRegistered={(change) => {
              setChanges((prev) => [...prev, change]);
              setSelectedChangeId(change.id);
            }}
            onAnalyzed={(change, assessment) => {
              setChanges((prev) =>
                prev.map((c) => (c.id === change.id ? change : c))
              );
              setAssessmentsByChangeId((prev) => ({
                ...prev,
                [change.id]: assessment,
              }));
              setSelectedChangeId(change.id);
            }}
            onOpenImpact={(id) => {
              setSelectedChangeId(id);
              navigate('impact');
            }}
            onBackToCockpit={() => navigate('cockpit')}
          />
        )}

        {activeScreen === 'impact' && (
          <ImpactExplorer
            key={activeChange?.id ?? 'none'}
            service={service}
            change={activeChange}
            onAssessmentLoaded={(changeId, assessment) => {
              setAssessmentsByChangeId((prev) => ({
                ...prev,
                [changeId]: assessment,
              }));
            }}
            onInspectEvidence={(changeId, finding) => {
              setSelectedChangeId(changeId);
              setEvidenceSearchPreset(finding ? finding.node.code : '');
              setActiveScreen('evidence');
              if (typeof window !== 'undefined') {
                window.location.hash = 'evidence';
              }
            }}
            onOpenDecisionRoom={(changeId) => {
              setSelectedChangeId(changeId);
              navigate('decision');
            }}
          />
        )}

        {activeScreen === 'evidence' && (
          <EvidenceMatrix
            key={`${activeChange?.id ?? 'none'}:${evidenceSearchPreset}`}
            service={service}
            change={activeChange}
            initialFilter={
              evidenceSearchPreset ? { search: evidenceSearchPreset } : undefined
            }
            onAssessmentLoaded={(changeId, assessment) => {
              setAssessmentsByChangeId((prev) => ({
                ...prev,
                [changeId]: assessment,
              }));
            }}
            onBackToImpact={() => navigate('impact')}
          />
        )}

        {activeScreen === 'decision' && (
          <StateBlock
            kind="empty"
            title="Decision Room (Stage 4)"
            message={
              activeChange
                ? `Selected change: ${activeChange.changeReference} (${activeChange.id}). Rovo investigation and human-gated Jira remediation approval are scheduled for Stage 4.`
                : 'Select a change in Engineering Cockpit. Decision Room implementation is scheduled for Stage 4.'
            }
            actionLabel="Back to Engineering Cockpit"
            onAction={() => navigate('cockpit')}
          />
        )}
      </main>
    </div>
  );
}

export default App;
