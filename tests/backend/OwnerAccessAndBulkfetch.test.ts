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
import type { JiraIssueRecord } from '../../src/engine/LiveJiraGraphBuilder';
import { createRovoActionHandlers } from '../../src/rovo/rovoActions';
import { RESOLVER_OPERATIONS } from '../../src/shared/constants';
import type {
  ApiResponse,
  RovoContextInvestigation,
  RovoEvidenceActionResponse,
  RovoRemediationActionResponse,
} from '../../src/shared/api';

function makeBulkfetchJiraHarness(opts: {
  projectKey: string;
  simulateJqlLag?: boolean;
  restrictedKeys?: () => Set<string>;
}) {
  const issues: JiraIssueRecord[] = [];
  const callCounts = {
    verifyProject: 0,
    search: 0,
    bulkfetch: 0,
    total: 0,
  };
  let seq = 1;

  const resetCounts = () => {
    callCounts.verifyProject = 0;
    callCounts.search = 0;
    callCounts.bulkfetch = 0;
    callCounts.total = 0;
  };

  const jira: JiraClient = {
    verifyProject: async (key) => {
      callCounts.verifyProject += 1;
      callCounts.total += 1;
      return {
        id: '1',
        key,
        name: `${key} Project`,
        issueTypes: [{ id: '1', name: 'Task', subtask: false }],
      };
    },
    listIssueLinkTypes: async () => [
      { id: '10', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
    ],
    findIssuesByLabel: async () => {
      callCounts.search += 1;
      callCounts.total += 1;
      if (opts.simulateJqlLag) return [];
      return issues.map((i) => ({
        id: i.id,
        key: i.key,
        summary: i.summary,
        projectKey: opts.projectKey,
        labels: i.labels,
        url: i.url,
      }));
    },
    createIssue: async (input) => {
      const key = `${opts.projectKey}-${seq++}`;
      const record: JiraIssueRecord = {
        id: String(1000 + seq),
        key,
        summary: input.summary,
        descriptionText: input.description,
        issueType: input.issueType,
        status: 'Open',
        statusCategory: 'new',
        components: ['Brakes'],
        labels: input.labels ?? [],
        fixVersions: [],
        updated: '2026-12-19T00:00:00.000Z',
        url: `https://one-atlas-euxm.atlassian.net/browse/${key}`,
        links: [],
      };
      issues.push(record);
      return { id: record.id, key, url: record.url };
    },
    createIssueLink: async ({ typeName, outwardIssueKey, inwardIssueKey }) => {
      const out = issues.find((i) => i.key === outwardIssueKey);
      if (out) {
        out.links.push({
          id: `L-${out.links.length + 1}`,
          typeName,
          linkLabel: 'blocks',
          direction: 'outward',
          targetKey: inwardIssueKey,
        });
      }
    },
    fetchProjectIssuesPaginated: async () => {
      callCounts.search += 1;
      callCounts.total += 1;
      return {
        issues: opts.simulateJqlLag ? [] : issues,
        truncated: false,
        warnings: [],
        pagesFetched: 1,
      };
    },
    // Strongly consistent bulkfetch-backed visibility check
    filterVisibleIssueKeys: async (keys) => {
      callCounts.bulkfetch += 1;
      callCounts.total += 1;
      const restricted = opts.restrictedKeys?.() ?? new Set<string>();
      const known = new Set(issues.map((i) => i.key.toUpperCase()));
      return new Set(
        keys
          .map((k) => k.toUpperCase())
          .filter((k) => known.has(k) && !restricted.has(k))
      );
    },
  };

  return { jira, issues, callCounts, resetCounts };
}

describe('Tasks 1–4: Owner access, rootIssueKey persistence, bulkfetch visibility & call budget', () => {
  it('Task 1/2/4: seeded BRK-204 part-token root persists rootIssueKey; creator and admin see full data within <= 4 Jira calls', async () => {
    const storage = new InMemoryStorageAdapter();
    let restricted = new Set<string>();
    const harness = makeBulkfetchJiraHarness({
      projectKey: 'OWN',
      restrictedKeys: () => restricted,
    });
    const container = createPartscopeContainer(storage, harness.jira);
    const ui = createPartscopeHandlers(container);
    const rovo = createRovoActionHandlers(container.rovoService);
    const ownerCtx = { accountId: 'acct-owner' };

    // Seed sample data -> scan -> register with PART-TOKEN root "BRK-204" (not issue key!)
    const seeded = await ui[RESOLVER_OPERATIONS.SEED_LIVE_SAMPLE_DATA]({
      payload: { projectKey: 'OWN' },
      context: ownerCtx,
    });
    expect(seeded.ok).toBe(true);

    const scan = await ui[RESOLVER_OPERATIONS.SCAN_LIVE_PROJECT]({
      payload: { projectKey: 'OWN', forceRefresh: true },
      context: ownerCtx,
    });
    expect(scan.ok).toBe(true);

    const reg = await ui[RESOLVER_OPERATIONS.REGISTER_LIVE_CHANGE]({
      payload: {
        projectKey: 'OWN',
        changeReference: 'PCN-OWN-BRK204',
        supplier: 'Apex',
        oldComponentId: 'BRK-204',
        proposedComponentId: 'BRK-204B',
        summary: 'Sample part token root change',
      },
      context: ownerCtx,
    });
    expect(reg.ok).toBe(true);
    const change = reg.data!.change;
    expect(change.oldComponentId).toContain('PART-');
    expect(change.rootIssueKey).toMatch(/^OWN-\d+$/);

    const analyzed = await ui[RESOLVER_OPERATIONS.ANALYZE_CHANGE]({
      payload: { changeId: change.id },
      context: ownerCtx,
    });
    expect(analyzed.ok).toBe(true);
    const asm = analyzed.data!.assessment;
    expect(asm.rootIssueKey).toBe(change.rootIssueKey);
    expect(asm.findings.length).toBeGreaterThanOrEqual(8);
    const sampleEvId = asm.evidence[0].id;
    const sampleIssueKey = change.rootIssueKey!;

    // Verify full owner access & call budget across every UI read
    for (const [label, call] of [
      ['GET_CHANGE', () => ui[RESOLVER_OPERATIONS.GET_CHANGE]({ payload: { changeId: change.id }, context: ownerCtx })],
      ['LIST_CHANGES', () => ui[RESOLVER_OPERATIONS.LIST_CHANGES]({ payload: {}, context: ownerCtx })],
      ['GET_ASSESSMENT', () => ui[RESOLVER_OPERATIONS.GET_ASSESSMENT]({ payload: { changeId: change.id }, context: ownerCtx })],
      ['GET_EVIDENCE', () => ui[RESOLVER_OPERATIONS.GET_EVIDENCE]({ payload: { changeId: change.id }, context: ownerCtx })],
      ['INVESTIGATE_WITH_ROVO', () => ui[RESOLVER_OPERATIONS.INVESTIGATE_WITH_ROVO]({ payload: { changeId: change.id }, context: ownerCtx })],
    ] as const) {
      harness.resetCounts();
      const res = await call();
      expect(res.ok, `${label} failed for owner`).toBe(true);
      expect(JSON.stringify(res)).not.toContain('hidden because you lack permission');
      expect(harness.callCounts.total, `${label} exceeded Jira call budget`).toBeLessThanOrEqual(4);
    }

    // Verify all 3 Rovo actions across every lookup route as owner AND as full-access admin
    const routes = [change.id, 'latest', 'OWN', sampleIssueKey, 'BRK-204'];
    for (const acct of ['acct-owner', 'acct-admin']) {
      for (const q of routes) {
        harness.resetCounts();
        const ctxRes = (await rovo.getAssessment(
          { changeId: q },
          { accountId: acct }
        )) as ApiResponse<RovoContextInvestigation>;
        expect(ctxRes.ok, `getAssessment(${q}) failed for ${acct}`).toBe(true);
        expect(JSON.stringify(ctxRes)).not.toContain('hidden because you lack permission');
        expect(harness.callCounts.total, `getAssessment(${q}) exceeded budget`).toBeLessThanOrEqual(4);

        harness.resetCounts();
        const evRes = (await rovo.getEvidence(
          { changeId: q, evidenceId: sampleEvId },
          { accountId: acct }
        )) as ApiResponse<RovoEvidenceActionResponse>;
        expect(evRes.ok, `getEvidence(${q}) failed for ${acct}`).toBe(true);
        expect(JSON.stringify(evRes)).not.toContain('hidden because you lack permission');
        expect(harness.callCounts.total).toBeLessThanOrEqual(4);

        harness.resetCounts();
        const remRes = (await rovo.getRemediation(
          { changeId: q },
          { accountId: acct }
        )) as ApiResponse<RovoRemediationActionResponse>;
        expect(remRes.ok, `getRemediation(${q}) failed for ${acct}`).toBe(true);
        expect(JSON.stringify(remRes)).not.toContain('hidden because you lack permission');
        expect(harness.callCounts.total).toBeLessThanOrEqual(4);
      }
    }

    // Restricting the rootIssueKey hides the part-token change from unauthorized user
    restricted = new Set([sampleIssueKey]);
    const blocked = await ui[RESOLVER_OPERATIONS.GET_CHANGE]({
      payload: { changeId: change.id },
      context: { accountId: 'acct-restricted' },
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.error?.code).toBe('NOT_FOUND');

    const blockedRovo = await rovo.getAssessment(
      { changeId: 'BRK-204' },
      { accountId: 'acct-restricted' }
    );
    expect(blockedRovo.ok).toBe(false);
    expect(blockedRovo.error?.code).toBe('NOT_FOUND');
  });

  it('Task 1/2: plain LIVE scan-and-register (not seeded) & legacy v2.0.0 record compatibility', async () => {
    const storage = new InMemoryStorageAdapter();
    const harness = makeBulkfetchJiraHarness({ projectKey: 'PLN' });
    await harness.jira.createIssue({
      projectKey: 'PLN',
      summary: 'Root bracket housing',
      description: 'Existing production engineering issue.',
      issueType: 'Task',
    });
    await harness.jira.createIssue({
      projectKey: 'PLN',
      summary: 'Validation test plan',
      description: 'Existing validation issue linked to root.',
      issueType: 'Task',
    });
    await harness.jira.createIssueLink!({
      typeName: 'Blocks',
      outwardIssueKey: 'PLN-1',
      inwardIssueKey: 'PLN-2',
    });

    const container = createPartscopeContainer(storage, harness.jira);
    const ui = createPartscopeHandlers(container);
    const rovo = createRovoActionHandlers(container.rovoService);
    const ctx = { accountId: 'acct-plain' };

    const reg = await ui[RESOLVER_OPERATIONS.REGISTER_LIVE_CHANGE]({
      payload: {
        projectKey: 'PLN',
        changeReference: 'PCN-PLN-1',
        supplier: 'Apex',
        oldComponentId: 'PLN-1',
        proposedComponentId: 'BRK-NEW',
        summary: 'Plain live scan change',
      },
      context: ctx,
    });
    expect(reg.ok).toBe(true);
    expect(reg.data!.change.rootIssueKey).toBe('PLN-1');

    const analyzed = await ui[RESOLVER_OPERATIONS.ANALYZE_CHANGE]({
      payload: { changeId: reg.data!.change.id },
      context: ctx,
    });
    expect(analyzed.ok).toBe(true);

    // Legacy v2.0.0-style record (no mode, no rootIssueKey) continues to load as DEMO
    await container.changeService['changeRepo'].save({
      id: 'EC-LEGACY-200',
      changeReference: 'LEGACY-REF',
      supplier: 'Legacy Co',
      oldComponentId: 'COMP-P-204',
      proposedComponentId: 'COMP-P-204B',
      summary: 'Pre-LIVE v2.0.0 record',
      status: 'DRAFT',
      createdAt: '2026-12-10T00:00:00.000Z',
      updatedAt: '2026-12-10T00:00:00.000Z',
    });

    const listRes = await ui[RESOLVER_OPERATIONS.LIST_CHANGES]({
      payload: {},
      context: ctx,
    });
    expect(listRes.ok).toBe(true);
    const ids = listRes.data!.changes.map((c) => c.id);
    expect(ids).toContain(reg.data!.change.id);
    expect(ids).toContain('EC-LEGACY-200');

    const rovoRes = await rovo.getAssessment({ changeId: 'PLN-1' }, ctx);
    expect(rovoRes.ok).toBe(true);
    expect(JSON.stringify(rovoRes)).not.toContain('hidden because you lack permission');
  });

  it('Task 3: bulkfetch checks visibility with strong consistency (survives JQL index lag), hides issueErrors, and retries 429 only', async () => {
    const calls: Array<{ url: string; body: string }> = [];
    let attempt = 0;

    const svc = new JiraIntegrationService(
      async (pathObj, init) => {
        const url = String(pathObj.value);
        calls.push({ url, body: init.body ?? '' });
        attempt += 1;
        if (attempt === 1) {
          return {
            ok: false,
            status: 429,
            headers: { get: () => '0' },
            text: async () => 'rate limited',
            json: async () => ({}),
          };
        }
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({
            issues: [{ id: '1', key: 'LAG-1' }],
            issueErrors: [
              { issueIdOrKey: 'LAG-2', errorCode: 404, message: 'No access' },
            ],
          }),
        };
      },
      { delayFn: async () => {}, maxRetries: 2, baseRetryDelayMs: 0 }
    );

    const visible = await svc.filterVisibleIssueKeys(['LAG-1', 'LAG-2', 'LAG-3']);
    expect([...visible]).toEqual(['LAG-1']);
    expect(calls[0].url).toContain('/rest/api/3/issue/bulkfetch');
    const parsedBody = JSON.parse(calls[0].body) as {
      issueIdsOrKeys: string[];
      fields: string[];
    };
    expect(parsedBody.issueIdsOrKeys).toEqual(['LAG-1', 'LAG-2', 'LAG-3']);
    expect(parsedBody.fields).toEqual(['id']);
    expect(attempt).toBe(2); // 1x 429 retry, then succeeded

    // JQL index lag simulation: JQL search returns empty for freshly created issues,
    // while bulkfetch still confirms owner visibility so owner sees their fresh issue.
    const lagHarness = makeBulkfetchJiraHarness({
      projectKey: 'LAG',
      simulateJqlLag: true,
      restrictedKeys: () => new Set(['LAG-99']),
    });
    await lagHarness.jira.createIssue({
      projectKey: 'LAG',
      summary: 'Fresh issue behind JQL lag',
      description: 'Created 100ms ago.',
      issueType: 'Task',
    });
    await lagHarness.jira.createIssue({
      projectKey: 'LAG',
      summary: 'Restricted issue',
      description: 'Hidden via issue security.',
      issueType: 'Task',
    });
    expect((await lagHarness.jira.fetchProjectIssuesPaginated!('LAG')).issues).toEqual([]);
    const lagVisible = await lagHarness.jira.filterVisibleIssueKeys!(['LAG-1', 'LAG-99']);
    expect([...lagVisible]).toEqual(['LAG-1']);
  });

  it('fallback: bulkfetch 400/500/malformed body falls back to GET per key (concurrency <= 5), hides restricted issues, and logs sanitized counts', async () => {
    const scenarios = [
      {
        name: '400',
        bulkResp: async () => ({
          ok: false,
          status: 400,
          text: async () => 'bad request',
          json: async () => ({}),
        }),
      },
      {
        name: '500',
        bulkResp: async () => ({
          ok: false,
          status: 500,
          text: async () => 'server error',
          json: async () => ({}),
        }),
      },
      {
        name: 'malformed_body',
        bulkResp: async () => ({
          ok: true,
          status: 200,
          text: async () => 'not-issues',
          json: async () => ({ unexpected: true }),
        }),
      },
    ];

    for (const scenario of scenarios) {
      let inFlight = 0;
      let maxInFlight = 0;
      const logged: string[] = [];
      const origLog = console.log;
      console.log = (...args: unknown[]) => {
        logged.push(args.map(String).join(' '));
      };
      try {
        const svc = new JiraIntegrationService(
          async (pathObj, init) => {
            const url = String(pathObj.value);
            if (init.method === 'POST' && url.includes('/bulkfetch')) {
              return scenario.bulkResp();
            }
            if (init.method === 'GET' && url.includes('/rest/api/3/issue/')) {
              inFlight += 1;
              maxInFlight = Math.max(maxInFlight, inFlight);
              await Promise.resolve();
              inFlight -= 1;
              if (url.includes('/FB-7')) {
                return {
                  ok: false,
                  status: 403,
                  text: async () => 'forbidden',
                  json: async () => ({}),
                };
              }
              if (url.includes('/FB-8')) {
                throw new Error('ECONNRESET');
              }
              return {
                ok: true,
                status: 200,
                text: async () => '',
                json: async () => ({ id: '1' }),
              };
            }
            throw new Error(`Unexpected route ${url}`);
          },
          { delayFn: async () => {}, maxRetries: 0 }
        );

        const keys = ['FB-1', 'FB-2', 'FB-3', 'FB-4', 'FB-5', 'FB-6', 'FB-7', 'FB-8'];
        const vis = await svc.filterVisibleIssueKeys(keys);
        expect([...vis].sort(), `scenario ${scenario.name}`).toEqual([
          'FB-1',
          'FB-2',
          'FB-3',
          'FB-4',
          'FB-5',
          'FB-6',
        ]);
        expect(maxInFlight).toBeLessThanOrEqual(5);
        const visLog = logged.find((l) => l.includes('[PARTSCOPE visibility]')) ?? '';
        expect(visLog).toContain('path=bulkfetch+get_fallback');
        expect(visLog).toContain('visible=6');
        expect(visLog).toContain('hidden=1');
        expect(visLog).toContain('failed=1');
        expect(visLog).not.toContain('FB-7');
        expect(visLog).not.toContain('FB-8');
        expect(visLog).not.toContain('acct-');
      } finally {
        console.log = origLog;
      }
    }
  });
});
