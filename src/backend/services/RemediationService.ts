import type {
  CreateRemediationRequest,
  CreateRemediationResponse,
  ProposeRemediationRequest,
  RecordRemediationDecisionRequest,
  UpdateProposalProjectRequest,
} from '../../shared/api';
import type {
  Assessment,
  EngineeringChange,
  ImpactFinding,
  RemediationProposal,
  RemediationProposalStatus,
  RemediationTask,
} from '../../shared/types';
import { PartscopeError } from '../errors';
import { RemediationRepository } from '../repositories/RemediationRepository';
import { AssessmentService } from './AssessmentService';
import { ChangeService } from './ChangeService';
import {
  formatJiraLabel,
  type CreatedJiraIssue,
  type JiraClient,
  type JiraIssueMatch,
} from './JiraIntegrationService';

const MAX_ID_LENGTH = 128;
const MAX_REASON_LENGTH = 1000;
const PROJECT_KEY_REGEX = /^[A-Z][A-Z0-9_]{0,19}$/;

const FORBIDDEN_SERVER_FIELDS = new Set([
  'accountId',
  'createdBy',
  'approved',
  'approvedBy',
  'approvedAt',
  'rejectedBy',
  'rejectedAt',
  'status',
  'tasks',
  'targetProjectKey',
  'jiraIssueKey',
  'jiraIssueUrl',
  'approvalState',
]);

/**
 * Explicit proposal state-transition table for decision updates.
 * Once issue creation starts (PARTIALLY_CREATED / CREATED / FAILED) or proposal
 * is REJECTED, decisions cannot rewrite approval/rejection state.
 */
const DECISION_ALLOWED_SOURCE_STATES = new Set<RemediationProposalStatus>([
  'PENDING_APPROVAL',
  'APPROVED',
]);

function assertPlainObject(
  input: unknown,
  contextName: string
): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      `${contextName} payload must be a JSON object.`
    );
  }
  return input as Record<string, unknown>;
}

function assertAllowedFields(
  raw: Record<string, unknown>,
  allowedFields: readonly string[]
): void {
  const allowedSet = new Set(allowedFields);
  for (const key of Object.keys(raw)) {
    if (allowedSet.has(key)) {
      continue;
    }
    if (FORBIDDEN_SERVER_FIELDS.has(key)) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        `Request contains server-managed field "${key}" that cannot be supplied by client.`,
        { tamperedField: key }
      );
    }
    throw new PartscopeError(
      'VALIDATION_ERROR',
      `Unexpected request field "${key}".`,
      { unexpectedField: key }
    );
  }
}

function requireBoundedString(
  value: unknown,
  fieldName: string,
  maxLength: number = MAX_ID_LENGTH
): string {
  if (typeof value !== 'string') {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      `${fieldName} must be a non-empty string.`
    );
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      `${fieldName} must be a non-empty string.`
    );
  }
  if (trimmed.length > maxLength) {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      `${fieldName} exceeds maximum length of ${maxLength} characters.`
    );
  }
  return trimmed;
}

function validateOptionalTaskIdList(
  value: unknown,
  fieldName: string
): string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      `${fieldName} must be an array of task IDs when provided.`
    );
  }
  if (value.length === 0) {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      `${fieldName} cannot be an empty array when explicitly provided.`
    );
  }
  const normalized: string[] = [];
  for (const item of value) {
    normalized.push(requireBoundedString(item, `${fieldName} entry`, MAX_ID_LENGTH));
  }
  return [...new Set(normalized)];
}

function buildCandidateTasks(
  proposalId: string,
  change: EngineeringChange,
  assessment: Assessment,
  projectKey: string
): RemediationTask[] {
  const tasks: RemediationTask[] = [];
  const findings = assessment.findings;

  const validationFindings = findings.filter(
    (f) => f.node.type === 'VALIDATION_PROCEDURE'
  );
  const specFindings = findings.filter((f) => f.node.type === 'SPECIFICATION');
  const uncertainFindings = findings.filter(
    (f) => f.classification === 'POTENTIAL' || f.classification === 'UNKNOWN'
  );
  const gapEvidence = assessment.evidence.filter((ev) => ev.status !== 'CURRENT');

  if (validationFindings.length > 0) {
    tasks.push({
      id: `${proposalId}-TASK-VAL`,
      proposalId,
      title: `[PARTSCOPE] Run validation for ${change.oldComponentId} -> ${change.proposedComponentId}`,
      description: [
        `Engineering Change: ${change.id} (${change.changeReference})`,
        `Supplier: ${change.supplier}`,
        `Affected validation procedures: ${validationFindings
          .map((f) => `${f.node.code} (${f.node.name})`)
          .join(', ')}`,
        `Linked evidence: ${[
          ...new Set(validationFindings.flatMap((f) => f.evidenceIds)),
        ].join(', ')}`,
      ].join('\n\n'),
      issueType: 'Task',
      priority: 'High',
      targetProjectKey: projectKey,
      linkedFindingIds: validationFindings.map((f) => f.id),
      linkedEvidenceIds: [
        ...new Set(validationFindings.flatMap((f) => f.evidenceIds)),
      ],
      classification: validationFindings.some((f) => f.classification === 'CONFIRMED')
        ? 'CONFIRMED'
        : 'POTENTIAL',
      approvalState: 'PROPOSED',
      jiraIssueKey: null,
      jiraIssueUrl: null,
      lastError: null,
    });
  }

  if (specFindings.length > 0 || gapEvidence.some((e) => e.status === 'CONFLICTING')) {
    const linked = specFindings.length > 0 ? specFindings : findings.slice(0, 3);
    tasks.push({
      id: `${proposalId}-TASK-SPEC`,
      proposalId,
      title: `[PARTSCOPE] Resolve spec & conflict review for ${change.proposedComponentId}`,
      description: [
        `Engineering Change: ${change.id} (${change.changeReference})`,
        `Specifications affected: ${
          specFindings
            .map((f) => `${f.node.code} (${f.node.name})`)
            .join(', ') || 'See linked findings'
        }`,
        `Evidence gaps/conflicts: ${
          gapEvidence
            .map((e) => `${e.id} [${e.status}] (${e.sourceReference}): ${e.summary}`)
            .join('\n') || 'None'
        }`,
      ].join('\n\n'),
      issueType: 'Task',
      priority: gapEvidence.some((e) => e.status === 'CONFLICTING')
        ? 'Highest'
        : 'High',
      targetProjectKey: projectKey,
      linkedFindingIds: linked.map((f) => f.id),
      linkedEvidenceIds: gapEvidence.map((e) => e.id),
      classification: linked[0]?.classification ?? 'CONFIRMED',
      approvalState: 'PROPOSED',
      jiraIssueKey: null,
      jiraIssueUrl: null,
      lastError: null,
    });
  }

  if (uncertainFindings.length > 0) {
    tasks.push({
      id: `${proposalId}-TASK-UNCERTAIN`,
      proposalId,
      title: `[PARTSCOPE] Verify POTENTIAL/UNKNOWN dependencies for ${change.oldComponentId}`,
      description: [
        `Engineering Change: ${change.id} (${change.changeReference})`,
        'Findings requiring human validation (not confirmed automatically):',
        ...uncertainFindings.map(
          (f: ImpactFinding) =>
            `- ${f.node.code} (${f.node.type}) [${f.classification}] via ${f.relationshipPath.join(' -> ')}`
        ),
      ].join('\n\n'),
      issueType: 'Task',
      priority: 'Medium',
      targetProjectKey: projectKey,
      linkedFindingIds: uncertainFindings.map((f) => f.id),
      linkedEvidenceIds: [
        ...new Set(uncertainFindings.flatMap((f) => f.evidenceIds)),
      ],
      classification: uncertainFindings.some((f) => f.classification === 'POTENTIAL')
        ? 'POTENTIAL'
        : 'UNKNOWN',
      approvalState: 'PROPOSED',
      jiraIssueKey: null,
      jiraIssueUrl: null,
      lastError: null,
    });
  }

  if (tasks.length === 0 && findings.length > 0) {
    tasks.push({
      id: `${proposalId}-TASK-REVIEW`,
      proposalId,
      title: `[PARTSCOPE] Engineering review for ${change.oldComponentId} -> ${change.proposedComponentId}`,
      description: `Review ${findings.length} downstream impact finding(s) for change ${change.id}.`,
      issueType: 'Task',
      priority: 'Medium',
      targetProjectKey: projectKey,
      linkedFindingIds: findings.map((f) => f.id),
      linkedEvidenceIds: assessment.evidence.map((e) => e.id),
      classification: findings[0].classification,
      approvalState: 'PROPOSED',
      jiraIssueKey: null,
      jiraIssueUrl: null,
      lastError: null,
    });
  }

  return tasks;
}

function computeProposalBatchStatus(
  tasks: readonly RemediationTask[],
  hadFailuresInBatch: boolean
): RemediationProposalStatus {
  const approvedOrDone = tasks.filter(
    (t) => t.approvalState !== 'REJECTED' && t.approvalState !== 'PROPOSED'
  );
  const createdCount = approvedOrDone.filter(
    (t) => t.approvalState === 'CREATED'
  ).length;

  if (!hadFailuresInBatch && createdCount === approvedOrDone.length && createdCount > 0) {
    return 'CREATED';
  }
  if (createdCount > 0 && (hadFailuresInBatch || createdCount < approvedOrDone.length)) {
    return 'PARTIALLY_CREATED';
  }
  if (hadFailuresInBatch && createdCount === 0) {
    return 'FAILED';
  }
  return 'APPROVED';
}

export class RemediationService {
  constructor(
    private readonly changeService: ChangeService,
    private readonly assessmentService: AssessmentService,
    private readonly remediationRepo: RemediationRepository,
    private readonly jiraClient: JiraClient
  ) {}

  /**
   * Builds reviewable remediation task proposals from a persisted Assessment.
   * Never calls Jira APIs and never overwrites an existing proposal for a change.
   */
  public async proposeRemediation(
    input: ProposeRemediationRequest
  ): Promise<RemediationProposal> {
    const raw = assertPlainObject(input, 'proposeRemediation');
    assertAllowedFields(raw, ['changeId', 'targetProjectKey']);

    const changeId = requireBoundedString(raw.changeId, 'changeId');
    const targetProjectKey = requireBoundedString(
      raw.targetProjectKey,
      'targetProjectKey',
      20
    ).toUpperCase();

    if (!PROJECT_KEY_REGEX.test(targetProjectKey)) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        `Invalid targetProjectKey "${targetProjectKey}". Expected uppercase Jira key (e.g. ENG, PART).`
      );
    }

    const change = await this.changeService.getChange(changeId);
    const assessment = await this.assessmentService.getAssessment(change.id);

    const existingProposal = await this.remediationRepo.findLatestByChangeId(change.id);
    if (existingProposal) {
      throw new PartscopeError(
        'CONFLICT',
        `Remediation proposal "${existingProposal.id}" already exists for change "${change.id}" in status "${existingProposal.status}". Retrieve and use the existing proposal instead of overwriting it.`,
        { existingProposalId: existingProposal.id, existingStatus: existingProposal.status }
      );
    }

    if (this.jiraClient.verifyProject) {
      await this.jiraClient.verifyProject(targetProjectKey);
    }

    const proposalId = `PROP-${change.id}`;
    const now = new Date().toISOString();
    const tasks = buildCandidateTasks(
      proposalId,
      change,
      assessment,
      targetProjectKey
    );

    const proposal: RemediationProposal = {
      id: proposalId,
      changeId: change.id,
      assessmentId: assessment.id,
      targetProjectKey,
      createdAt: now,
      updatedAt: now,
      status: 'PENDING_APPROVAL',
      approvedBy: null,
      approvedAt: null,
      rejectedBy: null,
      rejectedAt: null,
      rejectionReason: null,
      tasks,
    };

    await this.remediationRepo.save(proposal);
    await this.assessmentService.saveAssessment({
      ...assessment,
      approvalStatus: 'PROPOSED',
    });
    await this.changeService.updateStatus(change.id, 'IN_REVIEW');

    return proposal;
  }

  /**
   * Updates the target Jira project key for an existing proposal strictly before any
   * Jira issue has been created and only when the proposal has not been rejected.
   * Resets any pre-creation approval so human sign-off applies to the new destination.
   */
  public async updateProposalProjectKey(
    input: UpdateProposalProjectRequest,
    callerAccountId: string
  ): Promise<RemediationProposal> {
    const raw = assertPlainObject(input, 'updateProposalProject');
    assertAllowedFields(raw, ['changeId', 'proposalId', 'targetProjectKey']);

    const accountId =
      typeof callerAccountId === 'string' ? callerAccountId.trim() : '';
    if (!accountId) {
      throw new PartscopeError(
        'PERMISSION_DENIED',
        'Authenticated user context (accountId) is required to update the target Jira project.'
      );
    }

    const changeId = requireBoundedString(raw.changeId, 'changeId');
    const proposalId = requireBoundedString(raw.proposalId, 'proposalId');
    const targetProjectKey = requireBoundedString(
      raw.targetProjectKey,
      'targetProjectKey',
      20
    ).toUpperCase();

    if (!PROJECT_KEY_REGEX.test(targetProjectKey)) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        `Invalid targetProjectKey "${targetProjectKey}". Expected uppercase Jira key (e.g. ENG, KAN).`
      );
    }

    const proposal = await this.remediationRepo.findById(proposalId);
    if (!proposal || proposal.changeId !== changeId) {
      throw new PartscopeError(
        'NOT_FOUND',
        `Remediation proposal "${proposalId}" was not found for change "${changeId}".`
      );
    }

    const hasCreatedTask = proposal.tasks.some(
      (t) => t.approvalState === 'CREATED' || Boolean(t.jiraIssueKey)
    );
    if (
      hasCreatedTask ||
      proposal.status === 'CREATED' ||
      proposal.status === 'PARTIALLY_CREATED' ||
      proposal.status === 'REJECTED'
    ) {
      throw new PartscopeError(
        'CONFLICT',
        `Cannot update target Jira project after proposal "${proposal.id}" is rejected or any Jira issue has been created.`,
        { status: proposal.status, hasCreatedTask }
      );
    }

    if (proposal.approvedBy && proposal.approvedBy !== accountId) {
      throw new PartscopeError(
        'PERMISSION_DENIED',
        'Caller is not authorized to change target Jira project for another reviewer’s approval.'
      );
    }

    if (this.jiraClient.verifyProject) {
      await this.jiraClient.verifyProject(targetProjectKey);
    }

    const now = new Date().toISOString();
    const requiresReapproval =
      proposal.status === 'APPROVED' || proposal.status === 'FAILED';
    const updatedTasks = proposal.tasks.map((task) => ({
      ...task,
      targetProjectKey,
      lastError: null,
      ...(requiresReapproval ? { approvalState: 'PROPOSED' as const } : {}),
    }));

    const updated: RemediationProposal = {
      ...proposal,
      targetProjectKey,
      status: 'PENDING_APPROVAL',
      approvedBy: null,
      approvedAt: null,
      updatedAt: now,
      tasks: updatedTasks,
    };

    await this.remediationRepo.save(updated);

    if (requiresReapproval) {
      const assessment = await this.assessmentService.getAssessment(proposal.changeId);
      const nextAssessment: Assessment = {
        ...assessment,
        approvalStatus: 'PROPOSED',
      };
      delete nextAssessment.approvedBy;
      delete nextAssessment.approvedAt;
      await this.assessmentService.saveAssessment(nextAssessment);
    }

    return updated;
  }

  public async getLatestProposal(
    changeId: string
  ): Promise<RemediationProposal | undefined> {
    const trimmed = requireBoundedString(changeId, 'changeId');
    return this.remediationRepo.findLatestByChangeId(trimmed);
  }

  /**
   * Records explicit human approval ('APPROVE') or rejection ('REJECT') in
   * server-side storage using the Forge-authenticated context accountId.
   */
  public async recordDecision(
    input: RecordRemediationDecisionRequest,
    callerAccountId: string
  ): Promise<RemediationProposal> {
    const raw = assertPlainObject(input, 'recordRemediationDecision');
    assertAllowedFields(raw, [
      'changeId',
      'proposalId',
      'decision',
      'approvedTaskIds',
      'rejectionReason',
    ]);

    const accountId =
      typeof callerAccountId === 'string' ? callerAccountId.trim() : '';
    if (!accountId) {
      throw new PartscopeError(
        'PERMISSION_DENIED',
        'Authenticated user context (accountId) is required to record an approval decision.'
      );
    }

    const changeId = requireBoundedString(raw.changeId, 'changeId');
    const proposalId = requireBoundedString(raw.proposalId, 'proposalId');

    if (raw.decision !== 'APPROVE' && raw.decision !== 'REJECT') {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        `Invalid decision "${String(raw.decision)}". Expected "APPROVE" or "REJECT".`
      );
    }

    if (
      raw.rejectionReason !== undefined &&
      typeof raw.rejectionReason !== 'string'
    ) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        'rejectionReason must be a string when provided.'
      );
    }
    if (
      typeof raw.rejectionReason === 'string' &&
      raw.rejectionReason.trim().length > MAX_REASON_LENGTH
    ) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        `rejectionReason exceeds maximum length of ${MAX_REASON_LENGTH} characters.`
      );
    }

    const approvedTaskIds = validateOptionalTaskIdList(
      raw.approvedTaskIds,
      'approvedTaskIds'
    );

    const proposal = await this.remediationRepo.findById(proposalId);
    if (!proposal || proposal.changeId !== changeId) {
      throw new PartscopeError(
        'NOT_FOUND',
        `Remediation proposal "${proposalId}" was not found for change "${changeId}".`
      );
    }

    if (!DECISION_ALLOWED_SOURCE_STATES.has(proposal.status)) {
      throw new PartscopeError(
        'CONFLICT',
        `Cannot record a decision when proposal "${proposal.id}" is in status "${proposal.status}".`
      );
    }

    const now = new Date().toISOString();
    const assessment = await this.assessmentService.getAssessment(proposal.changeId);

    if (raw.decision === 'REJECT') {
      const updatedTasks = proposal.tasks.map((t) =>
        t.approvalState === 'CREATED'
          ? t
          : { ...t, approvalState: 'REJECTED' as const, lastError: null }
      );
      const updated: RemediationProposal = {
        ...proposal,
        status: 'REJECTED',
        approvedBy: null,
        approvedAt: null,
        rejectedBy: accountId,
        rejectedAt: now,
        rejectionReason:
          typeof raw.rejectionReason === 'string' && raw.rejectionReason.trim()
            ? raw.rejectionReason.trim()
            : 'Rejected by reviewer',
        updatedAt: now,
        tasks: updatedTasks,
      };
      await this.remediationRepo.save(updated);
      const nextAssessment: Assessment = {
        ...assessment,
        approvalStatus: 'REJECTED',
      };
      delete nextAssessment.approvedBy;
      delete nextAssessment.approvedAt;
      await this.assessmentService.saveAssessment(nextAssessment);
      return updated;
    }

    if (approvedTaskIds) {
      const validIds = new Set(proposal.tasks.map((t) => t.id));
      const unknownIds = approvedTaskIds.filter((id) => !validIds.has(id));
      if (unknownIds.length > 0) {
        throw new PartscopeError(
          'VALIDATION_ERROR',
          `Unknown remediation task ID(s): ${unknownIds.join(', ')}.`,
          { unknownTaskIds: unknownIds }
        );
      }
    }

    const approveSet = approvedTaskIds
      ? new Set(approvedTaskIds)
      : new Set(proposal.tasks.map((t) => t.id));

    const updatedTasks = proposal.tasks.map((t) => {
      if (t.approvalState === 'CREATED') return t;
      if (approveSet.has(t.id)) {
        return { ...t, approvalState: 'APPROVED' as const, lastError: null };
      }
      return { ...t, approvalState: 'REJECTED' as const };
    });

    if (
      !updatedTasks.some(
        (t) => t.approvalState === 'APPROVED' || t.approvalState === 'CREATED'
      )
    ) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        'At least one remediation task must be selected for approval.'
      );
    }

    const updated: RemediationProposal = {
      ...proposal,
      status: 'APPROVED',
      approvedBy: accountId,
      approvedAt: now,
      rejectedBy: null,
      rejectedAt: null,
      rejectionReason: null,
      updatedAt: now,
      tasks: updatedTasks,
    };

    await this.remediationRepo.save(updated);
    await this.assessmentService.saveAssessment({
      ...assessment,
      approvalStatus: 'APPROVED',
      approvedBy: accountId,
      approvedAt: now,
    });

    return updated;
  }

  /**
   * Creates Jira issues strictly after validating server-side persisted approval.
   * Persists each created Jira key immediately after creation to reduce partial-failure drift.
   */
  public async createRemediation(
    input: CreateRemediationRequest,
    callerAccountId: string
  ): Promise<CreateRemediationResponse> {
    const raw = assertPlainObject(input, 'createRemediation');
    assertAllowedFields(raw, ['changeId', 'proposalId', 'taskIds', 'idempotencyKey']);

    const trimmedAccountId =
      typeof callerAccountId === 'string' ? callerAccountId.trim() : '';
    if (!trimmedAccountId) {
      throw new PartscopeError(
        'PERMISSION_DENIED',
        'Authenticated user context is required to create Jira remediation issues.'
      );
    }

    const changeId = requireBoundedString(raw.changeId, 'changeId');
    const proposalId = requireBoundedString(raw.proposalId, 'proposalId');
    const explicitTaskIds = validateOptionalTaskIdList(raw.taskIds, 'taskIds');
    const idempotencyKey =
      raw.idempotencyKey !== undefined
        ? requireBoundedString(raw.idempotencyKey, 'idempotencyKey')
        : undefined;

    const proposal = await this.remediationRepo.findById(proposalId);
    if (!proposal || proposal.changeId !== changeId) {
      throw new PartscopeError(
        'NOT_FOUND',
        `Remediation proposal "${proposalId}" was not found for change "${changeId}".`
      );
    }

    const allowedStatuses = new Set<RemediationProposalStatus>([
      'APPROVED',
      'PARTIALLY_CREATED',
      'CREATED',
      'FAILED',
    ]);
    if (!allowedStatuses.has(proposal.status) || !proposal.approvedBy) {
      throw new PartscopeError(
        'APPROVAL_REQUIRED',
        'Explicit server-side human approval is required before Jira issues can be created.'
      );
    }

    if (proposal.approvedBy !== trimmedAccountId) {
      throw new PartscopeError(
        'PERMISSION_DENIED',
        'Caller is not authorized to execute Jira creation for another reviewer’s approval.'
      );
    }

    const taskMap = new Map(proposal.tasks.map((t) => [t.id, t]));
    const requestedIds =
      explicitTaskIds ??
      proposal.tasks
        .filter(
          (t) =>
            t.approvalState === 'APPROVED' ||
            t.approvalState === 'CREATED' ||
            t.approvalState === 'FAILED'
        )
        .map((t) => t.id);

    if (requestedIds.length === 0) {
      throw new PartscopeError(
        'APPROVAL_REQUIRED',
        'No approved remediation tasks exist to create.'
      );
    }

    const unknownIds = requestedIds.filter((id) => !taskMap.has(id));
    if (unknownIds.length > 0) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        `Invalid remediation task ID(s): ${unknownIds.join(', ')}.`,
        { invalidTaskIds: unknownIds }
      );
    }

    const unapprovedIds = requestedIds.filter((id) => {
      const task = taskMap.get(id)!;
      return task.approvalState === 'PROPOSED' || task.approvalState === 'REJECTED';
    });
    if (unapprovedIds.length > 0) {
      throw new PartscopeError(
        'APPROVAL_REQUIRED',
        `Task(s) ${unapprovedIds.join(', ')} have not been approved on the server.`,
        { unapprovedTaskIds: unapprovedIds }
      );
    }

    if (idempotencyKey) {
      const priorRecord = await this.remediationRepo.getIdempotencyRecord(
        proposal.id,
        idempotencyKey
      );
      if (priorRecord) {
        const expectedFingerprint = [...requestedIds].sort().join(',');
        if (priorRecord.fingerprint !== expectedFingerprint) {
          throw new PartscopeError(
            'CONFLICT',
            'Idempotency key was already used with a different set of remediation tasks.'
          );
        }
        const storedKeys = new Set(
          proposal.tasks
            .map((t) => t.jiraIssueKey)
            .filter((k): k is string => Boolean(k))
        );
        const allKeysConsistent = priorRecord.issueKeys.every((k) =>
          storedKeys.has(k)
        );
        if (allKeysConsistent) {
          return {
            proposal,
            createdIssueKeys: [],
            alreadyCreatedIssueKeys: priorRecord.issueKeys,
            failedTasks: [],
          };
        }
      }
    }

    const createdIssueKeys: string[] = [];
    const alreadyCreatedIssueKeys: string[] = [];
    const failedTasks: CreateRemediationResponse['failedTasks'] = [];
    let recoveredCount = 0;

    const nextTasks = [...proposal.tasks];
    let currentProposal: RemediationProposal = proposal;

    for (const taskId of requestedIds) {
      const idx = nextTasks.findIndex((t) => t.id === taskId);
      const task = nextTasks[idx];

      if (task.approvalState === 'CREATED' && task.jiraIssueKey) {
        alreadyCreatedIssueKeys.push(task.jiraIssueKey);
        continue;
      }

      const taskCorrelationLabel = formatJiraLabel(`partscope-task-${task.id}`);

      // Step A: Reconcile against Jira before attempting creation to recover orphaned side effects
      let matches: JiraIssueMatch[];
      try {
        const rawMatches = await this.jiraClient.findIssuesByLabel(
          task.targetProjectKey,
          taskCorrelationLabel
        );
        matches = rawMatches.filter(
          (m) =>
            m.projectKey.toUpperCase() === task.targetProjectKey.toUpperCase() &&
            m.labels.includes(taskCorrelationLabel)
        );
      } catch (lookupErr) {
        const code =
          lookupErr instanceof PartscopeError
            ? lookupErr.code
            : ('JIRA_API_ERROR' as const);
        const message =
          lookupErr instanceof Error
            ? `Reconciliation lookup failed before Jira creation: ${lookupErr.message}`
            : 'Reconciliation lookup failed before Jira creation.';
        failedTasks.push({ taskId: task.id, code, message });
        nextTasks[idx] = {
          ...task,
          approvalState: 'FAILED',
          lastError: message,
        };
        currentProposal = {
          ...currentProposal,
          status: computeProposalBatchStatus(nextTasks, true),
          updatedAt: new Date().toISOString(),
          tasks: [...nextTasks],
        };
        await this.remediationRepo.save(currentProposal);
        continue;
      }

      if (matches.length > 1) {
        const duplicateKeys = matches.map((m) => m.key);
        const message = `Duplicate Jira issues (${duplicateKeys.join(', ')}) already carry correlation label "${taskCorrelationLabel}" in project "${task.targetProjectKey}". Manual reconciliation is required before retry.`;
        failedTasks.push({ taskId: task.id, code: 'CONFLICT', message });
        nextTasks[idx] = {
          ...task,
          approvalState: 'FAILED',
          lastError: message,
        };
        currentProposal = {
          ...currentProposal,
          status: computeProposalBatchStatus(nextTasks, true),
          updatedAt: new Date().toISOString(),
          tasks: [...nextTasks],
        };
        await this.remediationRepo.save(currentProposal);
        continue;
      }

      if (matches.length === 1) {
        const recovered = matches[0];
        nextTasks[idx] = {
          ...task,
          approvalState: 'CREATED',
          jiraIssueKey: recovered.key,
          jiraIssueUrl: recovered.url ?? null,
          lastError: null,
        };
        currentProposal = {
          ...currentProposal,
          status: computeProposalBatchStatus(nextTasks, failedTasks.length > 0),
          updatedAt: new Date().toISOString(),
          tasks: [...nextTasks],
        };
        await this.persistPostJiraState(
          currentProposal,
          task.id,
          recovered.key,
          taskCorrelationLabel,
          'reconciled'
        );
        alreadyCreatedIssueKeys.push(recovered.key);
        recoveredCount += 1;
        continue;
      }

      // Re-check persisted proposal state after Jira search to shrink staggered KVS races
      const freshProposal = await this.remediationRepo.findById(proposal.id);
      const freshTask = freshProposal?.tasks.find((t) => t.id === task.id);
      if (freshTask && freshTask.approvalState === 'CREATED' && freshTask.jiraIssueKey) {
        nextTasks[idx] = freshTask;
        alreadyCreatedIssueKeys.push(freshTask.jiraIssueKey);
        continue;
      }

      // Step B: No existing Jira issue found — call Jira issue creation
      let created: CreatedJiraIssue;
      try {
        created = await this.jiraClient.createIssue({
          projectKey: task.targetProjectKey,
          summary: task.title,
          description: task.description,
          issueType: task.issueType,
          priority: task.priority,
          labels: [
            'partscope',
            formatJiraLabel(`partscope-change-${proposal.changeId}`),
            formatJiraLabel(`partscope-prop-${proposal.id}`),
            taskCorrelationLabel,
          ],
        });
      } catch (err) {
        const code =
          err instanceof PartscopeError ? err.code : ('JIRA_API_ERROR' as const);
        const message =
          err instanceof Error ? err.message : 'Failed to create Jira issue.';
        failedTasks.push({ taskId: task.id, code, message });
        nextTasks[idx] = {
          ...task,
          approvalState: 'FAILED',
          lastError: message,
        };

        currentProposal = {
          ...currentProposal,
          status: computeProposalBatchStatus(nextTasks, true),
          updatedAt: new Date().toISOString(),
          tasks: [...nextTasks],
        };
        await this.remediationRepo.save(currentProposal);
        continue;
      }

      // Step C: Persist returned Jira key separately from Jira creation errors
      nextTasks[idx] = {
        ...task,
        approvalState: 'CREATED',
        jiraIssueKey: created.key,
        jiraIssueUrl: created.url,
        lastError: null,
      };
      currentProposal = {
        ...currentProposal,
        status: computeProposalBatchStatus(nextTasks, failedTasks.length > 0),
        updatedAt: new Date().toISOString(),
        tasks: [...nextTasks],
      };
      await this.persistPostJiraState(
        currentProposal,
        task.id,
        created.key,
        taskCorrelationLabel,
        'created'
      );
      createdIssueKeys.push(created.key);
    }

    const finalStatus = computeProposalBatchStatus(nextTasks, failedTasks.length > 0);
    const updatedProposal: RemediationProposal = {
      ...currentProposal,
      status: finalStatus,
      updatedAt: new Date().toISOString(),
      tasks: nextTasks,
    };

    const allCreatedKeys = [
      ...new Set(
        nextTasks
          .map((t) => t.jiraIssueKey)
          .filter((key): key is string => Boolean(key))
      ),
    ];

    if (idempotencyKey && failedTasks.length === 0) {
      await this.remediationRepo.saveWithIdempotency(updatedProposal, idempotencyKey, {
        fingerprint: [...requestedIds].sort().join(','),
        issueKeys: [...alreadyCreatedIssueKeys, ...createdIssueKeys],
      });
    } else {
      await this.remediationRepo.save(updatedProposal);
    }

    const assessment = await this.assessmentService.getAssessment(proposal.changeId);
    await this.assessmentService.saveAssessment({
      ...assessment,
      createdJiraIssueKeys: allCreatedKeys,
      approvalStatus:
        finalStatus === 'CREATED' ? 'REMEDIATION_CREATED' : assessment.approvalStatus,
    });

    if (finalStatus === 'CREATED') {
      await this.changeService.updateStatus(proposal.changeId, 'REMEDIATION_CREATED');
    }

    if (
      failedTasks.length > 0 &&
      createdIssueKeys.length === 0 &&
      recoveredCount === 0
    ) {
      const firstError = failedTasks[0];
      throw new PartscopeError(firstError.code, firstError.message, {
        failedTasks,
        proposalId: updatedProposal.id,
      });
    }

    return {
      proposal: updatedProposal,
      createdIssueKeys,
      alreadyCreatedIssueKeys,
      failedTasks,
    };
  }

  private async persistPostJiraState(
    proposal: RemediationProposal,
    taskId: string,
    jiraIssueKey: string,
    correlationLabel: string,
    origin: 'created' | 'reconciled'
  ): Promise<void> {
    try {
      await this.remediationRepo.save(proposal);
    } catch (storageErr) {
      throw new PartscopeError(
        'STORAGE_ERROR',
        `Jira issue ${jiraIssueKey} was ${origin} for task "${taskId}", but persisting it to Forge KVS failed. Retry createRemediation to reconcile from Jira without creating a duplicate.`,
        {
          taskId,
          jiraIssueKey,
          correlationLabel,
          origin,
          cause:
            storageErr instanceof Error ? storageErr.message : String(storageErr),
        }
      );
    }
  }
}
