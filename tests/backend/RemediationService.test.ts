import { describe, expect, it } from 'vitest';
import { PartscopeError } from '../../src/backend/errors';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import { createPartscopeContainer } from '../../src/backend/resolvers/partscopeResolver';
import {
  formatJiraLabel,
  type CreatedJiraIssue,
  type CreateJiraIssueInput,
  type JiraClient,
  type JiraIssueMatch,
} from '../../src/backend/services/JiraIntegrationService';

class StubJiraClient implements JiraClient {
  public calls: CreateJiraIssueInput[] = [];
  public searchCalls: Array<{ projectKey: string; label: string }> = [];
  public createdStore: JiraIssueMatch[] = [];
  private counter = 100;
  public behavior:
    | 'ok'
    | 'permission_error'
    | 'api_error'
    | 'fail_second'
    | 'timeout_after_create' = 'ok';
  public searchBehavior:
    | 'ok'
    | 'permission_error'
    | 'api_error'
    | 'force_multiple_matches' = 'ok';

  public async findIssuesByLabel(
    projectKey: string,
    label: string
  ): Promise<JiraIssueMatch[]> {
    this.searchCalls.push({ projectKey, label });

    if (this.searchBehavior === 'permission_error') {
      throw new PartscopeError('PERMISSION_DENIED', 'Jira search returned 403 Forbidden.');
    }
    if (this.searchBehavior === 'api_error') {
      throw new PartscopeError('JIRA_API_ERROR', 'Jira search returned 503 Unavailable.');
    }
    if (this.searchBehavior === 'force_multiple_matches') {
      return [
        {
          id: '901',
          key: `${projectKey}-901`,
          summary: 'Duplicate 1',
          projectKey,
          labels: ['partscope', label],
          url: `https://example.atlassian.net/browse/${projectKey}-901`,
        },
        {
          id: '902',
          key: `${projectKey}-902`,
          summary: 'Duplicate 2',
          projectKey,
          labels: ['partscope', label],
          url: `https://example.atlassian.net/browse/${projectKey}-902`,
        },
      ];
    }

    return this.createdStore.filter(
      (issue) =>
        issue.projectKey.toUpperCase() === projectKey.toUpperCase() &&
        issue.labels.includes(label)
    );
  }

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
    const url = `https://example.atlassian.net/browse/${key}`;
    this.createdStore.push({
      id: String(this.counter),
      key,
      summary: input.summary,
      projectKey: input.projectKey,
      labels: [...(input.labels ?? [])],
      url,
    });

    if (this.behavior === 'timeout_after_create') {
      throw new PartscopeError(
        'JIRA_API_ERROR',
        'Network timeout after Jira accepted issue creation.'
      );
    }

    return {
      id: String(this.counter),
      key,
      url,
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

  it('recovers single existing Jira issue by label without duplicating and fails safely on multiple matches or lookup failures', async () => {
    const jira = new StubJiraClient();
    const { container, change } = await setupAnalyzedChange(jira);
    const proposal = await container.remediationService.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'ENG',
    });

    const firstTask = proposal.tasks[0];
    const secondTask = proposal.tasks[1];
    await container.remediationService.recordDecision(
      {
        changeId: change.id,
        proposalId: proposal.id,
        decision: 'APPROVE',
        approvedTaskIds: [firstTask.id, secondTask.id],
      },
      'reviewer-1'
    );

    // Search permission failure (403) fails closed without calling createIssue
    jira.searchBehavior = 'permission_error';
    await expect(
      container.remediationService.createRemediation(
        { changeId: change.id, proposalId: proposal.id, taskIds: [firstTask.id] },
        'reviewer-1'
      )
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(jira.calls).toHaveLength(0);

    // Search transient error fails closed without calling createIssue
    jira.searchBehavior = 'api_error';
    await expect(
      container.remediationService.createRemediation(
        { changeId: change.id, proposalId: proposal.id, taskIds: [firstTask.id] },
        'reviewer-1'
      )
    ).rejects.toMatchObject({ code: 'JIRA_API_ERROR' });
    expect(jira.calls).toHaveLength(0);

    // Pre-existing remote issue matching first task label recovers cleanly without createIssue
    jira.searchBehavior = 'ok';
    const firstLabel = formatJiraLabel(`partscope-task-${firstTask.id}`);
    jira.createdStore.push({
      id: '777',
      key: 'ENG-777',
      summary: firstTask.title,
      projectKey: 'ENG',
      labels: ['partscope', firstLabel],
      url: 'https://example.atlassian.net/browse/ENG-777',
    });

    const singleRecovered = await container.remediationService.createRemediation(
      { changeId: change.id, proposalId: proposal.id, taskIds: [firstTask.id] },
      'reviewer-1'
    );
    expect(jira.calls).toHaveLength(0);
    expect(singleRecovered.createdIssueKeys).toEqual([]);
    expect(singleRecovered.alreadyCreatedIssueKeys).toEqual(['ENG-777']);
    expect(singleRecovered.proposal.tasks[0].jiraIssueKey).toBe('ENG-777');
    expect(singleRecovered.proposal.tasks[0].approvalState).toBe('CREATED');

    // Multiple matching issues for second task -> CONFLICT, no arbitrary choice, no createIssue, preserves ENG-777
    jira.searchBehavior = 'force_multiple_matches';
    await expect(
      container.remediationService.createRemediation(
        { changeId: change.id, proposalId: proposal.id, taskIds: [secondTask.id] },
        'reviewer-1'
      )
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(jira.calls).toHaveLength(0);

    // Partial batch where first task is ALREADY created in KVS and second hits multiple matches still preserves first
    const reloaded = await container.remediationService.getLatestProposal(change.id);
    expect(reloaded?.tasks[0].jiraIssueKey).toBe('ENG-777');
    expect(reloaded?.tasks[1].approvalState).toBe('FAILED');
  });

  it('reconciles Jira issue after KVS persistence outage or network timeout after external creation', async () => {
    const jira = new StubJiraClient();
    const backingStorage = new InMemoryStorageAdapter();
    let failTransactAfterJira = false;

    const faultStorage = {
      get: <T>(key: string) => backingStorage.get<T>(key),
      set: <T>(key: string, value: T) => backingStorage.set<T>(key, value),
      delete: (key: string) => backingStorage.delete(key),
      queryPrefix: <T>(prefix: string) => backingStorage.queryPrefix<T>(prefix),
      transact: async (ops: Parameters<InMemoryStorageAdapter['transact']>[0]) => {
        if (failTransactAfterJira) {
          failTransactAfterJira = false;
          throw new Error('Simulated KVS write failure after Jira HTTP 201');
        }
        return backingStorage.transact(ops);
      },
    };

    const container = createPartscopeContainer(faultStorage, jira);
    const change = await container.changeService.registerChange(
      {
        changeReference: 'SCN-KVS-CRASH-1',
        supplier: 'Apex',
        oldComponentId: 'P-204',
        proposedComponentId: 'P-204B',
        summary: 'Test KVS write crash recovery',
        projectKey: 'ENG',
      },
      'reviewer-1'
    );
    await container.assessmentService.analyzeChange(change.id);
    const proposal = await container.remediationService.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'ENG',
    });
    const t0 = proposal.tasks[0].id;
    const t1 = proposal.tasks[1].id;
    await container.remediationService.recordDecision(
      {
        changeId: change.id,
        proposalId: proposal.id,
        decision: 'APPROVE',
        approvedTaskIds: [t0, t1],
      },
      'reviewer-1'
    );

    // Scenario A: Jira returns 201 (ENG-101 stored remotely), then KVS write throws STORAGE_ERROR
    failTransactAfterJira = true;
    await expect(
      container.remediationService.createRemediation(
        { changeId: change.id, proposalId: proposal.id, taskIds: [t0] },
        'reviewer-1'
      )
    ).rejects.toMatchObject({
      code: 'STORAGE_ERROR',
      details: { jiraIssueKey: 'ENG-101', taskId: t0 },
    });
    expect(jira.calls).toHaveLength(1);
    expect(jira.createdStore).toHaveLength(1);

    // Storage still lacks ENG-101; retry reconciles from Jira store without creating duplicate
    const recoveredFromKvsCrash = await container.remediationService.createRemediation(
      { changeId: change.id, proposalId: proposal.id, taskIds: [t0] },
      'reviewer-1'
    );
    expect(jira.calls).toHaveLength(1);
    expect(jira.createdStore).toHaveLength(1);
    expect(recoveredFromKvsCrash.createdIssueKeys).toEqual([]);
    expect(recoveredFromKvsCrash.alreadyCreatedIssueKeys).toEqual(['ENG-101']);
    expect(recoveredFromKvsCrash.proposal.tasks[0].jiraIssueKey).toBe('ENG-101');

    // Scenario B: Network timeout occurs on task 2 AFTER fake Jira committed ENG-102
    jira.behavior = 'timeout_after_create';
    await expect(
      container.remediationService.createRemediation(
        { changeId: change.id, proposalId: proposal.id, taskIds: [t1] },
        'reviewer-1'
      )
    ).rejects.toMatchObject({ code: 'JIRA_API_ERROR' });
    expect(jira.calls).toHaveLength(2);
    expect(jira.createdStore).toHaveLength(2);

    // Retry reconciles ENG-102 instead of creating ENG-103
    jira.behavior = 'ok';
    const recoveredFromTimeout = await container.remediationService.createRemediation(
      { changeId: change.id, proposalId: proposal.id, taskIds: [t0, t1] },
      'reviewer-1'
    );
    expect(jira.calls).toHaveLength(2);
    expect(jira.createdStore).toHaveLength(2);
    expect(recoveredFromTimeout.createdIssueKeys).toEqual([]);
    expect(recoveredFromTimeout.alreadyCreatedIssueKeys).toEqual([
      'ENG-101',
      'ENG-102',
    ]);
    expect(recoveredFromTimeout.proposal.status).toBe('CREATED');

    const finalChange = await container.changeService.getChange(change.id);
    expect(finalChange.status).toBe('REMEDIATION_CREATED');
  });

  it('demonstrates eventual-consistency race under concurrent overlapping invocations (honest non-strictly-exactly-once bound)', async () => {
    const backing = new InMemoryStorageAdapter();
    let releaseSearchBarrier!: () => void;
    let searchArrivals = 0;
    const bothSearched = new Promise<void>((resolve) => {
      releaseSearchBarrier = resolve;
    });
    let createdCount = 0;
    const createdStore: JiraIssueMatch[] = [];

    const concurrentJira: JiraClient = {
      findIssuesByLabel: async (projectKey, label) => {
        searchArrivals += 1;
        if (searchArrivals >= 2) {
          releaseSearchBarrier();
        } else {
          await bothSearched;
        }
        return createdStore.filter(
          (m) => m.projectKey === projectKey && m.labels.includes(label)
        );
      },
      createIssue: async (input) => {
        createdCount += 1;
        const key = `${input.projectKey}-${200 + createdCount}`;
        const item: JiraIssueMatch = {
          id: String(200 + createdCount),
          key,
          projectKey: input.projectKey,
          labels: input.labels ?? [],
        };
        createdStore.push(item);
        return { key, id: item.id, url: `https://example.atlassian.net/browse/${key}` };
      },
    };

    const container = createPartscopeContainer(backing, concurrentJira);
    const change = await container.changeService.registerChange(
      {
        changeReference: 'SCN-RACE-1',
        supplier: 'Apex',
        oldComponentId: 'P-204',
        proposedComponentId: 'P-204B',
        summary: 'Concurrent race transparency test',
        projectKey: 'PSQA',
      },
      'reviewer-1'
    );
    await container.assessmentService.analyzeChange(change.id);
    const proposal = await container.remediationService.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'PSQA',
    });
    const t0 = proposal.tasks[0].id;
    await container.remediationService.recordDecision(
      {
        changeId: change.id,
        proposalId: proposal.id,
        decision: 'APPROVE',
        approvedTaskIds: [t0],
      },
      'reviewer-1'
    );

    const [resA, resB] = await Promise.all([
      container.remediationService.createRemediation(
        { changeId: change.id, proposalId: proposal.id, idempotencyKey: 'race-key' },
        'reviewer-1'
      ),
      container.remediationService.createRemediation(
        { changeId: change.id, proposalId: proposal.id, idempotencyKey: 'race-key' },
        'reviewer-1'
      ),
    ]);

    expect(resA.createdIssueKeys.length).toBe(1);
    expect(resB.createdIssueKeys.length).toBe(1);
    expect(createdCount).toBe(2);
  });

  it('verifies project existence before proposal creation and allows target project updates only before Jira issue creation', async () => {
    const storage = new InMemoryStorageAdapter();
    const accessibleProjects = new Set(['ENG', 'PSQA']);
    const verifyingJira: JiraClient = {
      verifyProject: async (projectKey) => {
        const key = projectKey.trim().toUpperCase();
        if (key === 'DENIED') {
          throw new PartscopeError(
            'PERMISSION_DENIED',
            'Missing Browse/Create permission on project DENIED.'
          );
        }
        if (!accessibleProjects.has(key)) {
          throw new PartscopeError(
            'NOT_FOUND',
            `Jira project "${key}" does not exist or is inaccessible.`
          );
        }
        return { id: '100', key, name: `Project ${key}` };
      },
      findIssuesByLabel: async () => [],
      createIssue: async (input) => ({
        id: '301',
        key: `${input.projectKey}-301`,
        url: `https://example.atlassian.net/browse/${input.projectKey}-301`,
      }),
    };

    const { container, change } = await setupAnalyzedChange(verifyingJira);

    // Non-existent and inaccessible projects block proposal creation
    await expect(
      container.remediationService.proposeRemediation({
        changeId: change.id,
        targetProjectKey: 'NOPE',
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await expect(
      container.remediationService.proposeRemediation({
        changeId: change.id,
        targetProjectKey: 'DENIED',
      })
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });

    // Valid project permits proposal creation and records targetProjectKey
    const proposed = await container.remediationService.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'ENG',
    });
    expect(proposed.targetProjectKey).toBe('ENG');
    expect(proposed.tasks.every((t) => t.targetProjectKey === 'ENG')).toBe(true);

    // Updating project key while PENDING_APPROVAL validates target & updates tasks atomically
    await expect(
      container.remediationService.updateProposalProjectKey(
        {
          changeId: change.id,
          proposalId: proposed.id,
          targetProjectKey: 'MISSING',
        },
        'reviewer-1'
      )
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const movedToPsqa = await container.remediationService.updateProposalProjectKey(
      {
        changeId: change.id,
        proposalId: proposed.id,
        targetProjectKey: 'psqa',
      },
      'reviewer-1'
    );
    expect(movedToPsqa.targetProjectKey).toBe('PSQA');
    expect(movedToPsqa.status).toBe('PENDING_APPROVAL');
    expect(movedToPsqa.tasks.every((t) => t.targetProjectKey === 'PSQA')).toBe(true);

    // Approve first, then test correction resets approval prior to Jira creation
    await container.remediationService.recordDecision(
      {
        changeId: change.id,
        proposalId: proposed.id,
        decision: 'APPROVE',
      },
      'reviewer-1'
    );

    const movedBackAndReset =
      await container.remediationService.updateProposalProjectKey(
        {
          changeId: change.id,
          proposalId: proposed.id,
          targetProjectKey: 'ENG',
        },
        'reviewer-1'
      );
    expect(movedBackAndReset.status).toBe('PENDING_APPROVAL');
    expect(movedBackAndReset.approvedBy).toBeNull();
    expect(movedBackAndReset.tasks.every((t) => t.approvalState === 'PROPOSED')).toBe(
      true
    );

    // Re-approve for PSQA and create issue -> destination becomes immutable
    await container.remediationService.updateProposalProjectKey(
      {
        changeId: change.id,
        proposalId: proposed.id,
        targetProjectKey: 'PSQA',
      },
      'reviewer-1'
    );
    await container.remediationService.recordDecision(
      {
        changeId: change.id,
        proposalId: proposed.id,
        decision: 'APPROVE',
        approvedTaskIds: [proposed.tasks[0].id],
      },
      'reviewer-1'
    );
    const created = await container.remediationService.createRemediation(
      { changeId: change.id, proposalId: proposed.id },
      'reviewer-1'
    );
    expect(created.createdIssueKeys).toEqual(['PSQA-301']);

    await expect(
      container.remediationService.updateProposalProjectKey(
        {
          changeId: change.id,
          proposalId: proposed.id,
          targetProjectKey: 'ENG',
        },
        'reviewer-1'
      )
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    // Missing auth / alternate reviewer permission check on pre-creation proposal
    const { container: authContainer, change: authChange } =
      await setupAnalyzedChange(verifyingJira);
    const authProp = await authContainer.remediationService.proposeRemediation({
      changeId: authChange.id,
      targetProjectKey: 'ENG',
    });
    await expect(
      authContainer.remediationService.updateProposalProjectKey(
        {
          changeId: authChange.id,
          proposalId: authProp.id,
          targetProjectKey: 'PSQA',
        },
        ''
      )
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await authContainer.remediationService.recordDecision(
      {
        changeId: authChange.id,
        proposalId: authProp.id,
        decision: 'APPROVE',
      },
      'reviewer-1'
    );
    await expect(
      authContainer.remediationService.updateProposalProjectKey(
        {
          changeId: authChange.id,
          proposalId: authProp.id,
          targetProjectKey: 'PSQA',
        },
        'reviewer-2'
      )
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(storage).toBeTruthy();
  });

  it('re-checks fresh KVS proposal state before createIssue to recover staggered completions even when JQL search lags', async () => {
    const storage = new InMemoryStorageAdapter();
    let createCalls = 0;
    const baseClient: JiraClient = {
      findIssuesByLabel: async () => [],
      createIssue: async (input) => {
        createCalls += 1;
        return {
          id: '701',
          key: `${input.projectKey}-701`,
          url: `https://one-atlas-euxm.atlassian.net/browse/${input.projectKey}-701`,
        };
      },
    };
    const container = createPartscopeContainer(storage, baseClient);
    const change = await container.changeService.registerChange(
      {
        changeReference: 'SCN-STAGGER-1',
        supplier: 'Apex',
        oldComponentId: 'P-204',
        proposedComponentId: 'P-204B',
        summary: 'Verify staggered pre-create KVS check',
        projectKey: 'PSQA',
      },
      'reviewer-1'
    );
    await container.assessmentService.analyzeChange(change.id);
    const proposal = await container.remediationService.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'PSQA',
    });
    const t0 = proposal.tasks[0].id;
    await container.remediationService.recordDecision(
      {
        changeId: change.id,
        proposalId: proposal.id,
        decision: 'APPROVE',
        approvedTaskIds: [t0],
      },
      'reviewer-1'
    );

    const staggeredClient: JiraClient = {
      findIssuesByLabel: async () => {
        // Simulate another request persisting KVS right before Jira JQL indexing reflects it
        const existing = await storage.get<typeof proposal>(`remediation:${proposal.id}`);
        if (existing) {
          await storage.set(`remediation:${proposal.id}`, {
            ...existing,
            status: 'CREATED',
            tasks: existing.tasks.map((t) =>
              t.id === t0
                ? {
                    ...t,
                    approvalState: 'CREATED',
                    jiraIssueKey: 'PSQA-777',
                    jiraIssueUrl: 'https://one-atlas-euxm.atlassian.net/browse/PSQA-777',
                  }
                : t
            ),
          });
        }
        return [];
      },
      createIssue: async () => {
        createCalls += 1;
        return { id: '778', key: 'PSQA-778', url: null };
      },
    };
    const staggeredContainer = createPartscopeContainer(storage, staggeredClient);
    const res = await staggeredContainer.remediationService.createRemediation(
      { changeId: change.id, proposalId: proposal.id, idempotencyKey: 'stagger-key' },
      'reviewer-1'
    );
    expect(createCalls).toBe(0);
    expect(res.alreadyCreatedIssueKeys).toEqual(['PSQA-777']);
    expect(res.createdIssueKeys).toEqual([]);
  });
});
