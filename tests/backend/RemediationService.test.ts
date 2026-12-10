import { describe, expect, it } from 'vitest';
import { PartscopeError } from '../../src/backend/errors';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import { createPartscopeContainer } from '../../src/backend/resolvers/partscopeResolver';
import type {
  CreatedJiraIssue,
  CreateJiraIssueInput,
  JiraClient,
} from '../../src/backend/services/JiraIntegrationService';

class StubJiraClient implements JiraClient {
  public calls: CreateJiraIssueInput[] = [];
  private counter = 100;
  public behavior: 'ok' | 'permission_error' | 'api_error' | 'fail_second' = 'ok';

  public async createIssue(input: CreateJiraIssueInput): Promise<CreatedJiraIssue> {
    this.calls.push(input);
    const callNum = this.calls.length;

    if (this.behavior === 'permission_error') {
      throw new PartscopeError('PERMISSION_DENIED', 'Jira returned 403 Forbidden.');
    }
    if (this.behavior === 'api_error') {
      throw new PartscopeError('JIRA_API_ERROR', 'Jira returned 500 Internal Server Error.');
    }
    if (this.behavior === 'fail_second' && callNum === 2) {
      throw new PartscopeError('JIRA_API_ERROR', 'Transient 503 on second issue.');
    }

    this.counter += 1;
    const key = `${input.projectKey}-${this.counter}`;
    return {
      id: String(this.counter),
      key,
      url: `https://example.atlassian.net/browse/${key}`,
    };
  }
}

async function setupAnalyzedChange(jiraClient: JiraClient) {
  const storage = new InMemoryStorageAdapter();
  const container = createPartscopeContainer(storage, jiraClient);
  const change = await container.changeService.registerChange(
    {
      changeReference: 'SCN-2026-0419',
      supplier: 'Apex Interconnects',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-204B',
      summary: 'Discontinuation of P-204 connector; proposed replacement P-204B',
      projectKey: 'ENG',
    },
    'user-1'
  );
  await container.assessmentService.analyzeChange(change.id);
  return { container, change, storage };
}

describe('RemediationService', () => {
  it('does not create Jira issues on proposeRemediation and blocks creation before server-side approval', async () => {
    const jira = new StubJiraClient();
    const { container, change } = await setupAnalyzedChange(jira);

    const proposal = await container.remediationService.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'ENG',
    });

    expect(proposal.status).toBe('PENDING_APPROVAL');
    expect(proposal.tasks.length).toBeGreaterThan(0);
    expect(jira.calls.length).toBe(0);

    // Attempt creation before approval with tampered client-side flag -> VALIDATION_ERROR
    await expect(
      container.remediationService.createRemediation(
        {
          changeId: change.id,
          proposalId: proposal.id,
          ...({ approved: true } as object),
        },
        'user-1'
      )
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    // Clean unapproved creation attempt -> APPROVAL_REQUIRED
    await expect(
      container.remediationService.createRemediation(
        {
          changeId: change.id,
          proposalId: proposal.id,
        },
        'user-1'
      )
    ).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });

    expect(jira.calls.length).toBe(0);
  });

  it('rejects invalid decision values and empty approvedTaskIds arrays cleanly', async () => {
    const jira = new StubJiraClient();
    const { container, change } = await setupAnalyzedChange(jira);
    const proposal = await container.remediationService.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'ENG',
    });

    for (const badDecision of ['MAYBE', 'approve', '', null, 123]) {
      await expect(
        container.remediationService.recordDecision(
          {
            changeId: change.id,
            proposalId: proposal.id,
            decision: badDecision as 'APPROVE',
          },
          'reviewer-1'
        )
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    }

    // Explicitly empty approvedTaskIds must fail with VALIDATION_ERROR (never approve all!)
    await expect(
      container.remediationService.recordDecision(
        {
          changeId: change.id,
          proposalId: proposal.id,
          decision: 'APPROVE',
          approvedTaskIds: [],
        },
        'reviewer-1'
      )
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    // Proposal must remain PENDING_APPROVAL
    const stored = await container.remediationService.getLatestProposal(change.id);
    expect(stored?.status).toBe('PENDING_APPROVAL');
    expect(stored?.approvedBy).toBeNull();
  });

  it('supports partial task approval with duplicate normalization and clears approval on rejection', async () => {
    const jira = new StubJiraClient();
    const { container, change } = await setupAnalyzedChange(jira);
    const proposal = await container.remediationService.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'ENG',
    });
    expect(proposal.tasks.length).toBeGreaterThanOrEqual(2);

    const firstTaskId = proposal.tasks[0].id;
    const partiallyApproved = await container.remediationService.recordDecision(
      {
        changeId: change.id,
        proposalId: proposal.id,
        decision: 'APPROVE',
        approvedTaskIds: [firstTaskId, firstTaskId],
      },
      'reviewer-1'
    );

    expect(partiallyApproved.status).toBe('APPROVED');
    expect(partiallyApproved.tasks[0].approvalState).toBe('APPROVED');
    expect(partiallyApproved.tasks[1].approvalState).toBe('REJECTED');

    // Rejecting clears approvedBy/approvedAt and blocks later decision/creation
    const rejected = await container.remediationService.recordDecision(
      {
        changeId: change.id,
        proposalId: proposal.id,
        decision: 'REJECT',
        rejectionReason: 'Wait for supplier datasheet clarification',
      },
      'reviewer-2'
    );

    expect(rejected.status).toBe('REJECTED');
    expect(rejected.approvedBy).toBeNull();
    expect(rejected.approvedAt).toBeNull();
    expect(rejected.rejectedBy).toBe('reviewer-2');
    expect(rejected.rejectedAt).toBeTruthy();
    expect(rejected.rejectionReason).toBe('Wait for supplier datasheet clarification');
    expect(rejected.tasks.every((t) => t.approvalState === 'REJECTED')).toBe(true);

    const asmAfterReject = await container.assessmentService.getAssessment(change.id);
    expect(asmAfterReject.approvalStatus).toBe('REJECTED');
    expect(asmAfterReject.approvedBy).toBeUndefined();

    await expect(
      container.remediationService.recordDecision(
        {
          changeId: change.id,
          proposalId: proposal.id,
          decision: 'APPROVE',
        },
        'reviewer-1'
      )
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    await expect(
      container.remediationService.createRemediation(
        { changeId: change.id, proposalId: proposal.id },
        'reviewer-2'
      )
    ).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
  });

  it('prevents overwriting an existing proposal in any state (PENDING_APPROVAL, APPROVED, CREATED)', async () => {
    const jira = new StubJiraClient();
    const { container, change } = await setupAnalyzedChange(jira);

    const first = await container.remediationService.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'ENG',
    });

    await expect(
      container.remediationService.proposeRemediation({
        changeId: change.id,
        targetProjectKey: 'ENG',
      })
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    await container.remediationService.recordDecision(
      { changeId: change.id, proposalId: first.id, decision: 'APPROVE' },
      'reviewer-1'
    );

    await expect(
      container.remediationService.proposeRemediation({
        changeId: change.id,
        targetProjectKey: 'ENG',
      })
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('rejects invalid task IDs cleanly', async () => {
    const jira = new StubJiraClient();
    const { container, change } = await setupAnalyzedChange(jira);
    const proposal = await container.remediationService.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'ENG',
    });

    await container.remediationService.recordDecision(
      { changeId: change.id, proposalId: proposal.id, decision: 'APPROVE' },
      'reviewer-1'
    );

    await expect(
      container.remediationService.createRemediation(
        {
          changeId: change.id,
          proposalId: proposal.id,
          taskIds: ['NON-EXISTENT-TASK'],
        },
        'reviewer-1'
      )
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('creates approved Jira issues with recovery labels, stores keys, and prevents duplicates on retry', async () => {
    const jira = new StubJiraClient();
    const { container, change } = await setupAnalyzedChange(jira);
    const proposal = await container.remediationService.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'ENG',
    });

    await container.remediationService.recordDecision(
      { changeId: change.id, proposalId: proposal.id, decision: 'APPROVE' },
      'reviewer-1'
    );

    const first = await container.remediationService.createRemediation(
      {
        changeId: change.id,
        proposalId: proposal.id,
        idempotencyKey: 'req-001',
      },
      'reviewer-1'
    );

    expect(first.createdIssueKeys.length).toBe(proposal.tasks.length);
    expect(first.proposal.status).toBe('CREATED');
    expect(jira.calls.length).toBe(proposal.tasks.length);
    expect(jira.calls[0].labels).toContain('partscope');
    expect(jira.calls[0].labels?.some((l) => l.startsWith('partscope-task-'))).toBe(true);

    // Retry with same idempotencyKey
    const retrySameKey = await container.remediationService.createRemediation(
      {
        changeId: change.id,
        proposalId: proposal.id,
        idempotencyKey: 'req-001',
      },
      'reviewer-1'
    );
    expect(retrySameKey.createdIssueKeys).toEqual([]);
    expect(retrySameKey.alreadyCreatedIssueKeys).toEqual(first.createdIssueKeys);
    expect(jira.calls.length).toBe(proposal.tasks.length);

    // Retry with a different idempotencyKey still skips already-created tasks
    const retryDifferentKey = await container.remediationService.createRemediation(
      {
        changeId: change.id,
        proposalId: proposal.id,
        idempotencyKey: 'req-002',
      },
      'reviewer-1'
    );
    expect(retryDifferentKey.createdIssueKeys).toEqual([]);
    expect(retryDifferentKey.alreadyCreatedIssueKeys).toEqual(first.createdIssueKeys);
    expect(jira.calls.length).toBe(proposal.tasks.length);

    // Decision state cannot be rewritten once creation completed
    await expect(
      container.remediationService.recordDecision(
        {
          changeId: change.id,
          proposalId: proposal.id,
          decision: 'REJECT',
        },
        'reviewer-1'
      )
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    const updatedAssessment = await container.assessmentService.getAssessment(change.id);
    expect(updatedAssessment.createdJiraIssueKeys).toEqual(first.createdIssueKeys);
  });

  it('persists partial Jira creations incrementally and retries only failed tasks without false success', async () => {
    const jira = new StubJiraClient();
    const { container, change } = await setupAnalyzedChange(jira);
    const proposal = await container.remediationService.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'ENG',
    });
    await container.remediationService.recordDecision(
      { changeId: change.id, proposalId: proposal.id, decision: 'APPROVE' },
      'reviewer-1'
    );

    jira.behavior = 'permission_error';
    await expect(
      container.remediationService.createRemediation(
        { changeId: change.id, proposalId: proposal.id },
        'reviewer-1'
      )
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });

    jira.behavior = 'api_error';
    jira.calls = [];
    await expect(
      container.remediationService.createRemediation(
        { changeId: change.id, proposalId: proposal.id },
        'reviewer-1'
      )
    ).rejects.toMatchObject({ code: 'JIRA_API_ERROR' });

    // Partial failure: task 1 succeeds, task 2 fails, task 3 succeeds
    jira.behavior = 'fail_second';
    jira.calls = [];
    const partial = await container.remediationService.createRemediation(
      { changeId: change.id, proposalId: proposal.id },
      'reviewer-1'
    );
    expect(partial.proposal.status).toBe('PARTIALLY_CREATED');
    expect(partial.failedTasks.length).toBe(1);
    expect(partial.createdIssueKeys.length).toBe(proposal.tasks.length - 1);

    // Cannot rewrite decision once PARTIALLY_CREATED
    await expect(
      container.remediationService.recordDecision(
        { changeId: change.id, proposalId: proposal.id, decision: 'REJECT' },
        'reviewer-1'
      )
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    // Subsequent retry creates only the 1 failed task
    jira.behavior = 'ok';
    const previousCallCount = jira.calls.length;
    const recovered = await container.remediationService.createRemediation(
      { changeId: change.id, proposalId: proposal.id },
      'reviewer-1'
    );
    expect(recovered.createdIssueKeys.length).toBe(1);
    expect(recovered.proposal.status).toBe('CREATED');
    expect(jira.calls.length).toBe(previousCallCount + 1);
  });

  it('rejects modified payloads, unauthorized callers, and idempotency mismatches', async () => {
    const jira = new StubJiraClient();
    const { container, change } = await setupAnalyzedChange(jira);
    const proposal = await container.remediationService.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'ENG',
    });

    await container.remediationService.recordDecision(
      { changeId: change.id, proposalId: proposal.id, decision: 'APPROVE' },
      'reviewer-1'
    );

    // Reject client-injected server-managed fields
    await expect(
      container.remediationService.createRemediation(
        {
          changeId: change.id,
          proposalId: proposal.id,
          ...({ approvedBy: 'attacker', targetProjectKey: 'HACK' } as object),
        },
        'reviewer-1'
      )
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    // Reject execution by a different/unauthorized user
    await expect(
      container.remediationService.createRemediation(
        { changeId: change.id, proposalId: proposal.id },
        'other-user-2'
      )
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });

    // Reject execution with empty accountId
    await expect(
      container.remediationService.createRemediation(
        { changeId: change.id, proposalId: proposal.id },
        ''
      )
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });

    // Create first task only with idempotencyKey 'k1'
    const firstTaskId = proposal.tasks[0].id;
    const secondTaskId = proposal.tasks[1].id;
    await container.remediationService.createRemediation(
      {
        changeId: change.id,
        proposalId: proposal.id,
        taskIds: [firstTaskId],
        idempotencyKey: 'k1',
      },
      'reviewer-1'
    );

    // Reusing same idempotencyKey with different taskIds must be rejected
    await expect(
      container.remediationService.createRemediation(
        {
          changeId: change.id,
          proposalId: proposal.id,
          taskIds: [secondTaskId],
          idempotencyKey: 'k1',
        },
        'reviewer-1'
      )
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
