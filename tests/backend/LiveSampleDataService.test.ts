import { describe, expect, it } from 'vitest';
import { PartscopeError } from '../../src/backend/errors';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import {
  createPartscopeContainer,
  createPartscopeHandlers,
} from '../../src/backend/resolvers/partscopeResolver';
import { createRovoActionHandlers } from '../../src/rovo/rovoActions';
import {
  JiraIntegrationService,
  type JiraHttpResponse,
  type JiraProjectIssueTypeSummary,
  type JiraRequestExecutor,
} from '../../src/backend/services/JiraIntegrationService';
import { LiveSampleDataService } from '../../src/backend/services/LiveSampleDataService';
import {
  LIVE_SAMPLE_ISSUE_BLUEPRINTS,
  LIVE_SAMPLE_MAX_ISSUES,
  RESOLVER_OPERATIONS,
  type LiveSampleBlueprint,
} from '../../src/shared/constants';
import type {
  AnalyzeChangeResponse,
  RegisterChangeResponse,
  RovoContextInvestigation,
  RovoEvidenceActionResponse,
  SeedLiveSampleDataResponse,
} from '../../src/shared/api';

function jsonResponse(
  status: number,
  body: unknown,
  headers?: Record<string, string>
): JiraHttpResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: headers
      ? {
          get: (name: string) =>
            headers[name] ?? headers[name.toLowerCase()] ?? null,
        }
      : undefined,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    json: async () => body,
  };
}

interface SimulatedIssue {
  id: string;
  key: string;
  summary: string;
  descriptionText: string;
  issueType: string;
  labels: string[];
  links: Array<{
    id: string;
    type: { name: string; inward: string; outward: string };
    inwardIssue?: { id: string; key: string; fields: { summary: string } };
    outwardIssue?: { id: string; key: string; fields: { summary: string } };
  }>;
}

function createSimulatedJiraHarness(options?: {
  projectKey?: string;
  linkTypes?: Array<{ id: string; name: string; inward: string; outward: string }>;
  issueTypes?: JiraProjectIssueTypeSummary[];
  simulateJqlLag?: boolean;
  createDelayMs?: number;
  failCreateOnCall?: number;
  failCreateWith400OnCall?: number;
  failProjectLookupStatus?: number;
  failCreateStatus?: number;
}) {
  const projectKey = options?.projectKey ?? 'KAN';
  const issues: SimulatedIssue[] = [];
  let seq = 1;
  let createCalls = 0;
  let linkCalls = 0;
  const linkTypes =
    options?.linkTypes ?? [
      { id: '10000', name: 'Relates', inward: 'relates to', outward: 'relates to' },
    ];

  const executor: JiraRequestExecutor = async (routeObj, init) => {
    const rawUrl = String((routeObj as { value?: unknown })?.value ?? routeObj);
    const method = init?.method ?? 'GET';

    if (method === 'GET' && rawUrl.includes(`/rest/api/3/project/${projectKey}`)) {
      if (options?.failProjectLookupStatus) {
        return jsonResponse(options.failProjectLookupStatus, { errorMessages: ['Not found'] });
      }
      return jsonResponse(200, {
        id: '10001',
        key: projectKey,
        name: `${projectKey} Sandbox`,
        ...(options?.issueTypes !== undefined ? { issueTypes: options.issueTypes } : {}),
      });
    }

    if (method === 'GET' && rawUrl.includes('/rest/api/3/issue/createmeta/')) {
      return jsonResponse(200, {
        issueTypes: options?.issueTypes ?? [],
      });
    }

    if (method === 'GET' && rawUrl.includes('/rest/api/3/issueLinkType')) {
      return jsonResponse(200, { issueLinkTypes: linkTypes });
    }

    if (
      rawUrl.includes('/rest/api/3/search/jql') &&
      (method === 'POST' || method === 'GET')
    ) {
      if (options?.simulateJqlLag) {
        return jsonResponse(200, { issues: [], isLast: true });
      }
      let jql = '';
      if (method === 'POST') {
        const body = JSON.parse(init?.body ?? '{}') as { jql?: string };
        jql = body.jql ?? '';
      } else {
        const url = new URL(`https://example.atlassian.net${rawUrl}`);
        jql = url.searchParams.get('jql') ?? '';
      }
      const labelMatch = /labels\s*=\s*"([^"]+)"/i.exec(jql);
      const filtered = labelMatch
        ? issues.filter((iss) => iss.labels.includes(labelMatch[1]))
        : issues;

      return jsonResponse(200, {
        issues: filtered.map((iss) => ({
          id: iss.id,
          key: iss.key,
          self: `https://example.atlassian.net/rest/api/3/issue/${iss.id}`,
          fields: {
            summary: iss.summary,
            project: { key: projectKey },
            description: {
              type: 'doc',
              version: 1,
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: iss.descriptionText }],
                },
              ],
            },
            issuetype: { name: iss.issueType },
            status: { name: 'To Do', statusCategory: { name: 'To Do' } },
            labels: iss.labels,
            components: [],
            fixVersions: [],
            updated: '2026-12-18T12:00:00.000Z',
            issuelinks: iss.links,
          },
        })),
        isLast: true,
      });
    }

    if (method === 'POST' && rawUrl.endsWith('/rest/api/3/issue')) {
      if (options?.createDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.createDelayMs));
      }
      createCalls += 1;
      if (options?.failCreateStatus) {
        return jsonResponse(options.failCreateStatus, {
          errorMessages: ['Forbidden: CREATE_ISSUES missing'],
        });
      }
      if (
        options?.failCreateWith400OnCall &&
        createCalls === options.failCreateWith400OnCall
      ) {
        return jsonResponse(400, {
          errorMessages: [],
          errors: {
            customfield_10042: 'Target Environment is required.',
          },
        });
      }
      if (options?.failCreateOnCall && createCalls === options.failCreateOnCall) {
        return jsonResponse(500, { errorMessages: ['Simulated server fault'] });
      }
      const payload = JSON.parse(init?.body ?? '{}') as {
        fields: {
          summary: string;
          description?: { content?: Array<{ content?: Array<{ text?: string }> }> };
          issuetype?: { name?: string; id?: string };
          labels?: string[];
        };
      };
      const id = String(20000 + seq);
      const key = `${projectKey}-${seq}`;
      seq += 1;
      const desc =
        payload.fields.description?.content?.[0]?.content?.[0]?.text ?? '';
      const resolvedTypeName =
        payload.fields.issuetype?.name ??
        options?.issueTypes?.find((t) => t.id === payload.fields.issuetype?.id)?.name ??
        'Task';
      issues.push({
        id,
        key,
        summary: payload.fields.summary,
        descriptionText: desc,
        issueType: resolvedTypeName,
        labels: payload.fields.labels ?? [],
        links: [],
      });
      return jsonResponse(201, {
        id,
        key,
        self: `https://example.atlassian.net/rest/api/3/issue/${id}`,
      });
    }

    if (method === 'POST' && rawUrl.endsWith('/rest/api/3/issueLink')) {
      linkCalls += 1;
      const payload = JSON.parse(init?.body ?? '{}') as {
        type: { name: string };
        inwardIssue: { key: string };
        outwardIssue: { key: string };
      };
      const outIss = issues.find((i) => i.key === payload.outwardIssue.key);
      const inIss = issues.find((i) => i.key === payload.inwardIssue.key);
      if (!outIss || !inIss) {
        return jsonResponse(404, { errorMessages: ['Issue not found'] });
      }
      const typeMeta = linkTypes.find((t) => t.name === payload.type.name) ?? {
        name: payload.type.name,
        inward: 'relates to',
        outward: 'relates to',
      };
      const linkId = String(50000 + linkCalls);
      outIss.links.push({
        id: linkId,
        type: {
          name: typeMeta.name,
          inward: typeMeta.inward,
          outward: typeMeta.outward,
        },
        inwardIssue: {
          id: inIss.id,
          key: inIss.key,
          fields: { summary: inIss.summary },
        },
      });
      inIss.links.push({
        id: linkId,
        type: {
          name: typeMeta.name,
          inward: typeMeta.inward,
          outward: typeMeta.outward,
        },
        outwardIssue: {
          id: outIss.id,
          key: outIss.key,
          fields: { summary: outIss.summary },
        },
      });
      return jsonResponse(201, {});
    }

    if (method === 'POST' && rawUrl.endsWith('/rest/api/3/issue/bulkfetch')) {
      const payload = JSON.parse(init?.body ?? '{}') as { issueIdsOrKeys?: string[] };
      const requested = payload.issueIdsOrKeys ?? [];
      const found = [];
      const errors = [];
      for (const idOrKey of requested) {
        const match = issues.find((i) => i.key === idOrKey || i.id === idOrKey);
        if (match) {
          found.push({ id: match.id, key: match.key });
        } else {
          errors.push({ issueIdOrKey: idOrKey, errorCode: 404, message: 'Not found' });
        }
      }
      return jsonResponse(200, { issues: found, issueErrors: errors });
    }

    return jsonResponse(404, { errorMessages: [`Unhandled mock route ${method} ${rawUrl}`] });
  };

  const jiraClient = new JiraIntegrationService(executor, {
    delayFn: async () => {},
  });

  return {
    jiraClient,
    issues,
    getCreateCalls: () => createCalls,
    getLinkCalls: () => linkCalls,
  };
}

describe('LiveSampleDataService & Sample Jira Seeder (Mocked)', () => {
  it('1. requires caller accountId (PERMISSION_DENIED when missing)', async () => {
    const { jiraClient } = createSimulatedJiraHarness();
    const service = new LiveSampleDataService(jiraClient);

    await expect(
      service.seedSampleProjectData({ projectKey: 'KAN' }, undefined)
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('2. validates projectKey format and handles Jira 404/403 permissions cleanly', async () => {
    const { jiraClient } = createSimulatedJiraHarness();
    const service = new LiveSampleDataService(jiraClient);

    await expect(
      service.seedSampleProjectData({ projectKey: 'bad key!' }, 'acct-user-1')
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    const missingProject = createSimulatedJiraHarness({
      projectKey: 'NOPE',
      failProjectLookupStatus: 404,
    });
    const serviceMissing = new LiveSampleDataService(missingProject.jiraClient);
    await expect(
      serviceMissing.seedSampleProjectData({ projectKey: 'NOPE' }, 'acct-user-1')
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const deniedCreate = createSimulatedJiraHarness({
      projectKey: 'LOCKED',
      failCreateStatus: 403,
    });
    const serviceDenied = new LiveSampleDataService(deniedCreate.jiraClient);
    await expect(
      serviceDenied.seedSampleProjectData({ projectKey: 'LOCKED' }, 'acct-user-1')
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('3. seeds 10 labeled sample issues (<= 12 cap) + links with explicit (sample data) markers', async () => {
    const harness = createSimulatedJiraHarness({ projectKey: 'KAN' });
    const service = new LiveSampleDataService(harness.jiraClient);

    const res = await service.seedSampleProjectData(
      { projectKey: 'kan' },
      'acct-engineer-1'
    );

    expect(res.project.key).toBe('KAN');
    expect(res.alreadyExisted).toBe(false);
    expect(res.createdIssueKeys).toHaveLength(10);
    expect(res.createdIssueKeys.length).toBeLessThanOrEqual(LIVE_SAMPLE_MAX_ISSUES);
    expect(res.reusedIssueKeys).toHaveLength(0);
    expect(res.rootIssueKey).toBe('KAN-1');
    const expectedLinkCount = LIVE_SAMPLE_ISSUE_BLUEPRINTS.reduce(
      (sum, bp) => sum + bp.linksToSuffixes.length,
      0
    );
    expect(res.linksCreatedCount).toBe(expectedLinkCount);
    expect(res.linksSkippedCount).toBe(0);
    expect(res.linkTypeUsed).toBe('Relates');
    expect(res.partialFailureError).toBeUndefined();

    expect(harness.issues.every((i) => i.summary.includes('(sample data)'))).toBe(true);
    const missingGapItem = harness.issues.find((i) =>
      i.labels.includes('partscope-sample-kan-08')
    );
    expect(missingGapItem?.descriptionText).toBe('TBD.');
  });

  it('4. is idempotent: second run reuses all 10 existing issues with zero createIssue writes', async () => {
    const harness = createSimulatedJiraHarness({ projectKey: 'KAN' });
    const service = new LiveSampleDataService(harness.jiraClient);

    const first = await service.seedSampleProjectData(
      { projectKey: 'KAN' },
      'acct-engineer-1'
    );
    expect(first.createdIssueKeys).toHaveLength(10);
    expect(harness.getCreateCalls()).toBe(10);

    const second = await service.seedSampleProjectData(
      { projectKey: 'KAN' },
      'acct-engineer-1'
    );
    expect(second.alreadyExisted).toBe(true);
    expect(second.createdIssueKeys).toHaveLength(0);
    expect(second.reusedIssueKeys).toHaveLength(10);
    expect(second.rootIssueKey).toBe('KAN-1');
    expect(second.linksCreatedCount).toBe(0);
    expect(harness.getCreateCalls()).toBe(10);
  });

  it('5. degrades gracefully when Jira has no issue link types configured', async () => {
    const harness = createSimulatedJiraHarness({
      projectKey: 'NOLINK',
      linkTypes: [],
    });
    const service = new LiveSampleDataService(harness.jiraClient);

    const res = await service.seedSampleProjectData(
      { projectKey: 'NOLINK' },
      'acct-engineer-1'
    );

    expect(res.createdIssueKeys).toHaveLength(10);
    const expectedLinkCount = LIVE_SAMPLE_ISSUE_BLUEPRINTS.reduce(
      (sum, bp) => sum + bp.linksToSuffixes.length,
      0
    );
    expect(res.linksCreatedCount).toBe(0);
    expect(res.linksSkippedCount).toBe(expectedLinkCount);
    expect(res.linkTypeUsed).toBeNull();
    expect(res.warnings.some((w) => w.includes('No suitable Jira issue link types'))).toBe(true);
  });

  it('6. stops cleanly on partial issue-creation failure and reports exact created keys without deleting', async () => {
    const harness = createSimulatedJiraHarness({
      projectKey: 'PARTIAL',
      failCreateOnCall: 4,
    });
    const service = new LiveSampleDataService(harness.jiraClient);

    const res = await service.seedSampleProjectData(
      { projectKey: 'PARTIAL' },
      'acct-engineer-1'
    );

    expect(res.createdIssueKeys).toEqual(['PARTIAL-1', 'PARTIAL-2', 'PARTIAL-3']);
    expect(harness.issues).toHaveLength(3);
    expect(res.partialFailureError).toContain('HTTP 500');
    expect(res.linksCreatedCount).toBe(0);
  });

  it('7. refuses to run if blueprint count exceeds hard cap of 12 issues', async () => {
    const harness = createSimulatedJiraHarness({ projectKey: 'CAP' });
    const oversizedBlueprints: LiveSampleBlueprint[] = [
      ...LIVE_SAMPLE_ISSUE_BLUEPRINTS,
      LIVE_SAMPLE_ISSUE_BLUEPRINTS[0],
      LIVE_SAMPLE_ISSUE_BLUEPRINTS[1],
      LIVE_SAMPLE_ISSUE_BLUEPRINTS[2],
    ];
    const service = new LiveSampleDataService(
      harness.jiraClient,
      new InMemoryStorageAdapter(),
      oversizedBlueprints
    );

    await expect(
      service.seedSampleProjectData({ projectKey: 'CAP' }, 'acct-engineer-1')
    ).rejects.toThrow(PartscopeError);
    expect(harness.getCreateCalls()).toBe(0);
  });

  it('8. JiraIntegrationService retries POST createIssue/createIssueLink ONLY on 429 and never on 500 or network errors', async () => {
    let create500Attempts = 0;
    const svc500 = new JiraIntegrationService(
      async () => {
        create500Attempts += 1;
        return jsonResponse(500, { errorMessages: ['Internal Server Error'] });
      },
      { delayFn: async () => {}, maxRetries: 2 }
    );
    await expect(
      svc500.createIssue({
        projectKey: 'KAN',
        summary: 'Test',
        description: 'Details',
        issueType: 'Task',
      })
    ).rejects.toMatchObject({ code: 'JIRA_API_ERROR' });
    expect(create500Attempts).toBe(1);

    let linkNetworkAttempts = 0;
    const svcNet = new JiraIntegrationService(
      async () => {
        linkNetworkAttempts += 1;
        throw new Error('ECONNRESET');
      },
      { delayFn: async () => {}, maxRetries: 2 }
    );
    await expect(
      svcNet.createIssueLink({
        typeName: 'Relates',
        outwardIssueKey: 'KAN-1',
        inwardIssueKey: 'KAN-2',
      })
    ).rejects.toMatchObject({ code: 'JIRA_API_ERROR' });
    expect(linkNetworkAttempts).toBe(1);

    let link429Attempts = 0;
    const svc429 = new JiraIntegrationService(
      async () => {
        link429Attempts += 1;
        if (link429Attempts === 1) {
          return jsonResponse(429, { errorMessages: ['Rate limited'] }, { 'retry-after': '0' });
        }
        return jsonResponse(201, {});
      },
      { delayFn: async () => {}, maxRetries: 2 }
    );
    await expect(
      svc429.createIssueLink({
        typeName: 'Relates',
        outwardIssueKey: 'KAN-1',
        inwardIssueKey: 'KAN-2',
      })
    ).resolves.toBeUndefined();
    expect(link429Attempts).toBe(2);
  });

  it('9. End-to-end: seed -> scan -> register LIVE change -> analyze -> Rovo answers cite MISSING gap', async () => {
    const harness = createSimulatedJiraHarness({ projectKey: 'KAN' });
    const storage = new InMemoryStorageAdapter();
    const container = createPartscopeContainer(storage, harness.jiraClient);
    const handlers = createPartscopeHandlers(container);
    const rovoHandlers = createRovoActionHandlers(container.rovoService);
    const context = { accountId: 'acct-demo-engineer' };

    const seedRes = await handlers[RESOLVER_OPERATIONS.SEED_LIVE_SAMPLE_DATA]({
      payload: { projectKey: 'KAN' },
      context,
    });
    expect(seedRes.ok).toBe(true);
    const seedData = seedRes.data as SeedLiveSampleDataResponse;
    expect(seedData.createdIssueKeys).toHaveLength(10);
    expect(seedData.rootIssueKey).toBe('KAN-1');

    const regRes = await handlers[RESOLVER_OPERATIONS.REGISTER_LIVE_CHANGE]({
      payload: {
        projectKey: 'KAN',
        changeReference: 'PCN-SAMPLE-BRK204',
        supplier: 'Apex Sample Systems',
        oldComponentId: seedData.rootIssueKey ?? 'KAN-1',
        proposedComponentId: 'BRK-204B',
        summary: 'Sample BRK-204 -> BRK-204B brake caliper change (sample data)',
      },
      context,
    });
    expect(regRes.ok).toBe(true);
    const change = (regRes.data as RegisterChangeResponse).change;

    const analyzeRes = await handlers[RESOLVER_OPERATIONS.ANALYZE_CHANGE]({
      payload: { changeId: change.id },
      context,
    });
    expect(analyzeRes.ok).toBe(true);
    const assessment = (analyzeRes.data as AnalyzeChangeResponse).assessment;
    expect(assessment.summaryCounts.totalFindings).toBeGreaterThanOrEqual(8);
    expect(assessment.summaryCounts.evidenceGapCount).toBeGreaterThanOrEqual(1);

    const rovoCtxRes = await rovoHandlers.getAssessment(
      { changeId: change.id },
      context
    );
    expect(rovoCtxRes.ok).toBe(true);
    const rovoCtx = rovoCtxRes.data as RovoContextInvestigation;
    expect(rovoCtx.mode).toBe('LIVE');
    expect(rovoCtx.projectKey).toBe('KAN');
    expect(rovoCtx.summary).toContain(change.id);
    expect(rovoCtx.summary).toContain('9 affected downstream');
    expect(rovoCtx.summary).toContain('Confirmed in Jira (explicit dependency link)');
    expect(rovoCtx.summary).toContain('A recorded Jira dependency relationship still needs engineering review.');
    expect(rovoCtx.evidenceGaps.some((g) => g.status === 'MISSING')).toBe(true);

    const rovoEvRes = await rovoHandlers.getEvidence(
      { changeId: change.id },
      context
    );
    expect(rovoEvRes.ok).toBe(true);
    const rovoEv = rovoEvRes.data as RovoEvidenceActionResponse;
    expect(rovoEv.gapSummary.missing).toBeGreaterThanOrEqual(1);
    expect(harness.getCreateCalls()).toBe(10);
  });

  it('10. JQL lag simulation: KVS marker prevents duplicates even when JQL search returns empty right after creation', async () => {
    const harness = createSimulatedJiraHarness({
      projectKey: 'LAG',
      simulateJqlLag: true,
    });
    const storage = new InMemoryStorageAdapter();
    const service = new LiveSampleDataService(harness.jiraClient, storage);

    const first = await service.seedSampleProjectData(
      { projectKey: 'LAG' },
      'acct-user-a'
    );
    expect(first.createdIssueKeys).toHaveLength(10);
    expect(harness.getCreateCalls()).toBe(10);

    // Different caller immediately retries while Jira JQL still lags (returns [])
    const second = await service.seedSampleProjectData(
      { projectKey: 'LAG' },
      'acct-user-b'
    );
    expect(second.alreadyExisted).toBe(true);
    expect(second.createdIssueKeys).toHaveLength(0);
    expect(second.reusedIssueKeys).toHaveLength(10);
    expect(harness.getCreateCalls()).toBe(10);
  });

  it('11. Server-side concurrency guard rejects rapid duplicate triggers with CONFLICT without duplicate writes', async () => {
    const harness = createSimulatedJiraHarness({
      projectKey: 'RACE',
      createDelayMs: 15,
    });
    const storage = new InMemoryStorageAdapter();
    const service = new LiveSampleDataService(harness.jiraClient, storage);

    const [p1, p2] = await Promise.allSettled([
      service.seedSampleProjectData({ projectKey: 'RACE' }, 'acct-user-1'),
      service.seedSampleProjectData({ projectKey: 'RACE' }, 'acct-user-1'),
    ]);

    const fulfilled = [p1, p2].filter((r) => r.status === 'fulfilled');
    const rejected = [p1, p2].filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      code: 'CONFLICT',
    });
    expect(harness.getCreateCalls()).toBe(10);
  });

  it('12. Discovers team-managed issue types via project metadata and rejects cleanly if none are usable', async () => {
    const teamManaged = createSimulatedJiraHarness({
      projectKey: 'TM',
      issueTypes: [
        { id: '10010', name: 'Work Item', subtask: false },
        { id: '10011', name: 'Subtask', subtask: true },
        { id: '10012', name: 'Epic', subtask: false, hierarchyLevel: 1 },
      ],
    });
    const tmService = new LiveSampleDataService(
      teamManaged.jiraClient,
      new InMemoryStorageAdapter()
    );
    const tmRes = await tmService.seedSampleProjectData(
      { projectKey: 'TM' },
      'acct-tm-1'
    );
    expect(tmRes.createdIssueKeys).toHaveLength(10);
    expect(teamManaged.issues.every((i) => i.issueType === 'Work Item')).toBe(true);
    expect(
      tmRes.warnings.some((w) => w.includes('Used project issue type "Work Item"'))
    ).toBe(true);

    const subtaskOnly = createSimulatedJiraHarness({
      projectKey: 'ONLYSUB',
      issueTypes: [{ id: '10099', name: 'Sub-task', subtask: true }],
    });
    const noTypeService = new LiveSampleDataService(
      subtaskOnly.jiraClient,
      new InMemoryStorageAdapter()
    );
    await expect(
      noTypeService.seedSampleProjectData({ projectKey: 'ONLYSUB' }, 'acct-tm-1')
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(subtaskOnly.getCreateCalls()).toBe(0);
  });

  it('13. Handles HTTP 400 required-field errors clearly without retrying or creating further issues', async () => {
    const blockedFirst = createSimulatedJiraHarness({
      projectKey: 'REQFIRST',
      failCreateWith400OnCall: 1,
    });
    const firstSvc = new LiveSampleDataService(
      blockedFirst.jiraClient,
      new InMemoryStorageAdapter()
    );
    await expect(
      firstSvc.seedSampleProjectData({ projectKey: 'REQFIRST' }, 'acct-1')
    ).rejects.toThrow(/customfield_10042: Target Environment is required/);
    expect(blockedFirst.getCreateCalls()).toBe(1);

    const blockedMid = createSimulatedJiraHarness({
      projectKey: 'REQMID',
      failCreateWith400OnCall: 3,
    });
    const midSvc = new LiveSampleDataService(
      blockedMid.jiraClient,
      new InMemoryStorageAdapter()
    );
    const midRes = await midSvc.seedSampleProjectData(
      { projectKey: 'REQMID' },
      'acct-1'
    );
    expect(midRes.createdIssueKeys).toEqual(['REQMID-1', 'REQMID-2']);
    expect(midRes.partialFailureError).toContain(
      'customfield_10042: Target Environment is required'
    );
    expect(blockedMid.getCreateCalls()).toBe(3);
  });
});
