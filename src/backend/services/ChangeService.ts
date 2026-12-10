import type { RegisterChangeRequest } from '../../shared/api';
import type { EngineeringChange, EngineeringChangeStatus } from '../../shared/types';
import { PartscopeError } from '../errors';
import { ChangeRepository } from '../repositories/ChangeRepository';
import { ComponentService } from './ComponentService';

const MAX_SHORT_FIELD = 128;
const MAX_SUMMARY_LENGTH = 2000;
const PROJECT_KEY_REGEX = /^[A-Z][A-Z0-9_]{0,19}$/;

function sanitizeIdPart(value: string): string {
  return value
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export class ChangeService {
  constructor(
    private readonly changeRepo: ChangeRepository,
    private readonly componentService: ComponentService
  ) {}

  public async registerChange(
    input: RegisterChangeRequest,
    callerAccountId?: string
  ): Promise<EngineeringChange> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        'Request payload must be a JSON object.'
      );
    }

    const raw = input as unknown as Record<string, unknown>;
    const forbidden = ['accountId', 'createdBy', 'status', 'id', 'createdAt', 'updatedAt'];
    for (const field of forbidden) {
      if (field in raw) {
        throw new PartscopeError(
          'VALIDATION_ERROR',
          `Field "${field}" is server-managed and cannot be supplied by client.`
        );
      }
    }

    const changeReference =
      typeof input.changeReference === 'string' ? input.changeReference.trim() : '';
    const supplier = typeof input.supplier === 'string' ? input.supplier.trim() : '';
    const oldComponentId =
      typeof input.oldComponentId === 'string' ? input.oldComponentId.trim() : '';
    const proposedComponentId =
      typeof input.proposedComponentId === 'string'
        ? input.proposedComponentId.trim()
        : '';
    const summary = typeof input.summary === 'string' ? input.summary.trim() : '';

    if (
      input.projectKey !== undefined &&
      typeof input.projectKey !== 'string'
    ) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        'projectKey must be a string when provided.'
      );
    }

    const projectKey =
      typeof input.projectKey === 'string' && input.projectKey.trim()
        ? input.projectKey.trim().toUpperCase()
        : undefined;

    if (!changeReference || !supplier || !oldComponentId || !proposedComponentId || !summary) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        'changeReference, supplier, oldComponentId, proposedComponentId, and summary are required.'
      );
    }

    if (
      changeReference.length > MAX_SHORT_FIELD ||
      supplier.length > MAX_SHORT_FIELD ||
      oldComponentId.length > MAX_SHORT_FIELD ||
      proposedComponentId.length > MAX_SHORT_FIELD ||
      summary.length > MAX_SUMMARY_LENGTH
    ) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        'One or more registration fields exceed allowed maximum length.'
      );
    }

    if (projectKey && !PROJECT_KEY_REGEX.test(projectKey)) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        `Invalid projectKey "${projectKey}".`
      );
    }

    if (oldComponentId.toUpperCase() === proposedComponentId.toUpperCase()) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        'oldComponentId and proposedComponentId must refer to different components.'
      );
    }

    await this.componentService.resolveChangeComponents(
      oldComponentId,
      proposedComponentId
    );

    const baseId = `EC-${sanitizeIdPart(oldComponentId)}-${sanitizeIdPart(proposedComponentId)}`;
    const existing = await this.changeRepo.findById(baseId);
    const id = existing ? `${baseId}-${Date.now()}` : baseId;
    const now = new Date().toISOString();

    const change: EngineeringChange = {
      id,
      changeReference,
      supplier,
      oldComponentId,
      proposedComponentId,
      summary,
      status: 'DRAFT',
      ...(projectKey ? { projectKey } : {}),
      ...(callerAccountId ? { createdBy: callerAccountId } : {}),
      createdAt: now,
      updatedAt: now,
    };

    await this.changeRepo.save(change);
    return change;
  }

  public async getChange(changeId: string): Promise<EngineeringChange> {
    const trimmed = typeof changeId === 'string' ? changeId.trim() : '';
    if (!trimmed || trimmed.length > MAX_SHORT_FIELD) {
      throw new PartscopeError('VALIDATION_ERROR', 'Valid changeId is required.');
    }

    const change = await this.changeRepo.findById(trimmed);
    if (!change) {
      throw new PartscopeError(
        'NOT_FOUND',
        `Engineering change "${trimmed}" was not found.`
      );
    }
    return change;
  }

  public async listChanges(): Promise<EngineeringChange[]> {
    return this.changeRepo.listAll();
  }

  public async updateStatus(
    changeId: string,
    status: EngineeringChangeStatus
  ): Promise<EngineeringChange> {
    const current = await this.getChange(changeId);
    const updated: EngineeringChange = {
      ...current,
      status,
      updatedAt: new Date().toISOString(),
    };
    await this.changeRepo.save(updated);
    return updated;
  }
}
