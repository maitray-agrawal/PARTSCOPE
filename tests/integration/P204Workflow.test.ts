import { describe, expect, it } from 'vitest';
import demoDataset from '../../data/fixtures/p204-change-dataset.json';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import type { DependencyDataset } from '../../src/shared/types';
import { RemediationRepository } from '../../src/backend/repositories/RemediationRepository';
import { createPartscopeContainer } from '../../src/backend/resolvers/partscopeResolver';
import type {
  JiraClient,
  JiraIssueMatch,
} from '../../src/backend/services/JiraIntegrationService';
import { DependencyDatasetValidator } from '../../src/engine/DependencyDatasetValidator';
import { ROVO_GUARDRAILS } from '../../src/shared/constants';

interface FakeJiraCall {
  projectKey: string;
  summary: string;
  labels?: string[];
}

function createDeterministicFakeJira(options?: {
  failSummariesContaining?: string[];
}) {
  let seq = 100;
  const calls: FakeJiraCall[] = [];
  const store: JiraIssueMatch[] = [];
  const shouldFailOnce = new Set(options?.failSummariesContaining ?? []);

  const client: JiraClient = {
    createIssue: async (input) => {
      calls.push({
        projectKey: input.projectKey,
        summary: input.summary,
        labels: input.labels,
      });

      for (const needle of shouldFailOnce) {
        if (input.summary.includes(needle)) {
          shouldFailOnce.delete(needle);
          throw new Error(`Simulated transient Jira failure for "${needle}"`);
        }
      }

      seq += 1;
      const key = `${input.projectKey}-${seq}`;
      const url = `https://one-atlas-euxm.atlassian.net/browse/${key}`;
      store.push({
        id: String(seq),
        key,
        summary: input.summary,
        projectKey: input.projectKey,
        labels: [...(input.labels ?? [])],
        url,
      });
      return {
        id: String(seq),
        key,
        url,
      };
    },
    findIssuesByLabel: async (projectKey, label) =>
      store.filter(
        (issue) =>
          issue.projectKey.toUpperCase() === projectKey.toUpperCase() &&
          issue.labels.includes(label)
      ),
  };

  return { client, calls, store };
}

describe('[integration] P-204 -> P-204B Complete Backend Acceptance Workflow', () => {
  it('Test 1 — Register and analyze engineering change SCN-E2E-P204-001', async () => {
    const storage = new InMemoryStorageAdapter();
    const { client, calls } = createDeterministicFakeJira();
    const container = createPartscopeContainer(storage, client);

    const oldResolved = await container.componentService.resolveComponent('P-204');
    const proposedResolved = await container.componentService.resolveComponent('P-204B');
    expect(oldResolved.type).toBe('COMPONENT');
    expect(proposedResolved.type).toBe('COMPONENT');
    expect(oldResolved.id).not.toBe(proposedResolved.id);

    const registered = await container.changeService.registerChange(
      {
        changeReference: 'SCN-E2E-P204-001',
        supplier: 'Apex Interconnects',
        oldComponentId: 'P-204',
        proposedComponentId: 'P-204B',
        summary: 'Discontinue connector P-204 and propose P-204B',
        projectKey: 'PART',
      },
      'acct-lead-1'
    );
    expect(registered.status).toBe('DRAFT');

    const analysis = await container.assessmentService.analyzeChange(registered.id);
    expect(analysis.change.status).toBe('ANALYZED');

    const persistedChange = await container.changeService.getChange(registered.id);
    const persistedAssessment = await container.assessmentService.getAssessment(
      registered.id
    );
    expect(persistedChange.status).toBe('ANALYZED');
    expect(persistedAssessment).toEqual(analysis.assessment);

    expect(persistedAssessment.summaryCounts).toEqual({
      totalFindings: 8,
      evidenceGapCount: 4,
      byClassification: {
        CONFIRMED: 6,
        POTENTIAL: 1,
        UNKNOWN: 1,
      },
      byEvidenceStatus: {
        CURRENT: 4,
        OUTDATED: 1,
        MISSING: 2,
        CONFLICTING: 1,
      },
      byNodeType: {
        COMPONENT: 1,
        VEHICLE_VARIANT: 3,
        SPECIFICATION: 1,
        VALIDATION_PROCEDURE: 2,
        QUALITY_INVESTIGATION: 1,
      },
    });

    const findingPathsByNode = new Map(
      persistedAssessment.findings.map((f) => [f.node.id, f.relationshipPath])
    );
    expect(findingPathsByNode.get('COMP-H-410')).toEqual([
      'COMP-P-204',
      'COMP-H-410',
    ]);
    expect(findingPathsByNode.get('VAR-EV-SEDAN')).toEqual([
      'COMP-P-204',
      'COMP-H-410',
      'VAR-EV-SEDAN',
    ]);
    expect(findingPathsByNode.get('VAR-FLEET-VAN')).toEqual([
      'COMP-P-204',
      'COMP-H-410',
      'VAR-FLEET-VAN',
    ]);
    expect(calls).toHaveLength(0);
  });

  it('Test 2 — Evidence integrity preserves CURRENT, OUTDATED, MISSING, and CONFLICTING records', async () => {
    const storage = new InMemoryStorageAdapter();
    const { client } = createDeterministicFakeJira();
    const container = createPartscopeContainer(storage, client);

    const change = await container.changeService.registerChange(
      {
        changeReference: 'SCN-E2E-P204-001',
        supplier: 'Apex Interconnects',
        oldComponentId: 'P-204',
        proposedComponentId: 'P-204B',
        summary: 'Evidence integrity verification',
        projectKey: 'PART',
      },
      'acct-lead-1'
    );
    const { assessment } = await container.assessmentService.analyzeChange(change.id);
    const evidenceBundle = await container.assessmentService.getEvidence(change.id);

    expect(evidenceBundle.gapSummary).toEqual({
      current: 4,
      outdated: 1,
      missing: 2,
      conflicting: 1,
    });

    const byId = new Map(evidenceBundle.evidence.map((e) => [e.id, e]));
    expect(byId.get('EV-BOM-101')?.status).toBe('CURRENT');
    expect(byId.get('EV-BOM-101')?.sourceReference).toBe('SYN-BOM-101');
    expect(byId.get('EV-OLD-301')?.status).toBe('OUTDATED');
    expect(byId.get('EV-MISSING-501')?.status).toBe('MISSING');
    expect(byId.get('EV-CONFLICT-401')?.status).toBe('CONFLICTING');
    expect(byId.get('EV-UNRESOLVED-701')?.status).toBe('MISSING');
    expect(byId.get('EV-UNRESOLVED-701')?.sourceReference).toBe('MISSING');

    const qiFinding = assessment.findings.find((f) => f.node.id === 'QI-2026-07');
    expect(qiFinding?.evidenceIds).toEqual(['EV-UNRESOLVED-701']);
    expect(assessment.findings.every((f) => f.evidenceIds.length > 0)).toBe(true);
    expect(
      assessment.warnings.some((w) => w.includes('Missing evidence record "EV-UNRESOLVED-701"'))
    ).toBe(true);
  });

  it('Test 3 — Rovo investigation context exposes full graph context without leaking reviewer identities or raw proposals', async () => {
    const storage = new InMemoryStorageAdapter();
    const { client } = createDeterministicFakeJira();
    const container = createPartscopeContainer(storage, client);

    const change = await container.changeService.registerChange(
      {
        changeReference: 'SCN-E2E-P204-001',
        supplier: 'Apex Interconnects',
        oldComponentId: 'P-204',
        proposedComponentId: 'P-204B',
        summary: 'Rovo context verification',
        projectKey: 'PART',
      },
      'acct-lead-1'
    );
    await container.assessmentService.analyzeChange(change.id);
    const proposal = await container.remediationService.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'PART',
    });
    await container.remediationService.recordDecision(
      {
        changeId: change.id,
        proposalId: proposal.id,
        decision: 'APPROVE',
      },
      'acct-secret-reviewer-999'
    );

    const ctx = await container.rovoService.getAssessmentContext(change.id);

    expect(ctx.affectedVehicleVariants.map((n) => n.nodeId).sort()).toEqual([
      'VAR-EV-SEDAN',
      'VAR-FLEET-VAN',
      'VAR-HYBRID-SUV',
    ]);
    expect(ctx.affectedComponents.map((n) => n.nodeId)).toEqual(['COMP-H-410']);
    expect(ctx.relevantProceduresAndSpecs.map((n) => n.nodeId).sort()).toEqual([
      'SPEC-HV-012',
      'VAL-LATCH-10',
      'VAL-THERM-09',
    ]);
    expect(ctx.qualityInvestigations.map((n) => n.nodeId)).toEqual(['QI-2026-07']);
    expect(ctx.dependencyPaths).toHaveLength(8);
    expect(ctx.confirmedFindingsCount).toBe(6);
    expect(ctx.potentialFindingsCount).toBe(1);
    expect(ctx.unknownFindingsCount).toBe(1);
    expect(ctx.guardrails).toEqual([...ROVO_GUARDRAILS]);
    expect(
      ctx.evidenceSources.some((e) => e.sourceReference === 'SYN-BOM-101')
    ).toBe(true);

    expect(ctx.remediationSummary?.approvalRequired).toBe(false);
    const serialized = JSON.stringify(ctx);
    expect(serialized).not.toContain('acct-secret-reviewer-999');
    expect(serialized).not.toContain('approvedBy');
    expect(serialized).not.toContain('rejectedBy');
    expect(serialized).not.toContain('rejectionReason');
  });

  it('Test 4 — Proposal and rejection enforce approval gate and zero Jira invocations', async () => {
    const storage = new InMemoryStorageAdapter();
    const { client, calls } = createDeterministicFakeJira();
    const container = createPartscopeContainer(storage, client);

    const change = await container.changeService.registerChange(
      {
        changeReference: 'SCN-E2E-P204-001',
        supplier: 'Apex Interconnects',
        oldComponentId: 'P-204',
        proposedComponentId: 'P-204B',
        summary: 'Proposal and rejection gate test',
        projectKey: 'PART',
      },
      'acct-lead-1'
    );
    await container.assessmentService.analyzeChange(change.id);

    const proposal = await container.remediationService.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'PART',
    });
    expect(proposal.status).toBe('PENDING_APPROVAL');

    await expect(
      container.remediationService.createRemediation(
        { changeId: change.id, proposalId: proposal.id },
        'acct-reviewer-reject'
      )
    ).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });

    const rejected = await container.remediationService.recordDecision(
      {
        changeId: change.id,
        proposalId: proposal.id,
        decision: 'REJECT',
        rejectionReason: 'Insufficient thermal qualification proof',
      },
      'acct-reviewer-reject'
    );
    expect(rejected.status).toBe('REJECTED');
    expect(rejected.rejectedBy).toBe('acct-reviewer-reject');
    expect(rejected.tasks.every((t) => t.approvalState === 'REJECTED')).toBe(true);

    await expect(
      container.remediationService.createRemediation(
        { changeId: change.id, proposalId: proposal.id },
        'acct-reviewer-reject'
      )
    ).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });

    expect(calls).toHaveLength(0);

    const persistedProposal = await container.remediationService.getLatestProposal(
      change.id
    );
    expect(persistedProposal?.status).toBe('REJECTED');

    const rovoCtx = await container.rovoService.getAssessmentContext(change.id);
    expect(rovoCtx.remediationSummary?.status).toBe('REJECTED');
    expect(rovoCtx.remediationSummary?.approvalRequired).toBe(false);
    expect(JSON.stringify(rovoCtx)).not.toContain('acct-reviewer-reject');
  });

  it('Test 5 — Selected-task approval enforces caller identity and creates only approved Jira issues', async () => {
    const storage = new InMemoryStorageAdapter();
    const { client, calls } = createDeterministicFakeJira();
    const container = createPartscopeContainer(storage, client);

    const change = await container.changeService.registerChange(
      {
        changeReference: 'SCN-E2E-P204-002',
        supplier: 'Apex Interconnects',
        oldComponentId: 'P-204',
        proposedComponentId: 'P-204B',
        summary: 'Selective task approval workflow',
        projectKey: 'PART',
      },
      'acct-lead-2'
    );
    await container.assessmentService.analyzeChange(change.id);
    const proposal = await container.remediationService.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'PART',
    });
    expect(proposal.tasks.length).toBeGreaterThanOrEqual(3);

    const selectedIds = [proposal.tasks[0].id, proposal.tasks[1].id];
    const approved = await container.remediationService.recordDecision(
      {
        changeId: change.id,
        proposalId: proposal.id,
        decision: 'APPROVE',
        approvedTaskIds: selectedIds,
      },
      'acct-approver-2'
    );

    const approvedSet = new Set(selectedIds);
    for (const task of approved.tasks) {
      expect(task.approvalState).toBe(
        approvedSet.has(task.id) ? 'APPROVED' : 'REJECTED'
      );
    }

    await expect(
      container.remediationService.createRemediation(
        { changeId: change.id, proposalId: proposal.id },
        'acct-other-reviewer'
      )
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(calls).toHaveLength(0);

    const created = await container.remediationService.createRemediation(
      {
        changeId: change.id,
        proposalId: proposal.id,
        idempotencyKey: 'idem-sel-1',
      },
      'acct-approver-2'
    );

    expect(created.createdIssueKeys).toEqual(['PART-101', 'PART-102']);
    expect(created.failedTasks).toHaveLength(0);
    expect(created.proposal.status).toBe('CREATED');
    expect(calls).toHaveLength(2);

    const persisted = await container.remediationService.getLatestProposal(change.id);
    expect(
      persisted?.tasks
        .filter((t) => approvedSet.has(t.id))
        .every((t) => t.approvalState === 'CREATED' && Boolean(t.jiraIssueKey))
    ).toBe(true);
    expect(
      persisted?.tasks
        .filter((t) => !approvedSet.has(t.id))
        .every((t) => t.approvalState === 'REJECTED' && !t.jiraIssueKey)
    ).toBe(true);

    const rovo = await container.rovoService.getAssessmentContext(change.id);
    expect(rovo.remediationSummary?.approvalRequired).toBe(false);
    expect(rovo.remediationSummary?.createdJiraIssueKeys).toEqual([
      'PART-101',
      'PART-102',
    ]);
    expect(JSON.stringify(rovo)).not.toContain('acct-approver-2');
  });

  it('Test 6 — Idempotency, immediate partial-failure persistence, retry recovery, and key conflict detection', async () => {
    const storage = new InMemoryStorageAdapter();
    const { client: okClient, calls: okCalls } = createDeterministicFakeJira();
    const okContainer = createPartscopeContainer(storage, okClient);

    const changeOk = await okContainer.changeService.registerChange(
      {
        changeReference: 'SCN-E2E-P204-003A',
        supplier: 'Apex Interconnects',
        oldComponentId: 'P-204',
        proposedComponentId: 'P-204B',
        summary: 'Idempotent replay test',
        projectKey: 'PART',
      },
      'acct-eng-6'
    );
    await okContainer.assessmentService.analyzeChange(changeOk.id);
    const propOk = await okContainer.remediationService.proposeRemediation({
      changeId: changeOk.id,
      targetProjectKey: 'PART',
    });
    await okContainer.remediationService.recordDecision(
      {
        changeId: changeOk.id,
        proposalId: propOk.id,
        decision: 'APPROVE',
      },
      'acct-eng-6'
    );

    const firstRun = await okContainer.remediationService.createRemediation(
      {
        changeId: changeOk.id,
        proposalId: propOk.id,
        idempotencyKey: 'idem-batch-1',
      },
      'acct-eng-6'
    );
    const callCountAfterFirstRun = okCalls.length;
    expect(firstRun.createdIssueKeys.length).toBeGreaterThan(0);

    // Repeat with same idempotencyKey -> returns stored keys, zero extra Jira calls
    const replayRun = await okContainer.remediationService.createRemediation(
      {
        changeId: changeOk.id,
        proposalId: propOk.id,
        idempotencyKey: 'idem-batch-1',
      },
      'acct-eng-6'
    );
    expect(replayRun.createdIssueKeys).toEqual([]);
    expect(replayRun.alreadyCreatedIssueKeys).toEqual(firstRun.createdIssueKeys);
    expect(okCalls).toHaveLength(callCountAfterFirstRun);

    // Reusing the same idempotencyKey with a different taskIds subset -> CONFLICT
    await expect(
      okContainer.remediationService.createRemediation(
        {
          changeId: changeOk.id,
          proposalId: propOk.id,
          taskIds: [propOk.tasks[0].id],
          idempotencyKey: 'idem-batch-1',
        },
        'acct-eng-6'
      )
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    // Simulate one transient mid-batch failure on a separate change
    const partialStorage = new InMemoryStorageAdapter();
    const seedChangeContainer = createPartscopeContainer(
      partialStorage,
      createDeterministicFakeJira().client
    );
    const cPartial = await seedChangeContainer.changeService.registerChange(
      {
        changeReference: 'SCN-E2E-P204-003B',
        supplier: 'Apex Interconnects',
        oldComponentId: 'P-204',
        proposedComponentId: 'P-204B',
        summary: 'Partial failure recovery test',
        projectKey: 'PART',
      },
      'acct-eng-6'
    );
    await seedChangeContainer.assessmentService.analyzeChange(cPartial.id);
    const pPartial = await seedChangeContainer.remediationService.proposeRemediation({
      changeId: cPartial.id,
      targetProjectKey: 'PART',
    });
    const targetTasks = pPartial.tasks.slice(0, 2);
    await seedChangeContainer.remediationService.recordDecision(
      {
        changeId: cPartial.id,
        proposalId: pPartial.id,
        decision: 'APPROVE',
        approvedTaskIds: targetTasks.map((t) => t.id),
      },
      'acct-eng-6'
    );

    const { client: flakyJira, calls: flakyCalls } = createDeterministicFakeJira({
      failSummariesContaining: [targetTasks[1].title],
    });
    const flakyContainer = createPartscopeContainer(partialStorage, flakyJira);

    const partialResult = await flakyContainer.remediationService.createRemediation(
      {
        changeId: cPartial.id,
        proposalId: pPartial.id,
        idempotencyKey: 'idem-partial-1',
      },
      'acct-eng-6'
    );
    expect(partialResult.createdIssueKeys).toEqual(['PART-101']);
    expect(partialResult.failedTasks).toHaveLength(1);
    expect(partialResult.failedTasks[0].taskId).toBe(targetTasks[1].id);
    expect(partialResult.proposal.status).toBe('PARTIALLY_CREATED');
    expect(flakyCalls).toHaveLength(2);

    // Confirm first successful key was persisted immediately
    const midState = await flakyContainer.remediationService.getLatestProposal(
      cPartial.id
    );
    expect(midState?.tasks.find((t) => t.id === targetTasks[0].id)?.jiraIssueKey).toBe(
      'PART-101'
    );
    expect(
      midState?.tasks.find((t) => t.id === targetTasks[1].id)?.approvalState
    ).toBe('FAILED');

    // Retry failed task -> never duplicates already-CREATED task[0]
    const retryResult = await flakyContainer.remediationService.createRemediation(
      {
        changeId: cPartial.id,
        proposalId: pPartial.id,
        idempotencyKey: 'idem-partial-retry-2',
      },
      'acct-eng-6'
    );
    expect(retryResult.alreadyCreatedIssueKeys).toEqual(['PART-101']);
    expect(retryResult.createdIssueKeys).toEqual(['PART-102']);
    expect(retryResult.failedTasks).toHaveLength(0);
    expect(retryResult.proposal.status).toBe('CREATED');
    expect(flakyCalls).toHaveLength(3);
  });

  it('Test 7 — Storage persistence survives fresh container instantiation against shared StorageAdapter', async () => {
    const sharedStorage = new InMemoryStorageAdapter();
    const { client } = createDeterministicFakeJira();

    // Container instance #1 writes complete lifecycle state
    const writer = createPartscopeContainer(sharedStorage, client);
    const change = await writer.changeService.registerChange(
      {
        changeReference: 'SCN-E2E-P204-004',
        supplier: 'Apex Interconnects',
        oldComponentId: 'P-204',
        proposedComponentId: 'P-204B',
        summary: 'Cross-container persistence verification',
        projectKey: 'PART',
      },
      'acct-persist-1'
    );
    await writer.assessmentService.analyzeChange(change.id);
    const proposal = await writer.remediationService.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'PART',
    });
    await writer.remediationService.recordDecision(
      {
        changeId: change.id,
        proposalId: proposal.id,
        decision: 'APPROVE',
      },
      'acct-persist-1'
    );
    const created = await writer.remediationService.createRemediation(
      {
        changeId: change.id,
        proposalId: proposal.id,
        idempotencyKey: 'idem-persist-1',
      },
      'acct-persist-1'
    );

    // Container instance #2 reads everything back from shared storage
    const { client: readerJira, calls: readerJiraCalls } =
      createDeterministicFakeJira();
    const reader = createPartscopeContainer(sharedStorage, readerJira);
    const readerRemediationRepo = new RemediationRepository(sharedStorage);

    const loadedChange = await reader.changeService.getChange(change.id);
    const loadedAssessment = await reader.assessmentService.getAssessment(change.id);
    const loadedProposal = await reader.remediationService.getLatestProposal(change.id);
    const loadedIdem = await readerRemediationRepo.getIdempotencyRecord(
      proposal.id,
      'idem-persist-1'
    );
    const diagnostics = await reader.componentService.getDatasetDiagnostics();

    expect(loadedChange.status).toBe('REMEDIATION_CREATED');
    expect(loadedAssessment.changeId).toBe(change.id);
    expect(loadedProposal?.status).toBe('CREATED');
    expect(loadedProposal?.approvedBy).toBe('acct-persist-1');
    expect(
      loadedProposal?.tasks.map((t) => t.jiraIssueKey).filter(Boolean)
    ).toEqual(created.createdIssueKeys);
    expect(loadedIdem?.issueKeys).toEqual(created.createdIssueKeys);
    expect(diagnostics.validation.valid).toBe(true);
    expect(diagnostics.validation.nodeCount).toBe((demoDataset as DependencyDataset).nodes.length);

    // Idempotent retry on new container still skips Jira
    const replayOnReader = await reader.remediationService.createRemediation(
      {
        changeId: change.id,
        proposalId: proposal.id,
        idempotencyKey: 'idem-persist-1',
      },
      'acct-persist-1'
    );
    expect(replayOnReader.alreadyCreatedIssueKeys).toEqual(created.createdIssueKeys);
    expect(readerJiraCalls).toHaveLength(0);

    const directValidator = new DependencyDatasetValidator();
    expect(directValidator.validate(demoDataset as DependencyDataset).valid).toBe(true);
  });

  it('Test 8 — End-to-end KVS persistence crash after Jira creation recovers existing issue on retry without duplicating', async () => {
    const backingStorage = new InMemoryStorageAdapter();
    let failNextProposalTransact = false;
    const faultStorage = {
      get: <T>(key: string) => backingStorage.get<T>(key),
      set: <T>(key: string, value: T) => backingStorage.set<T>(key, value),
      delete: (key: string) => backingStorage.delete(key),
      queryPrefix: <T>(prefix: string) => backingStorage.queryPrefix<T>(prefix),
      transact: async (ops: Parameters<InMemoryStorageAdapter['transact']>[0]) => {
        if (failNextProposalTransact) {
          failNextProposalTransact = false;
          throw new Error('Simulated Forge KVS outage after Jira issue creation');
        }
        return backingStorage.transact(ops);
      },
    };

    const { client, calls, store } = createDeterministicFakeJira();
    const writer = createPartscopeContainer(faultStorage, client);
    const change = await writer.changeService.registerChange(
      {
        changeReference: 'SCN-E2E-P204-RECOVERY',
        supplier: 'Apex Interconnects',
        oldComponentId: 'P-204',
        proposedComponentId: 'P-204B',
        summary: 'Crash recovery workflow verification',
        projectKey: 'PART',
      },
      'acct-recovery-1'
    );
    await writer.assessmentService.analyzeChange(change.id);
    const proposal = await writer.remediationService.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'PART',
    });
    const firstTaskId = proposal.tasks[0].id;
    await writer.remediationService.recordDecision(
      {
        changeId: change.id,
        proposalId: proposal.id,
        decision: 'APPROVE',
        approvedTaskIds: [firstTaskId],
      },
      'acct-recovery-1'
    );

    failNextProposalTransact = true;
    await expect(
      writer.remediationService.createRemediation(
        {
          changeId: change.id,
          proposalId: proposal.id,
          taskIds: [firstTaskId],
        },
        'acct-recovery-1'
      )
    ).rejects.toMatchObject({ code: 'STORAGE_ERROR' });

    expect(calls).toHaveLength(1);
    expect(store).toHaveLength(1);
    const createdRemoteKey = store[0].key;

    // Fresh container reads un-updated KVS state and reconciles against Jira store
    const recoveredContainer = createPartscopeContainer(backingStorage, client);
    const retried = await recoveredContainer.remediationService.createRemediation(
      {
        changeId: change.id,
        proposalId: proposal.id,
        taskIds: [firstTaskId],
        idempotencyKey: 'idem-recovery-e2e',
      },
      'acct-recovery-1'
    );

    expect(calls).toHaveLength(1);
    expect(store).toHaveLength(1);
    expect(retried.createdIssueKeys).toEqual([]);
    expect(retried.alreadyCreatedIssueKeys).toEqual([createdRemoteKey]);
    expect(retried.proposal.status).toBe('CREATED');
    expect(retried.proposal.tasks[0].jiraIssueKey).toBe(createdRemoteKey);
  });
});
