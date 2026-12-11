import { expect, it } from 'vitest';
import diamond from '../../data/fixtures/edge-cases/diamond.json';
import { ImpactEngine } from '../../src/engine/ImpactEngine';
import { EvidenceService } from '../../src/engine/EvidenceService';
import { DependencyDatasetValidator } from '../../src/engine/DependencyDatasetValidator';
import type { DependencyDataset } from '../../src/shared/types';

it('preserves both paths through a shared node while bounding cycles', () => {
  const fixture = diamond as DependencyDataset;
  const before = JSON.stringify(fixture);
  const validation = new DependencyDatasetValidator().validate(fixture);
  expect(validation.valid).toBe(true);
  expect(validation.warnings.some(w => /cycle/i.test(w))).toBe(true);
  const engine = new ImpactEngine();
  const result = engine.traverse(fixture, 'R');
  expect(engine.traverse(fixture, 'R')).toEqual(result);
  expect(result.findings.map(f => f.nodeId).sort()).toEqual(['A', 'B', 'C', 'D']);
  const downstream = result.findings.find(f => f.nodeId === 'D')!;
  expect(downstream.relationshipPath).toEqual(['R', 'A', 'C', 'D']);
  expect(downstream.classification).toBe('CONFIRMED');
  expect(downstream.alternatePathCount).toBe(1);
  expect(downstream.evidenceIds).toEqual(['E1', 'E2']);
  expect(result.cyclesDetected.length).toBeGreaterThan(0);
  expect(new EvidenceService().evaluate(result.findings, fixture.evidence).findings.find(f => f.nodeId === 'D')?.evidenceStatusSummary).toBe('OUTDATED');
  expect(engine.traverse(fixture, 'X').findings).toEqual([]);
  expect(() => engine.traverse(fixture, 'absent')).toThrow(/not found/i);
  expect(JSON.stringify(fixture)).toBe(before);
});

it.each(['node', 'edge', 'evidence', 'endpoint', 'classification', 'status'])(
  'rejects malformed %s records without mutating input', (kind) => {
    const fixture = structuredClone(diamond) as DependencyDataset;
    if (kind === 'node') fixture.nodes.push({ ...fixture.nodes[0] });
    if (kind === 'edge') fixture.dependencies.push({ ...fixture.dependencies[0] });
    if (kind === 'evidence') fixture.evidence.push({ ...fixture.evidence[0] });
    if (kind === 'endpoint') fixture.dependencies[0].targetId = 'absent';
    if (kind === 'classification') (fixture.dependencies[0] as unknown as { classification: string }).classification = 'ASSUMED';
    if (kind === 'status') (fixture.evidence[0] as unknown as { status: string }).status = 'APPROVED';
    const before = JSON.stringify(fixture);
    expect(new DependencyDatasetValidator().validate(fixture).valid).toBe(false);
    expect(JSON.stringify(fixture)).toBe(before);
  }
);

it.each(['summary', 'reviewDate'])('rejects evidence missing required %s', (field) => {
  const fixture = structuredClone(diamond) as unknown as { evidence: Record<string, unknown>[] };
  delete fixture.evidence[0][field];
  expect(new DependencyDatasetValidator().validate(fixture).valid).toBe(false);
});

it.each(['2026-02-30', 'not-a-date', 42])('rejects invalid evidence review date %s', (value) => {
  const fixture = structuredClone(diamond) as unknown as { evidence: Record<string, unknown>[] };
  fixture.evidence[0].reviewDate = value;
  expect(new DependencyDatasetValidator().validate(fixture).valid).toBe(false);
});
