import { expect, it } from 'vitest';
import dataset from '../../data/fixtures/p204-change-dataset.json';
import expected from '../../data/fixtures/p204-expected-assessment.json';
import { ImpactEngine } from '../../src/engine/ImpactEngine';
import { EvidenceService } from '../../src/engine/EvidenceService';
import type { DependencyDataset } from '../../src/shared/types';

it('matches independently traced paths, uncertainty, evidence and counts', () => {
  const fixture = dataset as DependencyDataset;
  expect([fixture.datasetId, fixture.version]).toEqual([expected.datasetId, expected.version]);
  const run = () => {
    const traversal = new ImpactEngine().traverse(fixture, expected.root);
    return new EvidenceService().evaluate(traversal.findings, fixture.evidence);
  };
  const actual = run();
  expect(run()).toEqual(actual);
  expect(actual.gapSummary).toEqual(expected.evidenceCounts);
  expect(actual.findings).toHaveLength(expected.findings.length);
  for (const item of expected.findings) {
    expect(actual.findings.find(finding => finding.nodeId === item.nodeId)).toMatchObject(item);
  }
  for (const nodeId of expected.excluded) {
    expect(actual.findings.some(finding => finding.nodeId === nodeId)).toBe(false);
  }
});
