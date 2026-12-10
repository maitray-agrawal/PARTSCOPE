import { describe, expect, it } from 'vitest';
import { PartscopeError } from '../../src/backend/errors.js';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter.js';
import { createPartscopeContainer } from '../../src/backend/resolvers/partscopeResolver.js';
import type {
  CreatedJiraIssue,
  CreateJiraIssueInput,
  JiraClient,
} from '../../src/backend/services/JiraIntegrationService.js';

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
  return { container, change };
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

    // Attempt creation before approval (even if extra client-side flags were sent)
    await expect(
      container.remediationService.createRemediation(
        {
          changeId: change.id,
          proposalId: proposal.id,
          ...({ approved: true } as object),
        },
        'user-1'
      )
    ).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });

    expect(jira.calls.length).toBe(0);
  });

  it('prevents Jira issue creation after proposal rejection', async () => {
    const jira = new StubJiraClient();
    const { container, change } = await setupAnalyzedChange(jira);

    const proposal = await container.remediationService.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'ENG',
    });

    const rejected = await container.remediationService.recordDecision(
      {
        changeId: change.id,
        proposalId: proposal.id,
        decision: 'REJECT',
        rejectionReason: 'Wait for supplier datasheet clarification',
      },
      'reviewer-1'
    );

    expect(rejected.status).toBe('REJECTED');

    await expect(
      container.remediationService.createRemediation(
        { changeId: change.id, proposalId: proposal.id },
        'reviewer-1'
      )
    ).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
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

  it('creates approved Jira issues, stores keys, and prevents duplicates on retry', async () => {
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

    const updatedAssessment = await container.assessmentService.getAssessment(change.id);
    expect(updatedAssessment.createdJiraIssueKeys).toEqual(first.createdIssueKeys);
  });

  it('surfaces Jira permission and API failures without reporting false success, and retries only failed tasks', async () => {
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

  it('rejects modified payloads, unauthorized callers, idempotency mismatches, and overwriting created proposals', async () => {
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

    // Complete remaining tasks and verify proposeRemediation cannot overwrite a CREATED proposal
    await container.remediationService.createRemediation(
      { changeId: change.id, proposalId: proposal.id },
      'reviewer-1'
    );
    await expect(
      container.remediationService.proposeRemediation({
        changeId: change.id,
        targetProjectKey: 'ENG',
      })
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
