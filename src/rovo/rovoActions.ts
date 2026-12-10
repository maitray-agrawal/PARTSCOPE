import { errorResponse, okResponse, PartscopeError } from '../backend/errors';
import { RovoIntegrationService } from './RovoIntegrationService';

export const ROVO_MAX_PAYLOAD_BYTES = 5 * 1024 * 1024;
const MAX_ID_LENGTH = 128;

export interface RovoActionPayload {
  inputs?: {
    changeId?: unknown;
    evidenceId?: unknown;
  };
  changeId?: unknown;
  evidenceId?: unknown;
  actionKey?: string;
  context?: {
    accountId?: string;
    actionKey?: string;
    moduleKey?: string;
  };
}

function assertPayloadObject(payload: unknown): RovoActionPayload {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      'Rovo action payload must be a JSON object.'
    );
  }
  return payload as RovoActionPayload;
}

function resolveActionInputs(payload: RovoActionPayload): {
  changeId: unknown;
  evidenceId: unknown;
} {
  if (
    payload.inputs !== undefined &&
    (!payload.inputs ||
      typeof payload.inputs !== 'object' ||
      Array.isArray(payload.inputs))
  ) {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      'Rovo action inputs must be an object when provided.'
    );
  }
  return {
    changeId: payload.inputs?.changeId ?? payload.changeId,
    evidenceId: payload.inputs?.evidenceId ?? payload.evidenceId,
  };
}

function extractChangeId(payload: unknown): string {
  const obj = assertPayloadObject(payload);
  const { changeId } = resolveActionInputs(obj);
  if (typeof changeId !== 'string') {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      'changeId input is required and must be a non-empty string.'
    );
  }
  const trimmed = changeId.trim();
  if (!trimmed) {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      'changeId input cannot be empty.'
    );
  }
  if (trimmed.length > MAX_ID_LENGTH) {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      `changeId exceeds maximum length of ${MAX_ID_LENGTH} characters.`
    );
  }
  return trimmed;
}

function extractOptionalEvidenceId(payload: RovoActionPayload): string | undefined {
  const { evidenceId } = resolveActionInputs(payload);
  if (evidenceId === undefined || evidenceId === null) {
    return undefined;
  }
  if (typeof evidenceId !== 'string') {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      'evidenceId must be a string when provided.'
    );
  }
  const trimmed = evidenceId.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.length > MAX_ID_LENGTH) {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      `evidenceId exceeds maximum length of ${MAX_ID_LENGTH} characters.`
    );
  }
  return trimmed;
}

function enforceRovoPayloadSize<T>(data: T): T {
  const serialized = JSON.stringify(data);
  if (Buffer.byteLength(serialized, 'utf8') > ROVO_MAX_PAYLOAD_BYTES) {
    throw new PartscopeError(
      'INTERNAL_ERROR',
      'Rovo action response exceeds the 5 MB Atlassian Forge payload limit.'
    );
  }
  return data;
}

export function createRovoActionHandlers(rovoService: RovoIntegrationService) {
  const getAssessment = async (
    payload: unknown,
    _context?: Record<string, unknown>
  ) => {
    try {
      const changeId = extractChangeId(payload);
      const result = enforceRovoPayloadSize(
        await rovoService.getAssessmentContext(changeId)
      );
      return okResponse(result);
    } catch (err) {
      return errorResponse(err);
    }
  };

  const getEvidence = async (
    payload: unknown,
    _context?: Record<string, unknown>
  ) => {
    try {
      const obj = assertPayloadObject(payload);
      const changeId = extractChangeId(obj);
      const evidenceId = extractOptionalEvidenceId(obj);
      const result = enforceRovoPayloadSize(
        await rovoService.getEvidenceContext(changeId, evidenceId)
      );
      return okResponse(result);
    } catch (err) {
      return errorResponse(err);
    }
  };

  const getRemediation = async (
    payload: unknown,
    _context?: Record<string, unknown>
  ) => {
    try {
      const changeId = extractChangeId(payload);
      const result = enforceRovoPayloadSize(
        await rovoService.getRemediationContext(changeId)
      );
      return okResponse(result);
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
    payload: unknown,
    context?: { accountId?: string; actionKey?: string; moduleKey?: string }
  ) {
    try {
      const obj = assertPayloadObject(payload);
      const { evidenceId } = resolveActionInputs(obj);
      const actionKey =
        context?.actionKey ??
        context?.moduleKey ??
        obj?.context?.actionKey ??
        obj?.context?.moduleKey ??
        obj?.actionKey;

      if (actionKey === 'get-evidence-details' || evidenceId !== undefined) {
        return handlers.getEvidence(obj, context);
      }
      if (actionKey === 'get-remediation-summary') {
        return handlers.getRemediation(obj, context);
      }
      return handlers.getAssessment(obj, context);
    } catch (err) {
      return errorResponse(err);
    }
  };
}
