import { expect, it } from 'vitest';
import dataset from '../../data/fixtures/p204-change-dataset.json';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import { createPartscopeContainer } from '../../src/backend/resolvers/partscopeResolver';
import type { JiraClient } from '../../src/backend/services/JiraIntegrationService';
import type { DependencyDataset } from '../../src/shared/types';

const unusedJira: JiraClient = {
  createIssue: async () => { throw new Error('Unexpected Jira creation'); },
  findIssuesByLabel: async () => [],
};

it('uses the synthetic fallback for a new store and leaves stored datasets intact', async () => {
  const storage = new InMemoryStorageAdapter();
  const fixture = dataset as DependencyDataset;
  const container = createPartscopeContainer(storage, unusedJira, fixture);
  const change = await container.changeService.registerChange({
    changeReference: 'SYN-PCN-204', supplier: 'Fictional Supplier', oldComponentId: 'P-204',
    proposedComponentId: 'P-204B', summary: 'Proposed synthetic replacement',
  }, 'synthetic-user');
  const { assessment } = await container.assessmentService.analyzeChange(change.id);
  expect(assessment.summaryCounts.totalFindings).toBe(8);
  expect(assessment.findings.filter(f => f.node.type === 'VALIDATION_PROCEDURE')).toHaveLength(2);
  expect(assessment.findings.find(f => f.nodeId === 'VAL-THERM-09')?.alternatePathCount).toBe(1);
  expect(assessment.evidence.find(e => e.id === 'EV-UNRESOLVED-701')?.status).toBe('MISSING');
  const stored = { ...fixture, datasetId: 'previously-stored' };
  await storage.set('dataset:active', stored);
  expect((await container.componentService.getDataset()).datasetId).toBe('previously-stored');
});

it('grounds Rovo and approval-gated proposals in the external assessment', async () => {
  const container = createPartscopeContainer(new InMemoryStorageAdapter(), unusedJira, dataset as DependencyDataset);
  const change = await container.changeService.registerChange({
    changeReference: 'SYN-PCN-205', supplier: 'Fictional Supplier', oldComponentId: 'P-204',
    proposedComponentId: 'P-204B', summary: 'Synthetic change', projectKey: 'PART',
  }, 'synthetic-user');
  await container.assessmentService.analyzeChange(change.id);
  const proposal = await container.remediationService.proposeRemediation({ changeId: change.id, targetProjectKey: 'PART' });
  expect(proposal.status).toBe('PENDING_APPROVAL');
  expect(proposal.tasks.every(t => t.approvalState === 'PROPOSED' && t.jiraIssueKey === null)).toBe(true);
  await expect(container.remediationService.createRemediation({ changeId: change.id, proposalId: proposal.id }, 'reviewer'))
    .rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
  const context = await container.rovoService.getAssessmentContext(change.id);
  expect(context.affectedVehicleVariants).toHaveLength(3);
  expect(context.relevantProceduresAndSpecs.map(f => f.nodeId)).toEqual(expect.arrayContaining(['VAL-THERM-09', 'VAL-LATCH-10']));
  expect(context.unknownFindingsCount).toBe(1);
  expect(context.evidenceGaps.some(e => e.evidenceId === 'EV-UNRESOLVED-701' && e.status === 'MISSING')).toBe(true);
  await container.remediationService.recordDecision({ changeId: change.id, proposalId: proposal.id, decision: 'REJECT' }, 'reviewer');
  await expect(container.remediationService.createRemediation({ changeId: change.id, proposalId: proposal.id }, 'reviewer'))
    .rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
});
