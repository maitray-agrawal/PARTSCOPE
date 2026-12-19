import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildLiveProjectGraph } from '../../src/engine/LiveJiraGraphBuilder';
import { ImpactSummaryCard } from '../../src/frontend/src/components/ImpactSummaryCard';
import { EvidenceMatrix } from '../../src/frontend/src/screens/EvidenceMatrix';
import { createMockService } from '../../src/frontend/src/services';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import { createPartscopeContainer } from '../../src/backend/resolvers/partscopeResolver';
import type { JiraClient } from '../../src/backend/services/JiraIntegrationService';
import { createRovoActionHandlers } from '../../src/rovo/rovoActions';
import type { ApiResponse, RovoContextInvestigation } from '../../src/shared/api';

const frontendRequire = createRequire(
  path.resolve(process.cwd(), 'src/frontend/package.json')
);
const React = frontendRequire('react') as {
  createElement: (
    component: unknown,
    props?: Record<string, unknown> | null,
    ...children: unknown[]
  ) => unknown;
};
const ReactDOMServer = frontendRequire('react-dom/server') as {
  renderToStaticMarkup: (element: unknown) => string;
};

describe('Task 3: LIVE heuristic evidence wording & conservative gap reasons', () => {
  it('uses conservative LIVE reason phrasing in LiveJiraGraphBuilder', () => {
    const bundle = buildLiveProjectGraph({
      projectKey: 'HON',
      projectName: 'Honesty',
      nowIso: '2026-12-19T00:00:00.000Z',
      issues: [
        {
          id: '1',
          key: 'HON-1',
          summary: 'Spec missing link',
          descriptionText: 'Detailed description of specification with enough text.',
          issueType: 'Task',
          status: 'Open',
          statusCategory: 'new',
          components: [],
          labels: [],
          fixVersions: [],
          updated: '2026-12-18T00:00:00.000Z',
          url: 'https://one-atlas-euxm.atlassian.net/browse/HON-1',
          links: [],
        },
        {
          id: '2',
          key: 'HON-2',
          summary: 'Conflicting ticket',
          descriptionText: 'Detailed description of conflicting Jira ticket.',
          issueType: 'Task',
          status: 'Blocked',
          statusCategory: 'indeterminate',
          components: [],
          labels: ['conflict'],
          fixVersions: [],
          updated: '2026-12-18T00:00:00.000Z',
          url: 'https://one-atlas-euxm.atlassian.net/browse/HON-2',
          links: [],
        },
        {
          id: '3',
          key: 'HON-3',
          summary: 'Outdated ticket',
          descriptionText: 'Detailed description of outdated validation ticket.',
          issueType: 'Task',
          status: 'Done',
          statusCategory: 'done',
          components: [],
          labels: ['outdated'],
          fixVersions: [],
          updated: '2026-01-01T00:00:00.000Z',
          url: 'https://one-atlas-euxm.atlassian.net/browse/HON-3',
          links: [
            { typeName: 'Blocks', linkLabel: 'blocks', direction: 'outward', targetKey: 'HON-1' },
          ],
        },
      ],
    });

    const ev1 = bundle.dataset.evidence.find((e) => e.id === 'EV-JIRA-HON-1')!;
    const ev2 = bundle.dataset.evidence.find((e) => e.id === 'EV-JIRA-HON-2')!;
    const ev3 = bundle.dataset.evidence.find((e) => e.id === 'EV-JIRA-HON-3')!;
    expect(ev1.status).toBe('MISSING');
    expect(ev1.summary.toLowerCase()).toContain('no verification linked in jira');
    expect(ev2.status).toBe('CONFLICTING');
    expect(ev2.summary.toLowerCase()).toContain('marked as conflicting in jira');
    expect(ev3.status).toBe('OUTDATED');
    expect(ev3.summary.toLowerCase()).toContain('not updated');
  });

  it('labels LIVE evidence as heuristic in ImpactSummaryCard, EvidenceMatrix, and Rovo summaries', async () => {
    const storage = new InMemoryStorageAdapter();
    const jira: JiraClient = {
      createIssue: async () => ({ id: '1', key: 'HON-99', url: null }),
      findIssuesByLabel: async () => [],
      verifyProject: async (key) => ({ id: '1', key, name: 'Honesty' }),
      fetchProjectIssuesPaginated: async () => ({
        issues: [
          {
            id: '10',
            key: 'HON-10',
            summary: 'Root bracket',
            descriptionText: 'Detailed engineering change ticket description.',
            issueType: 'Task',
            status: 'Open',
            statusCategory: 'new',
            components: ['Brakes'],
            labels: [],
            fixVersions: [],
            updated: '2026-12-18T10:00:00.000Z',
            url: 'https://one-atlas-euxm.atlassian.net/browse/HON-10',
            links: [
              { typeName: 'Blocks', linkLabel: 'blocks', direction: 'outward', targetKey: 'HON-11' },
            ],
          },
          {
            id: '11',
            key: 'HON-11',
            summary: 'Downstream validation',
            descriptionText: 'Detailed validation procedure description.',
            issueType: 'Task',
            status: 'Done',
            statusCategory: 'done',
            components: ['Brakes'],
            labels: [],
            fixVersions: [],
            updated: '2026-12-10T10:00:00.000Z',
            url: 'https://one-atlas-euxm.atlassian.net/browse/HON-11',
            links: [],
          },
        ],
        truncated: false,
        warnings: [],
        pagesFetched: 1,
      }),
    };

    const container = createPartscopeContainer(storage, jira);
    const change = await container.changeService.registerLiveChange(
      {
        projectKey: 'HON',
        changeReference: 'PCN-HON',
        supplier: 'Apex',
        oldComponentId: 'HON-10',
        proposedComponentId: 'BRK-2',
        summary: 'Honesty wording check',
      },
      'acct-hon'
    );
    const { assessment } = await container.assessmentService.analyzeChange(
      change.id,
      'acct-hon'
    );

    const summaryHtml = ReactDOMServer.renderToStaticMarkup(
      React.createElement(ImpactSummaryCard, { assessment, change })
    );
    expect(summaryHtml).toContain('inferred from Jira metadata (heuristic)');

    const matrixHtml = ReactDOMServer.renderToStaticMarkup(
      React.createElement(EvidenceMatrix, {
        service: createMockService({ delayMs: 0 }),
        change,
        initialAssessment: assessment,
      })
    );
    expect(matrixHtml).toContain('inferred from Jira metadata (heuristic)');

    const rovoHandlers = createRovoActionHandlers(container.rovoService);
    const ctxRes = (await rovoHandlers.getAssessment(
      { changeId: change.id },
      { accountId: 'acct-hon' }
    )) as ApiResponse<RovoContextInvestigation>;
    expect(ctxRes.ok).toBe(true);
    expect(ctxRes.data?.summary).toContain(
      'LIVE evidence is inferred from Jira metadata and needs human confirmation'
    );

    const evRes = await rovoHandlers.getEvidence(
      { changeId: change.id },
      { accountId: 'acct-hon' }
    );
    expect(evRes.ok).toBe(true);
    expect(evRes.data?.summary).toContain(
      'LIVE evidence is inferred from Jira metadata and needs human confirmation'
    );

    const hon11Ev = assessment.evidence.find((e) => e.id === 'EV-JIRA-HON-11')!;
    expect(hon11Ev.summary.toLowerCase()).toContain('no verification linked in jira');
  });
});
