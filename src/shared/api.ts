import type {
  Assessment,
  EngineeringChange,
  Evidence,
  RemediationProposal,
} from './types.js';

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

export interface RegisterChangeRequest {
  changeReference: string;
  supplier: string;
  oldComponentId: string;
  proposedComponentId: string;
  summary: string;
  projectKey?: string;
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

export interface RovoContextInvestigation {
  available: boolean;
  verifiedInSite: boolean;
  statusMessage: string;
  changeId: string;
  summary: string;
  confirmedFindingsCount: number;
  potentialFindingsCount: number;
  unknownFindingsCount: number;
  evidenceGaps: Array<{
    evidenceId: string;
    status: string;
    sourceReference: string;
    summary: string;
  }>;
  relevantProceduresAndSpecs: Array<{
    nodeId: string;
    code: string;
    name: string;
    type: string;
    classification: string;
    evidenceIds: string[];
  }>;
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
  rovoVerifiedInSite: boolean;
}
