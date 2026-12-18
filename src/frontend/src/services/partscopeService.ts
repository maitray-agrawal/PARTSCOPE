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

export type ServiceMode = 'mock' | 'forge';

export type MockFaultMode =
  | 'none'
  | 'api_error'
  | 'permission_denied'
  | 'rovo_unavailable'
  | 'partial_jira_failure';

export interface MockServiceOptions {
  delayMs?: number;
  faultMode?: MockFaultMode;
  callerAccountId?: string;
}

/**
 * Canonical frontend service boundary mirroring backend resolver operations
 * defined in src/shared/api.ts and src/shared/constants.ts.
 */
export interface PartscopeService {
  getHealth(): Promise<ApiResponse<AppHealthResponse>>;
  listProjects(): Promise<ApiResponse<ListProjectsResponse>>;
  scanLiveProject(
    payload: ScanLiveProjectRequest
  ): Promise<ApiResponse<ScanLiveProjectResponse>>;
  registerLiveChange(
    payload: RegisterLiveChangeRequest
  ): Promise<ApiResponse<RegisterChangeResponse>>;
  seedLiveSampleData?(
    payload: SeedLiveSampleDataRequest
  ): Promise<ApiResponse<SeedLiveSampleDataResponse>>;
  listChanges(): Promise<ApiResponse<ListChangesResponse>>;
  registerChange(
    payload: RegisterChangeRequest
  ): Promise<ApiResponse<RegisterChangeResponse>>;
  getChange(
    payload: GetChangeRequest
  ): Promise<ApiResponse<GetChangeResponse>>;
  analyzeChange(
    payload: AnalyzeChangeRequest
  ): Promise<ApiResponse<AnalyzeChangeResponse>>;
  getAssessment(
    payload: GetAssessmentRequest
  ): Promise<ApiResponse<GetAssessmentResponse>>;
  getEvidence(
    payload: GetEvidenceRequest
  ): Promise<ApiResponse<GetEvidenceResponse>>;
  proposeRemediation(
    payload: ProposeRemediationRequest
  ): Promise<ApiResponse<ProposeRemediationResponse>>;
  updateProposalProject(
    payload: UpdateProposalProjectRequest
  ): Promise<ApiResponse<UpdateProposalProjectResponse>>;
  recordRemediationDecision(
    payload: RecordRemediationDecisionRequest
  ): Promise<ApiResponse<RecordRemediationDecisionResponse>>;
  createRemediation(
    payload: CreateRemediationRequest
  ): Promise<ApiResponse<CreateRemediationResponse>>;
  investigateWithRovo(
    payload: InvestigateChangeRequest
  ): Promise<ApiResponse<RovoContextInvestigation>>;
}
