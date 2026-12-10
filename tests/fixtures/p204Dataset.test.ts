import { describe, expect, it } from 'vitest';
import dataset from '../../data/fixtures/p204-change-dataset.json';
import { validateExternalFixtureDataset } from '../../src/engine/DependencyDatasetValidator';
import { ImpactEngine } from '../../src/engine/ImpactEngine';
import { EvidenceService } from '../../src/engine/EvidenceService';
import { GraphRepository } from '../../src/backend/repositories/GraphRepository';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import type { DependencyDataset } from '../../src/shared/types';

describe('external P-204 dataset', () => {
  it('loads the fixture through GraphRepository without changing production wiring', async () => {
    const fixture = dataset as DependencyDataset;
    const repository = new GraphRepository(new InMemoryStorageAdapter());
    const validation = await repository.saveActiveDataset(fixture);
    expect(validation.valid).toBe(true);
    expect(await repository.getActiveDataset()).toEqual(fixture);
  });

  it('validates, retains uncertainty and exposes intentional missing evidence', () => {
    const fixture = dataset as DependencyDataset;
    const before = JSON.stringify(fixture);
    const report = validateExternalFixtureDataset(fixture);
    expect(report.valid).toBe(true);
    expect(report.unresolvedEvidenceWarnings).toHaveLength(1);
    const traversal = new ImpactEngine().traverse(fixture, 'P-204');
    const evaluated = new EvidenceService().evaluate(traversal.findings, fixture.evidence);
    expect(evaluated.findings).toHaveLength(8);
    expect(evaluated.findings.filter(f => f.node.type === 'VALIDATION_PROCEDURE')).toHaveLength(2);
    expect(evaluated.findings.find(f => f.nodeId === 'QI-2026-07')?.classification).toBe('UNKNOWN');
    expect(evaluated.evidence.find(e => e.id === 'EV-UNRESOLVED-701')?.status).toBe('MISSING');
    expect(new ImpactEngine().traverse(fixture, 'P-999').findings).toEqual([]);
    expect(JSON.stringify(fixture)).toBe(before);
  });
});
