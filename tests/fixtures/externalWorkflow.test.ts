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
