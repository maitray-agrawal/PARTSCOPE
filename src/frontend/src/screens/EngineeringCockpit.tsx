import type { ApiError } from '../../../shared/api';
import type { AnalysisDataMode, Assessment, EngineeringChange } from '../../../shared/types';
import { StateBlock } from '../components/StateBlock';
import { StatusBadge } from '../components/StatusBadge';
import {
  computeCockpitMetrics,
  deriveSummaryCounts,
} from '../utils/assessmentSelectors';

export interface EngineeringCockpitProps {
  changes: EngineeringChange[];
  assessmentsByChangeId: Record<string, Assessment | undefined>;
  selectedChangeId: string | null;
  dataMode?: AnalysisDataMode;
  loading: boolean;
  error: ApiError | null;
  actionError?: ApiError | null;
  analyzingChangeId?: string | null;
  onRegisterChange: () => void;
  onStartDemo?: () => void;
  onStartLive?: () => void;
  onSelectChange: (changeId: string) => void;
  onRunAnalysis: (changeId: string) => void;
  onOpenImpact: (changeId: string) => void;
  onRetry: () => void;
}

/**
 * Engineering Cockpit screen.
 * All counts, status breakdowns, evidence gaps, and Jira remediation keys are
 * derived from service-returned Assessment and EngineeringChange data.
 */
export function EngineeringCockpit({
  changes,
  assessmentsByChangeId,
  selectedChangeId,
  dataMode = 'DEMO',
  loading,
  error,
  actionError = null,
  analyzingChangeId = null,
  onRegisterChange,
  onStartDemo,
  onStartLive,
  onSelectChange,
  onRunAnalysis,
  onOpenImpact,
  onRetry,
}: EngineeringCockpitProps) {
  const modeChanges = changes.filter((c) => (c.mode ?? 'DEMO') === dataMode);
  const otherModeCount = changes.length - modeChanges.length;
  const metrics = computeCockpitMetrics(modeChanges, assessmentsByChangeId);

  return (
    <section aria-label="Engineering Cockpit">
      <div className="ps-section-header">
        <div>
          <h2 className="ps-section-header__title">Engineering Cockpit</h2>
          <p className="ps-section-header__desc">
            Active supplier component changes, deterministic impact assessments, evidence gaps, and Jira remediation status.
          </p>
        </div>
        <button
          type="button"
          className="ps-btn ps-btn-primary"
          onClick={onRegisterChange}
        >
          Register change
        </button>
      </div>

      {loading && (
        <StateBlock
          kind="loading"
          title="Loading Engineering Cockpit…"
          message="Fetching registered engineering changes and assessment records."
        />
      )}

      {!loading && error && (
        <StateBlock
          kind="error"
          error={error}
          actionLabel="Retry"
          onAction={onRetry}
        />
      )}

      {!loading && !error && actionError && (
        <div style={{ marginBottom: '14px' }}>
          <StateBlock kind="error" error={actionError} />
        </div>
      )}

      {!loading && !error && modeChanges.length === 0 && (
        <div style={{ display: 'grid', gap: '14px' }}>
          <StateBlock
            kind="empty"
            title="No engineering changes registered"
            message={`${
              dataMode === 'LIVE'
                ? 'Choose how you want to start: inspect or seed a Jira project, or try the built-in P-204 automotive connector example right away.'
                : 'Load the built-in P-204 → P-204B example (or P-999 → P-999B no-impact control) to run an instant engineering impact check.'
            }${
              otherModeCount > 0
                ? ` (${otherModeCount} change(s) exist in ${
                    dataMode === 'LIVE' ? 'DEMO (Seeded Data)' : 'LIVE Jira Project'
                  } mode.)`
                : ''
            }`}
          />
          <div
            className="ps-form-grid"
            role="region"
            aria-label="First-run getting started options"
          >
            <article className="ps-card" style={{ margin: 0 }}>
              <h3 className="ps-section-header__title" style={{ fontSize: '15px' }}>
                Option 1 — Try built-in DEMO (P-204 → P-204B)
              </h3>
              <p className="ps-field__hint" style={{ marginTop: '6px', marginBottom: '12px' }}>
                Walk through a complete supplier change across assemblies, vehicle variants, specs, and evidence gaps with zero Jira writes required.
              </p>
              <button
                type="button"
                className="ps-btn ps-btn-primary"
                onClick={onStartDemo ?? onRegisterChange}
              >
                Try built-in DEMO P-204 example
              </button>
            </article>

            <article className="ps-card" style={{ margin: 0 }}>
              <h3 className="ps-section-header__title" style={{ fontSize: '15px' }}>
                Option 2 — Scan or seed a Jira project
              </h3>
              <p className="ps-field__hint" style={{ marginTop: '6px', marginBottom: '12px' }}>
                Scan an existing Jira project read-only, or create 10 clearly labeled sample issues in a sandbox project to test live tracking and Rovo.
              </p>
              <button
                type="button"
                className="ps-btn"
                onClick={onStartLive ?? onRegisterChange}
              >
                Scan or seed a Jira project
              </button>
            </article>
          </div>
        </div>
      )}

      {!loading && !error && modeChanges.length > 0 && (
        <>
          <div className="ps-kpi-grid" role="region" aria-label="Cockpit summary metrics">
            <article className="ps-kpi-card">
              <span className="ps-kpi-card__label">Active Changes</span>
              <span className="ps-kpi-card__value">{metrics.totalChanges}</span>
              <span className="ps-kpi-card__sub">
                {metrics.analyzedChanges} analyzed
              </span>
            </article>

            <article className="ps-kpi-card">
              <span className="ps-kpi-card__label">Impact Findings</span>
              <span className="ps-kpi-card__value">{metrics.totalFindings}</span>
              <span className="ps-kpi-card__sub">
                {metrics.confirmedFindings} confirmed · {metrics.potentialFindings} potential · {metrics.unknownFindings} unknown
              </span>
            </article>

            <article className="ps-kpi-card">
              <span className="ps-kpi-card__label">Evidence Gaps</span>
              <span className="ps-kpi-card__value">{metrics.evidenceGapCount}</span>
              <span className="ps-kpi-card__sub">
                Outdated, missing, or conflicting records
              </span>
            </article>

            <article className="ps-kpi-card">
              <span className="ps-kpi-card__label">Recent Jira Remediation</span>
              <span className="ps-kpi-card__value">
                {metrics.createdRemediationCount}
              </span>
              <span className="ps-kpi-card__sub">
                {metrics.recentIssueKeys.length > 0
                  ? metrics.recentIssueKeys.join(', ')
                  : 'No Jira issues created yet'}
              </span>
            </article>
          </div>

          <div className="ps-table-wrap">
            <table className="ps-table">
              <thead>
                <tr>
                  <th scope="col">Change Reference</th>
                  <th scope="col">Part Substitution</th>
                  <th scope="col">Supplier &amp; Summary</th>
                  <th scope="col">Workflow Status</th>
                  <th scope="col">Assessment &amp; Gaps</th>
                  <th scope="col">Jira Remediation</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {modeChanges.map((change) => {
                  const assessment = assessmentsByChangeId[change.id];
                  const counts = assessment
                    ? deriveSummaryCounts(assessment)
                    : null;
                  const isSelected = change.id === selectedChangeId;
                  const isAnalyzing = analyzingChangeId === change.id;

                  return (
                    <tr
                      key={change.id}
                      data-active={isSelected ? 'true' : 'false'}
                    >
                      <td>
                        <div className="ps-mono">
                          <strong>{change.changeReference}</strong>
                        </div>
                        <div style={{ marginTop: '4px' }}>
                          <span
                            className={`ps-badge ${
                              change.mode === 'LIVE'
                                ? 'ps-badge--confirmed'
                                : 'ps-badge--potential'
                            }`}
                          >
                            {change.mode === 'LIVE'
                              ? `LIVE${change.projectKey ? ` · ${change.projectKey}` : ''}`
                              : 'DEMO'}
                          </span>
                        </div>
                      </td>
                      <td>
                        <div className="ps-mono">
                          {change.oldComponentId} → {change.proposedComponentId}
                        </div>
                      </td>
                      <td>
                        <div>
                          <strong>{change.supplier}</strong>
                        </div>
                        <div className="ps-field__hint">{change.summary}</div>
                      </td>
                      <td>
                        <StatusBadge
                          status={change.status}
                          prefix="Change status"
                        />
                      </td>
                      <td>
                        {counts ? (
                          <div>
                            <div>
                              <strong>{counts.totalFindings}</strong> finding(s)
                            </div>
                            <div className="ps-field__hint">
                              {counts.byClassification.CONFIRMED}C /{' '}
                              {counts.byClassification.POTENTIAL}P /{' '}
                              {counts.byClassification.UNKNOWN}U ·{' '}
                              {counts.evidenceGapCount} gap(s)
                            </div>
                          </div>
                        ) : (
                          <span className="ps-field__hint">Not analyzed yet</span>
                        )}
                      </td>
                      <td>
                        {assessment && assessment.createdJiraIssueKeys.length > 0 ? (
                          <span className="ps-mono">
                            {assessment.createdJiraIssueKeys.join(', ')}
                          </span>
                        ) : (
                          <span className="ps-field__hint">None</span>
                        )}
                      </td>
                      <td>
                        <div className="ps-row-actions">
                          <button
                            type="button"
                            className="ps-btn"
                            onClick={() => onSelectChange(change.id)}
                            aria-pressed={isSelected}
                          >
                            {isSelected ? 'Selected' : 'Select'}
                          </button>
                          <button
                            type="button"
                            className="ps-btn"
                            disabled={isAnalyzing}
                            onClick={() => onRunAnalysis(change.id)}
                          >
                            {isAnalyzing
                              ? 'Analyzing…'
                              : assessment
                                ? 'Re-analyze'
                                : 'Run analysis'}
                          </button>
                          {assessment && (
                            <button
                              type="button"
                              className="ps-btn ps-btn-primary"
                              onClick={() => onOpenImpact(change.id)}
                            >
                              Explore impact
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
