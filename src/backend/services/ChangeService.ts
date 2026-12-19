import type {
  RegisterChangeRequest,
  RegisterLiveChangeRequest,
} from '../../shared/api';
import type { EngineeringChange, EngineeringChangeStatus } from '../../shared/types';
import { PartscopeError } from '../errors';
import { ChangeRepository } from '../repositories/ChangeRepository';
import { ComponentService } from './ComponentService';
import { LiveProjectService, normalizeMaxDepth } from './LiveProjectService';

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

interface ValidatedCommonFields {
  changeReference: string;
  supplier: string;
  oldComponentId: string;
  proposedComponentId: string;
  summary: string;
  projectKey?: string;
}

export class ChangeService {
  constructor(
    private readonly changeRepo: ChangeRepository,
    private readonly componentService: ComponentService,
    private readonly liveProjectService?: LiveProjectService
  ) {}

  private validateCommonFields(
    input: RegisterChangeRequest | RegisterLiveChangeRequest
  ): ValidatedCommonFields {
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

    return {
      changeReference,
      supplier,
      oldComponentId,
      proposedComponentId,
      summary,
      projectKey,
    };
  }

  public async registerChange(
    input: RegisterChangeRequest,
    callerAccountId?: string
  ): Promise<EngineeringChange> {
    if (input?.mode === 'LIVE') {
      return this.registerLiveChange(
        {
          projectKey: input.projectKey ?? '',
          changeReference: input.changeReference,
          supplier: input.supplier,
          oldComponentId: input.oldComponentId,
          proposedComponentId: input.proposedComponentId,
          summary: input.summary,
        },
        callerAccountId
      );
    }

    const validated = this.validateCommonFields(input);

    await this.componentService.resolveChangeComponents(
      validated.oldComponentId,
      validated.proposedComponentId
    );

    const baseId = `EC-${sanitizeIdPart(validated.oldComponentId)}-${sanitizeIdPart(
      validated.proposedComponentId
    )}`;
    const existing = await this.changeRepo.findById(baseId);
    const id = existing ? `${baseId}-${Date.now()}` : baseId;
    const now = new Date().toISOString();

    const change: EngineeringChange = {
      id,
      changeReference: validated.changeReference,
      supplier: validated.supplier,
      oldComponentId: validated.oldComponentId,
      proposedComponentId: validated.proposedComponentId,
      summary: validated.summary,
      status: 'DRAFT',
      mode: 'DEMO',
      ...(validated.projectKey ? { projectKey: validated.projectKey } : {}),
      ...(callerAccountId ? { createdBy: callerAccountId } : {}),
      createdAt: now,
      updatedAt: now,
    };

    await this.changeRepo.save(change);
    return change;
  }

  public async registerLiveChange(
    input: RegisterLiveChangeRequest,
    callerAccountId?: string
  ): Promise<EngineeringChange> {
    if (!this.liveProjectService) {
      throw new PartscopeError(
        'INTERNAL_ERROR',
        'Live Jira project service is not configured on this runtime.'
      );
    }

    const validated = this.validateCommonFields(input);
    if (!validated.projectKey) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        'projectKey is required when registering a LIVE Jira project change.'
      );
    }

    const maxDepth = normalizeMaxDepth(input.maxDepth);
    const partNumberPattern =
      typeof input.partNumberPattern === 'string' && input.partNumberPattern.trim()
        ? input.partNumberPattern.trim()
        : undefined;

    const scan = await this.liveProjectService.scanProject(
      {
        projectKey: validated.projectKey,
        partNumberPattern,
        forceRefresh: Boolean(input.forceRefresh),
      },
      callerAccountId
    );

    const rootNode = this.liveProjectService.resolveRootFromBundle(
      scan.bundle,
      scan.response.project.key,
      validated.oldComponentId
    );
    const rootIssueKey = this.liveProjectService.resolveRootIssueKeyFromBundle(
      scan.bundle,
      rootNode
    );

    if (
      validated.proposedComponentId.toUpperCase() === rootNode.id.toUpperCase() ||
      validated.proposedComponentId.toUpperCase() === rootNode.code.toUpperCase()
    ) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        `proposedComponentId ("${validated.proposedComponentId}") must differ from the existing item "${rootNode.code}".`
      );
    }

    const baseId = `EC-LIVE-${sanitizeIdPart(scan.response.project.key)}-${sanitizeIdPart(
      rootNode.code
    )}`;
    const existing = await this.changeRepo.findById(baseId);
    const id = existing ? `${baseId}-${Date.now()}` : baseId;
    const now = new Date().toISOString();

    const change: EngineeringChange = {
      id,
      changeReference: validated.changeReference,
      supplier: validated.supplier,
      oldComponentId: rootNode.id,
      ...(rootIssueKey ? { rootIssueKey } : {}),
      proposedComponentId: validated.proposedComponentId,
      summary: validated.summary,
      status: 'DRAFT',
      mode: 'LIVE',
      projectKey: scan.response.project.key,
      maxDepth,
      ...(partNumberPattern ? { partNumberPattern } : {}),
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
