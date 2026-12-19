/**
 * Canonical PARTSCOPE Domain Model Types.
 *
 * Ownership: Maitray (main branch).
 * Feature branches (feature/ui, feature/data) consume these definitions without
 * inventing alternative field names or status values.
 */

export type RelationshipClassification = 'CONFIRMED' | 'POTENTIAL' | 'UNKNOWN';

export type EvidenceStatus = 'CURRENT' | 'OUTDATED' | 'MISSING' | 'CONFLICTING';

export type EngineeringChangeStatus =
  | 'DRAFT'
  | 'ANALYZED'
  | 'IN_REVIEW'
  | 'REMEDIATION_CREATED';

export type ImpactNodeType =
  | 'COMPONENT'
  | 'VEHICLE_VARIANT'
  | 'SPECIFICATION'
  | 'VALIDATION_PROCEDURE'
  | 'QUALITY_INVESTIGATION';

export type DependencyRelationType =
  | 'USED_IN'
  | 'GOVERNED_BY'
  | 'VALIDATED_BY'
  | 'INVESTIGATED_IN'
  | 'REPLACED_BY'
  | 'DEPENDS_ON'
  | 'ASSOCIATED_WITH';

export type EvidenceSourceType =
  | 'ENGINEERING_SPEC'
  | 'TEST_REPORT'
  | 'SUPPLIER_NOTICE'
  | 'QUALITY_RECORD'
  | 'BOM_RECORD'
  | 'CHANGE_RECORD';

export type AssessmentApprovalStatus =
  | 'PENDING'
  | 'PROPOSED'
  | 'APPROVED'
  | 'REJECTED'
  | 'REMEDIATION_CREATED';

export type RemediationApprovalState =
  | 'PROPOSED'
  | 'APPROVED'
  | 'REJECTED'
  | 'CREATED'
  | 'FAILED';

export type RemediationProposalStatus =
  | 'DRAFT'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'REJECTED'
  | 'PARTIALLY_CREATED'
  | 'CREATED'
  | 'FAILED';

export type AnalysisDataMode = 'LIVE' | 'DEMO';

export interface RankedReviewItem {
  findingId: string;
  nodeId: string;
  code: string;
  name: string;
  type: ImpactNodeType;
  classification: RelationshipClassification;
  evidenceStatus: EvidenceStatus;
  depth: number;
  priorityRank: number;
  reasons: string[];
}

export interface ImpactSummaryReport {
  mode: AnalysisDataMode;
  projectKey?: string;
  totalImpactedEntities: number;
  vehicleVariantsAffected: number;
  componentsAffected: number;
  specificationsAndValidationAffected: number;
  qualityInvestigationsAffected: number;
  confirmedCount: number;
  potentialCount: number;
  unknownCount: number;
  evidenceGapCount: number;
  needsHumanReviewFirst: RankedReviewItem[];
}

export interface EngineeringChange {
  id: string;
  changeReference: string;
  supplier: string;
  oldComponentId: string;
  rootIssueKey?: string;
  proposedComponentId: string;
  summary: string;
  status: EngineeringChangeStatus;
  mode?: AnalysisDataMode;
  projectKey?: string;
  maxDepth?: number;
  partNumberPattern?: string;
  createdBy?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ImpactNode {
  id: string;
  code: string;
  name: string;
  type: ImpactNodeType;
  revision?: string;
  description?: string;
  ownerTeam?: string;
  metadata?: Record<string, string | number | boolean>;
}

export interface Dependency {
  id: string;
  sourceId: string;
  targetId: string;
  relationType: DependencyRelationType;
  classification: RelationshipClassification;
  evidenceIds: string[];
  rationale?: string;
}

export interface Evidence {
  id: string;
  title: string;
  sourceReference: string;
  sourceType: EvidenceSourceType;
  revision: string;
  status: EvidenceStatus;
  reviewDate: string | null;
  summary: string;
  conflictingWithIds?: string[];
  url?: string;
}

export interface ImpactFinding {
  id: string;
  nodeId: string;
  node: ImpactNode;
  depth: number;
  relationshipPath: string[];
  edgeIds: string[];
  edgeClassifications: RelationshipClassification[];
  alternatePathCount: number;
  classification: RelationshipClassification;
  evidenceIds: string[];
  evidenceStatusSummary: EvidenceStatus;
  rationale: string;
}

export interface AssessmentSummaryCounts {
  totalFindings: number;
  byNodeType: Record<ImpactNodeType, number>;
  byClassification: Record<RelationshipClassification, number>;
  byEvidenceStatus: Record<EvidenceStatus, number>;
  evidenceGapCount: number;
}

export interface Assessment {
  id: string;
  changeId: string;
  mode?: AnalysisDataMode;
  projectKey?: string;
  rootComponentId: string;
  rootIssueKey?: string;
  analyzedAt: string;
  findings: ImpactFinding[];
  evidence: Evidence[];
  summaryCounts: AssessmentSummaryCounts;
  impactSummary?: ImpactSummaryReport;
  approvalStatus: AssessmentApprovalStatus;
  approvedBy?: string;
  approvedAt?: string;
  createdJiraIssueKeys: string[];
  warnings: string[];
}

export interface RemediationTask {
  id: string;
  proposalId: string;
  title: string;
  description: string;
  issueType: 'Task' | 'Bug' | 'Story';
  priority: 'Highest' | 'High' | 'Medium' | 'Low';
  targetProjectKey: string;
  linkedFindingIds: string[];
  linkedEvidenceIds: string[];
  classification: RelationshipClassification;
  approvalState: RemediationApprovalState;
  jiraIssueKey: string | null;
  jiraIssueUrl: string | null;
  lastError: string | null;
}

export interface RemediationProposal {
  id: string;
  changeId: string;
  assessmentId: string;
  targetProjectKey?: string;
  createdAt: string;
  updatedAt: string;
  status: RemediationProposalStatus;
  approvedBy: string | null;
  approvedAt: string | null;
  rejectedBy: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  tasks: RemediationTask[];
}

export interface DependencyDataset {
  datasetId: string;
  version: string;
  nodes: ImpactNode[];
  dependencies: Dependency[];
  evidence: Evidence[];
}
