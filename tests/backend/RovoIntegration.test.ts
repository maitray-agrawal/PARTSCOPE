import { describe, expect, it } from 'vitest';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import type { StorageAdapter } from '../../src/backend/repositories/StorageAdapter';
import { createPartscopeContainer } from '../../src/backend/resolvers/partscopeResolver';
import type { JiraClient } from '../../src/backend/services/JiraIntegrationService';
import {
  createRovoActionHandler,
  createRovoActionHandlers,
  ROVO_MAX_PAYLOAD_BYTES,
} from '../../src/rovo/rovoActions';
import { buildImpactSummaryReport } from '../../src/shared/impactSummary';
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
  findIssuesByLabel: async () => [],
};

async function seedAnalyzedChange(jiraClient: JiraClient = unusedJira) {
  const storage = new InMemoryStorageAdapter();
  const container = createPartscopeContainer(storage, jiraClient);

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

describe('Rovo Read-Only Integration & Privacy', () => {
  it('returns complete assessment context with vehicle variants, components, specs, quality investigations, and uncertainty labels', async () => {
    const { container, change } = await seedAnalyzedChange();
    const handlers = createRovoActionHandlers(container.rovoService);

    const res = (await handlers.getAssessment({
      changeId: change.id,
    })) as ApiResponse<RovoContextInvestigation>;

    expect(res.ok).toBe(true);
    const data = res.data!;

    expect(data.available).toBe(true);
    expect(data.manifestConfigured).toBe(true);
    expect(data.runtimeAvailabilityMode).toBe('JIRA_RUNTIME_BRIDGE');
    expect(data.statusMessage).toContain('rovo.isEnabled()');
    expect(data).not.toHaveProperty('verifiedInSite');
    expect(data.confirmedFindingsCount).toBe(6);
    expect(data.potentialFindingsCount).toBe(1);
    expect(data.unknownFindingsCount).toBe(1);
    expect(data.guardrails).toEqual([...ROVO_GUARDRAILS]);

    expect(data.affectedVehicleVariants.map((v) => v.nodeId).sort()).toEqual([
      'VAR-EV-SEDAN',
      'VAR-FLEET-VAN',
      'VAR-HYBRID-SUV',
    ]);
    expect(data.affectedComponents.map((c) => c.nodeId)).toEqual(['COMP-H-410']);
    expect(data.relevantProceduresAndSpecs.map((s) => s.nodeId).sort()).toEqual([
      'SPEC-HV-012',
      'VAL-LATCH-10',
      'VAL-THERM-09',
    ]);
    expect(data.qualityInvestigations.map((q) => q.nodeId)).toEqual([
      'QI-2026-07',
    ]);

    const byNode = new Map(data.allFindings.map((f) => [f.nodeId, f]));
    expect(byNode.get('VAR-EV-SEDAN')?.classification).toBe('CONFIRMED');
    expect(byNode.get('VAR-FLEET-VAN')?.classification).toBe('POTENTIAL');
    expect(byNode.get('QI-2026-07')?.classification).toBe('UNKNOWN');
    expect(byNode.get('VAR-EV-SEDAN')?.relationshipPath).toEqual([
      'COMP-P-204',
      'COMP-H-410',
      'VAR-EV-SEDAN',
    ]);

    const evById = new Map(data.evidenceSources.map((e) => [e.evidenceId, e]));
    expect(evById.get('EV-BOM-101')?.status).toBe('CURRENT');
    expect(evById.get('EV-BOM-101')?.sourceReference).toBe('SYN-BOM-101');
    expect(evById.get('EV-OLD-301')?.status).toBe('OUTDATED');
    expect(evById.get('EV-MISSING-501')?.status).toBe('MISSING');
    expect(evById.get('EV-CONFLICT-401')?.status).toBe('CONFLICTING');
    expect(evById.get('EV-UNRESOLVED-701')?.sourceReference).toBe('MISSING');
    expect(byNode.get('QI-2026-07')?.evidenceReferences).toContain(
      'EV-UNRESOLVED-701 · MISSING [MISSING]'
    );

    expect(data.dependencyPaths).toHaveLength(8);
    expect(data.assessmentWarnings.length).toBeGreaterThan(0);
    expect(data.remediationSummary).toBeNull();
  });

  it('strips reviewer account IDs and raw proposal objects from Rovo responses while preserving task states', async () => {
    const jiraClient: JiraClient = {
      createIssue: async (input) => ({
        id: '501',
        key: `${input.projectKey}-501`,
        url: `https://one-atlas-euxm.atlassian.net/browse/${input.projectKey}-501`,
      }),
      findIssuesByLabel: async () => [],
    };
    const { container, change } = await seedAnalyzedChange(jiraClient);
    const proposal = await container.remediationService.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'ENG',
    });

    // Partially approve (first task APPROVED, others REJECTED) using a secret accountId
    const approved = await container.remediationService.recordDecision(
      {
        changeId: change.id,
        proposalId: proposal.id,
        decision: 'APPROVE',
        approvedTaskIds: [proposal.tasks[0].id],
      },
      'acct-secret-reviewer-123'
    );
    expect(approved.approvedBy).toBe('acct-secret-reviewer-123');

    await container.remediationService.createRemediation(
      { changeId: change.id, proposalId: proposal.id },
      'acct-secret-reviewer-123'
    );

    const handlers = createRovoActionHandlers(container.rovoService);
    const remRes = (await handlers.getRemediation({
      changeId: change.id,
    })) as ApiResponse<RovoRemediationActionResponse>;
    const asmRes = (await handlers.getAssessment({
      changeId: change.id,
    })) as ApiResponse<RovoContextInvestigation>;

    expect(remRes.ok).toBe(true);
    expect(asmRes.ok).toBe(true);

    const serializedRem = JSON.stringify(remRes);
    const serializedAsm = JSON.stringify(asmRes);

    for (const serialized of [serializedRem, serializedAsm]) {
      expect(serialized).not.toContain('acct-secret-reviewer-123');
      expect(serialized).not.toContain('approvedBy');
      expect(serialized).not.toContain('approvedAt');
      expect(serialized).not.toContain('rejectedBy');
      expect(serialized).not.toContain('rejectedAt');
      expect(serialized).not.toContain('rejectionReason');
    }

    expect(remRes.data).not.toHaveProperty('proposal');
    expect(remRes.data?.remediationSummary?.proposalId).toBe(proposal.id);
    expect(remRes.data?.remediationSummary?.targetProjectKey).toBe('ENG');
    expect(remRes.data?.remediationSummary?.status).toBe('CREATED');
    expect(remRes.data?.remediationSummary?.approvalRequired).toBe(false);
    expect(remRes.data?.remediationSummary?.createdJiraIssueKeys).toEqual(['ENG-501']);
    expect(remRes.data?.remediationSummary?.tasks[0].approvalState).toBe('CREATED');
    expect(remRes.data?.remediationSummary?.tasks[0].jiraIssueUrl).toBe(
      'https://one-atlas-euxm.atlassian.net/browse/ENG-501'
    );
    expect(remRes.data?.remediationSummary?.tasks[1].approvalState).toBe('REJECTED');

    // Also test rejected proposal sanitization
    const rejectedChange = await container.changeService.registerChange({
      changeReference: 'SCN-2026-0420',
      supplier: 'Apex Interconnects',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-999',
      summary: 'Rejected test case',
      projectKey: 'ENG',
    });
    await container.assessmentService.analyzeChange(rejectedChange.id);
    const rejProp = await container.remediationService.proposeRemediation({
      changeId: rejectedChange.id,
      targetProjectKey: 'ENG',
    });
    await container.remediationService.recordDecision(
      {
        changeId: rejectedChange.id,
        proposalId: rejProp.id,
        decision: 'REJECT',
        rejectionReason: 'Internal confidential reason',
      },
      'acct-secret-rejecter-999'
    );

    const rejRovo = (await handlers.getRemediation({
      changeId: rejectedChange.id,
    })) as ApiResponse<RovoRemediationActionResponse>;
    const serializedRej = JSON.stringify(rejRovo);
    expect(serializedRej).not.toContain('acct-secret-rejecter-999');
    expect(serializedRej).not.toContain('rejectedBy');
    expect(serializedRej).not.toContain('Internal confidential reason');
    expect(rejRovo.data?.remediationSummary?.status).toBe('REJECTED');
    expect(rejRovo.data?.remediationSummary?.approvalRequired).toBe(false);
    expect(Buffer.byteLength(serializedAsm, 'utf8')).toBeLessThan(
      ROVO_MAX_PAYLOAD_BYTES
    );
  });

  it('maps approvalRequired accurately across all 7 proposal statuses while preserving task approvalState', async () => {
    const { storage, container, change } = await seedAnalyzedChange();
    const handlers = createRovoActionHandlers(container.rovoService);
    const proposal = await container.remediationService.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'ENG',
    });

    const cases: Array<{
      status:
        | 'DRAFT'
        | 'PENDING_APPROVAL'
        | 'APPROVED'
        | 'REJECTED'
        | 'PARTIALLY_CREATED'
        | 'CREATED'
        | 'FAILED';
      approvedBy: string | null;
      expectedApprovalRequired: boolean;
      taskApprovalState: 'PROPOSED' | 'APPROVED' | 'REJECTED' | 'CREATED' | 'FAILED';
    }> = [
      {
        status: 'DRAFT',
        approvedBy: null,
        expectedApprovalRequired: true,
        taskApprovalState: 'PROPOSED',
      },
      {
        status: 'PENDING_APPROVAL',
        approvedBy: null,
        expectedApprovalRequired: true,
        taskApprovalState: 'PROPOSED',
      },
      {
        status: 'APPROVED',
        approvedBy: 'acct-reviewer',
        expectedApprovalRequired: false,
        taskApprovalState: 'APPROVED',
      },
      {
        status: 'REJECTED',
        approvedBy: null,
        expectedApprovalRequired: false,
        taskApprovalState: 'REJECTED',
      },
      {
        status: 'PARTIALLY_CREATED',
        approvedBy: 'acct-reviewer',
        expectedApprovalRequired: false,
        taskApprovalState: 'CREATED',
      },
      {
        status: 'CREATED',
        approvedBy: 'acct-reviewer',
        expectedApprovalRequired: false,
        taskApprovalState: 'CREATED',
      },
      {
        status: 'FAILED',
        approvedBy: 'acct-reviewer',
        expectedApprovalRequired: false,
        taskApprovalState: 'FAILED',
      },
      {
        status: 'FAILED',
        approvedBy: null,
        expectedApprovalRequired: true,
        taskApprovalState: 'FAILED',
      },
    ];

    for (const c of cases) {
      const updated = {
        ...proposal,
        status: c.status,
        approvedBy: c.approvedBy,
        tasks: proposal.tasks.map((t, idx) => ({
          ...t,
          approvalState: idx === 0 ? c.taskApprovalState : ('PROPOSED' as const),
        })),
      };
      await storage.set(`remediation:${proposal.id}`, updated);

      const rem = (await handlers.getRemediation({
        changeId: change.id,
      })) as ApiResponse<RovoRemediationActionResponse>;
      expect(rem.ok).toBe(true);
      expect(rem.data?.remediationSummary?.status).toBe(c.status);
      expect(rem.data?.remediationSummary?.approvalRequired).toBe(
        c.expectedApprovalRequired
      );
      expect(rem.data?.remediationSummary?.tasks[0].approvalState).toBe(
        c.taskApprovalState
      );
      expect(JSON.stringify(rem)).not.toContain('acct-reviewer');
    }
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
  });

  it('routes actions correctly and returns structured errors for invalid, missing, unknown, and storage-failing inputs', async () => {
    const { container, change } = await seedAnalyzedChange();
    const handlers = createRovoActionHandlers(container.rovoService);
    const unified = createRovoActionHandler(container.rovoService);

    const routedEvidence = (await unified(
      { inputs: { changeId: change.id, evidenceId: 'EV-OLD-301' } },
      { actionKey: 'get-evidence-details' }
    )) as ApiResponse<RovoEvidenceActionResponse>;
    expect(routedEvidence.ok).toBe(true);
    expect(routedEvidence.data?.evidence[0].status).toBe('OUTDATED');

    const routedRem = (await unified(
      { changeId: change.id },
      { actionKey: 'get-remediation-summary' }
    )) as ApiResponse<RovoRemediationActionResponse>;
    expect(routedRem.ok).toBe(true);

    for (const badPayload of [
      null,
      [],
      true,
      Number.NaN,
      { changeId: 'X'.repeat(200) },
      { inputs: 'not-an-object' },
    ]) {
      const errRes = (await handlers.getAssessment(badPayload)) as ApiResponse<unknown>;
      expect(errRes.ok).toBe(false);
      expect(errRes.error?.code).toBe('VALIDATION_ERROR');
      expect(errRes.error?.message).toContain('EC-P204-P204B');
      expect(errRes.error?.message).not.toMatch(/TypeError|at\s+\w+\s+\(/);
    }

    // Empty / omitted / whitespace / 'latest' resolves most recent existing analyzed change
    for (const latestShape of [undefined, {}, { changeId: '   ' }, { changeId: 'latest' }]) {
      const latestRes = (await handlers.getAssessment(
        latestShape
      )) as ApiResponse<RovoContextInvestigation>;
      expect(latestRes.ok).toBe(true);
      expect(latestRes.data?.changeId).toBe(change.id);
    }

    const badEvType = (await handlers.getEvidence({
      changeId: change.id,
      evidenceId: 42,
    })) as ApiResponse<unknown>;
    expect(badEvType.ok).toBe(false);
    expect(badEvType.error?.code).toBe('VALIDATION_ERROR');

    const unknownAsm = (await handlers.getAssessment({
      changeId: 'EC-NON-EXISTENT',
    })) as ApiResponse<unknown>;
    expect(unknownAsm.ok).toBe(false);
    expect(unknownAsm.error?.code).toBe('NOT_FOUND');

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

  it('serves real LIVE Jira project findings, URLs, and priority rankings across all 3 GET Rovo actions with zero writes', async () => {
    const storage = new InMemoryStorageAdapter();
    let writeCalled = false;
    const liveReadOnlyJira: JiraClient = {
      createIssue: async () => {
        writeCalled = true;
        throw new Error('Rovo must never create Jira issues.');
      },
      findIssuesByLabel: async () => [],
      verifyProject: async (key) => ({
        id: '77',
        key,
        name: 'Chassis Live Engineering',
      }),
      fetchProjectIssuesPaginated: async () => ({
        issues: [
          {
            id: '5001',
            key: 'CHAS-1',
            summary: 'Replace bracket BRK-900',
            descriptionText: 'Main live ECN ticket for BRK-900.',
            issueType: 'Task',
            status: 'Done',
            statusCategory: 'done',
            components: ['Chassis'],
            labels: ['ecn'],
            fixVersions: ['MY27'],
            updated: '2026-12-15T00:00:00.000Z',
            url: 'https://one-atlas-euxm.atlassian.net/browse/CHAS-1',
            links: [
              {
                typeName: 'Blocks',
                direction: 'outward',
                linkLabel: 'blocks',
                targetKey: 'CHAS-2',
              },
            ],
          },
          {
            id: '5002',
            key: 'CHAS-2',
            summary: 'Fatigue validation DVP for Sedan Chassis',
            descriptionText: 'Detailed chassis fatigue bench procedure.',
            issueType: 'Validation Task',
            status: 'Blocked',
            statusCategory: 'indeterminate',
            components: ['Chassis'],
            labels: ['validation'],
            fixVersions: ['MY27'],
            updated: '2026-10-01T00:00:00.000Z',
            url: 'https://one-atlas-euxm.atlassian.net/browse/CHAS-2',
            links: [],
          },
        ],
        truncated: false,
        warnings: [],
        pagesFetched: 1,
      }),
    };

    const container = createPartscopeContainer(storage, liveReadOnlyJira);
    const liveChange = await container.changeService.registerLiveChange(
      {
        projectKey: 'CHAS',
        changeReference: 'ECN-CHAS-900',
        supplier: 'Atlas Chassis GmbH',
        oldComponentId: 'CHAS-1',
        proposedComponentId: 'BRK-900B',
        summary: 'Replace chassis bracket BRK-900',
      },
      'acct-live-eng'
    );
    const { assessment } = await container.assessmentService.analyzeChange(
      liveChange.id
    );

    const summary = buildImpactSummaryReport(assessment);
    expect(summary.mode).toBe('LIVE');
    expect(summary.projectKey).toBe('CHAS');
    expect(summary.needsHumanReviewFirst[0].code).toBe('CHAS-2');
    expect(summary.needsHumanReviewFirst[0].evidenceStatus).toBe('CONFLICTING');

    const unified = createRovoActionHandler(container.rovoService);
    const ctxRes = (await unified(
      { changeId: liveChange.id },
      { actionKey: 'get-assessment-context', accountId: 'acct-tester' }
    )) as ApiResponse<RovoContextInvestigation>;
    expect(ctxRes.ok).toBe(true);
    expect(ctxRes.data?.mode).toBe('LIVE');
    expect(ctxRes.data?.projectKey).toBe('CHAS');
    expect(ctxRes.data?.summary).toContain('[LIVE Jira project CHAS]');
    expect(ctxRes.data?.allFindings.map((f) => f.code)).toEqual(['CHAS-2']);
    expect(ctxRes.data?.evidenceSources[0].url).toBe(
      'https://one-atlas-euxm.atlassian.net/browse/CHAS-2'
    );

    const evRes = (await unified(
      { changeId: liveChange.id, evidenceId: 'EV-JIRA-CHAS-2' },
      { actionKey: 'get-evidence-details', accountId: 'acct-tester' }
    )) as ApiResponse<RovoEvidenceActionResponse>;
    expect(evRes.ok).toBe(true);
    expect(evRes.data?.evidence[0].url).toBe(
      'https://one-atlas-euxm.atlassian.net/browse/CHAS-2'
    );

    const remRes = (await unified(
      { changeId: liveChange.id },
      { actionKey: 'get-remediation-summary', accountId: 'acct-tester' }
    )) as ApiResponse<RovoRemediationActionResponse>;
    expect(remRes.ok).toBe(true);
    expect(remRes.data?.remediationSummary).toBeNull();
    expect(writeCalled).toBe(false);
  });

  it('F-01 & Task-3: answers canonical DEMO cold-start starters read-only with zero writes/Jira calls, resolves aliases, fails clearly on ambiguity, and guides unanalyzed LIVE/unknown IDs', async () => {
    const emptyStorage = new InMemoryStorageAdapter();
    let setCalls = 0;
    let deleteCalls = 0;
    let transactCalls = 0;
    let jiraCalls = 0;
    const trackingStorage: StorageAdapter = {
      get: emptyStorage.get.bind(emptyStorage),
      set: async (k, v) => {
        setCalls += 1;
        return emptyStorage.set(k, v);
      },
      delete: async (k) => {
        deleteCalls += 1;
        return emptyStorage.delete(k);
      },
      queryPrefix: emptyStorage.queryPrefix.bind(emptyStorage),
      transact: async (ops) => {
        transactCalls += 1;
        return emptyStorage.transact(ops);
      },
    };
    const trackedNoJira: JiraClient = {
      createIssue: async () => {
        jiraCalls += 1;
        throw new Error('Must not call Jira during cold start');
      },
      findIssuesByLabel: async () => {
        jiraCalls += 1;
        return [];
      },
      verifyProject: async () => {
        jiraCalls += 1;
        throw new Error('Must not call Jira verifyProject during cold start');
      },
      listProjects: async () => {
        jiraCalls += 1;
        return [];
      },
      fetchProjectIssuesPaginated: async () => {
        jiraCalls += 1;
        throw new Error('Must not scan Jira during cold start');
      },
    };

    const emptyContainer = createPartscopeContainer(trackingStorage, trackedNoJira);
    const emptyRovo = createRovoActionHandler(emptyContainer.rovoService);

    // 1. Cold start with NO saved assessment on every manifest.yml starter text & alias
    const manifestStarters = [
      'Summarize affected vehicle variants and specs for change EC-P204-P204B.',
      'What evidence gaps or conflicts exist for P-204?',
      'Which findings are POTENTIAL or UNKNOWN and need engineering validation?',
      'EC-P204-P204B',
      'P-204',
    ];
    for (const starterQuery of manifestStarters) {
      const ctx = (await emptyRovo(
        { inputs: { changeId: starterQuery } },
        { actionKey: 'get-assessment-context' }
      )) as ApiResponse<RovoContextInvestigation>;
      expect(ctx.ok).toBe(true);
      expect(ctx.data?.mode).toBe('DEMO');
      expect(ctx.data?.changeId).toBe('EC-P-204-P-204B');
      expect(ctx.data?.summary).toContain('computed on request, not saved');
      expect(
        ctx.data?.assessmentWarnings.some((w) => w.includes('not saved to workspace storage'))
      ).toBe(true);
      expect(ctx.data?.allFindings).toHaveLength(8);
      expect(ctx.data?.needsHumanReviewFirst.length).toBeGreaterThan(0);

      const ev = (await emptyRovo(
        { inputs: { changeId: starterQuery } },
        { actionKey: 'get-evidence-details' }
      )) as ApiResponse<RovoEvidenceActionResponse>;
      expect(ev.ok).toBe(true);
      expect(ev.data?.mode).toBe('DEMO');
      expect(ev.data?.summary).toContain('computed on request, not saved');
      expect(ev.data?.evidence.length).toBeGreaterThanOrEqual(4);

      const rem = (await emptyRovo(
        { inputs: { changeId: starterQuery } },
        { actionKey: 'get-remediation-summary' }
      )) as ApiResponse<RovoRemediationActionResponse>;
      expect(rem.ok).toBe(true);
      expect(rem.data?.mode).toBe('DEMO');
      expect(rem.data?.remediationSummary).toBeNull();
      expect(rem.data?.summary).toContain('computed on request, not saved');
    }
    expect(setCalls).toBe(0);
    expect(deleteCalls).toBe(0);
    expect(transactCalls).toBe(0);
    expect(jiraCalls).toBe(0);

    // 2. Unanalyzed LIVE project keys & unknown IDs still return clean NOT_FOUND guidance across all 3 actions
    for (const unanalyzedQuery of ['PSQA', 'EC-LIVE-PSQA-PSQA-1', 'EC-NON-EXISTENT']) {
      for (const actionKey of [
        'get-assessment-context',
        'get-evidence-details',
        'get-remediation-summary',
      ] as const) {
        const res = (await emptyRovo(
          { inputs: { changeId: unanalyzedQuery } },
          { actionKey }
        )) as ApiResponse<unknown>;
        expect(res.ok).toBe(false);
        expect(res.error?.code).toBe('NOT_FOUND');
        expect(res.error?.message).toContain(
          'No analysis yet — open PARTSCOPE and run the DEMO analysis or scan a Jira project first.'
        );
        expect(res.error?.message).not.toMatch(/analyzeChange|registerChange/i);
      }
    }
    expect(setCalls).toBe(0);
    expect(jiraCalls).toBe(0);

    // 3. Register & analyze P-204 -> P-204B (creates canonical EC-P-204-P-204B)
    const demoChange = await emptyContainer.changeService.registerChange({
      changeReference: 'PCN-2026-204B-NEW',
      supplier: 'Kestrel Connect Systems',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-204B',
      summary: 'Starter alias test',
    });
    expect(demoChange.id).toBe('EC-P-204-P-204B');
    await emptyContainer.assessmentService.analyzeChange(demoChange.id);

    const setsAfterSetup = setCalls;

    // Saved record takes precedence cleanly over cold-start across all 3 actions
    for (const query of ['EC-P204-P204B', 'P-204']) {
      const ctx = (await emptyRovo(
        { inputs: { changeId: query } },
        { actionKey: 'get-assessment-context' }
      )) as ApiResponse<RovoContextInvestigation>;
      expect(ctx.ok).toBe(true);
      expect(ctx.data?.changeId).toBe('EC-P-204-P-204B');
      expect(ctx.data?.summary).not.toContain('computed on request');

      const ev = (await emptyRovo(
        { inputs: { changeId: query } },
        { actionKey: 'get-evidence-details' }
      )) as ApiResponse<RovoEvidenceActionResponse>;
      expect(ev.ok).toBe(true);
      expect(ev.data?.changeId).toBe('EC-P-204-P-204B');

      const rem = (await emptyRovo(
        { inputs: { changeId: query } },
        { actionKey: 'get-remediation-summary' }
      )) as ApiResponse<RovoRemediationActionResponse>;
      expect(rem.ok).toBe(true);
      expect(rem.data?.changeId).toBe('EC-P-204-P-204B');
    }

    // 4. Adding a second analyzed P-204 -> P-204B change makes "P-204" ambiguous -> CONFLICT (no silent cold start)
    const secondChange = await emptyContainer.changeService.registerChange({
      changeReference: 'PCN-2026-204B-SECOND',
      supplier: 'Kestrel Connect Systems',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-204B',
      summary: 'Second analyzed P-204 change',
    });
    await emptyContainer.assessmentService.analyzeChange(secondChange.id);

    const setsBeforeAmbiguousCheck = setCalls;
    const ambigRes = (await emptyRovo(
      { inputs: { changeId: 'P-204' } },
      { actionKey: 'get-assessment-context' }
    )) as ApiResponse<unknown>;
    expect(ambigRes.ok).toBe(false);
    expect(ambigRes.error?.code).toBe('CONFLICT');
    expect(ambigRes.error?.message).toContain(demoChange.id);
    expect(ambigRes.error?.message).toContain(secondChange.id);
    expect(setsAfterSetup).toBeGreaterThan(0);
    expect(setCalls).toBe(setsBeforeAmbiguousCheck);
  });

  it('F-02: bounds oversized payloads under 250 KB by priority, adds mode/projectKey/summary to all 3 actions, and includes finding citation URLs and needsHumanReviewFirst', async () => {
    const storage = new InMemoryStorageAdapter();
    const bulkJira: JiraClient = {
      createIssue: async () => ({ id: '1', key: 'MASS-1', url: null }),
      findIssuesByLabel: async () => [],
      verifyProject: async (key) => ({ id: '88', key, name: 'Massive Project' }),
      fetchProjectIssuesPaginated: async () => ({
        issues: Array.from({ length: 120 }, (_, i) => {
          const isHighestRisk = i === 115;
          return {
            id: String(7000 + i),
            key: `MASS-${i + 1}`,
            summary: isHighestRisk
              ? 'Conflicting Quality Investigation on Airbag Sensor'
              : `Routine assembly task ${i + 1} ${'R'.repeat(600)}`,
            descriptionText: isHighestRisk
              ? 'Active defect conflicting with release.'
              : 'D'.repeat(2000),
            issueType: isHighestRisk ? 'Bug' : 'Task',
            status: isHighestRisk ? 'Blocked' : 'Done',
            statusCategory: isHighestRisk ? 'indeterminate' : 'done',
            components: [isHighestRisk ? 'Airbag' : 'Packaging'],
            labels: ['bulk'],
            fixVersions: ['MY27'],
            updated: '2026-12-15T00:00:00.000Z',
            url: `https://one-atlas-euxm.atlassian.net/browse/MASS-${i + 1}`,
            links:
              i === 0
                ? [
                    {
                      typeName: 'Blocks',
                      direction: 'outward',
                      linkLabel: 'blocks',
                      targetKey: 'MASS-116',
                    },
                  ]
                : [],
          };
        }),
        truncated: false,
        warnings: [],
        pagesFetched: 2,
      }),
    };

    const container = createPartscopeContainer(storage, bulkJira);
    const liveChange = await container.changeService.registerLiveChange({
      projectKey: 'MASS',
      changeReference: 'ECN-MASS-1',
      supplier: 'Apex Airbag',
      oldComponentId: 'MASS-1',
      proposedComponentId: 'ABG-200',
      summary: 'Test Rovo bounding on large live project',
    });
    await container.assessmentService.analyzeChange(liveChange.id);

    const unified = createRovoActionHandler(container.rovoService);

    const ctxRes = (await unified(
      { inputs: { changeId: liveChange.id } },
      { actionKey: 'get-assessment-context', accountId: 'acct-tester' }
    )) as ApiResponse<RovoContextInvestigation>;
    expect(ctxRes.ok).toBe(true);
    const ctxData = ctxRes.data!;
    expect(ctxData.mode).toBe('LIVE');
    expect(ctxData.projectKey).toBe('MASS');
    expect(ctxData.summary).toContain('[LIVE Jira project MASS]');
    expect(ctxData.truncated).toBe(true);
    expect(ctxData.totalAvailableCount).toBe(119);
    expect(ctxData.truncationNotice).toContain('Bounded to top');
    expect(Buffer.byteLength(JSON.stringify(ctxData), 'utf8')).toBeLessThanOrEqual(
      250 * 1024
    );
    // Riskiest item (MASS-116 Bug / CONFLICTING) must be ranked first and retained
    expect(ctxData.needsHumanReviewFirst[0].code).toBe('MASS-116');
    expect(ctxData.allFindings[0].code).toBe('MASS-116');
    expect(ctxData.allFindings[0].url).toBe(
      'https://one-atlas-euxm.atlassian.net/browse/MASS-116'
    );

    const evRes = (await unified(
      { inputs: { changeId: liveChange.id } },
      { actionKey: 'get-evidence-details', accountId: 'acct-tester' }
    )) as ApiResponse<RovoEvidenceActionResponse>;
    expect(evRes.ok).toBe(true);
    expect(evRes.data?.mode).toBe('LIVE');
    expect(evRes.data?.projectKey).toBe('MASS');
    expect(evRes.data?.summary).toContain('[LIVE Jira project MASS]');
    expect(evRes.data?.truncated).toBe(true);
    expect(
      Buffer.byteLength(JSON.stringify(evRes.data), 'utf8')
    ).toBeLessThanOrEqual(250 * 1024);

    const remRes = (await unified(
      { inputs: { changeId: liveChange.id } },
      { actionKey: 'get-remediation-summary', accountId: 'acct-tester' }
    )) as ApiResponse<RovoRemediationActionResponse>;
    expect(remRes.ok).toBe(true);
    expect(remRes.data?.mode).toBe('LIVE');
    expect(remRes.data?.projectKey).toBe('MASS');
    expect(remRes.data?.summary).toContain('[LIVE Jira project MASS]');
  });

  it('Task-2a/2b: normalizes all plausible Rovo input shapes, puts summary first, and guarantees deterministic deep-equal responses across repeated calls', async () => {
    const storage = new InMemoryStorageAdapter();
    let setCalls = 0;
    const trackingStorage: StorageAdapter = {
      get: storage.get.bind(storage),
      set: async (k, v) => {
        setCalls += 1;
        return storage.set(k, v);
      },
      delete: storage.delete.bind(storage),
      queryPrefix: storage.queryPrefix.bind(storage),
      transact: storage.transact.bind(storage),
    };
    const container = createPartscopeContainer(trackingStorage, unusedJira);
    const unified = createRovoActionHandler(container.rovoService);
    const handlers = createRovoActionHandlers(container.rovoService);

    // Cold-start input shapes covering plain string, JSON string, wrappers, casing/underscores, whitespace, and numeric IDs
    const acceptedShapes: unknown[] = [
      'EC-P204-P204B',
      '  p - 204  ',
      '{"changeId":"EC-P204-P204B"}',
      { inputs: { changeId: '  ec _ p204 - p204b  ' } },
      { payload: { change_id: 'EC-P204-P204B' } },
      { arguments: { query: 'P-204' } },
      { parameters: { targetChangeId: 'EC-P-204-P-204B' } },
      { body: '{"id":"P-204"}' },
      { changeId: 204 },
      { changeId: '204', evidenceId: null },
      { changeId: 'P-204', evidenceId: '   ' },
    ];

    for (const shape of acceptedShapes) {
      const res = (await handlers.getAssessment(shape)) as ApiResponse<RovoContextInvestigation>;
      expect(res.ok, `Expected accepted shape: ${JSON.stringify(shape)}`).toBe(true);
      expect(res.data?.changeId).toBe('EC-P-204-P-204B');
      expect(res.data?.mode).toBe('DEMO');
      expect(Object.keys(res.data!)[0]).toBe('summary');
    }

    // Missing optional fields / blank evidenceId handled gracefully
    const evBlank = (await unified(
      { inputs: { changeId: 'EC-P204-P204B', evidence_id: '  ' } },
      { actionKey: 'get-evidence-details' }
    )) as ApiResponse<RovoEvidenceActionResponse>;
    expect(evBlank.ok).toBe(true);
    expect(Object.keys(evBlank.data!)[0]).toBe('summary');
    expect(evBlank.data?.requestedEvidenceId).toBeNull();
    expect(evBlank.data?.evidence.length).toBeGreaterThanOrEqual(4);

    // Determinism across repeated calls for all 3 actions (cold-start DEMO)
    const ctx1 = await unified({ inputs: { changeId: 'EC-P204-P204B' } }, { actionKey: 'get-assessment-context' });
    const ctx2 = await unified({ inputs: { changeId: 'EC-P204-P204B' } }, { actionKey: 'get-assessment-context' });
    expect(ctx1).toEqual(ctx2);

    const ev1 = await unified({ inputs: { changeId: 'EC-P204-P204B' } }, { actionKey: 'get-evidence-details' });
    const ev2 = await unified({ inputs: { changeId: 'EC-P204-P204B' } }, { actionKey: 'get-evidence-details' });
    expect(ev1).toEqual(ev2);

    const rem1 = (await unified({ inputs: { changeId: 'EC-P204-P204B' } }, { actionKey: 'get-remediation-summary' })) as ApiResponse<RovoRemediationActionResponse>;
    const rem2 = await unified({ inputs: { changeId: 'EC-P204-P204B' } }, { actionKey: 'get-remediation-summary' });
    expect(rem1).toEqual(rem2);
    expect(Object.keys(rem1.data!)[0]).toBe('summary');

    // Cold-start performed ZERO storage writes
    expect(setCalls).toBe(0);

    // Verify internal errors in storage never leak stack traces or internal errors to Rovo callers
    const secretThrowStorage: StorageAdapter = {
      get: async () => {
        throw new Error('SECRET_TOKEN_OR_STACK: KVS driver failure at line 99');
      },
      set: async () => {},
      delete: async () => {},
      queryPrefix: async () => {
        throw new Error('SECRET_TOKEN_OR_STACK: query failure');
      },
      transact: async () => {},
    };
    const errContainer = createPartscopeContainer(secretThrowStorage, unusedJira);
    const errUnified = createRovoActionHandler(errContainer.rovoService);
    const safeErr = (await errUnified(
      { inputs: { changeId: 'EC-P204-P204B' } },
      { actionKey: 'get-assessment-context' }
    )) as ApiResponse<unknown>;
    expect(safeErr.ok).toBe(false);
    expect(safeErr.error?.code).toBe('INTERNAL_ERROR');
    expect(safeErr.error?.message).not.toContain('SECRET_TOKEN_OR_STACK');
    expect(safeErr.error?.message).toContain('read-only lookup');
  });

  it('Phase 2.3: resolves bare project key, part number, downstream issue key, and latest/empty across all 3 Rovo actions with friendly empty guidance', async () => {
    // 1. Empty store + 'latest' / empty identifier -> friendly NOT_FOUND guidance (0 Jira/storage writes)
    let setCalls = 0;
    let jiraCalls = 0;
    const emptyStorage = new InMemoryStorageAdapter();
    const guardedStorage: StorageAdapter = {
      get: emptyStorage.get.bind(emptyStorage),
      set: async (k, v) => {
        setCalls += 1;
        return emptyStorage.set(k, v);
      },
      delete: emptyStorage.delete.bind(emptyStorage),
      queryPrefix: emptyStorage.queryPrefix.bind(emptyStorage),
      transact: async (ops) => {
        setCalls += 1;
        return emptyStorage.transact(ops);
      },
    };
    const trackedJira = {
      ...unusedJira,
      verifyProject: async (k: string) => {
        jiraCalls += 1;
        return { id: '1', key: k, name: k };
      },
      fetchProjectIssuesPaginated: async () => {
        jiraCalls += 1;
        return { issues: [], truncated: false, warnings: [], pagesFetched: 0 };
      },
    };
    const emptyContainer = createPartscopeContainer(guardedStorage, trackedJira);
    const emptyUnified = createRovoActionHandler(emptyContainer.rovoService);

    for (const actionKey of [
      'get-assessment-context',
      'get-evidence-details',
      'get-remediation-summary',
    ] as const) {
      for (const emptyInput of [{}, { changeId: 'latest' }, '   ']) {
        const res = (await emptyUnified(emptyInput, { actionKey })) as ApiResponse<unknown>;
        expect(res.ok).toBe(false);
        expect(res.error?.code).toBe('NOT_FOUND');
        expect(res.error?.message).toContain('No analysis yet');
        expect(res.error?.message).toContain('EC-P204-P204B');
      }
    }
    // Part number P-204 cold-start stays zero-write & zero-Jira-calls
    const coldPart = (await emptyUnified(
      { changeId: 'P-204' },
      { actionKey: 'get-assessment-context' }
    )) as ApiResponse<RovoContextInvestigation>;
    expect(coldPart.ok).toBe(true);
    expect(coldPart.data?.mode).toBe('DEMO');
    expect(setCalls).toBe(0);
    expect(jiraCalls).toBe(0);

    // 2. Populated LIVE Jira workspace: resolve (a) PSQA project key, (b) BRK-204 part, (c) PSQA-11 downstream issue key, (d) latest/empty
    const liveStorage = new InMemoryStorageAdapter();
    const liveJira = {
      ...unusedJira,
      verifyProject: async (k: string) => ({ id: '10', key: k, name: 'PSQA Sandbox' }),
      fetchProjectIssuesPaginated: async () => ({
        issues: [
          {
            id: '101',
            key: 'PSQA-10',
            summary: 'Brake Caliper Connector BRK-204',
            descriptionText: 'Primary braking connector assembly.',
            issueType: 'Task',
            status: 'In Progress',
            statusCategory: 'indeterminate',
            components: ['Braking'],
            labels: ['brake'],
            fixVersions: [],
            updated: '2026-12-18T10:00:00.000Z',
            url: 'https://one-atlas-euxm.atlassian.net/browse/PSQA-10',
            links: [
              {
                typeName: 'Blocks',
                direction: 'outward' as const,
                linkLabel: 'blocks',
                targetKey: 'PSQA-11',
              },
            ],
          },
          {
            id: '102',
            key: 'PSQA-11',
            summary: 'Aurelia Sedan Bench DVP Procedure',
            descriptionText: 'TBD.',
            issueType: 'Task',
            status: 'To Do',
            statusCategory: 'new',
            components: ['Braking'],
            labels: [],
            fixVersions: [],
            updated: '2026-12-18T10:00:00.000Z',
            url: 'https://one-atlas-euxm.atlassian.net/browse/PSQA-11',
            links: [],
          },
        ],
        truncated: false,
        warnings: [],
        pagesFetched: 1,
      }),
    };
    const liveContainer = createPartscopeContainer(liveStorage, liveJira);
    const liveChange = await liveContainer.changeService.registerLiveChange(
      {
        projectKey: 'PSQA',
        changeReference: 'PCN-PSQA-204',
        supplier: 'Apex',
        oldComponentId: 'PSQA-10',
        proposedComponentId: 'BRK-204B',
        summary: 'Sample PSQA BRK-204 change',
      },
      'acct-rovo-test'
    );
    await liveContainer.assessmentService.analyzeChange(liveChange.id, 'acct-rovo-test');

    const liveUnified = createRovoActionHandler(liveContainer.rovoService);
    const queries = [
      { label: 'project key PSQA', input: { projectKey: 'psqa' } },
      { label: 'bare project key string', input: 'PSQA' },
      { label: 'part/root key PSQA-10', input: { changeId: 'PSQA-10' } },
      { label: 'downstream issue key PSQA-11', input: { changeId: 'PSQA-11' } },
      { label: 'latest keyword', input: { changeId: 'latest' } },
      { label: 'no identifier', input: {} },
    ];

    for (const q of queries) {
      const ctxRes = (await liveUnified(q.input, {
        actionKey: 'get-assessment-context',
        accountId: 'acct-tester',
      })) as ApiResponse<RovoContextInvestigation>;
      expect(ctxRes.ok, `Context failed for ${q.label}`).toBe(true);
      expect(ctxRes.data?.changeId).toBe(liveChange.id);
      expect(Object.keys(ctxRes.data!)[0]).toBe('summary');
      expect(ctxRes.data?.projectKey).toBe('PSQA');

      const evRes = (await liveUnified(q.input, {
        actionKey: 'get-evidence-details',
        accountId: 'acct-tester',
      })) as ApiResponse<RovoEvidenceActionResponse>;
      expect(evRes.ok, `Evidence failed for ${q.label}`).toBe(true);
      expect(evRes.data?.changeId).toBe(liveChange.id);
      expect(Object.keys(evRes.data!)[0]).toBe('summary');

      const remRes = (await liveUnified(q.input, {
        actionKey: 'get-remediation-summary',
        accountId: 'acct-tester',
      })) as ApiResponse<RovoRemediationActionResponse>;
      expect(remRes.ok, `Remediation failed for ${q.label}`).toBe(true);
      expect(remRes.data?.changeId).toBe(liveChange.id);
      expect(Object.keys(remRes.data!)[0]).toBe('summary');
    }
  });
});
