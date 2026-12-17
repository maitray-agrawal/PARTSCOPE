import { describe, expect, it } from 'vitest';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import {
  createPartscopeContainer,
  createPartscopeHandlers,
} from '../../src/backend/resolvers/partscopeResolver';
import type { JiraClient } from '../../src/backend/services/JiraIntegrationService';
import { RESOLVER_OPERATIONS } from '../../src/shared/constants';

const mockJira: JiraClient = {
  createIssue: async (input) => ({
    id: '9001',
    key: `${input.projectKey}-9001`,
    url: `https://example.atlassian.net/browse/${input.projectKey}-9001`,
  }),
  findIssuesByLabel: async () => [],
};

describe('Forge Resolver End-to-End Workflow & Security', () => {
  it('runs the full P-204 -> P-204B workflow across resolver handlers', async () => {
    const storage = new InMemoryStorageAdapter();
    const container = createPartscopeContainer(storage, mockJira);
    const handlers = createPartscopeHandlers(container);

    const health = await handlers[RESOLVER_OPERATIONS.GET_HEALTH]();
    expect(health.ok).toBe(true);
    expect(health.data?.rovoAvailabilityMode).toBe('JIRA_RUNTIME_BRIDGE');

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
    expect(reg.data?.change.createdBy).toBe('acct-eng-1');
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

    // Different caller accountId cannot execute another reviewer's approval
    const unauthorizedExec = await handlers[RESOLVER_OPERATIONS.CREATE_REMEDIATION]({
      payload: { changeId, proposalId },
      context: { accountId: 'acct-attacker' },
    });
    expect(unauthorizedExec.ok).toBe(false);
    expect(unauthorizedExec.error?.code).toBe('PERMISSION_DENIED');

    const created = await handlers[RESOLVER_OPERATIONS.CREATE_REMEDIATION]({
      payload: { changeId, proposalId },
      context: { accountId: 'acct-eng-1' },
    });
    expect(created.ok).toBe(true);
    expect(created.data!.createdIssueKeys.length).toBe(
      proposed.data!.proposal.tasks.length
    );
  });

  it('rejects missing accountId, accountId payload injection, unknown changes, malformed payloads, and storage failures', async () => {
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

    // Attempt to inject accountId/createdBy via registerChange payload
    const injectedReg = await handlers[RESOLVER_OPERATIONS.REGISTER_CHANGE]({
      payload: {
        changeReference: 'SCN-1',
        supplier: 'Acme',
        oldComponentId: 'P-204',
        proposedComponentId: 'P-204B',
        summary: 'Summary',
        ...({ accountId: 'spoofed-user' } as object),
      },
      context: { accountId: 'real-user' },
    });
    expect(injectedReg.ok).toBe(false);
    expect(injectedReg.error?.code).toBe('VALIDATION_ERROR');

    const missingId = await handlers[RESOLVER_OPERATIONS.GET_CHANGE]({
      payload: { changeId: '   ' },
    });
    expect(missingId.ok).toBe(false);
    expect(missingId.error?.code).toBe('VALIDATION_ERROR');

    const unknownChange = await handlers[RESOLVER_OPERATIONS.GET_CHANGE]({
      payload: { changeId: 'EC-UNKNOWN-999' },
    });
    expect(unknownChange.ok).toBe(false);
    expect(unknownChange.error?.code).toBe('NOT_FOUND');

    const missingAuthProjectUpdate = await handlers[
      RESOLVER_OPERATIONS.UPDATE_PROPOSAL_PROJECT
    ]({
      payload: {
        changeId: 'EC-P204-P204B',
        proposalId: 'PROP-EC-P204-P204B',
        targetProjectKey: 'ENG',
      },
    });
    expect(missingAuthProjectUpdate.ok).toBe(false);
    expect(missingAuthProjectUpdate.error?.code).toBe('PERMISSION_DENIED');

    // Decision without Forge context accountId
    const missingAuth = await handlers[
      RESOLVER_OPERATIONS.RECORD_REMEDIATION_DECISION
    ]({
      payload: {
        changeId: 'EC-P204-P204B',
        proposalId: 'PROP-EC-P204-P204B',
        decision: 'APPROVE',
      },
    });
    expect(missingAuth.ok).toBe(false);
    expect(missingAuth.error?.code).toBe('PERMISSION_DENIED');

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
      transact: async () => {
        throw new Error('KVS timeout');
      },
    };
    const failingContainer = createPartscopeContainer(failingStorage, mockJira);
    const failingHandlers = createPartscopeHandlers(failingContainer);
    const storageFailure = await failingHandlers[RESOLVER_OPERATIONS.LIST_CHANGES]();
    expect(storageFailure.ok).toBe(false);
    expect(storageFailure.error?.code).toBe('INTERNAL_ERROR');
  });

  it('enforces read-only Rovo investigation, authenticated caller context, and structured errors across handlers', async () => {
    const storage = new InMemoryStorageAdapter();
    let jiraCallCount = 0;
    const trackingJira: JiraClient = {
      createIssue: async (input) => {
        jiraCallCount += 1;
        return {
          id: String(jiraCallCount),
          key: `${input.projectKey}-${jiraCallCount}`,
          url: `https://example.atlassian.net/browse/${input.projectKey}-${jiraCallCount}`,
        };
      },
      findIssuesByLabel: async () => [],
    };

    const container = createPartscopeContainer(storage, trackingJira);
    const handlers = createPartscopeHandlers(container);

    const reg = await handlers[RESOLVER_OPERATIONS.REGISTER_CHANGE]({
      payload: {
        changeReference: 'SCN-RESOLVER-2',
        supplier: 'Apex Interconnects',
        oldComponentId: 'P-204',
        proposedComponentId: 'P-204B',
        summary: 'Resolver boundary acceptance verification',
        projectKey: 'PART',
      },
      context: { accountId: 'acct-owner-1' },
    });
    expect(reg.ok).toBe(true);
    const changeId = reg.data!.change.id;

    await handlers[RESOLVER_OPERATIONS.ANALYZE_CHANGE]({
      payload: { changeId },
    });

    const proposeRes = await handlers[RESOLVER_OPERATIONS.PROPOSE_REMEDIATION]({
      payload: { changeId, targetProjectKey: 'PART' },
    });
    expect(proposeRes.ok).toBe(true);
    expect(jiraCallCount).toBe(0);

    const proposalId = proposeRes.data!.proposal.id;
    await handlers[RESOLVER_OPERATIONS.RECORD_REMEDIATION_DECISION]({
      payload: { changeId, proposalId, decision: 'APPROVE' },
      context: { accountId: 'acct-reviewer-hidden' },
    });

    const rovoRes = await handlers[RESOLVER_OPERATIONS.INVESTIGATE_WITH_ROVO]({
      payload: { changeId },
    });
    expect(rovoRes.ok).toBe(true);
    expect(jiraCallCount).toBe(0);
    expect(rovoRes.data!.remediationSummary?.approvalRequired).toBe(false);
    expect(JSON.stringify(rovoRes.data)).not.toContain('acct-reviewer-hidden');
    expect(JSON.stringify(rovoRes.data)).not.toContain('approvedBy');

    const missingCreateCtx = await handlers[RESOLVER_OPERATIONS.CREATE_REMEDIATION]({
      payload: { changeId, proposalId },
    });
    expect(missingCreateCtx.ok).toBe(false);
    expect(missingCreateCtx.error?.code).toBe('PERMISSION_DENIED');
    expect(jiraCallCount).toBe(0);

    const spoofedCreateCtx = await handlers[RESOLVER_OPERATIONS.CREATE_REMEDIATION]({
      payload: {
        changeId,
        proposalId,
        ...({ accountId: 'acct-reviewer-hidden' } as object),
      },
      context: { accountId: 'acct-reviewer-hidden' },
    });
    expect(spoofedCreateCtx.ok).toBe(false);
    expect(spoofedCreateCtx.error?.code).toBe('VALIDATION_ERROR');
    expect(jiraCallCount).toBe(0);

    for (const op of [
      RESOLVER_OPERATIONS.ANALYZE_CHANGE,
      RESOLVER_OPERATIONS.GET_ASSESSMENT,
      RESOLVER_OPERATIONS.GET_EVIDENCE,
      RESOLVER_OPERATIONS.INVESTIGATE_WITH_ROVO,
    ] as const) {
      const invalid = await handlers[op]({
        payload: { changeId: '' },
      });
      expect(invalid.ok).toBe(false);
      expect(invalid.error?.code).toBe('VALIDATION_ERROR');
    }
  });
});
