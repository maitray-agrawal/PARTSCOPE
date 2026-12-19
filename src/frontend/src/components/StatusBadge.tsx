import type {
  AnalysisDataMode,
  AssessmentApprovalStatus,
  EngineeringChangeStatus,
  RelationshipClassification,
  RemediationApprovalState,
  RemediationProposalStatus,
} from '../../../shared/types';

export type AnyStatusValue =
  | RelationshipClassification
  | EngineeringChangeStatus
  | AssessmentApprovalStatus
  | RemediationApprovalState
  | RemediationProposalStatus;

interface BadgeMeta {
  icon: string;
  label: string;
  toneClass: string;
  description: string;
}

const STATUS_META: Record<AnyStatusValue, BadgeMeta> = {
  CONFIRMED: {
    icon: '✓',
    label: 'CONFIRMED',
    toneClass: 'ps-badge--confirmed',
    description: 'Confirmed by explicit source record',
  },
  POTENTIAL: {
    icon: '◐',
    label: 'POTENTIAL',
    toneClass: 'ps-badge--potential',
    description: 'Potential relationship requiring engineering verification',
  },
  UNKNOWN: {
    icon: '?',
    label: 'UNKNOWN',
    toneClass: 'ps-badge--unknown',
    description: 'Insufficient evidence to determine relationship',
  },
  DRAFT: {
    icon: '○',
    label: 'DRAFT',
    toneClass: 'ps-badge--neutral',
    description: 'Registered draft awaiting impact analysis',
  },
  ANALYZED: {
    icon: '◈',
    label: 'ANALYZED',
    toneClass: 'ps-badge--confirmed',
    description: 'Deterministic impact assessment completed',
  },
  IN_REVIEW: {
    icon: '◔',
    label: 'IN REVIEW',
    toneClass: 'ps-badge--potential',
    description: 'Remediation proposals pending engineering review',
  },
  REMEDIATION_CREATED: {
    icon: '✓',
    label: 'REMEDIATION CREATED',
    toneClass: 'ps-badge--confirmed',
    description: 'Approved Jira remediation issues created',
  },
  PENDING: {
    icon: '○',
    label: 'PENDING',
    toneClass: 'ps-badge--neutral',
    description: 'Assessment pending remediation proposal',
  },
  PROPOSED: {
    icon: '◔',
    label: 'PROPOSED',
    toneClass: 'ps-badge--potential',
    description: 'Proposed task awaiting human decision',
  },
  PENDING_APPROVAL: {
    icon: '◔',
    label: 'PENDING APPROVAL',
    toneClass: 'ps-badge--potential',
    description: 'Awaiting explicit server-recorded human approval',
  },
  APPROVED: {
    icon: '✓',
    label: 'APPROVED',
    toneClass: 'ps-badge--confirmed',
    description: 'Approved by reviewer on server',
  },
  REJECTED: {
    icon: '✕',
    label: 'REJECTED',
    toneClass: 'ps-badge--danger',
    description: 'Rejected by reviewer; no Jira issues created',
  },
  PARTIALLY_CREATED: {
    icon: '◐',
    label: 'PARTIALLY CREATED',
    toneClass: 'ps-badge--potential',
    description: 'Some Jira issues created; remaining tasks can retry safely',
  },
  CREATED: {
    icon: '✓',
    label: 'CREATED',
    toneClass: 'ps-badge--confirmed',
    description: 'Jira issue created and linked',
  },
  FAILED: {
    icon: '!',
    label: 'FAILED',
    toneClass: 'ps-badge--danger',
    description: 'Jira creation failed; safe to retry if approved',
  },
};

export interface StatusBadgeProps {
  status: AnyStatusValue;
  prefix?: string;
  mode?: AnalysisDataMode;
}

const LIVE_CONFIRMED_META: BadgeMeta = {
  icon: '✓',
  label: 'Confirmed in Jira (explicit dependency link)',
  toneClass: 'ps-badge--confirmed',
  description:
    'A recorded Jira dependency relationship; it still needs engineering review.',
};

/**
 * Accessible status and relationship classification badge.
 * Always conveys meaning via icon + text label + colour (never colour alone).
 */
export function StatusBadge({ status, prefix, mode }: StatusBadgeProps) {
  const meta =
    mode === 'LIVE' && status === 'CONFIRMED'
      ? LIVE_CONFIRMED_META
      : STATUS_META[status];
  return (
    <span
      className={`ps-badge ${meta.toneClass}`}
      title={meta.description}
      aria-label={`${prefix ? `${prefix}: ` : ''}${meta.label} (${meta.description})`}
    >
      <span aria-hidden="true">{meta.icon}</span>
      <span>{meta.label}</span>
    </span>
  );
}
