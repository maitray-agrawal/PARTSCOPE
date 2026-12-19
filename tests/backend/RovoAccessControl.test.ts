import { describe, expect, it } from 'vitest';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import {
  createPartscopeContainer,
  createPartscopeHandlers,
} from '../../src/backend/resolvers/partscopeResolver';
import type { JiraClient } from '../../src/backend/services/JiraIntegrationService';
import { createRovoActionHandlers } from '../../src/rovo/rovoActions';
import { RESOLVER_OPERATIONS } from '../../src/shared/constants';
import type { ApiResponse, RovoContextInvestigation } from '../../src/shared/api';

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
});
