import { describe, expect, it } from 'vitest';
import { AssessmentRepository } from '../../src/backend/repositories/AssessmentRepository';
import { ChangeRepository } from '../../src/backend/repositories/ChangeRepository';
import { GraphRepository } from '../../src/backend/repositories/GraphRepository';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import { AssessmentService } from '../../src/backend/services/AssessmentService';
import { ChangeService } from '../../src/backend/services/ChangeService';
import { ComponentService } from '../../src/backend/services/ComponentService';
import {
  JiraIntegrationService,
  type JiraHttpResponse,
} from '../../src/backend/services/JiraIntegrationService';
import { LiveProjectService } from '../../src/backend/services/LiveProjectService';
import { LiveSampleDataService } from '../../src/backend/services/LiveSampleDataService';
import { ImpactEngine } from '../../src/engine/ImpactEngine';
import { SYNTHETIC_SEED_DATASET } from '../../src/backend/fixtures/syntheticSeed';

function jsonResponse(status: number, body: unknown): JiraHttpResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
    json: async () => body,
  };
}

describe('Phase 2.2 Time Budget Guards (Mocked Slow Jira & Clock)', () => {
  it('stops scanning Jira pagination gracefully before time budget expires and surfaces partial issues + warning', async () => {
    let clockMs = 1000;
    let searchCalls = 0;

    const jira = new JiraIntegrationService(
      async (routeObj, init) => {
        const url = String((routeObj as { value?: unknown })?.value ?? routeObj);
        const method = init?.method ?? 'GET';
        if (method === 'GET' && url.includes('/rest/api/3/project/SLOW')) {
          return jsonResponse(200, { id: '1', key: 'SLOW', name: 'Slow Sandbox' });
        }
        if (method === 'POST' && url.includes('/rest/api/3/search/jql')) {
          searchCalls += 1;
          // Simulate slow network delay advancing logical clock past 50ms budget after page 1
          clockMs += 60;
          return jsonResponse(200, {
            issues: [
              {
                id: `100${searchCalls}`,
                key: `SLOW-${searchCalls}`,
                self: `https://example.atlassian.net/rest/api/3/issue/100${searchCalls}`,
                fields: {
                  summary: `Part BRK-${searchCalls}04 housing`,
                  project: { key: 'SLOW' },
                  issuetype: { name: 'Task' },
                  status: { name: 'To Do', statusCategory: { name: 'To Do' } },
                  labels: [],
                  components: [],
                  fixVersions: [],
                  updated: '2026-12-18T10:00:00.000Z',
                  issuelinks: [],
                },
              },
            ],
            nextPageToken: `page-${searchCalls + 1}`,
            isLast: false,
          });
        }
        return jsonResponse(404, {});
      },
      { delayFn: async () => {} }
    );

    const liveProjectService = new LiveProjectService(
      new InMemoryStorageAdapter(),
      jira,
      60_000,
      () => clockMs,
      50 // 50ms soft time budget
    );

    const scan = await liveProjectService.scanProject(
      { projectKey: 'SLOW', maxIssues: 200 },
      'acct-slow-1'
    );

    expect(searchCalls).toBe(1);
    expect(scan.response.issueCount).toBe(1);
    expect(scan.response.truncated).toBe(true);
    expect(
      scan.response.warnings.some((w) => w.includes('25s execution time budget'))
    ).toBe(true);
  });

  it('stops sample-data issue creation gracefully on slow Jira POSTs and saves partial KVS marker', async () => {
    let clockMs = 5000;
    let createCalls = 0;

    const jira = new JiraIntegrationService(
      async (routeObj, init) => {
        const url = String((routeObj as { value?: unknown })?.value ?? routeObj);
        const method = init?.method ?? 'GET';
        if (method === 'GET' && url.includes('/rest/api/3/project/SLOWSEED')) {
          return jsonResponse(200, {
            id: '2',
            key: 'SLOWSEED',
            name: 'Slow Seed Sandbox',
          });
        }
        if (method === 'POST' && url.includes('/rest/api/3/search/jql')) {
          return jsonResponse(200, { issues: [], isLast: true });
        }
        if (method === 'POST' && url.endsWith('/rest/api/3/issue')) {
          createCalls += 1;
          clockMs += 30;
          return jsonResponse(201, {
            id: String(200 + createCalls),
            key: `SLOWSEED-${createCalls}`,
          });
        }
        return jsonResponse(404, {});
      },
      { delayFn: async () => {} }
    );

    const storage = new InMemoryStorageAdapter();
    const service = new LiveSampleDataService(jira, storage, undefined, {
      nowFn: () => clockMs,
      timeBudgetMs: 75, // Allows 2 issues (30+30=60ms) + blocks before 4th (90ms >= 75ms)
    });

    const result = await service.seedSampleProjectData(
      { projectKey: 'SLOWSEED' },
      'acct-slow-seed'
    );

    expect(result.createdIssueKeys.length).toBeGreaterThanOrEqual(2);
    expect(result.createdIssueKeys.length).toBeLessThan(10);
    expect(result.partialFailureError).toContain('25s execution time budget');
    expect(result.warnings.some((w) => w.includes('25s execution time budget'))).toBe(
      true
    );
  });

  it('stops ImpactEngine traversal and AssessmentService cleanly with partial findings + warning when budget is exhausted', async () => {
    let clockMs = 10_000;
    const engine = new ImpactEngine();
    const metricsRun = engine.traverseWithMetrics(SYNTHETIC_SEED_DATASET, 'COMP-P-204', {
      deadlineMs: clockMs + 1,
      nowFn: () => {
        clockMs += 1;
        return clockMs;
      },
    });
    expect(metricsRun.metrics.limitReached).toBe(true);
    expect(
      metricsRun.result.warnings.some((w) => w.includes('25s time budget'))
    ).toBe(true);

    let asmClock = 20_000;
    const storage = new InMemoryStorageAdapter();
    const graphRepo = new GraphRepository(storage, SYNTHETIC_SEED_DATASET);
    const changeRepo = new ChangeRepository(storage);
    const assessmentRepo = new AssessmentRepository(storage);
    const compSvc = new ComponentService(graphRepo);
    const changeSvc = new ChangeService(changeRepo, compSvc);
    const assessmentSvc = new AssessmentService(
      changeSvc,
      compSvc,
      assessmentRepo,
      engine,
      undefined,
      undefined,
      {
        nowFn: () => {
          asmClock += 5;
          return asmClock;
        },
        timeBudgetMs: 4, // Expires immediately inside traversal check
      }
    );

    const change = await changeSvc.registerChange(
      {
        supplier: 'Apex',
        changeReference: 'PCN-BUDGET-1',
        oldComponentId: 'P-204',
        proposedComponentId: 'P-204B',
        summary: 'Budget stop verification',
      },
      'acct-budget'
    );
    const analyzed = await assessmentSvc.analyzeChange(change.id, 'acct-budget');

    expect(analyzed.assessment.warnings.some((w) => w.includes('25s time budget'))).toBe(
      true
    );
  });
});
