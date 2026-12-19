import { ImpactTraversalLimitError } from '../engine/ImpactEngine';
import type { ApiError, ApiErrorCode, ApiResponse } from '../shared/api';

export class PartscopeError extends Error {
  public readonly code: ApiErrorCode;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: ApiErrorCode,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'PartscopeError';
    this.code = code;
    this.details = details;
  }

  public toApiError(): ApiError {
    return {
      code: this.code,
      message: this.message,
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

export function okResponse<T>(data: T): ApiResponse<T> {
  return { ok: true, data };
}

export function errorResponse<T = never>(err: unknown): ApiResponse<T> {
  if (err instanceof PartscopeError) {
    return { ok: false, error: err.toApiError() };
  }
  if (err instanceof ImpactTraversalLimitError) {
    return {
      ok: false,
      error: {
        code: 'TRAVERSAL_LIMIT_EXCEEDED',
        message: err.message,
        details: {
          assessmentIncomplete: true,
          maxStates: err.maxStates,
          observedStates: err.observedStates,
          rootComponentId: err.rootComponentId,
          partialFindingsCount: err.partialFindingsCount,
        },
      },
    };
  }
  if (err instanceof Error) {
    return {
      ok: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected internal error occurred.',
      },
    };
  }
  return {
    ok: false,
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected internal error occurred.',
    },
  };
}
