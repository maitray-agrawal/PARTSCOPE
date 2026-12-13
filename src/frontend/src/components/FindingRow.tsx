import type { ImpactFinding, ImpactNodeType } from '../../../shared/types';
import { EvidenceChip } from './EvidenceChip';
import { StatusBadge } from './StatusBadge';

const NODE_TYPE_LABELS: Record<ImpactNodeType, string> = {
  COMPONENT: 'Component',
  VEHICLE_VARIANT: 'Vehicle Variant',
  SPECIFICATION: 'Specification',
  VALIDATION_PROCEDURE: 'Validation Procedure',
  QUALITY_INVESTIGATION: 'Quality Investigation',
};

export interface FindingRowProps {
  finding: ImpactFinding;
  selected?: boolean;
  onSelect?: (finding: ImpactFinding) => void;
}

/**
 * Accessible impact finding row displaying affected entity, relationship path,
 * alternate path count, classification, and evidence state.
 */
export function FindingRow({ finding, selected = false, onSelect }: FindingRowProps) {
  const hopLabel =
    finding.depth === 1 ? 'Hop 1 (Direct)' : `Hop ${finding.depth} (Multi-hop)`;

  return (
    <article
      className="ps-finding-row"
      aria-label={`Finding ${finding.node.code} ${finding.node.name}`}
      data-selected={selected ? 'true' : 'false'}
    >
      <div className="ps-finding-row__header">
        <div className="ps-finding-row__title">
          <span className="ps-finding-row__code">{finding.node.code}</span>
          <strong>{finding.node.name}</strong>
          <span className="ps-badge ps-badge--neutral">
            {NODE_TYPE_LABELS[finding.node.type]}
          </span>
        </div>

        <div className="ps-finding-row__title">
          <StatusBadge status={finding.classification} prefix="Classification" />
          <EvidenceChip status={finding.evidenceStatusSummary} />
        </div>
      </div>

      <div className="ps-finding-row__meta">
        <span>{hopLabel}</span>
        {finding.node.revision && <span>Revision: {finding.node.revision}</span>}
        {finding.node.ownerTeam && <span>Owner: {finding.node.ownerTeam}</span>}
        {finding.alternatePathCount > 0 && (
          <span>Alternate paths: +{finding.alternatePathCount}</span>
        )}
        <span>Cited evidence: {finding.evidenceIds.length}</span>
      </div>

      <div className="ps-finding-row__path" aria-label="Relationship path">
        {finding.relationshipPath.join(' -> ')}
      </div>

      <div className="ps-finding-row__header">
        <span>{finding.rationale}</span>
        {onSelect && (
          <button
            type="button"
            className="ps-btn"
            onClick={() => onSelect(finding)}
          >
            Inspect evidence
          </button>
        )}
      </div>
    </article>
  );
}
