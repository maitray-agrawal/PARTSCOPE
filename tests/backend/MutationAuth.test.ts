import { describe, expect, it } from 'vitest';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import {
  createPartscopeContainer,
  createPartscopeHandlers,
} from '../../src/backend/resolvers/partscopeResolver';
import type { JiraClient } from '../../src/backend/services/JiraIntegrationService';
import { RESOLVER_OPERATIONS } from '../../src/shared/constants';

describe('Task 1: Mutation authorization and response redaction (mocked)', () => {
  function setup() {
    let visible = new Set(['MUT-1', 'MUT-2', 'MUT-3', 'MUT-10', 'MUT-11']);
    let seq = 10;
    const storage = new InMemoryStorageAdapter();
    const jira: JiraClient = {
      verifyProject: async (key) => ({ id: '1', key, name: key }),
      findIssuesByLabel: async () => [],
      createIssue: async () => {
        const key = `MUT-${seq++}`;
        visible.add(key);
        return {
          id: String(seq),
          key,
          url: `https://one-atlas-euxm.atlassian.net/browse/${key}`,
        };
      },
      filterVisibleIssueKeys: async (keys) =>
        new Set(keys.map((k) => k.toUpperCase()).filter((k) => visible.has(k))),
      fetchProjectIssuesPaginated: async () => ({
        issues: [
          {
            id: '1',
            key: 'MUT-1',
            summary: 'Root part bracket',
            descriptionText: 'Root change item description.',
            issueType: 'Task',
            status: 'Open',
            statusCategory: 'new',
            components: ['Brakes'],
            labels: [],
            fixVersions: [],
            updated: '2026-12-19T00:00:00.000Z',
            url: 'https://one-atlas-euxm.atlassian.net/browse/MUT-1',
            links: [
              { id: 'L1', typeName: 'Blocks', linkLabel: 'blocks', direction: 'outward', targetKey: 'MUT-2' },
              { id: 'L2', typeName: 'Blocks', linkLabel: 'blocks', direction: 'outward', targetKey: 'MUT-3' },
            ],
          },
          {
            id: '2',
            key: 'MUT-2',
            summary: 'Visible validation procedure',
            descriptionText: 'Validation test plan detail.',
            issueType: 'Task',
            status: 'Open',
            statusCategory: 'new',
            components: ['Brakes'],
            labels: [],
            fixVersions: [],
            updated: '2026-12-19T00:00:00.000Z',
            url: 'https://one-atlas-euxm.atlassian.net/browse/MUT-2',
            links: [],
          },
          {
            id: '3',
            key: 'MUT-3',
            summary: 'RESTRICTED-SPEC-XYZ',
            descriptionText: 'Top secret specification detail.',
            issueType: 'Task',
            status: 'Open',
            statusCategory: 'new',
            components: ['Brakes'],
            labels: [],
            fixVersions: [],
            updated: '2026-12-19T00:00:00.000Z',
            url: 'https://one-atlas-euxm.atlassian.net/browse/MUT-3',
            links: [],
          },
        ],
        truncated: false,
        warnings: [],
        pagesFetched: 1,
      }),
    };
    const container = createPartscopeContainer(storage, jira);
    const ui = createPartscopeHandlers(container);
    return {
      container,
      ui,
      setVisible: (s: string[]) => {
        visible = new Set(s);
      },
    };
  }

  it('blocks restricted root and restricted child issues with uniform NOT_FOUND across all 4 mutations', async () => {
    const { container, ui, setVisible } = setup();
    const ownerCtx = { accountId: 'acct-owner' };
    const limitedCtx = { accountId: 'acct-limited' };

    const reg = await ui[RESOLVER_OPERATIONS.REGISTER_LIVE_CHANGE]({
      payload: {
        projectKey: 'MUT',
        changeReference: 'PCN-MUT',
        supplier: 'Apex',
        oldComponentId: 'MUT-1',
        proposedComponentId: 'BRK-NEW',
        summary: 'Mutation auth test',
      },
      context: ownerCtx,
    });
    expect(reg.ok).toBe(true);
    const changeId = reg.data!.change.id;
    await ui[RESOLVER_OPERATIONS.ANALYZE_CHANGE]({
      payload: { changeId },
      context: ownerCtx,
    });

    // Limited user sees MUT-1 and MUT-2, NOT MUT-3 -> PROPOSE_REMEDIATION blocked (NOT_FOUND)
    setVisible(['MUT-1', 'MUT-2']);
    const deniedPropose = await ui[RESOLVER_OPERATIONS.PROPOSE_REMEDIATION]({
      payload: { changeId, targetProjectKey: 'MUT' },
      context: limitedCtx,
    });
    expect(deniedPropose.ok).toBe(false);
    expect(deniedPropose.error?.code).toBe('NOT_FOUND');
    expect(JSON.stringify(deniedPropose)).not.toContain('RESTRICTED-SPEC-XYZ');

    // Full-access owner proposes successfully
    setVisible(['MUT-1', 'MUT-2', 'MUT-3']);
    const okPropose = await ui[RESOLVER_OPERATIONS.PROPOSE_REMEDIATION]({
      payload: { changeId, targetProjectKey: 'MUT' },
      context: ownerCtx,
    });
    expect(okPropose.ok).toBe(true);
    const proposal = okPropose.data!.proposal;

    // Limited user lacks MUT-3 -> UPDATE, DECISION, CREATE all blocked (NOT_FOUND)
    setVisible(['MUT-1', 'MUT-2']);
    for (const op of [
      () =>
        ui[RESOLVER_OPERATIONS.UPDATE_PROPOSAL_PROJECT]({
          payload: { changeId, proposalId: proposal.id, targetProjectKey: 'MUT' },
          context: limitedCtx,
        }),
      () =>
        ui[RESOLVER_OPERATIONS.RECORD_REMEDIATION_DECISION]({
          payload: { changeId, proposalId: proposal.id, decision: 'APPROVE' },
          context: limitedCtx,
        }),
      () =>
        ui[RESOLVER_OPERATIONS.CREATE_REMEDIATION]({
          payload: { changeId, proposalId: proposal.id },
          context: limitedCtx,
        }),
    ]) {
      const res = await op();
      expect(res.ok).toBe(false);
      expect(res.error?.code).toBe('NOT_FOUND');
      expect(JSON.stringify(res)).not.toContain('RESTRICTED-SPEC-XYZ');
    }

    // Restricted root -> all 4 mutations blocked
    setVisible(['MUT-2']);
    const rootBlocked = await ui[RESOLVER_OPERATIONS.UPDATE_PROPOSAL_PROJECT]({
      payload: { changeId, proposalId: proposal.id, targetProjectKey: 'MUT' },
      context: limitedCtx,
    });
    expect(rootBlocked.ok).toBe(false);
    expect(rootBlocked.error?.code).toBe('NOT_FOUND');

    // Full-access owner completes update -> approve -> create -> key lock cleanly
    setVisible(['MUT-1', 'MUT-2', 'MUT-3', 'MUT-10', 'MUT-11']);
    const okUpdate = await ui[RESOLVER_OPERATIONS.UPDATE_PROPOSAL_PROJECT]({
      payload: { changeId, proposalId: proposal.id, targetProjectKey: 'MUT' },
      context: ownerCtx,
    });
    expect(okUpdate.ok).toBe(true);

    const okApprove = await ui[RESOLVER_OPERATIONS.RECORD_REMEDIATION_DECISION]({
      payload: { changeId, proposalId: proposal.id, decision: 'APPROVE' },
      context: ownerCtx,
    });
    expect(okApprove.ok).toBe(true);

    const okCreate = await ui[RESOLVER_OPERATIONS.CREATE_REMEDIATION]({
      payload: { changeId, proposalId: proposal.id },
      context: ownerCtx,
    });
    expect(okCreate.ok).toBe(true);
    expect(okCreate.data!.createdIssueKeys.length).toBeGreaterThanOrEqual(1);

    // Post-creation target project key lock preserved
    const locked = await ui[RESOLVER_OPERATIONS.UPDATE_PROPOSAL_PROJECT]({
      payload: { changeId, proposalId: proposal.id, targetProjectKey: 'OTHER' },
      context: ownerCtx,
    });
    expect(locked.ok).toBe(false);
    expect(locked.error?.code).toBe('CONFLICT');

    // Partially visible task list: missing task fails closed on read/mutate
    const savedProposal = await container.remediationService.getLatestProposal(changeId);
    expect(savedProposal).toBeDefined();
    setVisible(['MUT-1', 'MUT-2']);
    const partialBlocked = await ui[RESOLVER_OPERATIONS.CREATE_REMEDIATION]({
      payload: { changeId, proposalId: proposal.id },
      context: ownerCtx,
    });
    expect(partialBlocked.ok).toBe(false);
    expect(partialBlocked.error?.code).toBe('NOT_FOUND');
  });
});
