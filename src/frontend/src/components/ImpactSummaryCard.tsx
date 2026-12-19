import type { Assessment, EngineeringChange } from '../../../shared/types';
import { resolveImpactSummary } from '../utils/assessmentSelectors';
import { EvidenceChip } from './EvidenceChip';
import { StatusBadge } from './StatusBadge';

export interface ImpactSummaryCardProps {
  assessment: Assessment;
  change?: EngineeringChange | null;
  onSelectFinding?: (findingId: string) => void;
}

/**
 * Displays deterministic, strictly computed impact counts and a ranked
 * "Needs Human Review First" queue derived directly from Assessment findings.
 */
export function ImpactSummaryCard({
  assessment,
  change,
  onSelectFinding,
}: ImpactSummaryCardProps) {
  const summary = resolveImpactSummary(assessment, change);

  return (
    <section
      className="ps-card ps-impact-summary"
      aria-label="Impact summary and review priority"
    >
      <div className="ps-impact-summary__header">
        <div>
          <h3 className="ps-section-header__title" style={{ fontSize: '15px' }}>
            Impact Summary
          </h3>
          <p className="ps-field__hint">
            Calculated directly from dependency paths and linked evidence — not AI-generated estimates.
            {summary.mode === 'LIVE'
              ? ' LIVE evidence is inferred from Jira metadata (heuristic) and requires human confirmation.'
              : ''}
          </p>
        </div>
        <span
          className={`ps-badge ${
            summary.mode === 'LIVE' ? 'ps-badge--confirmed' : 'ps-badge--potential'
          }`}
        >
          {summary.mode === 'LIVE'
            ? `LIVE${summary.projectKey ? ` · ${summary.projectKey}` : ''}`
            : 'DEMO (Seeded)'}
        </span>
      </div>

      <div className="ps-impact-summary__metrics">
        <div className="ps-summary-metric">
          <span className="ps-summary-metric__num">
            {summary.totalImpactedEntities}
          </span>
          <span className="ps-summary-metric__label">Total impacted</span>
        </div>
        <div className="ps-summary-metric">
          <span className="ps-summary-metric__num">
            {summary.vehicleVariantsAffected}
          </span>
          <span className="ps-summary-metric__label">Vehicle variants</span>
        </div>
        <div className="ps-summary-metric">
          <span className="ps-summary-metric__num">
            {summary.componentsAffected}
          </span>
          <span className="ps-summary-metric__label">Components</span>
        </div>
        <div className="ps-summary-metric">
          <span className="ps-summary-metric__num">
            {summary.specificationsAndValidationAffected}
          </span>
          <span className="ps-summary-metric__label">Specs &amp; validation</span>
        </div>
        <div className="ps-summary-metric">
          <span className="ps-summary-metric__num">
            {summary.qualityInvestigationsAffected}
          </span>
          <span className="ps-summary-metric__label">Quality investigations</span>
        </div>
        <div className="ps-summary-metric">
          <span className="ps-summary-metric__num">{summary.evidenceGapCount}</span>
          <span className="ps-summary-metric__label">Evidence gaps</span>
        </div>
      </div>

      <div className="ps-impact-summary__queue">
        <div className="ps-field__label" style={{ marginBottom: '6px' }}>
          Needs human review first ({summary.needsHumanReviewFirst.length})
        </div>
        {summary.needsHumanReviewFirst.length === 0 ? (
          <p className="ps-field__hint">
            No downstream impacted records require review for this change.
          </p>
        ) : (
          <ol className="ps-review-queue">
            {summary.needsHumanReviewFirst.map((item) => (
              <li key={item.findingId} className="ps-review-queue__item">
                <div className="ps-review-queue__main">
                  <span className="ps-badge ps-badge--neutral">
                    #{item.priorityRank}
                  </span>
                  <span className="ps-mono">
                    <strong>{item.code}</strong>
                  </span>
                  <span>{item.name}</span>
                  <StatusBadge status={item.classification} mode={summary.mode} />
                  <EvidenceChip status={item.evidenceStatus} />
                </div>
                <div className="ps-review-queue__meta">
                  <span className="ps-field__hint">
                    {item.reasons.join(' · ')}
                  </span>
                  {onSelectFinding && (
                    <button
                      type="button"
                      className="ps-btn"
                      onClick={() => onSelectFinding(item.findingId)}
                    >
                      Focus finding
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}
