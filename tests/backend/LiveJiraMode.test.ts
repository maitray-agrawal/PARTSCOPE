import { route } from '@forge/api';
import { describe, expect, it } from 'vitest';
import { PartscopeError } from '../../src/backend/errors';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import { createPartscopeContainer, createPartscopeHandlers } from '../../src/backend/resolvers/partscopeResolver';
import {
  FORGE_KVS_RAW_LIMIT_BYTES,
  SAFE_ASSESSMENT_KVS_MAX_BYTES,
} from '../../src/backend/services/AssessmentService';
import {
  JiraIntegrationService,
  type JiraClient,
  type JiraHttpResponse,
} from '../../src/backend/services/JiraIntegrationService';
import { LiveProjectService } from '../../src/backend/services/LiveProjectService';
import {
  DependencyDatasetValidator,
  ImpactEngine,
  buildImpactSummaryReport,
} from '../../src/engine/index';
import { RESOLVER_OPERATIONS } from '../../src/shared/constants';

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

function makeRawJiraIssue(params: {
  id: string;
  key: string;
  summary: string;
  description?: unknown;
  issueType?: string;
  status?: string;
  statusCategory?: string;
  components?: string[];
  labels?: string[];
  fixVersions?: string[];
  updated?: string;
  links?: unknown[];
}) {
  return {
    id: params.id,
    key: params.key,
    self: `https://example.atlassian.net/rest/api/3/issue/${params.id}`,
    fields: {
      summary: params.summary,
      description: params.description ?? null,
      issuetype: { name: params.issueType ?? 'Task' },
      status: {
        name: params.status ?? 'In Progress',
        statusCategory: { key: params.statusCategory ?? 'indeterminate' },
      },
      priority: { name: 'High' },
      components: (params.components ?? []).map((name) => ({ name })),
      labels: params.labels ?? [],
      fixVersions: (params.fixVersions ?? []).map((name) => ({ name })),
      updated: params.updated ?? '2026-12-10T10:00:00.000Z',
      issuelinks: params.links ?? [],
      project: { key: params.key.split('-')[0] },
    },
  };
}

describe('JiraIntegrationService — Live Project Read & Retry Hardening', () => {
  it('retries HTTP 429 using Retry-After header and paginates project list', async () => {
    const waited: number[] = [];
    let callCount = 0;

    const service = new JiraIntegrationService(
      async (path) => {
        callCount += 1;
        const routeStr =
          typeof (path as { value?: unknown })?.value === 'string'
            ? ((path as { value: string }).value)
            : String(path);
        if (callCount === 1) {
          return jsonResponse(429, 'Rate limited', { 'Retry-After': '2' });
        }
        if (routeStr.includes('startAt=0')) {
          return jsonResponse(200, {
            isLast: false,
            values: [{ id: '1', key: 'AUTO', name: 'Automotive Chassis' }],
          });
        }
        return jsonResponse(200, {
          isLast: true,
          values: [{ id: '2', key: 'PSQA', name: 'PARTSCOPE QA' }],
        });
      },
      {
        delayFn: async (ms) => {
          waited.push(ms);
        },
      }
    );

    const projects = await service.listProjects();
    expect(waited).toEqual([2000]);
    expect(projects).toEqual([
      { id: '1', key: 'AUTO', name: 'Automotive Chassis' },
      { id: '2', key: 'PSQA', name: 'PARTSCOPE QA' },
    ]);
  });

  it('paginates /rest/api/3/search/jql via nextPageToken, parses ADF descriptions, and enforces maxIssues truncation', async () => {
    const requestedTokens: Array<string | undefined> = [];

    const service = new JiraIntegrationService(async (path, init) => {
      expect(String(path)).toBe(String(route`/rest/api/3/search/jql`));
      const body = JSON.parse(init.body ?? '{}') as {
        nextPageToken?: string;
        maxResults?: number;
      };
      requestedTokens.push(body.nextPageToken);

      if (!body.nextPageToken) {
        return jsonResponse(200, {
          nextPageToken: 'cursor-page-2',
          isLast: false,
          issues: [
            makeRawJiraIssue({
              id: '101',
              key: 'PSQA-1',
              summary: 'Replace regulator P-204',
              description: {
                type: 'doc',
                version: 1,
                content: [
                  {
                    type: 'paragraph',
                    content: [{ type: 'text', text: 'Supplier notice for P-204 replacement testing.' }],
                  },
                ],
              },
              components: ['Powertrain'],
              labels: ['ecn'],
            }),
            makeRawJiraIssue({
              id: '102',
              key: 'PSQA-2',
              summary: 'Thermal validation for Sedan Variant',
              description: 'Execute bench verification for P-204.',
              issueType: 'Validation Task',
            }),
          ],
        });
      }

      return jsonResponse(200, {
        nextPageToken: 'cursor-page-3',
        isLast: false,
        issues: [
          makeRawJiraIssue({
            id: '103',
            key: 'PSQA-3',
            summary: 'Fleet Van impact review',
          }),
          makeRawJiraIssue({
            id: '104',
            key: 'PSQA-4',
            summary: 'Should be skipped by cap',
          }),
        ],
      });
    });

    const result = await service.fetchProjectIssuesPaginated('PSQA', {
      maxIssues: 3,
    });

    expect(requestedTokens).toEqual([undefined, 'cursor-page-2']);
    expect(result.pagesFetched).toBe(2);
    expect(result.issues.map((i) => i.key)).toEqual(['PSQA-1', 'PSQA-2', 'PSQA-3']);
    expect(result.issues[0].descriptionText).toContain('Supplier notice for P-204');
    expect(result.truncated).toBe(true);
    expect(result.warnings.some((w) => w.includes('3-issue cap'))).toBe(true);
  });

  it('maps 401/403 to PERMISSION_DENIED and 404 to NOT_FOUND and tolerates malformed subfields', async () => {
    const permService = new JiraIntegrationService(async () =>
      jsonResponse(403, 'Forbidden')
    );
    await expect(permService.listProjects()).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    await expect(permService.fetchProjectIssuesPaginated('PSQA')).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });

    const notFoundService = new JiraIntegrationService(async () =>
      jsonResponse(404, 'Not found')
    );
    await expect(notFoundService.fetchProjectIssuesPaginated('MISSING')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });

    const badPayloadService = new JiraIntegrationService(async () =>
      jsonResponse(200, { unexpected: true })
    );
    await expect(badPayloadService.fetchProjectIssuesPaginated('PSQA')).rejects.toMatchObject({
      code: 'JIRA_API_ERROR',
    });

    const quirkyService = new JiraIntegrationService(async () =>
      jsonResponse(200, {
        isLast: true,
        issues: [
          'not-an-object',
          { id: '200', key: '', fields: {} },
          {
            id: '201',
            key: 'PSQA-10',
            self: 'https://example.atlassian.net/rest/api/3/issue/201',
            fields: {
              summary: 'Valid core ticket',
              components: null,
              labels: ['ok', 123],
              issuelinks: 'corrupt-non-array',
              updated: 'not-a-date',
            },
          },
        ],
      })
    );

    const parsed = await quirkyService.fetchProjectIssuesPaginated('PSQA');
    expect(parsed.issues).toHaveLength(1);
    expect(parsed.issues[0].key).toBe('PSQA-10');
    expect(parsed.warnings.length).toBeGreaterThanOrEqual(2);
  });
});

describe('LiveProjectService & Resolver — Graph Traversal, Edge Cases, KVS Isolation & Rovo', () => {
  function createRichJiraMock(): JiraClient & {
    getScanCalls: (projectKey: string) => number;
  } {
    const scanCalls = new Map<string, number>();

    const projects: Record<
      string,
      {
        id: string;
        key: string;
        name: string;
        issues: ReturnType<typeof makeRawJiraIssue>[];
      }
    > = {
      AUTO: {
        id: '100',
        key: 'AUTO',
        name: 'Automotive ECN Live',
        issues: [
          makeRawJiraIssue({
            id: '1001',
            key: 'AUTO-1',
            summary: 'ECN Replace voltage module BRK-204 with BRK-204B',
            description:
              'Approved engineering change notice for BRK-204 discontinuation and drop-in test scope.',
            issueType: 'Task',
            status: 'Approved',
            statusCategory: 'done',
            components: ['Braking'],
            labels: ['safety-critical'],
            fixVersions: ['MY2027'],
            updated: '2026-12-15T12:00:00.000Z',
            links: [
              {
                id: 'lnk-1',
                type: { name: 'Blocks', outward: 'blocks', inward: 'is blocked by' },
                outwardIssue: {
                  key: 'AUTO-2',
                  self: 'https://example.atlassian.net/rest/api/3/issue/1002',
                  fields: { summary: 'Validation DVP Bench Spec', status: { name: 'Open' } },
                },
              },
              {
                id: 'lnk-2',
                type: { name: 'Relates', outward: 'relates to', inward: 'relates to' },
                outwardIssue: {
                  key: 'EXT-99',
                  self: 'https://example.atlassian.net/rest/api/3/issue/9999',
                  fields: { summary: 'External Tier-1 Spec', status: { name: 'Open' } },
                },
              },
            ],
          }),
          makeRawJiraIssue({
            id: '1002',
            key: 'AUTO-2',
            summary: 'Validation procedure DVP for EV Sedan Platform',
            description:
              'Detailed validation bench report for braking actuation under thermal load.',
            issueType: 'Validation Task',
            status: 'Done',
            statusCategory: 'done',
            components: ['Braking'],
            updated: '2026-11-01T08:00:00.000Z', // Older than AUTO-1 -> OUTDATED
            links: [
              {
                id: 'lnk-3',
                type: { name: 'Tests', outward: 'tests', inward: 'tested by' },
                outwardIssue: {
                  key: 'AUTO-3',
                  self: 'https://example.atlassian.net/rest/api/3/issue/1003',
                  fields: { summary: 'Vehicle Variant Sedan', status: { name: 'In Progress' } },
                },
              },
            ],
          }),
          makeRawJiraIssue({
            id: '1003',
            key: 'AUTO-3',
            summary: 'EV Sedan Variant Brake Harness Assembly',
            description: '', // empty description -> MISSING evidence
            issueType: 'Story',
            status: 'In Progress',
            statusCategory: 'indeterminate',
            updated: '2026-12-16T08:00:00.000Z',
            links: [
              {
                id: 'lnk-cycle',
                type: { name: 'Relates', outward: 'relates to', inward: 'relates to' },
                outwardIssue: {
                  key: 'AUTO-1', // cycle back to AUTO-1!
                  self: 'https://example.atlassian.net/rest/api/3/issue/1001',
                },
              },
              {
                id: 'lnk-deep',
                type: { name: 'Blocks', outward: 'blocks', inward: 'is blocked by' },
                outwardIssue: {
                  key: 'AUTO-5',
                  self: 'https://example.atlassian.net/rest/api/3/issue/1005',
                },
              },
            ],
          }),
          makeRawJiraIssue({
            id: '1004',
            key: 'AUTO-4',
            summary: 'Quality defect investigation for BRK-204 drift',
            description: 'Active quality investigation contradicting release readiness of Braking unit.',
            issueType: 'Bug',
            status: 'Blocked',
            statusCategory: 'indeterminate',
            components: ['Braking'], // Conflicts with AUTO-1 / AUTO-2 Done!
            labels: ['safety-critical'],
            updated: '2026-12-17T08:00:00.000Z',
          }),
          makeRawJiraIssue({
            id: '1005',
            key: 'AUTO-5',
            summary: 'Deep Tier-3 Packaging Specification',
            description: 'Packaging spec linked at depth 3 from AUTO-1.',
            issueType: 'Specification',
            status: 'Open',
            statusCategory: 'new',
            updated: '2026-12-16T10:00:00.000Z',
          }),
        ],
      },
      EMPTY: {
        id: '200',
        key: 'EMPTY',
        name: 'Unlinked Sandbox',
        issues: [
          makeRawJiraIssue({
            id: '2001',
            key: 'EMPTY-1',
            summary: 'Standalone part SOL-100 ticket with zero links',
            description: 'Isolated issue without links or shared components.',
          }),
        ],
      },
    };

    const rawToRecord = (projKey: string, r: ReturnType<typeof makeRawJiraIssue>) => ({
      id: r.id,
      key: r.key,
      summary: r.fields.summary,
      descriptionText: typeof r.fields.description === 'string' ? r.fields.description : '',
      issueType: r.fields.issuetype.name,
      status: r.fields.status.name,
      statusCategory: r.fields.status.statusCategory.key,
      priority: r.fields.priority.name,
      components: r.fields.components.map((c) => c.name),
      labels: r.fields.labels,
      fixVersions: r.fields.fixVersions.map((v) => v.name),
      updated: r.fields.updated,
      url: `https://example.atlassian.net/browse/${r.key}`,
      links: (r.fields.issuelinks as Array<Record<string, unknown>>).flatMap((l) => {
        const out = l.outwardIssue as { key: string; fields?: { summary?: string; status?: { name?: string } } } | undefined;
        if (!out) return [];
        const t = l.type as { name?: string; outward?: string } | undefined;
        return [
          {
            id: String(l.id ?? ''),
            typeName: t?.name ?? 'Relates',
            direction: 'outward' as const,
            linkLabel: t?.outward ?? 'relates to',
            targetKey: out.key,
            targetSummary: out.fields?.summary,
            targetStatus: out.fields?.status?.name,
            targetUrl: `https://example.atlassian.net/browse/${out.key}`,
          },
        ];
      }),
      projKey,
    });

    return {
      getScanCalls: (projectKey: string) => scanCalls.get(projectKey) ?? 0,
      createIssue: async (input) => ({
        id: '999',
        key: `${input.projectKey}-999`,
        url: `https://example.atlassian.net/browse/${input.projectKey}-999`,
      }),
      findIssuesByLabel: async () => [],
      listProjects: async () =>
        Object.values(projects).map(({ id, key, name }) => ({ id, key, name })),
      verifyProject: async (projectKey) => {
        const found = projects[projectKey.toUpperCase()];
        if (!found) {
          throw Object.assign(new Error('Project not found'), { code: 'NOT_FOUND' });
        }
        return { id: found.id, key: found.key, name: found.name };
      },
      fetchProjectIssuesPaginated: async (projectKey) => {
        const upper = projectKey.toUpperCase();
        scanCalls.set(upper, (scanCalls.get(upper) ?? 0) + 1);
        const found = projects[upper];
        if (!found) {
          throw Object.assign(new Error('Not found'), { code: 'NOT_FOUND' });
        }
        return {
          issues: found.issues.map((raw) => rawToRecord(upper, raw)),
          truncated: false,
          warnings: [],
          pagesFetched: 1,
        };
      },
    };
  }

  it('derives CONFIRMED, POTENTIAL, UNKNOWN and MISSING/OUTDATED/CONFLICTING evidence with clickable citations, handles cycles & maxDepth, and serves LIVE data in Rovo', async () => {
    const storage = new InMemoryStorageAdapter();
    const jira = createRichJiraMock();
    const container = createPartscopeContainer(storage, jira);
    const handlers = createPartscopeHandlers(container);

    // Step 1: List projects
    const listRes = await handlers[RESOLVER_OPERATIONS.LIST_PROJECTS]({
      payload: {},
      context: { extension: { project: { key: 'AUTO' } } },
    });
    expect(listRes.ok).toBe(true);
    expect(listRes.data?.hostProjectKey).toBe('AUTO');
    expect(listRes.data?.projects.map((p) => p.key)).toEqual(['AUTO', 'EMPTY']);

    // Step 2: Scan AUTO and verify caller-scoped cache hit vs forceRefresh & cross-project isolation
    const scan1 = await handlers[RESOLVER_OPERATIONS.SCAN_LIVE_PROJECT]({
      payload: { projectKey: 'AUTO' },
      context: { accountId: 'eng-live-1' },
    });
    expect(scan1.ok).toBe(true);
    expect(scan1.data?.cacheHit).toBe(false);
    expect(scan1.data?.issueCount).toBe(5);
    expect(scan1.data?.candidates.some((c) => c.code === 'BRK-204')).toBe(true);

    const scan2 = await handlers[RESOLVER_OPERATIONS.SCAN_LIVE_PROJECT]({
      payload: { projectKey: 'AUTO' },
      context: { accountId: 'eng-live-1' },
    });
    expect(scan2.ok).toBe(true);
    expect(scan2.data?.cacheHit).toBe(true);
    expect(jira.getScanCalls('AUTO')).toBe(1);

    // Cross-project scan of EMPTY must not disturb AUTO cache
    const emptyScan = await handlers[RESOLVER_OPERATIONS.SCAN_LIVE_PROJECT]({
      payload: { projectKey: 'EMPTY' },
    });
    expect(emptyScan.ok).toBe(true);
    expect(emptyScan.data?.issueCount).toBe(1);
    expect(jira.getScanCalls('EMPTY')).toBe(1);

    // Invalid regex rejected cleanly
    const badRegex = await handlers[RESOLVER_OPERATIONS.SCAN_LIVE_PROJECT]({
      payload: { projectKey: 'AUTO', partNumberPattern: '[unclosed(' },
    });
    expect(badRegex.ok).toBe(false);
    expect(badRegex.error?.code).toBe('VALIDATION_ERROR');

    // Register LIVE change on AUTO-1 bounded to maxDepth = 2 (should exclude depth 3 AUTO-5)
    const regLive = await handlers[RESOLVER_OPERATIONS.REGISTER_LIVE_CHANGE]({
      payload: {
        projectKey: 'AUTO',
        changeReference: 'ECN-AUTO-2026-01',
        supplier: 'Brembo Synthetic',
        oldComponentId: 'AUTO-1',
        proposedComponentId: 'BRK-204B-NEW',
        summary: 'Live Jira analysis for BRK-204 change',
        maxDepth: 2,
      },
      context: { accountId: 'eng-live-1' },
    });
    expect(regLive.ok).toBe(true);
    expect(regLive.data?.change.mode).toBe('LIVE');
    expect(regLive.data?.change.projectKey).toBe('AUTO');

    const analyzed = await handlers[RESOLVER_OPERATIONS.ANALYZE_CHANGE]({
      payload: { changeId: regLive.data!.change.id },
    });
    expect(analyzed.ok).toBe(true);
    const asm = analyzed.data!.assessment;
    expect(asm.mode).toBe('LIVE');
    expect(asm.projectKey).toBe('AUTO');

    const byCode = new Map(asm.findings.map((f) => [f.node.code, f]));
    // Explicit Jira issuelink AUTO-1 -> AUTO-2 = CONFIRMED
    expect(byCode.get('AUTO-2')?.classification).toBe('CONFIRMED');
    expect(byCode.get('AUTO-2')?.evidenceStatusSummary).toBe('CONFLICTING'); // Braking component conflict + older date
    // External unscanned link AUTO-1 -> EXT-99 = UNKNOWN + MISSING
    expect(byCode.get('EXT-99')?.classification).toBe('UNKNOWN');
    expect(byCode.get('EXT-99')?.evidenceStatusSummary).toBe('MISSING');
    // Shared component/label AUTO-4 without explicit link = POTENTIAL
    expect(byCode.get('AUTO-4')?.classification).toBe('POTENTIAL');
    expect(byCode.get('AUTO-4')?.evidenceStatusSummary).toBe('CONFLICTING');
    // Depth 2 AUTO-3 reached with cycle back to AUTO-1 prevented & empty description -> EV-JIRA-AUTO-3 is MISSING
    expect(byCode.get('AUTO-3')?.depth).toBe(2);
    expect(asm.evidence.find((e) => e.id === 'EV-JIRA-AUTO-3')?.status).toBe('MISSING');
    expect(byCode.get('AUTO-3')?.evidenceStatusSummary).toBe('CONFLICTING');
    // Depth 3 AUTO-5 omitted by maxDepth: 2
    expect(byCode.has('AUTO-5')).toBe(false);
    expect(asm.warnings.some((w) => w.includes('max depth 2'))).toBe(true);

    // Re-running with maxDepth: 5 reaches AUTO-5 at depth 3 and prevents AUTO-3 -> AUTO-1 cycle
    const deepReg = await handlers[RESOLVER_OPERATIONS.REGISTER_LIVE_CHANGE]({
      payload: {
        projectKey: 'AUTO',
        changeReference: 'ECN-AUTO-2026-02',
        supplier: 'Brembo Synthetic',
        oldComponentId: 'AUTO-1',
        proposedComponentId: 'BRK-204B-DEEP',
        summary: 'Deep traversal + cycle test',
        maxDepth: 5,
      },
    });
    const deepAnalysis = await handlers[RESOLVER_OPERATIONS.ANALYZE_CHANGE]({
      payload: { changeId: deepReg.data!.change.id },
    });
    expect(
      deepAnalysis.data?.assessment.findings.some((f) => f.node.code === 'AUTO-5')
    ).toBe(true);
    expect(
      deepAnalysis.data?.assessment.warnings.some((w) =>
        w.includes('Cycle detected and prevented')
      )
    ).toBe(true);

    // Every Jira evidence citation must carry a clickable browse URL
    const auto2Ev = asm.evidence.find((e) => e.id === 'EV-JIRA-AUTO-2');
    expect(auto2Ev?.url).toBe('https://example.atlassian.net/browse/AUTO-2');

    // Computed ImpactSummary & prioritized queue check
    const summary = buildImpactSummaryReport(asm);
    expect(summary.mode).toBe('LIVE');
    expect(summary.projectKey).toBe('AUTO');
    expect(summary.needsHumanReviewFirst.length).toBeGreaterThan(0);

    // Rovo investigation must surface LIVE findings & citations
    const rovoCtx = await handlers[RESOLVER_OPERATIONS.INVESTIGATE_WITH_ROVO]({
      payload: { changeId: regLive.data!.change.id },
      context: { accountId: 'acct-tester' },
    });
    expect(rovoCtx.ok).toBe(true);
    expect(rovoCtx.data?.allFindings.some((f) => f.code === 'AUTO-2')).toBe(true);
    expect(
      rovoCtx.data?.evidenceSources.some(
        (ev) => ev.url === 'https://example.atlassian.net/browse/AUTO-2'
      )
    ).toBe(true);

    // Zero links project handles empty impact cleanly without failing
    const emptyChange = await handlers[RESOLVER_OPERATIONS.REGISTER_LIVE_CHANGE]({
      payload: {
        projectKey: 'EMPTY',
        changeReference: 'ECN-EMPTY-1',
        supplier: 'Isolated Supplier',
        oldComponentId: 'EMPTY-1',
        proposedComponentId: 'SOL-101',
        summary: 'Test 0-links isolated ticket',
      },
    });
    expect(emptyChange.ok).toBe(true);
    const emptyAnalysis = await handlers[RESOLVER_OPERATIONS.ANALYZE_CHANGE]({
      payload: { changeId: emptyChange.data!.change.id },
    });
    expect(emptyAnalysis.ok).toBe(true);
    expect(emptyAnalysis.data?.assessment.findings).toEqual([]);

    // DEMO mode (P-999 -> P-999B) still works independently alongside LIVE mode
    const demoReg = await handlers[RESOLVER_OPERATIONS.REGISTER_CHANGE]({
      payload: {
        changeReference: 'SCN-DEMO-999',
        supplier: 'Demo Supplier',
        oldComponentId: 'P-999',
        proposedComponentId: 'P-999B',
        summary: 'No-impact demo preset',
        mode: 'DEMO',
      },
    });
    expect(demoReg.ok).toBe(true);
    expect(demoReg.data?.change.mode).toBe('DEMO');
    const demoAnalysis = await handlers[RESOLVER_OPERATIONS.ANALYZE_CHANGE]({
      payload: { changeId: demoReg.data!.change.id },
    });
    expect(demoAnalysis.ok).toBe(true);
    expect(demoAnalysis.data?.assessment.mode).toBe('DEMO');
    expect(demoAnalysis.data?.assessment.findings).toEqual([]);
  });

  it('handles 500+ issue scale project sharing a common label cleanly without traversal explosion', async () => {
    const storage = new InMemoryStorageAdapter();
    const bulkIssues = Array.from({ length: 500 }, (_, idx) => ({
      id: String(5000 + idx),
      key: `BULK-${idx + 1}`,
      summary: `Bulk assembly item ${idx + 1} referencing PN-900`,
      descriptionText: `Engineering spec for item ${idx + 1} with shared label.`,
      issueType: 'Task',
      status: 'In Progress',
      statusCategory: 'indeterminate',
      components: ['Powertrain'],
      labels: ['shared-bulk-program'],
      fixVersions: ['2027.1'],
      updated: '2026-12-10T00:00:00.000Z',
      url: `https://example.atlassian.net/browse/BULK-${idx + 1}`,
      links:
        idx === 0
          ? [
              {
                typeName: 'Blocks',
                direction: 'outward' as const,
                linkLabel: 'blocks',
                targetKey: 'BULK-2',
              },
            ]
          : [],
    }));

    const jira: JiraClient = {
      createIssue: async () => ({ id: '1', key: 'BULK-999', url: null }),
      findIssuesByLabel: async () => [],
      verifyProject: async () => ({ id: '50', key: 'BULK', name: 'Bulk Project' }),
      fetchProjectIssuesPaginated: async () => ({
        issues: bulkIssues,
        truncated: true,
        warnings: ['Project scan reached the configured 500-issue cap.'],
        pagesFetched: 5,
      }),
    };

    const liveService = new LiveProjectService(storage, jira);
    const prepared = await liveService.prepareLiveAssessmentInput({
      projectKey: 'BULK',
      oldComponentId: 'BULK-1',
    });

    const validation = new DependencyDatasetValidator().validate(prepared.dataset);
    expect(validation.valid).toBe(true);

    const traversal = new ImpactEngine().traverse(
      prepared.dataset,
      prepared.rootComponent.id,
      { maxDepth: 4 }
    );
    expect(traversal.findings).toHaveLength(499);
    const direct = traversal.findings.find((f) => f.node.code === 'BULK-2');
    expect(direct?.classification).toBe('CONFIRMED');
    const shared = traversal.findings.find((f) => f.node.code === 'BULK-350');
    expect(shared?.classification).toBe('POTENTIAL');

    // F-04: End-to-end 500-issue persistence through resolver must stay safely under Forge KVS 240 KiB limit
    // while preserving a clear compaction warning and accurate aggregate summaryCounts.
    const verboseBulkIssues = bulkIssues.map((issue, idx) => ({
      ...issue,
      summary: `Bulk assembly item ${idx + 1} referencing PN-900 with detailed supplier BOM qualification specification`,
      descriptionText: `${'Engineering traceability details for component verification. '.repeat(8)}Item #${idx + 1}.`,
    }));
    const verboseJira: JiraClient = {
      ...jira,
      fetchProjectIssuesPaginated: async () => ({
        issues: verboseBulkIssues,
        truncated: true,
        warnings: ['Project scan reached the configured 500-issue cap.'],
        pagesFetched: 5,
      }),
    };
    const bulkStorage = new InMemoryStorageAdapter();
    const bulkHandlers = createPartscopeHandlers(
      createPartscopeContainer(bulkStorage, verboseJira)
    );
    const bulkReg = await bulkHandlers[RESOLVER_OPERATIONS.REGISTER_LIVE_CHANGE]({
      payload: {
        projectKey: 'BULK',
        changeReference: 'ECN-BULK-500',
        supplier: 'Bulk Supplier',
        oldComponentId: 'BULK-1',
        proposedComponentId: 'PN-900B',
        summary: '500-issue scale KVS budget check',
      },
      context: { accountId: 'eng-bulk-1' },
    });
    expect(bulkReg.ok).toBe(true);
    const bulkAnalyze = await bulkHandlers[RESOLVER_OPERATIONS.ANALYZE_CHANGE]({
      payload: { changeId: bulkReg.data!.change.id },
      context: { accountId: 'eng-bulk-1' },
    });
    expect(bulkAnalyze.ok).toBe(true);

    const savedAssessment = await bulkStorage.get(
      `assessment:${bulkReg.data!.change.id}`
    );
    expect(savedAssessment).toBeDefined();
    const serializedBytes = Buffer.byteLength(JSON.stringify(savedAssessment), 'utf8');
    expect(serializedBytes).toBeLessThanOrEqual(SAFE_ASSESSMENT_KVS_MAX_BYTES);
    expect(serializedBytes).toBeLessThan(FORGE_KVS_RAW_LIMIT_BYTES);
    expect(bulkAnalyze.data?.assessment.summaryCounts.totalFindings).toBe(499);
    expect(
      bulkAnalyze.data?.assessment.warnings.some((w) =>
        w.includes('Persisted assessment compacted')
      )
    ).toBe(true);
    expect(bulkAnalyze.data?.assessment.findings.length).toBeGreaterThan(0);
    expect(bulkAnalyze.data?.assessment.findings.length).toBeLessThan(499);
  });

  it('F-03: scopes live cache per caller hash, bypasses cache when accountId is absent, and re-verifies caller Jira project access across persisted LIVE reads', async () => {
    const storage = new InMemoryStorageAdapter();
    let currentCaller: 'alice' | 'bob' = 'alice';
    let scanCalls = 0;

    const aliceIssues = [
      {
        id: '7001',
        key: 'SEC-1',
        summary: 'Confidential brake actuator BRK-701',
        descriptionText: 'Sensitive supplier specification for SEC-1.',
        issueType: 'Story',
        status: 'In Progress',
        statusCategory: 'indeterminate',
        priority: 'High',
        components: ['Braking'],
        labels: ['confidential'],
        fixVersions: [],
        updated: '2026-12-10T00:00:00.000Z',
        url: 'https://example.atlassian.net/browse/SEC-1',
        links: [
          {
            id: 'lnk-sec-1',
            typeName: 'Blocks',
            direction: 'outward' as const,
            linkLabel: 'blocks',
            targetKey: 'SEC-2',
            targetUrl: 'https://example.atlassian.net/browse/SEC-2',
          },
        ],
      },
      {
        id: '7002',
        key: 'SEC-2',
        summary: 'Validation procedure SEC-2',
        descriptionText: '',
        issueType: 'Validation Task',
        status: 'Open',
        statusCategory: 'new',
        priority: 'Medium',
        components: ['Braking'],
        labels: [],
        fixVersions: [],
        updated: '2026-12-09T00:00:00.000Z',
        url: 'https://example.atlassian.net/browse/SEC-2',
        links: [],
      },
    ];

    const jira: JiraClient = {
      createIssue: async () => ({ id: '1', key: 'SEC-99', url: null }),
      findIssuesByLabel: async () => [],
      verifyProject: async (projectKey) => {
        if (projectKey === 'SEC' && currentCaller === 'bob') {
          throw new PartscopeError('PERMISSION_DENIED', 'Forbidden for Bob');
        }
        return { id: '70', key: projectKey, name: 'Restricted Project' };
      },
      fetchProjectIssuesPaginated: async () => {
        scanCalls += 1;
        return {
          issues: aliceIssues,
          truncated: false,
          warnings: [],
          pagesFetched: 1,
        };
      },
    };

    const container = createPartscopeContainer(storage, jira);
    const handlers = createPartscopeHandlers(container);

    // 1) Missing accountId must bypass cache completely (never read or write shared cache).
    const anon1 = await handlers[RESOLVER_OPERATIONS.SCAN_LIVE_PROJECT]({
      payload: { projectKey: 'SEC' },
    });
    const anon2 = await handlers[RESOLVER_OPERATIONS.SCAN_LIVE_PROJECT]({
      payload: { projectKey: 'SEC' },
    });
    expect(anon1.ok && anon1.data?.cacheHit).toBe(false);
    expect(anon2.ok && anon2.data?.cacheHit).toBe(false);
    expect(scanCalls).toBe(2);
    expect(await storage.queryPrefix('live-project:')).toHaveLength(0);

    // 2) Caller with accountId gets a non-PII hashed cache key isolated to that caller.
    const aliceScan1 = await handlers[RESOLVER_OPERATIONS.SCAN_LIVE_PROJECT]({
      payload: { projectKey: 'SEC' },
      context: { accountId: 'acct-alice-pii-secret' },
    });
    const aliceScan2 = await handlers[RESOLVER_OPERATIONS.SCAN_LIVE_PROJECT]({
      payload: { projectKey: 'SEC' },
      context: { accountId: 'acct-alice-pii-secret' },
    });
    expect(aliceScan1.ok && aliceScan1.data?.cacheHit).toBe(false);
    expect(aliceScan2.ok && aliceScan2.data?.cacheHit).toBe(true);
    expect(scanCalls).toBe(3);

    const cacheEntries = await storage.queryPrefix('live-project:');
    expect(cacheEntries).toHaveLength(1);
    expect(cacheEntries[0].key).toMatch(/^live-project:SEC:[0-9a-f]{16}$/);
    expect(cacheEntries[0].key).not.toContain('acct-alice-pii-secret');
    expect(JSON.stringify(cacheEntries[0].value)).not.toContain('acct-alice-pii-secret');

    // A second authorized caller must NOT reuse Alice's cache entry.
    const carolScan = await handlers[RESOLVER_OPERATIONS.SCAN_LIVE_PROJECT]({
      payload: { projectKey: 'SEC' },
      context: { accountId: 'acct-carol-authorized' },
    });
    expect(carolScan.ok && carolScan.data?.cacheHit).toBe(false);
    expect(scanCalls).toBe(4);
    expect(await storage.queryPrefix('live-project:')).toHaveLength(2);

    // 3) Alice registers & analyzes a SEC change + registers a DEMO change for list comparison.
    const demoReg = await handlers[RESOLVER_OPERATIONS.REGISTER_CHANGE]({
      payload: {
        changeReference: 'SCN-DEMO-PUBLIC',
        supplier: 'Demo Supplier',
        oldComponentId: 'P-999',
        proposedComponentId: 'P-999B',
        summary: 'Public demo change',
        mode: 'DEMO',
      },
      context: { accountId: 'acct-alice-pii-secret' },
    });
    expect(demoReg.ok).toBe(true);

    const liveReg = await handlers[RESOLVER_OPERATIONS.REGISTER_LIVE_CHANGE]({
      payload: {
        projectKey: 'SEC',
        changeReference: 'ECN-SEC-1',
        supplier: 'Restricted Supplier',
        oldComponentId: 'SEC-1',
        proposedComponentId: 'BRK-701B',
        summary: 'Confidential actuator update',
      },
      context: { accountId: 'acct-alice-pii-secret' },
    });
    expect(liveReg.ok).toBe(true);
    const secChangeId = liveReg.data!.change.id;

    const aliceAnalyze = await handlers[RESOLVER_OPERATIONS.ANALYZE_CHANGE]({
      payload: { changeId: secChangeId },
      context: { accountId: 'acct-alice-pii-secret' },
    });
    expect(aliceAnalyze.ok).toBe(true);

    // 4) Switch caller to Bob, who lacks access to SEC in Jira.
    currentCaller = 'bob';

    const bobGetChange = await handlers[RESOLVER_OPERATIONS.GET_CHANGE]({
      payload: { changeId: secChangeId },
      context: { accountId: 'acct-bob-unauthorized' },
    });
    expect(bobGetChange.ok).toBe(false);
    expect(bobGetChange.error?.code).toBe('PERMISSION_DENIED');

    const bobGetAsm = await handlers[RESOLVER_OPERATIONS.GET_ASSESSMENT]({
      payload: { changeId: secChangeId },
      context: { accountId: 'acct-bob-unauthorized' },
    });
    expect(bobGetAsm.ok).toBe(false);
    expect(bobGetAsm.error?.code).toBe('PERMISSION_DENIED');

    const bobGetEv = await handlers[RESOLVER_OPERATIONS.GET_EVIDENCE]({
      payload: { changeId: secChangeId },
      context: { accountId: 'acct-bob-unauthorized' },
    });
    expect(bobGetEv.ok).toBe(false);
    expect(bobGetEv.error?.code).toBe('PERMISSION_DENIED');

    const bobRovo = await handlers[RESOLVER_OPERATIONS.INVESTIGATE_WITH_ROVO]({
      payload: { changeId: secChangeId },
      context: { accountId: 'acct-bob-unauthorized' },
    });
    expect(bobRovo.ok).toBe(false);
    expect(bobRovo.error?.code).toBe('NOT_FOUND');

    const bobPropose = await handlers[RESOLVER_OPERATIONS.PROPOSE_REMEDIATION]({
      payload: { changeId: secChangeId, targetProjectKey: 'KAN' },
      context: { accountId: 'acct-bob-unauthorized' },
    });
    expect(bobPropose.ok).toBe(false);
    expect(bobPropose.error?.code).toBe('PERMISSION_DENIED');

    // LIST_CHANGES omits restricted SEC LIVE change while preserving accessible DEMO change.
    const bobList = await handlers[RESOLVER_OPERATIONS.LIST_CHANGES]({
      payload: {},
      context: { accountId: 'acct-bob-unauthorized' },
    });
    expect(bobList.ok).toBe(true);
    expect(bobList.data?.changes.some((c) => c.id === secChangeId)).toBe(false);
    expect(bobList.data?.changes.some((c) => c.id === demoReg.data!.change.id)).toBe(true);

    // Even if Alice later loses Jira access mid-TTL, cached SEC scan is rejected immediately.
    const aliceRevoked = await (async () => {
      // Simulate Alice losing access in Jira while her cache key is still warm in KVS.
      const prevVerify = jira.verifyProject;
      jira.verifyProject = async () => {
        throw new PartscopeError('PERMISSION_DENIED', 'Access revoked');
      };
      try {
        return await handlers[RESOLVER_OPERATIONS.SCAN_LIVE_PROJECT]({
          payload: { projectKey: 'SEC' },
          context: { accountId: 'acct-alice-pii-secret' },
        });
      } finally {
        jira.verifyProject = prevVerify;
      }
    })();
    expect(aliceRevoked.ok).toBe(false);
    expect(aliceRevoked.error?.code).toBe('PERMISSION_DENIED');
  });

  it('Task-2d: maintains distinct analyses within one Jira project and enforces pre-creation update + post-creation lock on a LIVE change', async () => {
    const storage = new InMemoryStorageAdapter();
    const jira = createRichJiraMock();
    const container = createPartscopeContainer(storage, jira);
    const handlers = createPartscopeHandlers(container);
    const ctx = { accountId: 'eng-multi-1' };

    // 1) Two distinct analyses for different components in the same AUTO project, PLUS a second change on AUTO-1
    const regA = await handlers[RESOLVER_OPERATIONS.REGISTER_LIVE_CHANGE]({
      payload: {
        projectKey: 'AUTO',
        changeReference: 'ECN-AUTO-A',
        supplier: 'Apex',
        oldComponentId: 'AUTO-1',
        proposedComponentId: 'BRK-204B-A',
        summary: 'First AUTO-1 analysis',
        maxDepth: 2,
      },
      context: ctx,
    });
    expect(regA.ok).toBe(true);
    await new Promise((r) => setTimeout(r, 2));
    const regA2 = await handlers[RESOLVER_OPERATIONS.REGISTER_LIVE_CHANGE]({
      payload: {
        projectKey: 'AUTO',
        changeReference: 'ECN-AUTO-A2',
        supplier: 'Apex',
        oldComponentId: 'AUTO-1',
        proposedComponentId: 'BRK-204B-A2',
        summary: 'Second AUTO-1 revision analysis',
        maxDepth: 4,
      },
      context: ctx,
    });
    const regB = await handlers[RESOLVER_OPERATIONS.REGISTER_LIVE_CHANGE]({
      payload: {
        projectKey: 'AUTO',
        changeReference: 'ECN-AUTO-B',
        supplier: 'Apex',
        oldComponentId: 'AUTO-3',
        proposedComponentId: 'HRN-300B',
        summary: 'Separate AUTO-3 harness analysis in same project',
        maxDepth: 3,
      },
      context: ctx,
    });
    expect(regA2.ok && regB.ok).toBe(true);
    const idA = regA.data!.change.id;
    const idA2 = regA2.data!.change.id;
    const idB = regB.data!.change.id;
    expect(new Set([idA, idA2, idB]).size).toBe(3);

    const [anA, anA2, anB] = await Promise.all([
      handlers[RESOLVER_OPERATIONS.ANALYZE_CHANGE]({ payload: { changeId: idA }, context: ctx }),
      handlers[RESOLVER_OPERATIONS.ANALYZE_CHANGE]({ payload: { changeId: idA2 }, context: ctx }),
      handlers[RESOLVER_OPERATIONS.ANALYZE_CHANGE]({ payload: { changeId: idB }, context: ctx }),
    ]);
    expect(anA.ok && anA2.ok && anB.ok).toBe(true);
    expect(anA.data?.assessment.findings.some((f) => f.node.code === 'AUTO-5')).toBe(false);
    expect(anA2.data?.assessment.findings.some((f) => f.node.code === 'AUTO-5')).toBe(true);
    expect(anB.data?.assessment.rootComponentId).not.toBe(anA.data?.assessment.rootComponentId);

    // Exact changeId lookup in Rovo resolves unambiguously while shared ref is isolated
    const rovoA2 = await handlers[RESOLVER_OPERATIONS.INVESTIGATE_WITH_ROVO]({
      payload: { changeId: idA2 },
      context: ctx,
    });
    expect(rovoA2.ok).toBe(true);
    expect(rovoA2.data?.changeId).toBe(idA2);

    // 2) LIVE change Decision Room workflow: propose -> update target project pre-creation -> approve -> create -> post-creation lock
    const proposed = await handlers[RESOLVER_OPERATIONS.PROPOSE_REMEDIATION]({
      payload: { changeId: idA, targetProjectKey: 'AUTO' },
      context: ctx,
    });
    expect(proposed.ok).toBe(true);
    const proposalId = proposed.data!.proposal.id;
    expect(proposed.data!.proposal.targetProjectKey).toBe('AUTO');

    const updatedProj = await handlers[RESOLVER_OPERATIONS.UPDATE_PROPOSAL_PROJECT]({
      payload: { changeId: idA, proposalId, targetProjectKey: 'EMPTY' },
      context: ctx,
    });
    expect(updatedProj.ok).toBe(true);
    expect(updatedProj.data!.proposal.targetProjectKey).toBe('EMPTY');
    expect(updatedProj.data!.proposal.tasks.every((t) => t.targetProjectKey === 'EMPTY')).toBe(true);

    const approved = await handlers[RESOLVER_OPERATIONS.RECORD_REMEDIATION_DECISION]({
      payload: {
        changeId: idA,
        proposalId,
        decision: 'APPROVE',
        approvedTaskIds: [updatedProj.data!.proposal.tasks[0].id],
      },
      context: ctx,
    });
    expect(approved.ok).toBe(true);

    const created = await handlers[RESOLVER_OPERATIONS.CREATE_REMEDIATION]({
      payload: {
        changeId: idA,
        proposalId,
        idempotencyKey: 'live-idem-1',
      },
      context: ctx,
    });
    expect(created.ok).toBe(true);
    expect(created.data?.createdIssueKeys).toEqual(['EMPTY-999']);

    // Post-creation lock must block subsequent project key changes
    const lockedUpdate = await handlers[RESOLVER_OPERATIONS.UPDATE_PROPOSAL_PROJECT]({
      payload: { changeId: idA, proposalId, targetProjectKey: 'AUTO' },
      context: ctx,
    });
    expect(lockedUpdate.ok).toBe(false);
    expect(lockedUpdate.error?.code).toBe('CONFLICT');
  });
});
