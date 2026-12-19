import { errorResponse, okResponse, PartscopeError } from '../backend/errors';
import { RovoIntegrationService } from './RovoIntegrationService';

export const ROVO_MAX_PAYLOAD_BYTES = 5 * 1024 * 1024;
const MAX_ID_LENGTH = 128;

const FRIENDLY_ROVO_INPUT_GUIDANCE =
  'Please provide a valid PARTSCOPE engineering change or part identifier (read-only mode). Valid examples: "EC-P204-P204B", "P-204", "EC-P-204-P-204B", or a saved live Jira change ID (e.g. "EC-LIVE-PSQA-1").';

export interface RovoActionPayload {
  inputs?: unknown;
  payload?: unknown;
  arguments?: unknown;
  parameters?: unknown;
  body?: unknown;
  changeId?: unknown;
  change_id?: unknown;
  targetChangeId?: unknown;
  engineeringChangeId?: unknown;
  id?: unknown;
  change?: unknown;
  partId?: unknown;
  componentId?: unknown;
  projectKey?: unknown;
  project?: unknown;
  query?: unknown;
  evidenceId?: unknown;
  evidence_id?: unknown;
  evidence?: unknown;
  actionKey?: string;
  context?: {
    accountId?: string;
    actionKey?: string;
    moduleKey?: string;
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function tryParseJsonRecord(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function unwrapPayloadObject(payload: unknown, depth = 0): RovoActionPayload {
  if (depth > 3) {
    throw new PartscopeError('VALIDATION_ERROR', FRIENDLY_ROVO_INPUT_GUIDANCE);
  }

  if (payload === undefined) {
    return {};
  }

  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (!trimmed) {
      return { changeId: 'LATEST' };
    }
    const parsedObj = tryParseJsonRecord(trimmed);
    if (parsedObj) {
      return unwrapPayloadObject(parsedObj, depth + 1);
    }
    return { changeId: trimmed };
  }

  if (!isPlainRecord(payload)) {
    throw new PartscopeError('VALIDATION_ERROR', FRIENDLY_ROVO_INPUT_GUIDANCE);
  }

  const typed = payload as RovoActionPayload;

  for (const wrapperKey of [
    'inputs',
    'payload',
    'arguments',
    'parameters',
    'body',
  ] as const) {
    const wrapped = typed[wrapperKey];
    if (wrapped === undefined) continue;

    if (typeof wrapped === 'string') {
      const parsedWrapped = tryParseJsonRecord(wrapped);
      if (parsedWrapped) {
        return unwrapPayloadObject(parsedWrapped, depth + 1);
      }
      throw new PartscopeError('VALIDATION_ERROR', FRIENDLY_ROVO_INPUT_GUIDANCE);
    }

    if (!isPlainRecord(wrapped)) {
      throw new PartscopeError('VALIDATION_ERROR', FRIENDLY_ROVO_INPUT_GUIDANCE);
    }

    const inner = unwrapPayloadObject(wrapped, depth + 1);
    return {
      ...typed,
      ...inner,
      context: typed.context ?? inner.context,
      actionKey: typed.actionKey ?? inner.actionKey,
    };
  }

  return typed;
}

function resolveActionInputs(payload: unknown): {
  rawChangeId: unknown;
  rawEvidenceId: unknown;
  obj: RovoActionPayload;
} {
  const obj = unwrapPayloadObject(payload);
  const rawChangeId =
    obj.changeId ??
    obj.change_id ??
    obj.targetChangeId ??
    obj.engineeringChangeId ??
    obj.id ??
    obj.change ??
    obj.partId ??
    obj.componentId ??
    obj.projectKey ??
    obj.project ??
    obj.query;

  const rawEvidenceId = obj.evidenceId ?? obj.evidence_id ?? obj.evidence;

  return { rawChangeId, rawEvidenceId, obj };
}

function extractChangeId(payload: unknown): string {
  const { rawChangeId } = resolveActionInputs(payload);

  let normalized = '';
  if (rawChangeId === undefined || rawChangeId === null) {
    return 'LATEST';
  } else if (typeof rawChangeId === 'string') {
    normalized = rawChangeId.trim();
  } else if (typeof rawChangeId === 'number' && Number.isFinite(rawChangeId)) {
    normalized = String(rawChangeId);
  } else {
    throw new PartscopeError('VALIDATION_ERROR', FRIENDLY_ROVO_INPUT_GUIDANCE);
  }

  if (!normalized || /^(latest|most\s+recent|recent|current)$/i.test(normalized)) {
    return 'LATEST';
  }

  if (normalized.length > MAX_ID_LENGTH) {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      `Input exceeds maximum length of ${MAX_ID_LENGTH} characters. ${FRIENDLY_ROVO_INPUT_GUIDANCE}`
    );
  }

  return normalized;
}

function extractOptionalEvidenceId(payload: unknown): string | undefined {
  const { rawEvidenceId } = resolveActionInputs(payload);
  if (rawEvidenceId === undefined || rawEvidenceId === null) {
    return undefined;
  }
  if (typeof rawEvidenceId !== 'string') {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      'evidenceId must be a text string when provided (e.g. "EV-CONFLICT-401" or "EV-UNRESOLVED-701").'
    );
  }
  const trimmed = rawEvidenceId.trim();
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

function safeRovoErrorResponse(err: unknown) {
  if (err instanceof PartscopeError) {
    return errorResponse(err);
  }
  return errorResponse(
    new PartscopeError(
      'INTERNAL_ERROR',
      'PARTSCOPE Change Analyst could not complete this read-only lookup cleanly. Verify storage readiness or open PARTSCOPE in Jira.'
    )
  );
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

function extractTrustedAccountId(context?: Record<string, unknown>): string | undefined {
  if (!context || typeof context !== 'object') return undefined;
  const raw = context.accountId;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function createRovoActionHandlers(rovoService: RovoIntegrationService) {
  const getAssessment = async (
    payload: unknown,
    context?: Record<string, unknown>
  ) => {
    try {
      const changeId = extractChangeId(payload);
      const trustedAccountId = extractTrustedAccountId(context);
      const result = enforceRovoPayloadSize(
        await rovoService.getAssessmentContext(changeId, trustedAccountId)
      );
      return okResponse(result);
    } catch (err) {
      return safeRovoErrorResponse(err);
    }
  };

  const getEvidence = async (
    payload: unknown,
    context?: Record<string, unknown>
  ) => {
    try {
      const { obj } = resolveActionInputs(payload);
      const changeId = extractChangeId(obj);
      const evidenceId = extractOptionalEvidenceId(obj);
      const trustedAccountId = extractTrustedAccountId(context);
      const result = enforceRovoPayloadSize(
        await rovoService.getEvidenceContext(changeId, evidenceId, trustedAccountId)
      );
      return okResponse(result);
    } catch (err) {
      return safeRovoErrorResponse(err);
    }
  };

  const getRemediation = async (
    payload: unknown,
    context?: Record<string, unknown>
  ) => {
    try {
      const changeId = extractChangeId(payload);
      const trustedAccountId = extractTrustedAccountId(context);
      const result = enforceRovoPayloadSize(
        await rovoService.getRemediationContext(changeId, trustedAccountId)
      );
      return okResponse(result);
    } catch (err) {
      return safeRovoErrorResponse(err);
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
      const { obj, rawEvidenceId } = resolveActionInputs(payload);
      const actionKey =
        context?.actionKey ??
        context?.moduleKey ??
        obj?.context?.actionKey ??
        obj?.context?.moduleKey ??
        obj?.actionKey;

      if (actionKey === 'get-evidence-details' || rawEvidenceId !== undefined) {
        return handlers.getEvidence(obj, context);
      }
      if (actionKey === 'get-remediation-summary') {
        return handlers.getRemediation(obj, context);
      }
      return handlers.getAssessment(obj, context);
    } catch (err) {
      return safeRovoErrorResponse(err);
    }
  };
}
