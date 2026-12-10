import type {
  CreateRemediationRequest,
  CreateRemediationResponse,
  ProposeRemediationRequest,
  RecordRemediationDecisionRequest,
} from '../../shared/api.js';
import type {
  Assessment,
  EngineeringChange,
  ImpactFinding,
  RemediationProposal,
  RemediationTask,
} from '../../shared/types.js';
import { PartscopeError } from '../errors.js';
import { RemediationRepository } from '../repositories/RemediationRepository.js';
import { AssessmentService } from './AssessmentService.js';
import { ChangeService } from './ChangeService.js';
import type { JiraClient } from './JiraIntegrationService.js';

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
        `Specifications affected: ${specFindings
          .map((f) => `${f.node.code} (${f.node.name})`)
          .join(', ') || 'See linked findings'}`,
        `Evidence gaps/conflicts: ${gapEvidence
          .map((e) => `${e.id} [${e.status}] (${e.sourceReference}): ${e.summary}`)
          .join('\n') || 'None'}`,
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
        `Findings requiring human validation (not confirmed automatically):`,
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

  // Fallback task if downstream findings exist without validation/spec/uncertain buckets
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

export class RemediationService {
  constructor(
    private readonly changeService: ChangeService,
    private readonly assessmentService: AssessmentService,
    private readonly remediationRepo: RemediationRepository,
    private readonly jiraClient: JiraClient
  ) {}

  /**
   * Builds reviewable remediation task proposals from a persisted Assessment.
   * Strictly never calls Jira APIs.
   */
  public async proposeRemediation(
    input: ProposeRemediationRequest
  ): Promise<RemediationProposal> {
    const changeId = input.changeId?.trim();
    const targetProjectKey = input.targetProjectKey?.trim().toUpperCase();

    if (!changeId || !targetProjectKey) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        'changeId and targetProjectKey are required.'
      );
    }

    const change = await this.changeService.getChange(changeId);
    const assessment = await this.assessmentService.getAssessment(change.id);

    const existingProposal = await this.remediationRepo.findLatestByChangeId(change.id);
    if (
      existingProposal &&
      (existingProposal.status === 'CREATED' ||
        existingProposal.status === 'PARTIALLY_CREATED')
    ) {
      throw new PartscopeError(
        'CONFLICT',
        `Remediation proposal "${existingProposal.id}" already has created Jira issues and cannot be overwritten.`
      );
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

  public async getLatestProposal(
    changeId: string
  ): Promise<RemediationProposal | undefined> {
    return this.remediationRepo.findLatestByChangeId(changeId);
  }

  /**
   * Records explicit human approval or rejection in server-side storage using
   * the Forge-authenticated accountId.
   */
  public async recordDecision(
    input: RecordRemediationDecisionRequest,
    callerAccountId: string
  ): Promise<RemediationProposal> {
    const accountId = callerAccountId?.trim();
    if (!accountId) {
      throw new PartscopeError(
        'PERMISSION_DENIED',
        'Authenticated user context (accountId) is required to record an approval decision.'
      );
    }

    const proposal = await this.remediationRepo.findById(input.proposalId?.trim());
    if (!proposal || proposal.changeId !== input.changeId?.trim()) {
      throw new PartscopeError(
        'NOT_FOUND',
        `Remediation proposal "${input.proposalId}" was not found for change "${input.changeId}".`
      );
    }

    if (proposal.status === 'CREATED') {
      throw new PartscopeError(
        'CONFLICT',
        'Remediation issues have already been created for this proposal.'
      );
    }

    const now = new Date().toISOString();
    const assessment = await this.assessmentService.getAssessment(proposal.changeId);

    if (input.decision === 'REJECT') {
      const updatedTasks = proposal.tasks.map((t) =>
        t.approvalState === 'CREATED'
          ? t
          : { ...t, approvalState: 'REJECTED' as const }
      );
      const updated: RemediationProposal = {
        ...proposal,
        status: 'REJECTED',
        rejectedBy: accountId,
        rejectedAt: now,
        rejectionReason: input.rejectionReason?.trim() || 'Rejected by reviewer',
        updatedAt: now,
        tasks: updatedTasks,
      };
      await this.remediationRepo.save(updated);
      await this.assessmentService.saveAssessment({
        ...assessment,
        approvalStatus: 'REJECTED',
      });
      return updated;
    }

    const requestedTaskIds = input.approvedTaskIds;
    if (requestedTaskIds && requestedTaskIds.length > 0) {
      const validIds = new Set(proposal.tasks.map((t) => t.id));
      const unknownIds = requestedTaskIds.filter((id) => !validIds.has(id));
      if (unknownIds.length > 0) {
        throw new PartscopeError(
          'VALIDATION_ERROR',
          `Unknown remediation task ID(s): ${unknownIds.join(', ')}.`,
          { unknownTaskIds: unknownIds }
        );
      }
    }

    const approveSet =
      requestedTaskIds && requestedTaskIds.length > 0
        ? new Set(requestedTaskIds)
        : new Set(proposal.tasks.map((t) => t.id));

    const updatedTasks = proposal.tasks.map((t) => {
      if (t.approvalState === 'CREATED') return t;
      if (approveSet.has(t.id)) {
        return { ...t, approvalState: 'APPROVED' as const, lastError: null };
      }
      return { ...t, approvalState: 'REJECTED' as const };
    });

    if (!updatedTasks.some((t) => t.approvalState === 'APPROVED' || t.approvalState === 'CREATED')) {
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
   * Ignores any client-supplied approval flags and enforces per-task idempotency.
   */
  public async createRemediation(
    input: CreateRemediationRequest,
    callerAccountId: string
  ): Promise<CreateRemediationResponse> {
    if (!input || typeof input !== 'object') {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        'Remediation creation payload must be an object.'
      );
    }

    const rawRecord = input as unknown as Record<string, unknown>;
    const forbiddenFields = ['approvedBy', 'tasks', 'targetProjectKey', 'status', 'jiraIssueKey'];
    const tamperedFields = forbiddenFields.filter((f) => f in rawRecord);
    if (tamperedFields.length > 0) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        `Request contains server-managed field(s) that cannot be supplied by client: ${tamperedFields.join(', ')}.`,
        { tamperedFields }
      );
    }

    const trimmedAccountId = callerAccountId?.trim();
    if (!trimmedAccountId) {
      throw new PartscopeError(
        'PERMISSION_DENIED',
        'Authenticated user context is required to create Jira remediation issues.'
      );
    }

    const proposal = await this.remediationRepo.findById(input.proposalId?.trim());
    if (!proposal || proposal.changeId !== input.changeId?.trim()) {
      throw new PartscopeError(
        'NOT_FOUND',
        `Remediation proposal "${input.proposalId}" was not found for change "${input.changeId}".`
      );
    }

    const allowedStatuses = new Set(['APPROVED', 'PARTIALLY_CREATED', 'CREATED', 'FAILED']);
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
      input.taskIds && input.taskIds.length > 0
        ? [...new Set(input.taskIds)]
        : proposal.tasks
            .filter(
              (t) =>
                t.approvalState === 'APPROVED' ||
                t.approvalState === 'CREATED' ||
                t.approvalState === 'FAILED'
            )
            .map((t) => t.id);

    if (input.idempotencyKey?.trim()) {
      const priorRecord = await this.remediationRepo.getIdempotencyRecord(
        proposal.id,
        input.idempotencyKey.trim()
      );
      if (priorRecord) {
        const expectedFingerprint = [...requestedIds].sort().join(',');
        if (priorRecord.fingerprint !== expectedFingerprint) {
          throw new PartscopeError(
            'CONFLICT',
            'Idempotency key was already used with a different set of remediation tasks.'
          );
        }
        return {
          proposal,
          createdIssueKeys: [],
          alreadyCreatedIssueKeys: priorRecord.issueKeys,
          failedTasks: [],
        };
      }
    }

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

    const createdIssueKeys: string[] = [];
    const alreadyCreatedIssueKeys: string[] = [];
    const failedTasks: CreateRemediationResponse['failedTasks'] = [];

    const nextTasks = [...proposal.tasks];

    for (const taskId of requestedIds) {
      const idx = nextTasks.findIndex((t) => t.id === taskId);
      const task = nextTasks[idx];

      if (task.approvalState === 'CREATED' && task.jiraIssueKey) {
        alreadyCreatedIssueKeys.push(task.jiraIssueKey);
        continue;
      }

      try {
        const created = await this.jiraClient.createIssue({
          projectKey: task.targetProjectKey,
          summary: task.title,
          description: task.description,
          issueType: task.issueType,
          priority: task.priority,
          labels: ['partscope', `change-${proposal.changeId.toLowerCase()}`],
        });

        createdIssueKeys.push(created.key);
        nextTasks[idx] = {
          ...task,
          approvalState: 'CREATED',
          jiraIssueKey: created.key,
          jiraIssueUrl: created.url,
          lastError: null,
        };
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
      }
    }

    const approvedOrDone = nextTasks.filter(
      (t) => t.approvalState !== 'REJECTED' && t.approvalState !== 'PROPOSED'
    );
    const createdCount = approvedOrDone.filter(
      (t) => t.approvalState === 'CREATED'
    ).length;

    let nextStatus = proposal.status;
    if (failedTasks.length === 0 && createdCount === approvedOrDone.length) {
      nextStatus = 'CREATED';
    } else if (createdCount > 0 && failedTasks.length > 0) {
      nextStatus = 'PARTIALLY_CREATED';
    } else if (failedTasks.length > 0 && createdCount === 0) {
      nextStatus = 'FAILED';
    }

    const updatedProposal: RemediationProposal = {
      ...proposal,
      status: nextStatus,
      updatedAt: new Date().toISOString(),
      tasks: nextTasks,
    };

    await this.remediationRepo.save(updatedProposal);

    const allCreatedKeys = [
      ...new Set(
        nextTasks
          .map((t) => t.jiraIssueKey)
          .filter((key): key is string => Boolean(key))
      ),
    ];

    if (input.idempotencyKey?.trim() && failedTasks.length === 0) {
      await this.remediationRepo.saveIdempotencyRecord(
        proposal.id,
        input.idempotencyKey.trim(),
        {
          fingerprint: [...requestedIds].sort().join(','),
          issueKeys: [...alreadyCreatedIssueKeys, ...createdIssueKeys],
        }
      );
    }

    const assessment = await this.assessmentService.getAssessment(proposal.changeId);
    await this.assessmentService.saveAssessment({
      ...assessment,
      createdJiraIssueKeys: allCreatedKeys,
      approvalStatus:
        nextStatus === 'CREATED' ? 'REMEDIATION_CREATED' : assessment.approvalStatus,
    });

    if (nextStatus === 'CREATED') {
      await this.changeService.updateStatus(proposal.changeId, 'REMEDIATION_CREATED');
    }

    if (failedTasks.length > 0 && createdIssueKeys.length === 0) {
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
}
