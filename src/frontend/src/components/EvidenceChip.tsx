import type { EvidenceStatus } from '../../../shared/types';

interface EvidenceMeta {
  icon: string;
  label: string;
  toneClass: string;
  description: string;
}

const EVIDENCE_META: Record<EvidenceStatus, EvidenceMeta> = {
  CURRENT: {
    icon: '✓',
    label: 'CURRENT',
    toneClass: 'ps-evidence-chip--current',
    description: 'Evidence record is current and verified',
  },
  OUTDATED: {
    icon: '◷',
    label: 'OUTDATED',
    toneClass: 'ps-evidence-chip--outdated',
    description: 'Evidence revision is superseded and needs re-verification',
  },
  MISSING: {
    icon: '⊘',
    label: 'MISSING',
    toneClass: 'ps-evidence-chip--missing',
    description: 'Required supporting evidence is missing',
  },
  CONFLICTING: {
    icon: '⚠',
    label: 'CONFLICTING',
    toneClass: 'ps-evidence-chip--conflicting',
    description: 'Evidence conflicts with another engineering record',
  },
};

export interface EvidenceChipProps {
  status: EvidenceStatus;
  sourceReference?: string;
}

/**
 * Accessible evidence status chip displaying icon + text + colour.
 */
export function EvidenceChip({ status, sourceReference }: EvidenceChipProps) {
  const meta = EVIDENCE_META[status];
  const fullLabel = sourceReference
    ? `${meta.label} · ${sourceReference}`
    : meta.label;

  return (
    <span
      className={`ps-evidence-chip ${meta.toneClass}`}
      title={meta.description}
      aria-label={`Evidence status ${fullLabel}: ${meta.description}`}
    >
      <span aria-hidden="true">{meta.icon}</span>
      <span>{fullLabel}</span>
    </span>
  );
}
