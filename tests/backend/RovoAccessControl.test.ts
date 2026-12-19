import { describe, expect, it } from 'vitest';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import { createPartscopeContainer } from '../../src/backend/resolvers/partscopeResolver';
import type { JiraClient } from '../../src/backend/services/JiraIntegrationService';
import { createRovoActionHandlers } from '../../src/rovo/rovoActions';
import type { ApiResponse, RovoContextInvestigation } from '../../src/shared/api';

describe('DEF-01 (B3): Rovo actions re-verify caller project access on LIVE records', () => {
  it('blocks unauthorized callers across all 3 Rovo actions (by changeId, projectKey, issue key, and latest)', async () => {
    const storage = new InMemoryStorageAdapter();
    let allowAccess = true;
    const jira: JiraClient = {
      createIssue: async () => ({ id: '1', key: 'SECRET-1', url: null }),
      findIssuesByLabel: async () => [],
      verifyProject: async (key) => {
        if (!allowAccess) {
          throw new Error('403 Forbidden: no browse access');
        }
        return { id: '1', key, name: 'Secret Project' };
      },
      fetchProjectIssuesPaginated: async () => ({
        issues: [
          {
            id: '101',
            key: 'SECRET-1',
            summary: 'Confidential Chassis Part BRK-900',
            descriptionText: 'Sensitive internal engineering detail.',
            issueType: 'Task',
            status: 'Open',
            statusCategory: 'new',
            components: ['Chassis'],
            labels: [],
            fixVersions: [],
            updated: '2026-12-18T10:00:00.000Z',
            url: 'https://one-atlas-euxm.atlassian.net/browse/SECRET-1',
            links: [],
          },
        ],
        truncated: false,
        warnings: [],
        pagesFetched: 1,
      }),
    };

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

    // Authorized caller succeeds
    const okRes = (await rovoHandlers.getAssessment({
      changeId: liveChange.id,
      context: { accountId: 'acct-authorized' },
    })) as ApiResponse<RovoContextInvestigation>;
    expect(okRes.ok).toBe(true);
    expect(okRes.data?.projectKey).toBe('SECRET');

    // Revoke Jira Browse access -> ALL 3 actions MUST block and leak no SECRET change ID
    allowAccess = false;
    for (const q of [liveChange.id, 'SECRET', 'SECRET-1']) {
      const ctxRes = await rovoHandlers.getAssessment({ changeId: q });
      expect(ctxRes.ok).toBe(false);
      expect(ctxRes.error?.code).toBe('PERMISSION_DENIED');

      const evRes = await rovoHandlers.getEvidence({ changeId: q });
      expect(evRes.ok).toBe(false);
      expect(evRes.error?.code).toBe('PERMISSION_DENIED');

      const remRes = await rovoHandlers.getRemediation({ changeId: q });
      expect(remRes.ok).toBe(false);
      expect(remRes.error?.code).toBe('PERMISSION_DENIED');
    }

    // "latest" must omit inaccessible LIVE project completely (NOT_FOUND, zero leaked IDs)
    const latestRes = await rovoHandlers.getAssessment({ changeId: 'latest' });
    expect(latestRes.ok).toBe(false);
    expect(latestRes.error?.code).toBe('NOT_FOUND');
    expect(JSON.stringify(latestRes)).not.toContain('SECRET');
  });
});
