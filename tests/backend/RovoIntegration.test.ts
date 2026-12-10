import { describe, expect, it } from 'vitest';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter.js';
import { createPartscopeContainer } from '../../src/backend/resolvers/partscopeResolver.js';
import type { JiraClient } from '../../src/backend/services/JiraIntegrationService.js';
import {
  createRovoActionHandler,
  createRovoActionHandlers,
} from '../../src/rovo/rovoActions.js';
import { ROVO_GUARDRAILS } from '../../src/shared/constants.js';
import type { RovoContextInvestigation } from '../../src/shared/api.js';

const unusedJira: JiraClient = {
  createIssue: async () => {
    throw new Error('Rovo tests must never create Jira issues.');
  },
};

describe('Rovo Read-Only Integration', () => {
  it('returns only retrieved assessment records, preserves uncertainty, and reports unverified site status', async () => {
    const storage = new InMemoryStorageAdapter();
    const container = createPartscopeContainer(storage, unusedJira);

    const change = await container.changeService.registerChange({
      changeReference: 'SCN-2026-0419',
      supplier: 'Apex Interconnects',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-204B',
      summary: 'Discontinue P-204 connector',
    });
    await container.assessmentService.analyzeChange(change.id);

    const handleRovoAction = createRovoActionHandler(container.rovoService);

    const assessmentRes = (await handleRovoAction(
      { inputs: { changeId: change.id } },
      { actionKey: 'get-assessment-context' }
    )) as { ok: boolean; data?: RovoContextInvestigation };

    expect(assessmentRes.ok).toBe(true);
    expect(assessmentRes.data?.verifiedInSite).toBe(false);
    expect(assessmentRes.data?.confirmedFindingsCount).toBe(5);
    expect(assessmentRes.data?.potentialFindingsCount).toBe(1);
    expect(assessmentRes.data?.unknownFindingsCount).toBe(1);
    expect(assessmentRes.data?.guardrails).toEqual([...ROVO_GUARDRAILS]);
    expect(assessmentRes.data?.evidenceGaps.length).toBeGreaterThan(0);

    const evidenceRes = (await handleRovoAction(
      { inputs: { changeId: change.id, evidenceId: 'EV-CONFLICT-401' } },
      { actionKey: 'get-evidence-details' }
    )) as { ok: boolean; data?: { evidence: Array<{ id: string; status: string }> } };

    expect(evidenceRes.ok).toBe(true);
    expect(evidenceRes.data?.evidence).toHaveLength(1);
    expect(evidenceRes.data?.evidence[0].id).toBe('EV-CONFLICT-401');
    expect(evidenceRes.data?.evidence[0].status).toBe('CONFLICTING');

    const dedicated = createRovoActionHandlers(container.rovoService);
    const remRes = (await dedicated.getRemediation({
      inputs: { changeId: change.id },
    })) as { ok: boolean; data?: { changeId: string; proposal: unknown; guardrails: string[] } };
    expect(remRes.ok).toBe(true);
    expect(remRes.data?.changeId).toBe(change.id);
    expect(remRes.data?.proposal).toBeNull();
    expect(remRes.data?.guardrails).toEqual([...ROVO_GUARDRAILS]);
  });
});
