import { invoke } from '@forge/bridge';
import type {
  AnalyzeChangeRequest,
  AnalyzeChangeResponse,
  ApiResponse,
  AppHealthResponse,
  CreateRemediationRequest,
  CreateRemediationResponse,
  GetAssessmentRequest,
  GetAssessmentResponse,
  GetChangeRequest,
  GetChangeResponse,
  GetEvidenceRequest,
  GetEvidenceResponse,
  InvestigateChangeRequest,
  ListChangesResponse,
  ListProjectsResponse,
  ProposeRemediationRequest,
  ProposeRemediationResponse,
  RecordRemediationDecisionRequest,
  RecordRemediationDecisionResponse,
  RegisterChangeRequest,
  RegisterChangeResponse,
  RegisterLiveChangeRequest,
  RovoContextInvestigation,
  ScanLiveProjectRequest,
  ScanLiveProjectResponse,
  SeedLiveSampleDataRequest,
  SeedLiveSampleDataResponse,
  UpdateProposalProjectRequest,
  UpdateProposalProjectResponse,
} from '../../../shared/api';
import { RESOLVER_OPERATIONS } from '../../../shared/constants';

function isMetadataWrapper<T>(
  value: T | { body: T }
): value is { body: T } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'body' in value &&
    !('ok' in value)
  );
}

async function callResolver<TReq extends object, TRes>(
  operation: string,
  payload: TReq
): Promise<ApiResponse<TRes>> {
  const response = await invoke<Record<string, unknown>, ApiResponse<TRes>>(
    operation,
    payload as Record<string, unknown>
  );
  return isMetadataWrapper(response) ? response.body : response;
}

/**
 * Typed Forge resolver client for the PARTSCOPE Custom UI (feature/ui).
 */
export const partscopeApi = {
  getHealth: () =>
    callResolver<Record<string, never>, AppHealthResponse>(
      RESOLVER_OPERATIONS.GET_HEALTH,
      {}
    ),
  listProjects: () =>
    callResolver<Record<string, never>, ListProjectsResponse>(
      RESOLVER_OPERATIONS.LIST_PROJECTS,
      {}
    ),
  scanLiveProject: (payload: ScanLiveProjectRequest) =>
    callResolver<ScanLiveProjectRequest, ScanLiveProjectResponse>(
      RESOLVER_OPERATIONS.SCAN_LIVE_PROJECT,
      payload
    ),
  registerLiveChange: (payload: RegisterLiveChangeRequest) =>
    callResolver<RegisterLiveChangeRequest, RegisterChangeResponse>(
      RESOLVER_OPERATIONS.REGISTER_LIVE_CHANGE,
      payload
    ),
  seedLiveSampleData: (payload: SeedLiveSampleDataRequest) =>
    callResolver<SeedLiveSampleDataRequest, SeedLiveSampleDataResponse>(
      RESOLVER_OPERATIONS.SEED_LIVE_SAMPLE_DATA,
      payload
    ),
  registerChange: (payload: RegisterChangeRequest) =>
    callResolver<RegisterChangeRequest, RegisterChangeResponse>(
      RESOLVER_OPERATIONS.REGISTER_CHANGE,
      payload
    ),
  getChange: (payload: GetChangeRequest) =>
    callResolver<GetChangeRequest, GetChangeResponse>(
      RESOLVER_OPERATIONS.GET_CHANGE,
      payload
    ),
  listChanges: () =>
    callResolver<Record<string, never>, ListChangesResponse>(
      RESOLVER_OPERATIONS.LIST_CHANGES,
      {}
    ),
  analyzeChange: (payload: AnalyzeChangeRequest) =>
    callResolver<AnalyzeChangeRequest, AnalyzeChangeResponse>(
      RESOLVER_OPERATIONS.ANALYZE_CHANGE,
      payload
    ),
  getAssessment: (payload: GetAssessmentRequest) =>
    callResolver<GetAssessmentRequest, GetAssessmentResponse>(
      RESOLVER_OPERATIONS.GET_ASSESSMENT,
      payload
    ),
  getEvidence: (payload: GetEvidenceRequest) =>
    callResolver<GetEvidenceRequest, GetEvidenceResponse>(
      RESOLVER_OPERATIONS.GET_EVIDENCE,
      payload
    ),
  proposeRemediation: (payload: ProposeRemediationRequest) =>
    callResolver<ProposeRemediationRequest, ProposeRemediationResponse>(
      RESOLVER_OPERATIONS.PROPOSE_REMEDIATION,
      payload
    ),
  updateProposalProject: (payload: UpdateProposalProjectRequest) =>
    callResolver<UpdateProposalProjectRequest, UpdateProposalProjectResponse>(
      RESOLVER_OPERATIONS.UPDATE_PROPOSAL_PROJECT,
      payload
    ),
  recordRemediationDecision: (payload: RecordRemediationDecisionRequest) =>
    callResolver<RecordRemediationDecisionRequest, RecordRemediationDecisionResponse>(
      RESOLVER_OPERATIONS.RECORD_REMEDIATION_DECISION,
      payload
    ),
  createRemediation: (payload: CreateRemediationRequest) =>
    callResolver<CreateRemediationRequest, CreateRemediationResponse>(
      RESOLVER_OPERATIONS.CREATE_REMEDIATION,
      payload
    ),
  investigateWithRovo: (payload: InvestigateChangeRequest) =>
    callResolver<InvestigateChangeRequest, RovoContextInvestigation>(
      RESOLVER_OPERATIONS.INVESTIGATE_WITH_ROVO,
      payload
    ),
};
