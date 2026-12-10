import { describe, expect, it } from 'vitest';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter.js';
import {
  createPartscopeContainer,
  createPartscopeHandlers,
} from '../../src/backend/resolvers/partscopeResolver.js';
import type { JiraClient } from '../../src/backend/services/JiraIntegrationService.js';
import { RESOLVER_OPERATIONS } from '../../src/shared/constants.js';

const mockJira: JiraClient = {
  createIssue: async (input) => ({
    id: '9001',
    key: `${input.projectKey}-9001`,
    url: `https://example.atlassian.net/browse/${input.projectKey}-9001`,
  }),
};

describe('Forge Resolver End-to-End Workflow', () => {
  it('runs the full P-204 -> P-204B workflow across resolver handlers', async () => {
    const storage = new InMemoryStorageAdapter();
    const container = createPartscopeContainer(storage, mockJira);
    const handlers = createPartscopeHandlers(container);

    const health = await handlers[RESOLVER_OPERATIONS.GET_HEALTH]();
    expect(health.ok).toBe(true);
    expect(health.data?.rovoVerifiedInSite).toBe(false);

    const reg = await handlers[RESOLVER_OPERATIONS.REGISTER_CHANGE]({
      payload: {
        changeReference: 'SCN-2026-0419',
        supplier: 'Apex Interconnects',
        oldComponentId: 'P-204',
        proposedComponentId: 'P-204B',
        summary: 'Discontinue P-204, propose P-204B',
        projectKey: 'PART',
      },
      context: { accountId: 'acct-eng-1' },
    });
    expect(reg.ok).toBe(true);
    const changeId = reg.data!.change.id;

    // Read-only assessment before analyze returns NOT_FOUND
    const missingAsm = await handlers[RESOLVER_OPERATIONS.GET_ASSESSMENT]({
      payload: { changeId },
    });
    expect(missingAsm.ok).toBe(false);
    expect(missingAsm.error?.code).toBe('NOT_FOUND');

    const analyzed = await handlers[RESOLVER_OPERATIONS.ANALYZE_CHANGE]({
      payload: { changeId },
    });
    expect(analyzed.ok).toBe(true);
    expect(analyzed.data!.change.status).toBe('ANALYZED');
    expect(analyzed.data!.assessment.summaryCounts.totalFindings).toBe(7);

    const fetchedAsm = await handlers[RESOLVER_OPERATIONS.GET_ASSESSMENT]({
      payload: { changeId },
    });
    expect(fetchedAsm.ok).toBe(true);
    expect(fetchedAsm.data!.assessment).toEqual(analyzed.data!.assessment);

    const fetchedEvidence = await handlers[RESOLVER_OPERATIONS.GET_EVIDENCE]({
      payload: { changeId },
    });
    expect(fetchedEvidence.ok).toBe(true);
    expect(fetchedEvidence.data!.gapSummary.conflicting).toBe(1);

    const proposed = await handlers[RESOLVER_OPERATIONS.PROPOSE_REMEDIATION]({
      payload: { changeId, targetProjectKey: 'PART' },
    });
    expect(proposed.ok).toBe(true);
    const proposalId = proposed.data!.proposal.id;

    // Creating before approval fails via resolver boundary
    const blocked = await handlers[RESOLVER_OPERATIONS.CREATE_REMEDIATION]({
      payload: { changeId, proposalId },
      context: { accountId: 'acct-eng-1' },
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.error?.code).toBe('APPROVAL_REQUIRED');

    const approved = await handlers[RESOLVER_OPERATIONS.RECORD_REMEDIATION_DECISION]({
      payload: {
        changeId,
        proposalId,
        decision: 'APPROVE',
      },
      context: { accountId: 'acct-eng-1' },
    });
    expect(approved.ok).toBe(true);
    expect(approved.data!.proposal.approvedBy).toBe('acct-eng-1');

    const created = await handlers[RESOLVER_OPERATIONS.CREATE_REMEDIATION]({
      payload: { changeId, proposalId },
      context: { accountId: 'acct-eng-1' },
    });
    expect(created.ok).toBe(true);
    expect(created.data!.createdIssueKeys.length).toBe(
      proposed.data!.proposal.tasks.length
    );
  });

  it('returns structured error envelopes for invalid payloads, missing IDs, and storage failures', async () => {
    const storage = new InMemoryStorageAdapter();
    const container = createPartscopeContainer(storage, mockJira);
    const handlers = createPartscopeHandlers(container);

    const invalidReg = await handlers[RESOLVER_OPERATIONS.REGISTER_CHANGE]({
      payload: null as unknown as Parameters<
        (typeof handlers)[typeof RESOLVER_OPERATIONS.REGISTER_CHANGE]
      >[0]['payload'],
    });
    expect(invalidReg.ok).toBe(false);
    expect(invalidReg.error?.code).toBe('VALIDATION_ERROR');

    const missingId = await handlers[RESOLVER_OPERATIONS.GET_CHANGE]({
      payload: { changeId: '   ' },
    });
    expect(missingId.ok).toBe(false);
    expect(missingId.error?.code).toBe('VALIDATION_ERROR');

    const failingStorage = {
      get: async () => {
        throw new Error('KVS timeout');
      },
      set: async () => {
        throw new Error('KVS timeout');
      },
      delete: async () => {
        throw new Error('KVS timeout');
      },
      queryPrefix: async () => {
        throw new Error('KVS timeout');
      },
    };
    const failingContainer = createPartscopeContainer(failingStorage, mockJira);
    const failingHandlers = createPartscopeHandlers(failingContainer);
    const storageFailure = await failingHandlers[RESOLVER_OPERATIONS.LIST_CHANGES]();
    expect(storageFailure.ok).toBe(false);
    expect(storageFailure.error?.code).toBe('INTERNAL_ERROR');
  });
});
