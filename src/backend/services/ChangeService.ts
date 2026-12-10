import type { RegisterChangeRequest } from '../../shared/api.js';
import type { EngineeringChange, EngineeringChangeStatus } from '../../shared/types.js';
import { PartscopeError } from '../errors.js';
import { ChangeRepository } from '../repositories/ChangeRepository.js';

function sanitizeIdPart(value: string): string {
  return value
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export class ChangeService {
  constructor(private readonly changeRepo: ChangeRepository) {}

  public async registerChange(
    input: RegisterChangeRequest,
    callerAccountId?: string
  ): Promise<EngineeringChange> {
    if (!input || typeof input !== 'object') {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        'Request payload must be a JSON object.'
      );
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
    const projectKey =
      typeof input.projectKey === 'string'
        ? input.projectKey.trim().toUpperCase()
        : undefined;

    if (!changeReference || !supplier || !oldComponentId || !proposedComponentId || !summary) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        'changeReference, supplier, oldComponentId, proposedComponentId, and summary are required.'
      );
    }

    if (oldComponentId.toUpperCase() === proposedComponentId.toUpperCase()) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        'oldComponentId and proposedComponentId must refer to different components.'
      );
    }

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
    const trimmed = changeId?.trim();
    if (!trimmed) {
      throw new PartscopeError('VALIDATION_ERROR', 'changeId is required.');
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
