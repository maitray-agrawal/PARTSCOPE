import { errorResponse, okResponse, PartscopeError } from '../backend/errors.js';
import { RovoIntegrationService } from './RovoIntegrationService.js';

export interface RovoActionPayload {
  inputs?: {
    changeId?: string;
    evidenceId?: string;
  };
  changeId?: string;
  evidenceId?: string;
  actionKey?: string;
  context?: {
    accountId?: string;
    actionKey?: string;
    moduleKey?: string;
  };
}

function extractChangeId(payload: RovoActionPayload): string {
  const inputs = payload?.inputs ?? payload ?? {};
  const changeId =
    typeof inputs.changeId === 'string' ? inputs.changeId.trim() : '';
  if (!changeId) {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      'changeId input is required for PARTSCOPE Rovo actions.'
    );
  }
  return changeId;
}

export function createRovoActionHandlers(rovoService: RovoIntegrationService) {
  const getAssessment = async (payload: RovoActionPayload) => {
    try {
      const changeId = extractChangeId(payload);
      return okResponse(await rovoService.getAssessmentContext(changeId));
    } catch (err) {
      return errorResponse(err);
    }
  };

  const getEvidence = async (payload: RovoActionPayload) => {
    try {
      const changeId = extractChangeId(payload);
      const inputs = payload?.inputs ?? payload ?? {};
      const evidenceId =
        typeof inputs.evidenceId === 'string' && inputs.evidenceId.trim()
          ? inputs.evidenceId.trim()
          : undefined;
      return okResponse(await rovoService.getEvidenceContext(changeId, evidenceId));
    } catch (err) {
      return errorResponse(err);
    }
  };

  const getRemediation = async (payload: RovoActionPayload) => {
    try {
      const changeId = extractChangeId(payload);
      return okResponse(await rovoService.getRemediationContext(changeId));
    } catch (err) {
      return errorResponse(err);
    }
  };

  return {
    getAssessment,
    getEvidence,
    getRemediation,
  };
}

export function createRovoActionHandler(rovoService: RovoIntegrationService) {
  const handlers = createRovoActionHandlers(rovoService);

  return async function handleRovoAction(
    payload: RovoActionPayload,
    context?: { accountId?: string; actionKey?: string; moduleKey?: string }
  ) {
    const inputs = payload?.inputs ?? payload ?? {};
    const actionKey =
      context?.actionKey ??
      context?.moduleKey ??
      payload?.context?.actionKey ??
      payload?.context?.moduleKey ??
      payload?.actionKey;

    if (actionKey === 'get-evidence-details' || inputs.evidenceId !== undefined) {
      return handlers.getEvidence(payload);
    }
    if (actionKey === 'get-remediation-summary') {
      return handlers.getRemediation(payload);
    }
    return handlers.getAssessment(payload);
  };
}
