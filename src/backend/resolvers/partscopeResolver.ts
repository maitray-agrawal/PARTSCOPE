import { makeResolver, type Request } from '@forge/resolver';
import { RESOLVER_OPERATIONS } from '../../shared/constants';
import type {
  AnalyzeChangeRequest,
  AppHealthResponse,
  CreateRemediationRequest,
  GetAssessmentRequest,
  GetChangeRequest,
  GetEvidenceRequest,
  InvestigateChangeRequest,
  ProposeRemediationRequest,
  RecordRemediationDecisionRequest,
  RegisterChangeRequest,
  RegisterLiveChangeRequest,
  ScanLiveProjectRequest,
  SeedLiveSampleDataRequest,
  UpdateProposalProjectRequest,
} from '../../shared/api';
import { RovoIntegrationService } from '../../rovo/RovoIntegrationService';
import { errorResponse, okResponse, PartscopeError } from '../errors';
import { AssessmentRepository } from '../repositories/AssessmentRepository';
import { ChangeRepository } from '../repositories/ChangeRepository';
import { GraphRepository } from '../repositories/GraphRepository';
import { RemediationRepository } from '../repositories/RemediationRepository';
import type { StorageAdapter } from '../repositories/StorageAdapter';
import type { DependencyDataset } from '../../shared/types';
import { AssessmentService } from '../services/AssessmentService';
import { ChangeService } from '../services/ChangeService';
import { ComponentService } from '../services/ComponentService';
import type { JiraClient } from '../services/JiraIntegrationService';
import { LiveProjectService } from '../services/LiveProjectService';
import { LiveSampleDataService } from '../services/LiveSampleDataService';
import { RemediationService } from '../services/RemediationService';

export interface PartscopeContainer {
  changeService: ChangeService;
  componentService: ComponentService;
  liveProjectService: LiveProjectService;
  liveSampleDataService: LiveSampleDataService;
  assessmentService: AssessmentService;
  remediationService: RemediationService;
  rovoService: RovoIntegrationService;
}

export function createPartscopeContainer(
  storage: StorageAdapter,
  jiraClient: JiraClient,
  fallbackDataset?: DependencyDataset
): PartscopeContainer {
  const changeRepo = new ChangeRepository(storage);
  const graphRepo = new GraphRepository(storage, fallbackDataset);
  const assessmentRepo = new AssessmentRepository(storage);
  const remediationRepo = new RemediationRepository(storage);

  const componentService = new ComponentService(graphRepo);
  const liveProjectService = new LiveProjectService(storage, jiraClient);
  const liveSampleDataService = new LiveSampleDataService(jiraClient, storage);
  const changeService = new ChangeService(
    changeRepo,
    componentService,
    liveProjectService
  );
  const assessmentService = new AssessmentService(
    changeService,
    componentService,
    assessmentRepo,
    undefined,
    undefined,
    liveProjectService
  );
  const remediationService = new RemediationService(
    changeService,
    assessmentService,
    remediationRepo,
    jiraClient
  );
  const rovoService = new RovoIntegrationService(
    assessmentService,
    remediationService,
    changeService,
    liveProjectService
  );

  return {
    changeService,
    componentService,
    liveProjectService,
    liveSampleDataService,
    assessmentService,
    remediationService,
    rovoService,
  };
}

export interface ResolverContext {
  accountId?: string;
  extension?: {
    project?: {
      key?: string;
    };
  };
}

export interface ResolverRequest<TPayload> {
  payload: TPayload;
  context?: ResolverContext;
}

function requirePayloadObject(req: unknown): Record<string, unknown> {
  if (!req || typeof req !== 'object') {
    throw new PartscopeError('VALIDATION_ERROR', 'Malformed resolver request.');
  }
  const payload = (req as { payload?: unknown }).payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      'Request payload must be a JSON object.'
    );
  }
  return payload as Record<string, unknown>;
}

function getCallerAccountId(req: unknown): string {
  if (!req || typeof req !== 'object') return '';
  const ctx = (req as { context?: { accountId?: unknown } }).context;
  return typeof ctx?.accountId === 'string' ? ctx.accountId.trim() : '';
}

function getHostProjectKeyFromReq(req: unknown): string | null {
  if (!req || typeof req !== 'object') return null;
  const ctx = (req as { context?: ResolverContext }).context;
  const rawKey = ctx?.extension?.project?.key;
  if (typeof rawKey !== 'string') return null;
  const upper = rawKey.trim().toUpperCase();
  return /^[A-Z][A-Z0-9_]{0,19}$/.test(upper) ? upper : null;
}

async function verifyChangeAccessIfLive(
  container: PartscopeContainer,
  changeId: unknown
): Promise<void> {
  if (typeof changeId !== 'string' || !changeId.trim()) return;
  let change;
  try {
    change = await container.changeService.getChange(changeId.trim());
  } catch (err) {
    if (err instanceof PartscopeError && err.code === 'NOT_FOUND') {
      return;
    }
    throw err;
  }
  if (change.mode === 'LIVE' && change.projectKey) {
    await container.liveProjectService.verifyProjectAccess(change.projectKey);
  }
}

export function createPartscopeHandlers(container: PartscopeContainer) {
  return {
    [RESOLVER_OPERATIONS.LIST_PROJECTS]: async (
      req: ResolverRequest<Record<string, never>>
    ) => {
      try {
        const result = await container.liveProjectService.listAccessibleProjects(
          getHostProjectKeyFromReq(req)
        );
        return okResponse(result);
      } catch (err) {
        return errorResponse(err);
      }
    },

    [RESOLVER_OPERATIONS.SCAN_LIVE_PROJECT]: async (
      req: ResolverRequest<ScanLiveProjectRequest>
    ) => {
      try {
        const payload = requirePayloadObject(req) as unknown as ScanLiveProjectRequest;
        const result = await container.liveProjectService.scanProject(
          payload,
          getCallerAccountId(req) || undefined
        );
        return okResponse(result.response);
      } catch (err) {
        return errorResponse(err);
      }
    },

    [RESOLVER_OPERATIONS.REGISTER_LIVE_CHANGE]: async (
      req: ResolverRequest<RegisterLiveChangeRequest>
    ) => {
      try {
        const payload = requirePayloadObject(req) as unknown as RegisterLiveChangeRequest;
        const change = await container.changeService.registerLiveChange(
          payload,
          getCallerAccountId(req) || undefined
        );
        return okResponse({ change });
      } catch (err) {
        return errorResponse(err);
      }
    },

    [RESOLVER_OPERATIONS.SEED_LIVE_SAMPLE_DATA]: async (
      req: ResolverRequest<SeedLiveSampleDataRequest>
    ) => {
      try {
        const payload = requirePayloadObject(req) as unknown as SeedLiveSampleDataRequest;
        const result = await container.liveSampleDataService.seedSampleProjectData(
          payload,
          getCallerAccountId(req) || undefined
        );
        return okResponse(result);
      } catch (err) {
        return errorResponse(err);
      }
    },

    [RESOLVER_OPERATIONS.GET_HEALTH]: async () => {
      try {
        const diagnostics =
          await container.componentService.getDatasetDiagnostics();
        const health: AppHealthResponse = {
          service: 'PARTSCOPE',
          version: '0.1.0',
          timestamp: new Date().toISOString(),
          storageReady: true,
          datasetNodeCount: diagnostics.validation.nodeCount,
          rovoConfiguredInManifest: true,
          rovoAvailabilityMode: 'JIRA_RUNTIME_BRIDGE',
          activeDatasetId: diagnostics.datasetId,
          activeDatasetVersion: diagnostics.version,
          datasetValidationStatus: diagnostics.validation.valid
            ? 'VALID'
            : 'INVALID',
          datasetValidationWarnings: diagnostics.validation.warnings,
          datasetValidationErrorCount: diagnostics.validation.errors.length,
          datasetDependencyCount: diagnostics.validation.dependencyCount,
          datasetEvidenceCount: diagnostics.validation.evidenceCount,
          ...(diagnostics.validation.errors.length > 0
            ? { diagnosticError: diagnostics.validation.errors[0] }
            : {}),
        };
        return okResponse(health);
      } catch (err) {
        return errorResponse(err);
      }
    },

    [RESOLVER_OPERATIONS.REGISTER_CHANGE]: async (
      req: ResolverRequest<RegisterChangeRequest>
    ) => {
      try {
        const payload = requirePayloadObject(req) as unknown as RegisterChangeRequest;
        const change = await container.changeService.registerChange(
          payload,
          getCallerAccountId(req) || undefined
        );
        return okResponse({ change });
      } catch (err) {
        return errorResponse(err);
      }
    },

    [RESOLVER_OPERATIONS.GET_CHANGE]: async (
      req: ResolverRequest<GetChangeRequest>
    ) => {
      try {
        const payload = requirePayloadObject(req);
        const requestedId = payload.changeId as string;
        const change = await container.changeService.getChange(requestedId);
        if (change.mode === 'LIVE') {
          const callerAccountId = getCallerAccountId(req);
          const authorized = await container.liveProjectService.isLiveChangeAuthorized(
            change,
            callerAccountId || undefined
          );
          if (!authorized) {
            throw new PartscopeError(
              'NOT_FOUND',
              `Engineering change "${typeof requestedId === 'string' ? requestedId.trim() : ''}" was not found.`
            );
          }
        }
        return okResponse({ change });
      } catch (err) {
        return errorResponse(err);
      }
    },

    [RESOLVER_OPERATIONS.LIST_CHANGES]: async (
      req?: ResolverRequest<Record<string, never>>
    ) => {
      try {
        const changes = await container.changeService.listChanges();
        const accessible = await container.liveProjectService.filterAuthorizedChanges(
          changes,
          getCallerAccountId(req) || undefined
        );
        return okResponse({ changes: accessible });
      } catch (err) {
        return errorResponse(err);
      }
    },

    [RESOLVER_OPERATIONS.ANALYZE_CHANGE]: async (
      req: ResolverRequest<AnalyzeChangeRequest>
    ) => {
      try {
        const payload = requirePayloadObject(req);
        const result = await container.assessmentService.analyzeChange(
          payload.changeId as string,
          getCallerAccountId(req) || undefined
        );
        return okResponse(result);
      } catch (err) {
        return errorResponse(err);
      }
    },

    [RESOLVER_OPERATIONS.GET_ASSESSMENT]: async (
      req: ResolverRequest<GetAssessmentRequest>
    ) => {
      try {
        const payload = requirePayloadObject(req);
        const requestedId = payload.changeId as string;
        const notFoundMsg = `Assessment for change "${typeof requestedId === 'string' ? requestedId.trim() : ''}" was not found.`;
        const rawAssessment = await container.assessmentService.getAssessment(
          requestedId
        );
        if (rawAssessment.mode === 'LIVE') {
          const callerAccountId = getCallerAccountId(req);
          if (!callerAccountId || !rawAssessment.projectKey) {
            throw new PartscopeError('NOT_FOUND', notFoundMsg);
          }
          try {
            await container.liveProjectService.verifyProjectAccess(
              rawAssessment.projectKey
            );
          } catch {
            throw new PartscopeError('NOT_FOUND', notFoundMsg);
          }
          let fallbackRootIssueKey: string | undefined;
          if (!rawAssessment.rootIssueKey) {
            try {
              const parentChange = await container.changeService.getChange(
                rawAssessment.changeId
              );
              fallbackRootIssueKey = parentChange.rootIssueKey;
            } catch {
              fallbackRootIssueKey = undefined;
            }
          }
          const auth = await container.liveProjectService.authorizeAndRedactAssessment(
            rawAssessment,
            {
              trustedAccountId: callerAccountId,
              requireTrustedAccountId: true,
              fallbackRootIssueKey,
            }
          );
          if (!auth.authorized) {
            throw new PartscopeError('NOT_FOUND', notFoundMsg);
          }
          return okResponse({ assessment: auth.assessment });
        }
        return okResponse({ assessment: rawAssessment });
      } catch (err) {
        return errorResponse(err);
      }
    },

    [RESOLVER_OPERATIONS.GET_EVIDENCE]: async (
      req: ResolverRequest<GetEvidenceRequest>
    ) => {
      try {
        const payload = requirePayloadObject(req);
        const requestedId = payload.changeId as string;
        const notFoundMsg = `Evidence for change "${typeof requestedId === 'string' ? requestedId.trim() : ''}" was not found.`;
        let change;
        try {
          change = await container.changeService.getChange(requestedId);
        } catch (err) {
          if (err instanceof PartscopeError && err.code === 'NOT_FOUND') {
            throw new PartscopeError('NOT_FOUND', notFoundMsg);
          }
          throw err;
        }
        if (change.mode === 'LIVE') {
          const callerAccountId = getCallerAccountId(req);
          const authorized = await container.liveProjectService.isLiveChangeAuthorized(
            change,
            callerAccountId || undefined
          );
          if (!authorized) {
            throw new PartscopeError('NOT_FOUND', notFoundMsg);
          }
        }
        const rawEvidence = await container.assessmentService.getEvidence(
          requestedId,
          payload.evidenceIds as string[] | undefined
        );
        if (change.mode === 'LIVE') {
          const redacted = await container.liveProjectService.redactEvidenceForCaller(
            rawEvidence.evidence
          );
          const gapSummary = container.assessmentService.summarizeEvidenceRecords(
            redacted.evidence
          );
          return okResponse({
            ...rawEvidence,
            evidence: redacted.evidence,
            gapSummary,
            ...(redacted.warnings.length > 0 ? { warnings: redacted.warnings } : {}),
          });
        }
        return okResponse(rawEvidence);
      } catch (err) {
        return errorResponse(err);
      }
    },

    [RESOLVER_OPERATIONS.PROPOSE_REMEDIATION]: async (
      req: ResolverRequest<ProposeRemediationRequest>
    ) => {
      try {
        const payload = requirePayloadObject(req) as unknown as ProposeRemediationRequest;
        await verifyChangeAccessIfLive(container, payload?.changeId);
        const proposal = await container.remediationService.proposeRemediation(payload);
        return okResponse({ proposal });
      } catch (err) {
        return errorResponse(err);
      }
    },

    [RESOLVER_OPERATIONS.UPDATE_PROPOSAL_PROJECT]: async (
      req: ResolverRequest<UpdateProposalProjectRequest>
    ) => {
      try {
        const payload = requirePayloadObject(req) as unknown as UpdateProposalProjectRequest;
        await verifyChangeAccessIfLive(container, payload?.changeId);
        const proposal = await container.remediationService.updateProposalProjectKey(
          payload,
          getCallerAccountId(req)
        );
        return okResponse({ proposal });
      } catch (err) {
        return errorResponse(err);
      }
    },

    [RESOLVER_OPERATIONS.RECORD_REMEDIATION_DECISION]: async (
      req: ResolverRequest<RecordRemediationDecisionRequest>
    ) => {
      try {
        const payload = requirePayloadObject(req) as unknown as RecordRemediationDecisionRequest;
        await verifyChangeAccessIfLive(container, payload?.changeId);
        const proposal = await container.remediationService.recordDecision(
          payload,
          getCallerAccountId(req)
        );
        return okResponse({ proposal });
      } catch (err) {
        return errorResponse(err);
      }
    },

    [RESOLVER_OPERATIONS.CREATE_REMEDIATION]: async (
      req: ResolverRequest<CreateRemediationRequest>
    ) => {
      try {
        const payload = requirePayloadObject(req) as unknown as CreateRemediationRequest;
        await verifyChangeAccessIfLive(container, payload?.changeId);
        const result = await container.remediationService.createRemediation(
          payload,
          getCallerAccountId(req)
        );
        return okResponse(result);
      } catch (err) {
        return errorResponse(err);
      }
    },

    [RESOLVER_OPERATIONS.INVESTIGATE_WITH_ROVO]: async (
      req: ResolverRequest<InvestigateChangeRequest>
    ) => {
      try {
        const payload = requirePayloadObject(req);
        const rawId =
          typeof payload.changeId === 'string' ? payload.changeId.trim() : '';
        if (!rawId) {
          throw new PartscopeError(
            'VALIDATION_ERROR',
            'Valid changeId is required.'
          );
        }
        const investigation = await container.rovoService.getAssessmentContext(
          rawId,
          getCallerAccountId(req) || undefined
        );
        if (investigation.mode === 'LIVE' && investigation.projectKey) {
          await container.liveProjectService.verifyProjectAccess(
            investigation.projectKey
          );
        }
        return okResponse(investigation);
      } catch (err) {
        return errorResponse(err);
      }
    },
  };
}

export function buildForgeResolver(container: PartscopeContainer) {
  const handlers = createPartscopeHandlers(container);
  const adapted: Record<string, (req: Request<unknown>) => Promise<unknown>> = {};

  for (const [operation, fn] of Object.entries(handlers)) {
    adapted[operation] = (req: Request<unknown>) =>
      fn(req as unknown as ResolverRequest<never>);
  }

  return makeResolver(adapted);
}
