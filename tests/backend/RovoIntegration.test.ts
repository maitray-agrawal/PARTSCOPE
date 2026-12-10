import { describe, expect, it } from 'vitest';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import { createPartscopeContainer } from '../../src/backend/resolvers/partscopeResolver';
import type { JiraClient } from '../../src/backend/services/JiraIntegrationService';
import {
  createRovoActionHandler,
  createRovoActionHandlers,
} from '../../src/rovo/rovoActions';
import { ROVO_GUARDRAILS } from '../../src/shared/constants';
import type {
  ApiResponse,
  RovoContextInvestigation,
  RovoEvidenceActionResponse,
  RovoRemediationActionResponse,
} from '../../src/shared/api';

const unusedJira: JiraClient = {
  createIssue: async () => {
    throw new Error('Rovo actions must never create Jira issues.');
  },
};

async function seedAnalyzedChange() {
  const storage = new InMemoryStorageAdapter();
  const container = createPartscopeContainer(storage, unusedJira);

  const change = await container.changeService.registerChange(
    {
      changeReference: 'SCN-2026-0419',
      supplier: 'Apex Interconnects',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-204B',
      summary: 'Discontinue P-204 connector, propose P-204B',
      projectKey: 'ENG',
    },
    'acct-seed-1'
  );
  await container.assessmentService.analyzeChange(change.id);

  return { storage, container, change };
}

describe('Rovo Read-Only Integration', () => {
  it('returns complete assessment context with vehicle variants, components, specs, quality investigations, and uncertainty labels', async () => {
    const { container, change } = await seedAnalyzedChange();
    const handlers = createRovoActionHandlers(container.rovoService);

    // Official Forge Rovo Action payload places inputs at top-level without context required
    const res = (await handlers.getAssessment({
      changeId: change.id,
    })) as ApiResponse<RovoContextInvestigation>;

    expect(res.ok).toBe(true);
    const data = res.data!;

    expect(data.available).toBe(true);
    expect(data.verifiedInSite).toBe(false);
    expect(data.confirmedFindingsCount).toBe(5);
    expect(data.potentialFindingsCount).toBe(1);
    expect(data.unknownFindingsCount).toBe(1);
    expect(data.guardrails).toEqual([...ROVO_GUARDRAILS]);

    // A. Affected vehicle variants
    expect(data.affectedVehicleVariants.map((v) => v.nodeId).sort()).toEqual([
      'VAR-EV-SEDAN',
      'VAR-FLEET-VAN',
      'VAR-HYBRID-SUV',
    ]);

    // Affected components
    expect(data.affectedComponents.map((c) => c.nodeId)).toEqual(['COMP-H-410']);

    // Specs & validation procedures
    expect(data.relevantProceduresAndSpecs.map((s) => s.nodeId).sort()).toEqual([
      'SPEC-HV-012',
      'VAL-THERM-09',
    ]);

    // Quality investigations
    expect(data.qualityInvestigations.map((q) => q.nodeId)).toEqual([
      'QI-2026-07',
    ]);

    // B, C, D. Preserve CONFIRMED, POTENTIAL, UNKNOWN across allFindings
    const byNode = new Map(data.allFindings.map((f) => [f.nodeId, f]));
    expect(byNode.get('VAR-EV-SEDAN')?.classification).toBe('CONFIRMED');
    expect(byNode.get('VAR-FLEET-VAN')?.classification).toBe('POTENTIAL');
    expect(byNode.get('QI-2026-07')?.classification).toBe('UNKNOWN');
    expect(byNode.get('VAR-EV-SEDAN')?.relationshipPath).toEqual([
      'COMP-P-204',
      'COMP-H-410',
      'VAR-EV-SEDAN',
    ]);

    // E–J. Evidence sources, statuses, and explicit missing references
    const evById = new Map(data.evidenceSources.map((e) => [e.evidenceId, e]));
    expect(evById.get('EV-BOM-101')?.status).toBe('CURRENT');
    expect(evById.get('EV-BOM-101')?.sourceReference).toBe('PLM-EBOM-4410');
    expect(evById.get('EV-OUTDATED-301')?.status).toBe('OUTDATED');
    expect(evById.get('EV-VAL-501')?.status).toBe('MISSING');
    expect(evById.get('EV-CONFLICT-401')?.status).toBe('CONFLICTING');
    expect(evById.get('EV-MISSING-QI-2026-07')?.sourceReference).toBe('MISSING');
    expect(byNode.get('QI-2026-07')?.evidenceReferences).toContain(
      'EV-MISSING-QI-2026-07:MISSING (MISSING)'
    );

    expect(data.dependencyPaths).toHaveLength(7);
    expect(data.assessmentWarnings.length).toBeGreaterThan(0);
    expect(data.remediationSummary).toBeNull();
  });

  it('retrieves evidence details, handles unknown evidenceId explicitly, and reports read-only remediation status', async () => {
    const { container, change } = await seedAnalyzedChange();
    const handlers = createRovoActionHandlers(container.rovoService);

    const conflictRes = (await handlers.getEvidence({
      changeId: change.id,
      evidenceId: 'EV-CONFLICT-401',
    })) as ApiResponse<RovoEvidenceActionResponse>;

    expect(conflictRes.ok).toBe(true);
    expect(conflictRes.data?.evidenceFound).toBe(true);
    expect(conflictRes.data?.evidence).toHaveLength(1);
    expect(conflictRes.data?.evidence[0].status).toBe('CONFLICTING');

    const unknownEvRes = (await handlers.getEvidence({
      changeId: change.id,
      evidenceId: 'EV-DOES-NOT-EXIST',
    })) as ApiResponse<RovoEvidenceActionResponse>;
    expect(unknownEvRes.ok).toBe(true);
    expect(unknownEvRes.data?.evidenceFound).toBe(false);
    expect(unknownEvRes.data?.evidence).toEqual([]);
    expect(unknownEvRes.data?.warnings[0]).toContain('EV-DOES-NOT-EXIST');

    // Propose remediation (read-only view via Rovo; never approves or creates Jira issues)
    await container.remediationService.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'ENG',
    });

    const remRes = (await handlers.getRemediation({
      changeId: change.id,
    })) as ApiResponse<RovoRemediationActionResponse>;
    expect(remRes.ok).toBe(true);
    expect(remRes.data?.remediationSummary?.status).toBe('PENDING_APPROVAL');
    expect(remRes.data?.remediationSummary?.approvalRequired).toBe(true);
    expect(remRes.data?.remediationSummary?.createdJiraIssueKeys).toEqual([]);
    expect(remRes.data?.guardrails).toEqual([...ROVO_GUARDRAILS]);

    const asmWithProposal = (await handlers.getAssessment({
      changeId: change.id,
    })) as ApiResponse<RovoContextInvestigation>;
    expect(asmWithProposal.data?.remediationSummary?.status).toBe('PENDING_APPROVAL');
    expect(asmWithProposal.data?.remediationSummary?.approvalRequired).toBe(true);
  });

  it('routes actions correctly and returns structured errors for invalid, missing, unknown, and storage-failing inputs', async () => {
    const { container, change } = await seedAnalyzedChange();
    const handlers = createRovoActionHandlers(container.rovoService);
    const unified = createRovoActionHandler(container.rovoService);

    // Unified router with legacy inputs wrapper and actionKey
    const routedEvidence = (await unified(
      { inputs: { changeId: change.id, evidenceId: 'EV-OUTDATED-301' } },
      { actionKey: 'get-evidence-details' }
    )) as ApiResponse<RovoEvidenceActionResponse>;
    expect(routedEvidence.ok).toBe(true);
    expect(routedEvidence.data?.evidence[0].status).toBe('OUTDATED');

    const routedRem = (await unified(
      { changeId: change.id },
      { actionKey: 'get-remediation-summary' }
    )) as ApiResponse<RovoRemediationActionResponse>;
    expect(routedRem.ok).toBe(true);

    // Missing changeId, empty changeId, oversized changeId, malformed payloads
    for (const badPayload of [
      null,
      undefined,
      [],
      'EC-P204-P204B',
      {},
      { changeId: '   ' },
      { changeId: 'X'.repeat(200) },
      { inputs: 'not-an-object' },
    ]) {
      const errRes = (await handlers.getAssessment(badPayload)) as ApiResponse<unknown>;
      expect(errRes.ok).toBe(false);
      expect(errRes.error?.code).toBe('VALIDATION_ERROR');
    }

    // Invalid evidenceId type
    const badEvType = (await handlers.getEvidence({
      changeId: change.id,
      evidenceId: 42,
    })) as ApiResponse<unknown>;
    expect(badEvType.ok).toBe(false);
    expect(badEvType.error?.code).toBe('VALIDATION_ERROR');

    // Unknown assessment -> NOT_FOUND
    const unknownAsm = (await handlers.getAssessment({
      changeId: 'EC-NON-EXISTENT',
    })) as ApiResponse<unknown>;
    expect(unknownAsm.ok).toBe(false);
    expect(unknownAsm.error?.code).toBe('NOT_FOUND');

    // Storage failure surfaces cleanly without throwing raw unhandled error
    const failingStorage = {
      get: async () => {
        throw new Error('KVS unreachable');
      },
      set: async () => {
        throw new Error('KVS unreachable');
      },
      delete: async () => {
        throw new Error('KVS unreachable');
      },
      queryPrefix: async () => {
        throw new Error('KVS unreachable');
      },
      transact: async () => {
        throw new Error('KVS unreachable');
      },
    };
    const failingContainer = createPartscopeContainer(failingStorage, unusedJira);
    const failingHandlers = createRovoActionHandlers(failingContainer.rovoService);
    const storageErr = (await failingHandlers.getAssessment({
      changeId: change.id,
    })) as ApiResponse<unknown>;
    expect(storageErr.ok).toBe(false);
    expect(storageErr.error?.code).toBe('INTERNAL_ERROR');
  });
});
