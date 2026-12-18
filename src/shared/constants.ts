import type {
  DependencyRelationType,
  EvidenceSourceType,
  EvidenceStatus,
  ImpactNodeType,
  RelationshipClassification,
} from './types';

export const RELATIONSHIP_CLASSIFICATIONS: readonly RelationshipClassification[] = [
  'CONFIRMED',
  'POTENTIAL',
  'UNKNOWN',
] as const;

export const EVIDENCE_STATUSES: readonly EvidenceStatus[] = [
  'CURRENT',
  'OUTDATED',
  'MISSING',
  'CONFLICTING',
] as const;

export const IMPACT_NODE_TYPES: readonly ImpactNodeType[] = [
  'COMPONENT',
  'VEHICLE_VARIANT',
  'SPECIFICATION',
  'VALIDATION_PROCEDURE',
  'QUALITY_INVESTIGATION',
] as const;

export const DEPENDENCY_RELATION_TYPES: readonly DependencyRelationType[] = [
  'USED_IN',
  'GOVERNED_BY',
  'VALIDATED_BY',
  'INVESTIGATED_IN',
  'REPLACED_BY',
  'DEPENDS_ON',
] as const;

export const EVIDENCE_SOURCE_TYPES: readonly EvidenceSourceType[] = [
  'ENGINEERING_SPEC',
  'TEST_REPORT',
  'SUPPLIER_NOTICE',
  'QUALITY_RECORD',
  'BOM_RECORD',
  'CHANGE_RECORD',
] as const;

/**
 * Precedence order when combining multiple relationship classifications along a path
 * or across duplicate paths.
 *
 * Rules:
 * - Along a single path, a chain cannot be stronger than its weakest link:
 *   UNKNOWN > POTENTIAL > CONFIRMED (weakest dominates along a path).
 * - Across multiple paths to the same node, a CONFIRMED path confirms reachability,
 *   while POTENTIAL beats UNKNOWN. Never silently promote POTENTIAL/UNKNOWN to CONFIRMED
 *   unless an explicit CONFIRMED path exists.
 */
export const CLASSIFICATION_PATH_WEAKNESS_RANK: Record<
  RelationshipClassification,
  number
> = {
  CONFIRMED: 0,
  POTENTIAL: 1,
  UNKNOWN: 2,
};

/**
 * Precedence order for summarizing evidence status across a finding's evidence IDs.
 * Higher number = higher severity gap that must surface to engineers.
 */
export const EVIDENCE_SEVERITY_RANK: Record<EvidenceStatus, number> = {
  CURRENT: 0,
  OUTDATED: 1,
  MISSING: 2,
  CONFLICTING: 3,
};

export const DEFAULT_PART_NUMBER_REGEX =
  '\\b(?:[A-Z]{1,6}-\\d{2,6}(?:-[A-Z0-9]{1,8})?|[A-Z]{2,}\\d{3,}(?:-[A-Z0-9]{1,8})?)\\b';

export const DEFAULT_LIVE_MAX_DEPTH = 4;
export const DEFAULT_LIVE_MAX_ISSUES = 500;

export const RESOLVER_OPERATIONS = {
  GET_HEALTH: 'getHealth',
  LIST_PROJECTS: 'listProjects',
  SCAN_LIVE_PROJECT: 'scanLiveProject',
  REGISTER_LIVE_CHANGE: 'registerLiveChange',
  REGISTER_CHANGE: 'registerChange',
  GET_CHANGE: 'getChange',
  LIST_CHANGES: 'listChanges',
  ANALYZE_CHANGE: 'analyzeChange',
  GET_ASSESSMENT: 'getAssessment',
  GET_EVIDENCE: 'getEvidence',
  PROPOSE_REMEDIATION: 'proposeRemediation',
  UPDATE_PROPOSAL_PROJECT: 'updateProposalProject',
  RECORD_REMEDIATION_DECISION: 'recordRemediationDecision',
  CREATE_REMEDIATION: 'createRemediation',
  INVESTIGATE_WITH_ROVO: 'investigateWithRovo',
} as const;

export const ROVO_GUARDRAILS: readonly string[] = [
  'Rovo is read-only and explains only retrieved PARTSCOPE assessment records.',
  'Rovo must never invent evidence or alter CONFIRMED/POTENTIAL/UNKNOWN labels.',
  'Rovo cannot approve engineering substitutions or certify vehicle safety.',
  'Jira issue creation requires explicit human approval recorded server-side.',
] as const;

export interface DemoChangePreset {
  readonly id: 'P204_CONNECTOR' | 'P999_NO_IMPACT';
  readonly buttonLabel: string;
  readonly supplier: string;
  readonly changeReference: string;
  readonly oldComponentId: string;
  readonly proposedComponentId: string;
  readonly summary: string;
  readonly expectedFindingsCount: number;
}

export const DEMO_CHANGE_PRESETS: readonly DemoChangePreset[] = [
  {
    id: 'P204_CONNECTOR',
    buttonLabel: 'Fill P-204 → P-204B example',
    supplier: 'Kestrel Connect Systems',
    changeReference: 'PCN-2026-204B-NEW',
    oldComponentId: 'P-204',
    proposedComponentId: 'P-204B',
    summary: 'Replacement connector P-204B with updated housing retention latch.',
    expectedFindingsCount: 8,
  },
  {
    id: 'P999_NO_IMPACT',
    buttonLabel: 'Fill P-999 → P-999B (no-impact) example',
    supplier: 'Meridian Fasteners',
    changeReference: 'PCN-2026-999B-NEW',
    oldComponentId: 'P-999',
    proposedComponentId: 'P-999B',
    summary:
      'Surface finish revision on isolated bracket clip P-999 (no-impact check).',
    expectedFindingsCount: 0,
  },
] as const;
