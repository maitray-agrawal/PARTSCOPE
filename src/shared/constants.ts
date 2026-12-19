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
  'ASSOCIATED_WITH',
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
  SEED_LIVE_SAMPLE_DATA: 'seedLiveSampleData',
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

export const LIVE_SAMPLE_MAX_ISSUES = 12;

/**
 * Forge Node.js runtime default per-invocation limit is 25s; keep an 18s internal
 * soft budget so scanning, seeding, and traversal stop gracefully with partial
 * results and visible warnings instead of timing out abruptly.
 */
export const FORGE_FUNCTION_DEFAULT_TIMEOUT_MS = 25_000;
export const SAFE_OPERATION_TIME_BUDGET_MS = 18_000;

export interface LiveSampleBlueprint {
  readonly itemSuffix: string;
  readonly role: string;
  readonly issueType: 'Task' | 'Bug' | 'Story';
  readonly summary: string;
  readonly description: string;
  readonly linksToSuffixes: readonly string[];
}

export const LIVE_SAMPLE_ISSUE_BLUEPRINTS: readonly LiveSampleBlueprint[] = [
  {
    itemSuffix: '01',
    role: 'Changed Connector (Root)',
    issueType: 'Task',
    summary: '[Sample Data] Replace Brake Connector BRK-204 with BRK-204B (sample data)',
    description:
      'Fictional supplier PCN for sealed 8-pin brake actuator connector BRK-204 superseded by BRK-204B (sample data for PARTSCOPE live testing).',
    linksToSuffixes: ['02', '03', '06', '09'],
  },
  {
    itemSuffix: '02',
    role: 'Dependent Harness Assembly',
    issueType: 'Task',
    summary: '[Sample Data] Front Chassis Harness Assembly H-410 using BRK-204 (sample data)',
    description:
      'Engine-bay sub-harness incorporating connector BRK-204 and routing brake actuation signals across chassis variants (sample data).',
    linksToSuffixes: ['04', '05', '06'],
  },
  {
    itemSuffix: '03',
    role: 'Sub-Assembly Housing',
    issueType: 'Task',
    summary: '[Sample Data] ABS Controller Housing ASM-112 using BRK-204 (sample data)',
    description:
      'Controller mounting housing keyed to BRK-204 retention latch geometry; requires fitment and tolerance review (sample data).',
    linksToSuffixes: ['07', '08'],
  },
  {
    itemSuffix: '04',
    role: 'Vehicle Variant (Sedan)',
    issueType: 'Story',
    summary: '[Sample Data] Aurelia EV Sedan 2027 MY Vehicle Variant Program (sample data)',
    description:
      'Vehicle variant platform consuming front chassis harness H-410 for 2027 model year production release (sample data).',
    linksToSuffixes: [],
  },
  {
    itemSuffix: '05',
    role: 'Vehicle Variant (Fleet Van)',
    issueType: 'Story',
    summary: '[Sample Data] Meridian Fleet Van 2027 MY Vehicle Variant Program (sample data)',
    description:
      'Commercial vehicle variant sharing Braking harness components requiring carry-over engineering review (sample data).',
    linksToSuffixes: [],
  },
  {
    itemSuffix: '06',
    role: 'Engineering Specification',
    issueType: 'Task',
    summary: '[Sample Data] High-Vibration Ingress Specification SPEC-HV-012 (sample data)',
    description:
      'Environmental specification governing thermal shock and IP68 sealing requirements for Braking connectors (sample data).',
    linksToSuffixes: ['07', '08'],
  },
  {
    itemSuffix: '07',
    role: 'Validation Procedure',
    issueType: 'Task',
    summary: '[Sample Data] Thermal Shock & Vibration Bench Validation Procedure VAL-TH-09 (sample data)',
    description:
      'Executed bench qualification procedure covering SPEC-HV-012 thermal cycling for BRK-204 assemblies (sample data).',
    linksToSuffixes: [],
  },
  {
    itemSuffix: '08',
    role: 'Missing Verification Item',
    issueType: 'Task',
    summary: '[Sample Data] Connector Pin Retention Verification Test Plan VAL-PIN-11 (sample data)',
    description: 'TBD.',
    linksToSuffixes: [],
  },
  {
    itemSuffix: '09',
    role: 'Quality Investigation',
    issueType: 'Bug',
    summary: '[Sample Data] Quality Defect Investigation QI-2026-14 Latch Creep (sample data)',
    description:
      'Open supplier quality investigation tracking latch retention creep under high-temperature soak (sample data).',
    linksToSuffixes: ['10'],
  },
  {
    itemSuffix: '10',
    role: 'Field Service Specification',
    issueType: 'Task',
    summary: '[Sample Data] Field Service Harness Repair Specification SPEC-SRV-04 (sample data)',
    description:
      'Service procedure specification documenting field connector pin-out compatibility for service depots (sample data).',
    linksToSuffixes: [],
  },
] as const;
