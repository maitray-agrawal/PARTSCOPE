import { describe, expect, it } from 'vitest';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import {
  createPartscopeContainer,
  createPartscopeHandlers,
} from '../../src/backend/resolvers/partscopeResolver';
import {
  JiraIntegrationService,
  type JiraClient,
} from '../../src/backend/services/JiraIntegrationService';
import { createRovoActionHandlers } from '../../src/rovo/rovoActions';
import { RESOLVER_OPERATIONS } from '../../src/shared/constants';
import type {
  ApiResponse,
  RovoContextInvestigation,
  RovoRemediationActionResponse,
} from '../../src/shared/api';

describe('Task 1 / DEF-01: Rovo & resolver authorization (project + issue-level + fail-closed)', () => {
  function setupLiveEnv(opts: {
    allowProject: () => boolean;
    visibleIssues: () => Set<string>;
  }) {
    const storage = new InMemoryStorageAdapter();
    const jira: JiraClient = {
      createIssue: async () => ({ id: '1', key: 'SECRET-99', url: null }),
      findIssuesByLabel: async () => [],
      verifyProject: async (key) => {
        if (!opts.allowProject()) {
          throw new Error('403 Forbidden: no browse access');
        }
        return { id: '1', key, name: 'Secret Project' };
      },
      filterVisibleIssueKeys: async (keys) => {
        const allowed = opts.visibleIssues();
        return new Set(keys.map((k) => k.toUpperCase()).filter((k) => allowed.has(k)));
      },
      fetchProjectIssuesPaginated: async () => ({
        issues: [
          {
            id: '101',
            key: 'SECRET-1',
            summary: 'Root Bracket BRK-900',
            descriptionText: 'Root change part.',
            issueType: 'Task',
            status: 'Open',
            statusCategory: 'new',
            components: ['Chassis'],
            labels: [],
            fixVersions: [],
            updated: '2026-12-18T10:00:00.000Z',
            url: 'https://one-atlas-euxm.atlassian.net/browse/SECRET-1',
            links: [
              {
                id: 'L1',
                typeName: 'Blocks',
                linkLabel: 'blocks',
                targetKey: 'SECRET-2',
                direction: 'outward',
              },
              {
                id: 'L2',
                typeName: 'Blocks',
                linkLabel: 'blocks',
                targetKey: 'SECRET-3',
                direction: 'outward',
              },
            ],
          },
          {
            id: '102',
            key: 'SECRET-2',
            summary: 'Visible Downstream Harness',
            descriptionText: 'Standard visible item.',
            issueType: 'Task',
            status: 'In Progress',
            statusCategory: 'indeterminate',
            components: ['Chassis'],
            labels: [],
            fixVersions: [],
            updated: '2026-12-18T10:00:00.000Z',
            url: 'https://one-atlas-euxm.atlassian.net/browse/SECRET-2',
            links: [],
          },
          {
            id: '103',
            key: 'SECRET-3',
            summary: 'CLASSIFIED-PROTOTYPE-XYZ',
            descriptionText: 'RESTRICTED-DESCRIPTION-ABC',
            issueType: 'Task',
            status: 'Open',
            statusCategory: 'new',
            components: ['Chassis'],
            labels: [],
            fixVersions: [],
            updated: '2026-12-18T10:00:00.000Z',
            url: 'https://one-atlas-euxm.atlassian.net/browse/SECRET-3',
            links: [],
          },
        ],
        truncated: false,
        warnings: [],
        pagesFetched: 1,
      }),
    };
    return { storage, jira };
  }

  it('fails closed on missing trusted accountId, rejects payload context spoofing, and returns uniform NOT_FOUND shape', async () => {
    let allowProject = true;
    const { storage, jira } = setupLiveEnv({
      allowProject: () => allowProject,
      visibleIssues: () => new Set(['SECRET-1', 'SECRET-2', 'SECRET-3']),
    });
    const container = createPartscopeContainer(storage, jira);
    const liveChange = await container.changeService.registerLiveChange(
      {
        projectKey: 'SECRET',
        changeReference: 'PCN-SEC',
        supplier: 'Apex',
        oldComponentId: 'SECRET-1',
        proposedComponentId: 'BRK-901',
        summary: 'Confidential change',
      },
      'acct-authorized'
    );
    await container.assessmentService.analyzeChange(liveChange.id, 'acct-authorized');

    const rovoHandlers = createRovoActionHandlers(container.rovoService);

    // Trusted 2nd-arg invocation context succeeds
    const okRes = (await rovoHandlers.getAssessment(
      { changeId: liveChange.id },
      { accountId: 'acct-authorized' }
    )) as ApiResponse<RovoContextInvestigation>;
    expect(okRes.ok).toBe(true);
    expect(okRes.data?.projectKey).toBe('SECRET');

    // Spoofing context.accountId inside payload WITHOUT 2nd-arg context MUST fail closed
    const spoofRes = await rovoHandlers.getAssessment({
      changeId: liveChange.id,
      context: { accountId: 'acct-authorized' },
    });
    expect(spoofRes.ok).toBe(false);
    expect(spoofRes.error?.code).toBe('NOT_FOUND');
    expect(JSON.stringify(spoofRes)).not.toContain('CLASSIFIED-PROTOTYPE-XYZ');

    // Missing accountId returns exact same shape as non-existent ID across all lookup routes
    const nonexistent = await rovoHandlers.getAssessment(
      { changeId: 'EC-DOES-NOT-EXIST' },
      { accountId: 'acct-other' }
    );
    expect(nonexistent.ok).toBe(false);
    expect(nonexistent.error?.code).toBe('NOT_FOUND');

    // Second user without project access across every route + all 3 actions
    allowProject = false;
    const routes = [
      liveChange.id,
      liveChange.id.replace(/-/g, ''),
      'SECRET',
      'SECRET-1',
      'SECRET-3',
      'BRK-900',
      'PCN-SEC',
      'latest',
    ];
    for (const q of routes) {
      for (const fn of [
        () => rovoHandlers.getAssessment({ changeId: q }, { accountId: 'acct-other' }),
        () =>
          rovoHandlers.getEvidence(
            { changeId: q, evidenceId: 'EV-SECRET-3' },
            { accountId: 'acct-other' }
          ),
        () => rovoHandlers.getRemediation({ changeId: q }, { accountId: 'acct-other' }),
      ]) {
        const res = await fn();
        expect(res.ok).toBe(false);
        expect(res.error?.code).toBe('NOT_FOUND');
        const body = JSON.stringify(res);
        expect(body).not.toContain('CLASSIFIED-PROTOTYPE-XYZ');
        expect(body).not.toContain('RESTRICTED-DESCRIPTION-ABC');
      }
    }
    const latestRes = await rovoHandlers.getAssessment(
      { changeId: 'latest' },
      { accountId: 'acct-other' }
    );
    expect(latestRes.ok).toBe(false);
    expect(JSON.stringify(latestRes)).not.toContain('SECRET');
  });

  it('redacts issue-level restricted findings/evidence in Rovo and UI resolvers without leaking counts or titles', async () => {
    const { storage, jira } = setupLiveEnv({
      allowProject: () => true,
      visibleIssues: () => new Set(['SECRET-1', 'SECRET-2']), // SECRET-3 is restricted!
    });
    const container = createPartscopeContainer(storage, jira);
    const liveChange = await container.changeService.registerLiveChange(
      {
        projectKey: 'SECRET',
        changeReference: 'PCN-VIS',
        supplier: 'Apex',
        oldComponentId: 'SECRET-1',
        proposedComponentId: 'BRK-901',
        summary: 'Visibility test change',
      },
      'acct-authorized'
    );
    await container.assessmentService.analyzeChange(liveChange.id, 'acct-authorized');

    const rovoHandlers = createRovoActionHandlers(container.rovoService);
    const rovoRes = (await rovoHandlers.getAssessment(
      { changeId: liveChange.id },
      { accountId: 'acct-limited' }
    )) as ApiResponse<RovoContextInvestigation>;
    expect(rovoRes.ok).toBe(true);
    const rovoText = JSON.stringify(rovoRes);
    expect(rovoText).not.toContain('SECRET-3');
    expect(rovoText).not.toContain('CLASSIFIED-PROTOTYPE-XYZ');
    expect(rovoText).not.toContain('RESTRICTED-DESCRIPTION-ABC');
    expect(rovoRes.data?.summary).toContain('hidden because you lack permission');
    expect(rovoRes.data?.allFindings.length).toBe(1);
    expect(rovoRes.data?.impactSummary?.totalImpactedEntities).toBe(1);

    const rovoEvRes = await rovoHandlers.getEvidence(
      { changeId: liveChange.id },
      { accountId: 'acct-limited' }
    );
    expect(rovoEvRes.ok).toBe(true);
    expect(JSON.stringify(rovoEvRes)).not.toContain('SECRET-3');
    expect(JSON.stringify(rovoEvRes)).toContain('hidden because you lack permission');

    const uiHandlers = createPartscopeHandlers(container);
    const uiAsm = await uiHandlers[RESOLVER_OPERATIONS.GET_ASSESSMENT]({
      payload: { changeId: liveChange.id },
      context: { accountId: 'acct-limited' },
    });
    expect(uiAsm.ok).toBe(true);
    expect(JSON.stringify(uiAsm)).not.toContain('SECRET-3');
    expect(JSON.stringify(uiAsm)).toContain('hidden because you lack permission');

    const uiEv = await uiHandlers[RESOLVER_OPERATIONS.GET_EVIDENCE]({
      payload: { changeId: liveChange.id },
      context: { accountId: 'acct-limited' },
    });
    expect(uiEv.ok).toBe(true);
    expect(JSON.stringify(uiEv)).not.toContain('SECRET-3');
    expect(JSON.stringify(uiEv)).toContain('hidden because you lack permission');
  });

  it('Task 5A: filters LIVE remediation summaries in both get-remediation-summary and get-assessment-context', async () => {
    let visibleSet = new Set(['SECRET-1', 'SECRET-2', 'SECRET-3', 'SECRET-99']);
    const { storage, jira } = setupLiveEnv({
      allowProject: () => true,
      visibleIssues: () => visibleSet,
    });
    const container = createPartscopeContainer(storage, jira);
    const liveChange = await container.changeService.registerLiveChange(
      {
        projectKey: 'SECRET',
        changeReference: 'PCN-REM',
        supplier: 'Apex',
        oldComponentId: 'SECRET-1',
        proposedComponentId: 'BRK-901',
        summary: 'Remediation privacy test',
      },
      'acct-a'
    );
    await container.assessmentService.analyzeChange(liveChange.id, 'acct-a');

    // Create a remediation proposal and seed a restricted task + an authorized task
    const proposal = await container.remediationService.proposeRemediation({
      changeId: liveChange.id,
      targetProjectKey: 'SECRET',
    });
    const baseAsm = await container.assessmentService.getAssessment(liveChange.id);
    const sec2Finding = baseAsm.findings.find((f) => f.node.code === 'SECRET-2')!;
    const sec3Finding = baseAsm.findings.find((f) => f.node.code === 'SECRET-3')!;

    await container.remediationService['remediationRepo'].save({
      ...proposal,
      status: 'CREATED',
      approvedBy: 'acct-a',
      approvedAt: '2026-12-19T00:00:00.000Z',
      tasks: [
        {
          id: `${proposal.id}-TASK-VISIBLE`,
          proposalId: proposal.id,
          title: 'Safe visible remediation task',
          description: 'Visible desc',
          issueType: 'Task',
          priority: 'Medium',
          targetProjectKey: 'SECRET',
          linkedFindingIds: [sec2Finding.id],
          linkedEvidenceIds: ['EV-JIRA-SECRET-2'],
          classification: 'CONFIRMED',
          approvalState: 'CREATED',
          jiraIssueKey: 'SECRET-2',
          jiraIssueUrl: 'https://one-atlas-euxm.atlassian.net/browse/SECRET-2',
          lastError: null,
        },
        {
          id: `${proposal.id}-TASK-RESTRICTED`,
          proposalId: proposal.id,
          title: 'TOP-SECRET-TASK-TITLE',
          description: 'Hidden desc',
          issueType: 'Task',
          priority: 'High',
          targetProjectKey: 'SECRET',
          linkedFindingIds: [sec3Finding.id],
          linkedEvidenceIds: ['EV-JIRA-SECRET-3'],
          classification: 'CONFIRMED',
          approvalState: 'CREATED',
          jiraIssueKey: 'SECRET-99',
          jiraIssueUrl: 'https://one-atlas-euxm.atlassian.net/browse/SECRET-99',
          lastError: null,
        },
        {
          id: `${proposal.id}-TASK-UNMAPPED`,
          proposalId: proposal.id,
          title: 'UNMAPPED-TASK-MUST-HIDE',
          description: 'No source mapping',
          issueType: 'Task',
          priority: 'Low',
          targetProjectKey: 'SECRET',
          linkedFindingIds: [],
          linkedEvidenceIds: [],
          classification: 'POTENTIAL',
          approvalState: 'PROPOSED',
          jiraIssueKey: null,
          jiraIssueUrl: null,
          lastError: null,
        },
      ],
    });

    const rovoHandlers = createRovoActionHandlers(container.rovoService);

    // User A sees all 3 (actually unmapped is fail-closed hidden even for A)
    const userARem = (await rovoHandlers.getRemediation(
      { changeId: liveChange.id },
      { accountId: 'acct-a' }
    )) as ApiResponse<RovoRemediationActionResponse>;
    expect(userARem.ok).toBe(true);
    expect(userARem.data?.remediationSummary?.taskCount).toBe(2);
    expect(userARem.data?.remediationSummary?.createdJiraIssueKeys).toEqual([
      'SECRET-2',
      'SECRET-99',
    ]);

    // User B lacks visibility to SECRET-3 and SECRET-99 -> only visible task survives
    visibleSet = new Set(['SECRET-1', 'SECRET-2']);
    const userBRem = (await rovoHandlers.getRemediation(
      { changeId: liveChange.id },
      { accountId: 'acct-b' }
    )) as ApiResponse<RovoRemediationActionResponse>;
    expect(userBRem.ok).toBe(true);
    const bRemText = JSON.stringify(userBRem);
    expect(bRemText).not.toContain('TOP-SECRET-TASK-TITLE');
    expect(bRemText).not.toContain('UNMAPPED-TASK-MUST-HIDE');
    expect(bRemText).not.toContain('SECRET-99');
    expect(bRemText).not.toContain('SECRET-3');
    expect(userBRem.data?.remediationSummary?.taskCount).toBe(1);
    expect(userBRem.data?.remediationSummary?.createdJiraIssueKeys).toEqual(['SECRET-2']);
    expect(userBRem.data?.summary).toContain('hidden because you lack permission');

    // Embedded remediation summary in get-assessment-context is equally filtered
    const userBCtx = (await rovoHandlers.getAssessment(
      { changeId: liveChange.id },
      { accountId: 'acct-b' }
    )) as ApiResponse<RovoContextInvestigation>;
    expect(userBCtx.ok).toBe(true);
    const bCtxText = JSON.stringify(userBCtx);
    expect(bCtxText).not.toContain('TOP-SECRET-TASK-TITLE');
    expect(bCtxText).not.toContain('UNMAPPED-TASK-MUST-HIDE');
    expect(bCtxText).not.toContain('SECRET-99');
    expect(bCtxText).not.toContain('SECRET-3');
    expect(userBCtx.data?.remediationSummary?.taskCount).toBe(1);
    expect(userBCtx.data?.remediationSummary?.createdJiraIssueKeys).toEqual(['SECRET-2']);

    // If zero tasks remain visible, remediationSummary becomes null (no metadata leak)
    visibleSet = new Set(['SECRET-1']);
    const userCRem = (await rovoHandlers.getRemediation(
      { changeId: liveChange.id },
      { accountId: 'acct-c' }
    )) as ApiResponse<RovoRemediationActionResponse>;
    expect(userCRem.ok).toBe(true);
    expect(userCRem.data?.remediationSummary).toBeNull();
    expect(userCRem.data?.summary).toContain('hidden because you lack permission');
  });

  it('Task 5B/5C: protects LIVE root issue across GET_CHANGE, LIST_CHANGES, GET_ASSESSMENT, GET_EVIDENCE, and Rovo', async () => {
    let allowProject = true;
    let visibleSet = new Set(['SECRET-1', 'SECRET-2']);
    let throwCheck = false;
    const { storage, jira } = setupLiveEnv({
      allowProject: () => allowProject,
      visibleIssues: () => {
        if (throwCheck) throw new Error('Jira visibility timeout');
        return visibleSet;
      },
    });
    const container = createPartscopeContainer(storage, jira);
    const uiHandlers = createPartscopeHandlers(container);
    const rovoHandlers = createRovoActionHandlers(container.rovoService);

    const demoChange = await container.changeService.registerChange({
      changeReference: 'DEMO-REF',
      supplier: 'Demo Supplier',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-204B',
      summary: 'Synthetic DEMO change',
    });
    const liveChange = await container.changeService.registerLiveChange(
      {
        projectKey: 'SECRET',
        changeReference: 'PCN-ROOT-GUARD',
        supplier: 'Restricted Supplier XYZ',
        oldComponentId: 'SECRET-1',
        proposedComponentId: 'BRK-901',
        summary: 'Restricted root summary',
      },
      'acct-a'
    );
    await container.assessmentService.analyzeChange(liveChange.id, 'acct-a');

    // Authorized caller receives LIVE change
    const okChange = await uiHandlers[RESOLVER_OPERATIONS.GET_CHANGE]({
      payload: { changeId: liveChange.id },
      context: { accountId: 'acct-a' },
    });
    expect(okChange.ok).toBe(true);

    // Unmappable root change in repository must fail closed on LIST_CHANGES and GET_CHANGE
    const unmappedChange = {
      ...liveChange,
      id: 'EC-LIVE-SECRET-UNMAPPED',
      changeReference: 'UNMAPPED-REF',
      supplier: 'Unmapped Supplier Secret',
      oldComponentId: 'PART-BRK-999',
    };
    await container.changeService['changeRepo'].save(unmappedChange);

    // Missing trusted accountId -> uniform NOT_FOUND on GET_CHANGE, omitted on LIST_CHANGES
    const noAcctChange = await uiHandlers[RESOLVER_OPERATIONS.GET_CHANGE]({
      payload: { changeId: liveChange.id },
    });
    expect(noAcctChange.ok).toBe(false);
    expect(noAcctChange.error?.code).toBe('NOT_FOUND');

    const noAcctList = await uiHandlers[RESOLVER_OPERATIONS.LIST_CHANGES]({
      payload: {},
    });
    expect(noAcctList.ok).toBe(true);
    expect(noAcctList.data?.changes.map((c) => c.id)).toEqual([demoChange.id]);

    // Project-authorized but ROOT issue restricted -> uniform NOT_FOUND everywhere, zero leak
    visibleSet = new Set(['SECRET-2']); // SECRET-1 (root) is NOT visible!
    for (const op of [
      RESOLVER_OPERATIONS.GET_CHANGE,
      RESOLVER_OPERATIONS.GET_ASSESSMENT,
      RESOLVER_OPERATIONS.GET_EVIDENCE,
    ] as const) {
      const res = await uiHandlers[op]({
        payload: { changeId: liveChange.id },
        context: { accountId: 'acct-b' },
      });
      expect(res.ok).toBe(false);
      expect(res.error?.code).toBe('NOT_FOUND');
      expect(JSON.stringify(res)).not.toContain('Restricted Supplier XYZ');
      expect(JSON.stringify(res)).not.toContain('CLASSIFIED-PROTOTYPE-XYZ');
    }
    const rovoRootBlocked = await rovoHandlers.getAssessment(
      { changeId: liveChange.id },
      { accountId: 'acct-b' }
    );
    expect(rovoRootBlocked.ok).toBe(false);
    expect(rovoRootBlocked.error?.code).toBe('NOT_FOUND');
    expect(rovoRootBlocked.error?.message).not.toContain('SECRET-1');
    expect(JSON.stringify(rovoRootBlocked)).not.toContain('Restricted Supplier XYZ');
    expect(JSON.stringify(rovoRootBlocked)).not.toContain('CLASSIFIED-PROTOTYPE-XYZ');
    expect(
      (rovoRootBlocked.error?.details as { availableChangeIds?: string[] })
        ?.availableChangeIds
    ).toEqual([]);

    const listB = await uiHandlers[RESOLVER_OPERATIONS.LIST_CHANGES]({
      payload: {},
      context: { accountId: 'acct-b' },
    });
    expect(listB.ok).toBe(true);
    expect(listB.data?.changes.map((c) => c.id)).toEqual([demoChange.id]);
    expect(JSON.stringify(listB)).not.toContain('Restricted Supplier XYZ');
    expect(JSON.stringify(listB)).not.toContain('Unmapped Supplier Secret');

    // Jira visibility throw -> fails closed
    visibleSet = new Set(['SECRET-1', 'SECRET-2']);
    throwCheck = true;
    const errList = await uiHandlers[RESOLVER_OPERATIONS.LIST_CHANGES]({
      payload: {},
      context: { accountId: 'acct-a' },
    });
    expect(errList.ok).toBe(true);
    expect(errList.data?.changes.map((c) => c.id)).toEqual([demoChange.id]);

    // Project denied -> uniform NOT_FOUND
    throwCheck = false;
    allowProject = false;
    const deniedChange = await uiHandlers[RESOLVER_OPERATIONS.GET_CHANGE]({
      payload: { changeId: liveChange.id },
      context: { accountId: 'acct-denied' },
    });
    expect(deniedChange.ok).toBe(false);
    expect(deniedChange.error?.code).toBe('NOT_FOUND');
  });

  it('Task 5E: JiraIntegrationService.filterVisibleIssueKeys fails closed on 401/403/404, malformed body, throw, and deadline', async () => {
    const statuses = [401, 403, 404];
    for (const status of statuses) {
      const svc = new JiraIntegrationService(
        async () => ({
          ok: false,
          status,
          text: async () => 'denied',
          json: async () => ({}),
        }),
        { delayFn: async () => {}, maxRetries: 0 }
      );
      const vis = await svc.filterVisibleIssueKeys(['SEC-1', 'SEC-2']);
      expect(vis.size).toBe(0);
    }

    // Malformed body -> empty set
    const badBodySvc = new JiraIntegrationService(
      async () => ({
        ok: true,
        status: 200,
        text: async () => 'not-json',
        json: async () => {
          throw new Error('SyntaxError');
        },
      }),
      { delayFn: async () => {}, maxRetries: 0 }
    );
    expect((await badBodySvc.filterVisibleIssueKeys(['SEC-1'])).size).toBe(0);

    // Network throw -> empty set
    const throwSvc = new JiraIntegrationService(
      async () => {
        throw new Error('ECONNRESET');
      },
      { delayFn: async () => {}, maxRetries: 0 }
    );
    expect((await throwSvc.filterVisibleIssueKeys(['SEC-1'])).size).toBe(0);

    // Partial visibility across chunks: chunk 1 returns SEC-1 only, chunk 2 fails -> only SEC-1 visible
    const manyKeys = Array.from({ length: 105 }, (_, i) => `SEC-${i + 1}`);
    let call = 0;
    const partialSvc = new JiraIntegrationService(
      async () => {
        call += 1;
        if (call === 1) {
          return {
            ok: true,
            status: 200,
            text: async () => '',
            json: async () => ({ issues: [{ key: 'SEC-1' }] }),
          };
        }
        return {
          ok: false,
          status: 403,
          text: async () => 'forbidden',
          json: async () => ({}),
        };
      },
      { delayFn: async () => {}, maxRetries: 0 }
    );
    const partialVis = await partialSvc.filterVisibleIssueKeys(manyKeys);
    expect([...partialVis]).toEqual(['SEC-1']);

    // Expired deadline skips request entirely (fail closed)
    let called = false;
    const timeoutSvc = new JiraIntegrationService(
      async () => {
        called = true;
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({ issues: [{ key: 'SEC-1' }] }),
        };
      },
      { delayFn: async () => {}, maxRetries: 0 }
    );
    const timedOut = await timeoutSvc.filterVisibleIssueKeys(['SEC-1'], {
      deadlineMs: 100,
      nowFn: () => 200,
    });
    expect(timedOut.size).toBe(0);
    expect(called).toBe(false);
  });
});
