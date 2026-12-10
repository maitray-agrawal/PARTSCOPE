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

export function createRovoActionHandler(rovoService: RovoIntegrationService) {
  return async function handleRovoAction(
    payload: RovoActionPayload,
    context?: { accountId?: string; actionKey?: string; moduleKey?: string }
  ) {
    try {
      const inputs = payload?.inputs ?? payload ?? {};
      const changeId = inputs.changeId?.trim();
      if (!changeId) {
        throw new PartscopeError(
          'VALIDATION_ERROR',
          'changeId input is required for PARTSCOPE Rovo actions.'
        );
      }

      const actionKey =
        context?.actionKey ??
        context?.moduleKey ??
        payload?.context?.actionKey ??
        payload?.context?.moduleKey ??
        payload?.actionKey;

      if (actionKey === 'get-evidence-details' || inputs.evidenceId !== undefined) {
        const evidenceData = await rovoService.getEvidenceContext(
          changeId,
          inputs.evidenceId?.trim() || undefined
        );
        return okResponse(evidenceData);
      }

      if (actionKey === 'get-remediation-summary') {
        const remediationData = await rovoService.getRemediationContext(changeId);
        return okResponse(remediationData);
      }

      const assessmentContext = await rovoService.getAssessmentContext(changeId);
      return okResponse(assessmentContext);
    } catch (err) {
      return errorResponse(err);
    }
  };
}
