import { describe, expect, it } from 'vitest';
import {
  buildLiveProjectGraph,
  classifyJiraLinkSemantics,
  type JiraIssueRecord,
} from '../../src/engine/LiveJiraGraphBuilder';
import { LiveSampleDataService } from '../../src/backend/services/LiveSampleDataService';
import type { JiraClient } from '../../src/backend/services/JiraIntegrationService';

function makeIssue(key: string, links: JiraIssueRecord['links'] = []): JiraIssueRecord {
  return {
    id: key,
    key,
    summary: `Issue ${key}`,
    descriptionText: 'Detailed synthetic automotive ticket description.',
    issueType: 'Task',
    status: 'In Progress',
    statusCategory: 'indeterminate',
    components: [],
    labels: [],
    fixVersions: [],
    updated: '2026-12-18T10:00:00.000Z',
    url: `https://one-atlas-euxm.atlassian.net/browse/${key}`,
    links,
  };
}

describe('Task 2: LIVE Jira dependency link semantics & direction truthfulness', () => {
  it('classifies dependency-semantic links as CONFIRMED with correct impact direction', () => {
    expect(
      classifyJiraLinkSemantics({
        typeName: 'Blocks',
        linkLabel: 'blocks',
        direction: 'outward',
      })
    ).toMatchObject({ classification: 'CONFIRMED', reverseImpactDirection: false });
    expect(
      classifyJiraLinkSemantics({
        typeName: 'Blocks',
        linkLabel: 'is blocked by',
        direction: 'inward',
      })
    ).toMatchObject({ classification: 'CONFIRMED', reverseImpactDirection: true });

    expect(
      classifyJiraLinkSemantics({
        typeName: 'Dependency',
        linkLabel: 'depends on',
        direction: 'outward',
      })
    ).toMatchObject({ classification: 'CONFIRMED', reverseImpactDirection: true });
    expect(
      classifyJiraLinkSemantics({
        typeName: 'Dependency',
        linkLabel: 'is depended on by',
        direction: 'inward',
      })
    ).toMatchObject({ classification: 'CONFIRMED', reverseImpactDirection: false });

    expect(
      classifyJiraLinkSemantics({
        typeName: 'Requires',
        linkLabel: 'requires',
        direction: 'outward',
      })
    ).toMatchObject({ classification: 'CONFIRMED', reverseImpactDirection: true });
    expect(
      classifyJiraLinkSemantics({
        typeName: 'Requires',
        linkLabel: 'is required by',
        direction: 'inward',
      })
    ).toMatchObject({ classification: 'CONFIRMED', reverseImpactDirection: false });

    expect(
      classifyJiraLinkSemantics({
        typeName: 'Replacement',
        linkLabel: 'replaces',
        direction: 'outward',
      })
    ).toMatchObject({
      classification: 'CONFIRMED',
      reverseImpactDirection: false,
      relationTypeOverride: 'REPLACED_BY',
    });
    expect(
      classifyJiraLinkSemantics({
        typeName: 'Supersedes',
        linkLabel: 'is superseded by',
        direction: 'inward',
      })
    ).toMatchObject({
      classification: 'CONFIRMED',
      reverseImpactDirection: true,
      relationTypeOverride: 'REPLACED_BY',
    });

    expect(
      classifyJiraLinkSemantics({
        typeName: 'Causes',
        linkLabel: 'causes',
        direction: 'outward',
      })
    ).toMatchObject({ classification: 'CONFIRMED', reverseImpactDirection: false });
    expect(
      classifyJiraLinkSemantics({
        typeName: 'Causes',
        linkLabel: 'is caused by',
        direction: 'inward',
      })
    ).toMatchObject({ classification: 'CONFIRMED', reverseImpactDirection: true });
  });

  it('downgrades generic & unknown custom links to POTENTIAL, skips self-links, and marks external links UNKNOWN', () => {
    const bundle = buildLiveProjectGraph({
      projectKey: 'SEM',
      projectName: 'Semantics Project',
      issues: [
        makeIssue('SEM-1', [
          { typeName: 'Relates', linkLabel: 'relates to', direction: 'outward', targetKey: 'SEM-2' },
          { typeName: 'Duplicate', linkLabel: 'duplicates', direction: 'outward', targetKey: 'SEM-3' },
          { typeName: 'Cloners', linkLabel: 'clones', direction: 'outward', targetKey: 'SEM-4' },
          { typeName: 'CustomAssoc', linkLabel: 'mentions', direction: 'outward', targetKey: 'SEM-5' },
          { typeName: 'Blocks', linkLabel: 'blocks', direction: 'outward', targetKey: 'SEM-6' },
          { typeName: 'Blocks', linkLabel: 'blocks', direction: 'outward', targetKey: 'SEM-1' }, // self-link
          { typeName: 'Blocks', linkLabel: 'blocks', direction: 'outward', targetKey: 'EXT-9' }, // external
        ]),
        makeIssue('SEM-2'),
        makeIssue('SEM-3'),
        makeIssue('SEM-4'),
        makeIssue('SEM-5'),
        makeIssue('SEM-6'),
      ],
    });

    const deps = bundle.dataset.dependencies;
    // Self-link skipped
    expect(deps.some((d) => d.sourceId === d.targetId)).toBe(false);

    for (const key of ['SEM-2', 'SEM-3', 'SEM-4', 'SEM-5']) {
      const edge = deps.find((d) => d.targetId === bundle.issueKeyToNodeId[key]);
      expect(edge?.relationType).toBe('ASSOCIATED_WITH');
      expect(edge?.classification).toBe('POTENTIAL');
      expect(edge?.rationale).toContain('associated in Jira, dependency not established');
    }

    const blocksEdge = deps.find((d) => d.targetId === bundle.issueKeyToNodeId['SEM-6']);
    expect(blocksEdge?.relationType).toBe('DEPENDS_ON');
    expect(blocksEdge?.classification).toBe('CONFIRMED');
    expect(blocksEdge?.rationale).toContain('blocks');

    const extEdge = deps.find((d) => d.targetId.includes('EXT-9'));
    expect(extEdge?.relationType).toBe('ASSOCIATED_WITH');
    expect(extEdge?.classification).toBe('UNKNOWN');
    expect(extEdge?.rationale).toContain('inaccessible');
  });

  it('LiveSampleDataService prefers dependency-semantic link type (Blocks) over Relates', async () => {
    const usedTypes: string[] = [];
    let seq = 1;
    const jira: JiraClient = {
      verifyProject: async (key) => ({
        id: '1',
        key,
        name: key,
        issueTypes: [{ id: '1', name: 'Task', subtask: false }],
      }),
      findIssuesByLabel: async () => [],
      createIssue: async () => ({ id: String(seq), key: `PREF-${seq++}`, url: null }),
      listIssueLinkTypes: async () => [
        { id: '10', name: 'Relates', inward: 'relates to', outward: 'relates to' },
        { id: '20', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
      ],
      createIssueLink: async ({ typeName }) => {
        usedTypes.push(typeName);
      },
    };
    const svc = new LiveSampleDataService(jira);
    const result = await svc.seedSampleProjectData({ projectKey: 'PREF' }, 'acct-1');
    expect(result.linkTypeUsed).toBe('Blocks');
    expect(usedTypes.length).toBeGreaterThan(0);
    expect(usedTypes.every((t) => t === 'Blocks')).toBe(true);
  });
});
