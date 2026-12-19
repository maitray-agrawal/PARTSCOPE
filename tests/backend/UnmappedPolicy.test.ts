import { describe, expect, it } from 'vitest';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import { LiveProjectService } from '../../src/backend/services/LiveProjectService';
import type { JiraClient } from '../../src/backend/services/JiraIntegrationService';
import type { Assessment } from '../../src/shared/types';

function makeBaseLiveAssessment(): Assessment {
  return {
    id: 'ASM-UNMAP',
    changeId: 'EC-LIVE-UNMAP-1',
    mode: 'LIVE',
    projectKey: 'UNM',
    rootComponentId: 'JIRA-UNM-1',
    rootIssueKey: 'UNM-1',
    analyzedAt: '2026-12-19T00:00:00.000Z',
    findings: [
      {
        id: 'F-UNMAPPED',
        nodeId: 'CUSTOM-NO-KEY',
        node: {
          id: 'CUSTOM-NO-KEY',
          code: 'NO-KEY',
          name: 'Unmapped finding must be hidden',
          type: 'COMPONENT',
        },
        depth: 1,
        relationshipPath: ['CUSTOM-NO-KEY'],
        edgeIds: ['E1'],
        edgeClassifications: ['POTENTIAL'],
        alternatePathCount: 0,
        classification: 'POTENTIAL',
        evidenceIds: [],
        evidenceStatusSummary: 'MISSING',
        rationale: 'Unmapped synthetic finding.',
      },
      {
        id: 'F-DERIVED-OK',
        nodeId: 'PART-BRK-1',
        node: {
          id: 'PART-BRK-1',
          code: 'BRK-1',
          name: 'Derived part token',
          type: 'COMPONENT',
          metadata: { source: 'PART_TOKEN', sourceIssueKeys: 'UNM-1,UNM-2' },
        },
        depth: 1,
        relationshipPath: ['PART-BRK-1'],
        edgeIds: ['E2'],
        edgeClassifications: ['POTENTIAL'],
        alternatePathCount: 0,
        classification: 'POTENTIAL',
        evidenceIds: ['EV-JIRA-UNM-2'],
        evidenceStatusSummary: 'CURRENT',
        rationale: 'Derived from UNM-1 and UNM-2.',
      },
      {
        id: 'F-DERIVED-HIDDEN',
        nodeId: 'JCOMP-BRAKES',
        node: {
          id: 'JCOMP-BRAKES',
          code: 'Brakes',
          name: 'Derived component',
          type: 'COMPONENT',
          metadata: { source: 'JIRA_COMPONENT', sourceIssueKeys: 'UNM-1,UNM-3' },
        },
        depth: 1,
        relationshipPath: ['JCOMP-BRAKES'],
        edgeIds: ['E3'],
        edgeClassifications: ['POTENTIAL'],
        alternatePathCount: 0,
        classification: 'POTENTIAL',
        evidenceIds: [],
        evidenceStatusSummary: 'MISSING',
        rationale: 'Derived from restricted UNM-3.',
      },
      {
        id: 'F-PATH-HIDDEN',
        nodeId: 'JIRA-UNM-4',
        node: {
          id: 'JIRA-UNM-4',
          code: 'UNM-4',
          name: 'Visible node behind hidden hop',
          type: 'COMPONENT',
          metadata: { jiraKey: 'UNM-4' },
        },
        depth: 2,
        relationshipPath: ['JIRA-UNM-1', 'JIRA-UNM-3', 'JIRA-UNM-4'],
        edgeIds: ['E4', 'E5'],
        edgeClassifications: ['CONFIRMED', 'CONFIRMED'],
        alternatePathCount: 0,
        classification: 'CONFIRMED',
        evidenceIds: ['EV-JIRA-UNM-4'],
        evidenceStatusSummary: 'CURRENT',
        rationale: 'Path passes through UNM-3.',
      },
      {
        id: 'F-UNRES',
        nodeId: 'UNRES-EXT-99',
        node: {
          id: 'UNRES-EXT-99',
          code: 'EXT-99',
          name: 'External unresolved issue',
          type: 'COMPONENT',
          metadata: { source: 'UNRESOLVED_JIRA_LINK', jiraKey: 'EXT-99' },
        },
        depth: 1,
        relationshipPath: ['JIRA-UNM-1', 'UNRES-EXT-99'],
        edgeIds: ['E6'],
        edgeClassifications: ['UNKNOWN'],
        alternatePathCount: 0,
        classification: 'UNKNOWN',
        evidenceIds: ['EV-UNRES-EXT-99'],
        evidenceStatusSummary: 'MISSING',
        rationale: 'Unresolved external link.',
      },
    ],
    evidence: [
      {
        id: 'EV-NO-KEY',
        title: 'Unmapped evidence must be hidden',
        sourceReference: 'GENERIC-REF',
        sourceType: 'CHANGE_RECORD',
        revision: '1',
        status: 'MISSING',
        reviewDate: null,
        summary: 'No extractable Jira key.',
      },
      {
        id: 'EV-JIRA-UNM-2',
        title: 'Visible evidence',
        sourceReference: 'UNM-2',
        sourceType: 'CHANGE_RECORD',
        revision: '1',
        status: 'CURRENT',
        reviewDate: '2026-12-19',
        summary: 'Visible.',
      },
      {
        id: 'EV-JIRA-UNM-4',
        title: 'Evidence behind hidden hop',
        sourceReference: 'UNM-4',
        sourceType: 'CHANGE_RECORD',
        revision: '1',
        status: 'CURRENT',
        reviewDate: '2026-12-19',
        summary: 'Visible ticket.',
      },
      {
        id: 'EV-UNRES-EXT-99',
        title: 'External unresolved evidence',
        sourceReference: 'EXT-99 (External / Unscanned)',
        sourceType: 'CHANGE_RECORD',
        revision: 'UNSCANNED',
        status: 'MISSING',
        reviewDate: null,
        summary: 'External.',
      },
    ],
    summaryCounts: {
      totalFindings: 5,
      byNodeType: {
        COMPONENT: 5,
        VEHICLE_VARIANT: 0,
        SPECIFICATION: 0,
        VALIDATION_PROCEDURE: 0,
        QUALITY_INVESTIGATION: 0,
      },
      byClassification: { CONFIRMED: 1, POTENTIAL: 3, UNKNOWN: 1 },
      byEvidenceStatus: { CURRENT: 2, OUTDATED: 0, MISSING: 2, CONFLICTING: 0 },
      evidenceGapCount: 2,
    },
    approvalStatus: 'PENDING',
    createdJiraIssueKeys: [],
    warnings: [],
  };
}

describe('Task 2: Explicit unmapped-record fail-closed policy (mocked)', () => {
  it('hides unmapped findings/evidence, external unresolved issues, hidden-hop paths, and derived nodes citing restricted issues', async () => {
    const jira: JiraClient = {
      createIssue: async () => ({ id: '1', key: 'UNM-1', url: null }),
      findIssuesByLabel: async () => [],
      filterVisibleIssueKeys: async (keys) =>
        new Set(keys.filter((k) => ['UNM-1', 'UNM-2', 'UNM-4'].includes(k))),
    };
    const svc = new LiveProjectService(new InMemoryStorageAdapter(), jira);
    const res = await svc.authorizeAndRedactAssessment(makeBaseLiveAssessment(), {
      trustedAccountId: 'acct-1',
      requireTrustedAccountId: true,
    });

    expect(res.authorized).toBe(true);
    expect(res.assessment.findings.map((f) => f.id)).toEqual(['F-DERIVED-OK']);
    expect(res.assessment.evidence.map((e) => e.id)).toEqual([
      'EV-JIRA-UNM-2',
      'EV-JIRA-UNM-4',
    ]);
    expect(res.hiddenCount).toBeGreaterThanOrEqual(5);
    expect(res.assessment.warnings.join(' ')).toContain('hidden because you lack permission');

    // Ambiguous/unmapped root fails closed
    const badRoot = await svc.authorizeAndRedactAssessment(
      { ...makeBaseLiveAssessment(), rootComponentId: 'PART-UNKNOWN', rootIssueKey: undefined },
      { trustedAccountId: 'acct-1', requireTrustedAccountId: true }
    );
    expect(badRoot.authorized).toBe(false);

    // redactEvidenceForCaller also hides EV-NO-KEY
    const evRed = await svc.redactEvidenceForCaller(makeBaseLiveAssessment().evidence);
    expect(evRed.evidence.map((e) => e.id)).toEqual(['EV-JIRA-UNM-2', 'EV-JIRA-UNM-4']);

    // All-unmapped evidence list fails closed (does not bypass visibility check)
    const onlyUnmapped = makeBaseLiveAssessment().evidence.filter((e) => e.id === 'EV-NO-KEY');
    const allUnmappedRed = await svc.redactEvidenceForCaller(onlyUnmapped);
    expect(allUnmappedRed.evidence).toEqual([]);
    expect(allUnmappedRed.hiddenCount).toBe(1);
    expect(allUnmappedRed.warnings.join(' ')).toContain('hidden because you lack permission');
  });
});
