import { useCallback, useEffect, useState } from 'react';
import type { ApiError, AppHealthResponse } from '../../shared/api';
import type { Assessment, EngineeringChange } from '../../shared/types';
import { StateBlock } from './components/StateBlock';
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

  const navigate = useCallback((screen: ScreenId) => {
    setActiveScreen(screen);
    if (typeof window !== 'undefined') {
      window.location.hash = screen;
    }
  }, []);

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
          <section className="ps-card" aria-label="Engineering Cockpit">
            {loadingCockpit ? (
              <StateBlock kind="loading" title="Loading Engineering Cockpit…" />
            ) : cockpitError ? (
              <StateBlock
                kind="error"
                error={cockpitError}
                actionLabel="Retry"
                onAction={() => void loadWorkspaceData()}
              />
            ) : (
              <div>
                <p>Loaded {changes.length} engineering change(s).</p>
                <p>
                  Analyzed assessments:{' '}
                  {Object.values(assessmentsByChangeId).filter(Boolean).length}
                </p>
              </div>
            )}
          </section>
        )}

        {activeScreen === 'register' && (
          <section className="ps-card" aria-label="Change Registration">
            <h2>Register Supplier Change</h2>
          </section>
        )}

        {(activeScreen === 'impact' ||
          activeScreen === 'evidence' ||
          activeScreen === 'decision') && (
          <StateBlock
            kind="empty"
            title={`${NAV_ITEMS.find((i) => i.id === activeScreen)?.label} (Stage 3)`}
            message={
              activeChange
                ? `Selected change: ${activeChange.changeReference} (${activeChange.id}). Full screen implementation is scheduled for Stage 3.`
                : 'Select a change in Engineering Cockpit. Full screen implementation is scheduled for Stage 3.'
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
