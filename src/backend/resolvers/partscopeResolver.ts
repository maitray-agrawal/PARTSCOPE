import { makeResolver, type Request } from '@forge/resolver';
import { RESOLVER_OPERATIONS } from '../../shared/constants.js';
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
} from '../../shared/api.js';
import { RovoIntegrationService } from '../../rovo/RovoIntegrationService.js';
import { errorResponse, okResponse } from '../errors.js';
import { AssessmentRepository } from '../repositories/AssessmentRepository.js';
import { ChangeRepository } from '../repositories/ChangeRepository.js';
import { GraphRepository } from '../repositories/GraphRepository.js';
import { RemediationRepository } from '../repositories/RemediationRepository.js';
import type { StorageAdapter } from '../repositories/StorageAdapter.js';
import { AssessmentService } from '../services/AssessmentService.js';
import { ChangeService } from '../services/ChangeService.js';
import { ComponentService } from '../services/ComponentService.js';
import type { JiraClient } from '../services/JiraIntegrationService.js';
import { RemediationService } from '../services/RemediationService.js';

export interface PartscopeContainer {
  changeService: ChangeService;
  componentService: ComponentService;
  assessmentService: AssessmentService;
  remediationService: RemediationService;
  rovoService: RovoIntegrationService;
}

export function createPartscopeContainer(
  storage: StorageAdapter,
  jiraClient: JiraClient
): PartscopeContainer {
  const changeRepo = new ChangeRepository(storage);
  const graphRepo = new GraphRepository(storage);
  const assessmentRepo = new AssessmentRepository(storage);
  const remediationRepo = new RemediationRepository(storage);

  const changeService = new ChangeService(changeRepo);
  const componentService = new ComponentService(graphRepo);
  const assessmentService = new AssessmentService(
    changeService,
    componentService,
    assessmentRepo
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
    { verifiedInSite: false }
  );

  return {
    changeService,
    componentService,
    assessmentService,
    remediationService,
    rovoService,
  };
}

export interface ResolverContext {
  accountId?: string;
}

export interface ResolverRequest<TPayload> {
  payload: TPayload;
  context?: ResolverContext;
}

export function createPartscopeHandlers(container: PartscopeContainer) {
  return {
    [RESOLVER_OPERATIONS.GET_HEALTH]: async () => {
      try {
        const dataset = await container.componentService.getDataset();
        const health: AppHealthResponse = {
          service: 'PARTSCOPE',
          version: '0.1.0',
          timestamp: new Date().toISOString(),
          storageReady: true,
          datasetNodeCount: dataset.nodes.length,
          rovoConfiguredInManifest: true,
          rovoVerifiedInSite: false,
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
        const change = await container.changeService.registerChange(
          req.payload,
          req.context?.accountId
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
        const change = await container.changeService.getChange(
          req.payload?.changeId
        );
        return okResponse({ change });
      } catch (err) {
        return errorResponse(err);
      }
    },

    [RESOLVER_OPERATIONS.LIST_CHANGES]: async () => {
      try {
        const changes = await container.changeService.listChanges();
        return okResponse({ changes });
      } catch (err) {
        return errorResponse(err);
      }
    },

    [RESOLVER_OPERATIONS.ANALYZE_CHANGE]: async (
      req: ResolverRequest<AnalyzeChangeRequest>
    ) => {
      try {
        const result = await container.assessmentService.analyzeChange(
          req.payload?.changeId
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
        const assessment = await container.assessmentService.getAssessment(
          req.payload?.changeId
        );
        return okResponse({ assessment });
      } catch (err) {
        return errorResponse(err);
      }
    },

    [RESOLVER_OPERATIONS.GET_EVIDENCE]: async (
      req: ResolverRequest<GetEvidenceRequest>
    ) => {
      try {
        const evidence = await container.assessmentService.getEvidence(
          req.payload?.changeId,
          req.payload?.evidenceIds
        );
        return okResponse(evidence);
      } catch (err) {
        return errorResponse(err);
      }
    },

    [RESOLVER_OPERATIONS.PROPOSE_REMEDIATION]: async (
      req: ResolverRequest<ProposeRemediationRequest>
    ) => {
      try {
        const proposal = await container.remediationService.proposeRemediation(
          req.payload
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
        const proposal = await container.remediationService.recordDecision(
          req.payload,
          req.context?.accountId ?? ''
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
        const result = await container.remediationService.createRemediation(
          req.payload,
          req.context?.accountId ?? ''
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
        const investigation = await container.rovoService.getAssessmentContext(
          req.payload?.changeId
        );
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
