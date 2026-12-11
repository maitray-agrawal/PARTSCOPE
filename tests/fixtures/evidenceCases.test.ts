import { expect, it } from 'vitest';
import diamond from '../../data/fixtures/edge-cases/diamond.json';
import { DependencyDatasetValidator } from '../../src/engine/DependencyDatasetValidator';
import { ImpactEngine } from '../../src/engine/ImpactEngine';
import { EvidenceService } from '../../src/engine/EvidenceService';
import type { DependencyDataset, EvidenceStatus } from '../../src/shared/types';

it.each(['CURRENT', 'OUTDATED', 'MISSING', 'CONFLICTING'] as EvidenceStatus[])(
  'retains a confirmed relationship with %s evidence', (status) => {
    const fixture = structuredClone(diamond) as DependencyDataset;
    fixture.dependencies = [fixture.dependencies[0]];
    fixture.evidence[0].status = status;
    fixture.dependencies[0].evidenceIds = ['E1', 'E1'];
    const traversal = new ImpactEngine().traverse(fixture, 'R');
    const evaluated = new EvidenceService().evaluate(traversal.findings, fixture.evidence);
    expect(evaluated.findings[0].classification).toBe('CONFIRMED');
    expect(evaluated.findings[0].evidenceIds).toEqual(['E1']);
    expect(evaluated.findings[0].evidenceStatusSummary).toBe(status);
    expect(evaluated.evidence).toHaveLength(1);
  }
);

it.each([{ references: [] as string[] }, { references: ['NOT-IN-CATALOG'] }])('synthesizes missing evidence for $references', ({ references }) => {
  const fixture = structuredClone(diamond) as DependencyDataset;
  fixture.dependencies = [fixture.dependencies[0]];
  fixture.dependencies[0].evidenceIds = references;
  const validation = new DependencyDatasetValidator().validate(fixture);
  expect(validation.valid).toBe(true);
  expect(validation.unresolvedEvidenceReferenceCount).toBe(references.length);
  const result = new EvidenceService().evaluate(new ImpactEngine().traverse(fixture, 'R').findings, []);
  expect(result.findings[0].classification).toBe('CONFIRMED');
  expect(result.findings[0].evidenceStatusSummary).toBe('MISSING');
  expect(result.evidence[0].sourceReference).toBe('MISSING');
});

it('counts shared evidence once while preserving it on each finding', () => {
  const fixture = structuredClone(diamond) as DependencyDataset;
  fixture.dependencies = [fixture.dependencies[0], { ...fixture.dependencies[1], evidenceIds: ['E1'] }];
  const result = new EvidenceService().evaluate(new ImpactEngine().traverse(fixture, 'R').findings, fixture.evidence);
  expect(result.findings).toHaveLength(2);
  expect(result.findings.every(f => f.evidenceIds.includes('E1'))).toBe(true);
  expect(result.gapSummary).toEqual({ current: 1, outdated: 0, missing: 0, conflicting: 0 });
});
