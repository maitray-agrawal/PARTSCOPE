import type {
  AnalysisDataMode,
  Assessment,
  EngineeringChange,
  Evidence,
  ImpactSummaryReport,
  RankedReviewItem,
  RemediationProposal,
} from './types';

/**
 * Standard resolver error codes returned across the Forge resolver boundary.
 */
export type ApiErrorCode =
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'APPROVAL_REQUIRED'
  | 'PERMISSION_DENIED'
  | 'JIRA_API_ERROR'
  | 'STORAGE_ERROR'
  | 'CONFLICT'
  | 'TRAVERSAL_LIMIT_EXCEEDED'
  | 'ROVO_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export interface ApiError {
  code: ApiErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

export interface ApiResponse<T> {
  ok: boolean;
  data?: T;
  error?: ApiError;
}

export interface LiveJiraProjectSummary {
  id: string;
  key: string;
  name: string;
}

export interface ListProjectsResponse {
  projects: LiveJiraProjectSummary[];
  hostProjectKey?: string | null;
}

export interface LivePartCandidate {
  id: string;
  code: string;
  name: string;
  sourceKind: 'JIRA_ISSUE' | 'JIRA_COMPONENT' | 'PART_TOKEN';
  issueKey?: string;
  issueUrl?: string | null;
  linkedIssueCount: number;
  updatedAt?: string;
}

export interface ScanLiveProjectRequest {
  projectKey: string;
  forceRefresh?: boolean;
  maxIssues?: number;
  partNumberPattern?: string;
}

export interface SeedLiveSampleDataRequest {
  projectKey: string;
}

export interface SeedLiveSampleDataResponse {
  project: LiveJiraProjectSummary;
  correlationLabel: string;
  alreadyExisted: boolean;
  createdIssueKeys: string[];
  reusedIssueKeys: string[];
  rootIssueKey: string | null;
  linksCreatedCount: number;
  linksSkippedCount: number;
  linkTypeUsed: string | null;
  warnings: string[];
  partialFailureError?: string;
}

export interface ScanLiveProjectResponse {
  project: LiveJiraProjectSummary;
  scannedAt: string;
  cacheHit: boolean;
  issueCount: number;
  truncated: boolean;
  nodeCount: number;
  dependencyCount: number;
  evidenceCount: number;
  candidates: LivePartCandidate[];
  warnings: string[];
}

export interface RegisterLiveChangeRequest {
  projectKey: string;
  changeReference: string;
  supplier: string;
  oldComponentId: string;
  proposedComponentId: string;
  summary: string;
  maxDepth?: number;
  partNumberPattern?: string;
  forceRefresh?: boolean;
}

export interface RegisterChangeRequest {
  changeReference: string;
  supplier: string;
  oldComponentId: string;
  proposedComponentId: string;
  summary: string;
  projectKey?: string;
  mode?: AnalysisDataMode;
}

export interface RegisterChangeResponse {
  change: EngineeringChange;
}

export interface GetChangeRequest {
  changeId: string;
}

export interface GetChangeResponse {
  change: EngineeringChange;
}

export interface ListChangesResponse {
  changes: EngineeringChange[];
}

export interface AnalyzeChangeRequest {
  changeId: string;
}

export interface AnalyzeChangeResponse {
  change: EngineeringChange;
  assessment: Assessment;
}

export interface GetAssessmentRequest {
  changeId: string;
}

export interface GetAssessmentResponse {
  assessment: Assessment;
}

export interface GetEvidenceRequest {
  changeId: string;
  evidenceIds?: string[];
}

export interface GetEvidenceResponse {
  changeId: string;
  evidence: Evidence[];
  gapSummary: {
    current: number;
    outdated: number;
    missing: number;
    conflicting: number;
  };
}

export interface ProposeRemediationRequest {
  changeId: string;
  targetProjectKey: string;
}

export interface ProposeRemediationResponse {
  proposal: RemediationProposal;
}

export interface UpdateProposalProjectRequest {
  changeId: string;
  proposalId: string;
  targetProjectKey: string;
}

export interface UpdateProposalProjectResponse {
  proposal: RemediationProposal;
}

export interface RecordRemediationDecisionRequest {
  changeId: string;
  proposalId: string;
  decision: 'APPROVE' | 'REJECT';
  approvedTaskIds?: string[];
  rejectionReason?: string;
}

export interface RecordRemediationDecisionResponse {
  proposal: RemediationProposal;
}

export interface CreateRemediationRequest {
  changeId: string;
  proposalId: string;
  taskIds?: string[];
  idempotencyKey?: string;
}

export interface CreateRemediationResponse {
  proposal: RemediationProposal;
  createdIssueKeys: string[];
  alreadyCreatedIssueKeys: string[];
  failedTasks: Array<{
    taskId: string;
    code: ApiErrorCode;
    message: string;
  }>;
}

export interface RovoFindingView {
  findingId: string;
  nodeId: string;
  code: string;
  name: string;
  type: string;
  classification: string;
  depth: number;
  relationshipPath: string[];
  edgeIds: string[];
  alternatePathCount: number;
  evidenceIds: string[];
  evidenceReferences: string[];
  evidenceStatus: string;
  why?: string;
  url?: string | null;
}

export interface RovoEvidenceRecord {
  evidenceId: string;
  title: string;
  sourceReference: string;
  sourceType: string;
  revision: string;
  status: string;
  reviewDate: string | null;
  summary: string;
  url?: string | null;
  conflictingWithIds?: string[];
}

export interface RovoDependencyPathView {
  findingId: string;
  nodeId: string;
  code: string;
  classification: string;
  depth: number;
  relationshipPath: string[];
  edgeIds: string[];
  alternatePathCount: number;
}

export interface RovoRemediationSummary {
  proposalId: string;
  targetProjectKey?: string | null;
  status: string;
  approvalRequired: boolean;
  taskCount: number;
  createdJiraIssueKeys: string[];
  tasks: Array<{
    id: string;
    title: string;
    approvalState: string;
    classification: string;
    jiraIssueKey: string | null;
    jiraIssueUrl?: string | null;
  }>;
}

export interface RovoContextInvestigation {
  available: boolean;
  manifestConfigured: boolean;
  runtimeAvailabilityMode: 'JIRA_RUNTIME_BRIDGE';
  statusMessage: string;
  changeId: string;
  mode: AnalysisDataMode;
  projectKey?: string;
  summary: string;
  confirmedFindingsCount: number;
  potentialFindingsCount: number;
  unknownFindingsCount: number;
  impactSummary: ImpactSummaryReport;
  needsHumanReviewFirst: RankedReviewItem[];
  affectedVehicleVariants: RovoFindingView[];
  affectedComponents: RovoFindingView[];
  relevantProceduresAndSpecs: RovoFindingView[];
  qualityInvestigations: RovoFindingView[];
  allFindings: RovoFindingView[];
  evidenceGaps: RovoEvidenceRecord[];
  evidenceSources: RovoEvidenceRecord[];
  dependencyPaths: RovoDependencyPathView[];
  assessmentWarnings: string[];
  remediationSummary: RovoRemediationSummary | null;
  truncated: boolean;
  totalAvailableCount: number;
  truncationNotice?: string;
  guardrails: string[];
}

export interface RovoEvidenceActionResponse {
  changeId: string;
  mode: AnalysisDataMode;
  projectKey?: string;
  summary: string;
  requestedEvidenceId: string | null;
  evidenceFound: boolean;
  evidence: Evidence[];
  gapSummary: {
    current: number;
    outdated: number;
    missing: number;
    conflicting: number;
  };
  truncated: boolean;
  totalAvailableCount: number;
  truncationNotice?: string;
  warnings: string[];
  guardrails: string[];
}

export interface RovoRemediationActionResponse {
  changeId: string;
  mode: AnalysisDataMode;
  projectKey?: string;
  summary: string;
  remediationSummary: RovoRemediationSummary | null;
  guardrails: string[];
}

export interface InvestigateChangeRequest {
  changeId: string;
}

export interface AppHealthResponse {
  service: string;
  version: string;
  timestamp: string;
  storageReady: boolean;
  datasetNodeCount: number;
  rovoConfiguredInManifest: boolean;
  rovoAvailabilityMode: 'JIRA_RUNTIME_BRIDGE';
  activeDatasetId?: string;
  activeDatasetVersion?: string;
  datasetValidationStatus?: 'VALID' | 'INVALID';
  datasetValidationWarnings?: string[];
  datasetValidationErrorCount?: number;
  datasetDependencyCount?: number;
  datasetEvidenceCount?: number;
  diagnosticError?: string;
}
