import { expect, it } from 'vitest';
import dataset from '../../data/fixtures/p204-change-dataset.json';
import { ImpactEngine } from '../../src/engine/ImpactEngine';
import type { DependencyDataset } from '../../src/shared/types';

it.each(['VAL-THERM-09', 'VAL-LATCH-10'])(
  'preserves both specification paths for %s', (nodeId) => {
    const findings = new ImpactEngine().traverse(dataset as DependencyDataset, 'P-204').findings;
    const finding = findings.find((item) => item.nodeId === nodeId);
    expect(finding?.alternatePathCount).toBe(1);
  }
);

it('fails explicitly when distinct paths exceed the traversal limit', () => {
  const nodes: DependencyDataset['nodes'] = [
    { id: 'root', code: 'root', name: 'root', type: 'COMPONENT' },
  ];
  const dependencies: DependencyDataset['dependencies'] = [];
  let previous = ['root'];
  for (let layer = 0; layer < 17; layer++) {
    const next = [0, 1].map((side) => `n${layer}-${side}`);
    for (const id of next) nodes.push({ id, code: id, name: id, type: 'COMPONENT' });
    for (const sourceId of previous) for (const targetId of next) {
      dependencies.push({ id: `${sourceId}-${targetId}`, sourceId, targetId,
        relationType: 'DEPENDS_ON', classification: 'CONFIRMED', evidenceIds: [] });
    }
    previous = next;
  }
  const graph: DependencyDataset = { datasetId: 'bounded', version: '1', nodes, dependencies, evidence: [] };
  expect(() => new ImpactEngine().traverse(graph, 'root')).toThrow(/limit.*path states.*incomplete/i);
});

it.each(['VAL-THERM-09', 'VAL-LATCH-10'])(
  'preserves alternate-path provenance for %s', (nodeId) => {
    const findings = new ImpactEngine().traverse(dataset as DependencyDataset, 'P-204').findings;
    expect(findings.find((item) => item.nodeId === nodeId)?.evidenceIds).toContain('EV-BOM-101');
  }
);
