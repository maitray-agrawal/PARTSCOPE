import { describe, expect, it } from 'vitest';
import { ImpactEngine } from '../../src/engine/ImpactEngine';
import { SYNTHETIC_SEED_DATASET } from '../../src/backend/fixtures/syntheticSeed';
import type { DependencyDataset } from '../../src/shared/types';

describe('ImpactEngine', () => {
  const engine = new ImpactEngine();

  it('finds direct and multi-hop dependencies deterministically on the P-204 seed dataset', () => {
    const first = engine.traverse(SYNTHETIC_SEED_DATASET, 'P-204');
    const second = engine.traverse(SYNTHETIC_SEED_DATASET, 'P-204');

    expect(first).toEqual(second);
    expect(first.rootNode.id).toBe('COMP-P-204');

    const byNodeId = new Map(first.findings.map((f) => [f.nodeId, f]));

    // Direct (depth 1)
    expect(byNodeId.get('COMP-H-410')?.depth).toBe(1);
    expect(byNodeId.get('COMP-H-410')?.classification).toBe('CONFIRMED');
    expect(byNodeId.get('VAR-HYBRID-SUV')?.depth).toBe(1);
    expect(byNodeId.get('VAR-HYBRID-SUV')?.classification).toBe('CONFIRMED');

    // Multi-hop (depth 2)
    expect(byNodeId.get('VAR-EV-SEDAN')?.depth).toBe(2);
    expect(byNodeId.get('VAR-EV-SEDAN')?.relationshipPath).toEqual([
      'COMP-P-204',
      'COMP-H-410',
      'VAR-EV-SEDAN',
    ]);
    expect(byNodeId.get('VAL-THERM-09')?.depth).toBe(2);
  });

  it('prevents infinite loops on cyclic graphs and emits cycle warnings', () => {
    const cyclicDataset: DependencyDataset = {
      datasetId: 'cycle-test',
      version: '1.0.0',
      nodes: [
        { id: 'A', code: 'A', name: 'Node A', type: 'COMPONENT' },
        { id: 'B', code: 'B', name: 'Node B', type: 'COMPONENT' },
        { id: 'C', code: 'C', name: 'Node C', type: 'VEHICLE_VARIANT' },
      ],
      dependencies: [
        {
          id: 'E1',
          sourceId: 'A',
          targetId: 'B',
          relationType: 'USED_IN',
          classification: 'CONFIRMED',
          evidenceIds: ['EV-1'],
        },
        {
          id: 'E2',
          sourceId: 'B',
          targetId: 'A',
          relationType: 'DEPENDS_ON',
          classification: 'CONFIRMED',
          evidenceIds: ['EV-2'],
        },
        {
          id: 'E3',
          sourceId: 'B',
          targetId: 'C',
          relationType: 'USED_IN',
          classification: 'CONFIRMED',
          evidenceIds: ['EV-3'],
        },
      ],
      evidence: [],
    };

    const result = engine.traverse(cyclicDataset, 'A');
    expect(result.findings.map((f) => f.nodeId)).toEqual(['B', 'C']);
    expect(result.cyclesDetected).toEqual(['A -> B -> A']);
    expect(result.warnings.some((w) => w.includes('Cycle detected'))).toBe(true);
  });

  it('deduplicates duplicate paths, counts alternates, and merges evidence IDs', () => {
    const result = engine.traverse(SYNTHETIC_SEED_DATASET, 'P-204');
    const specFinding = result.findings.find((f) => f.nodeId === 'SPEC-HV-012');

    expect(specFinding).toBeDefined();
    expect(specFinding?.depth).toBe(1);
    expect(specFinding?.alternatePathCount).toBe(1);
    expect(specFinding?.evidenceIds).toEqual([
      'EV-BOM-101',
      'EV-CONFLICT-401',
      'EV-SPEC-201',
    ]);
  });

  it('preserves POTENTIAL and UNKNOWN classifications without promoting them to CONFIRMED', () => {
    const dataset: DependencyDataset = {
      datasetId: 'uncertainty-test',
      version: '1.0.0',
      nodes: [
        { id: 'ROOT', code: 'P-1', name: 'Root', type: 'COMPONENT' },
        { id: 'MID', code: 'M-1', name: 'Mid', type: 'COMPONENT' },
        { id: 'VAR-POT', code: 'V-1', name: 'Potential Variant', type: 'VEHICLE_VARIANT' },
        { id: 'VAR-UNK', code: 'V-2', name: 'Unknown Variant', type: 'VEHICLE_VARIANT' },
      ],
      dependencies: [
        {
          id: 'D1',
          sourceId: 'ROOT',
          targetId: 'MID',
          relationType: 'USED_IN',
          classification: 'POTENTIAL',
          evidenceIds: ['EV-1'],
        },
        {
          id: 'D2',
          sourceId: 'MID',
          targetId: 'VAR-POT',
          relationType: 'USED_IN',
          classification: 'CONFIRMED',
          evidenceIds: ['EV-2'],
        },
        {
          id: 'D3',
          sourceId: 'ROOT',
          targetId: 'VAR-UNK',
          relationType: 'USED_IN',
          classification: 'UNKNOWN',
          evidenceIds: [],
        },
      ],
      evidence: [],
    };

    const result = engine.traverse(dataset, 'ROOT');
    const byId = new Map(result.findings.map((f) => [f.nodeId, f]));

    // CONFIRMED downstream of POTENTIAL must remain POTENTIAL
    expect(byId.get('VAR-POT')?.classification).toBe('POTENTIAL');
    expect(byId.get('VAR-UNK')?.classification).toBe('UNKNOWN');
  });

  it('prefers CONFIRMED over POTENTIAL if an explicit CONFIRMED alternate path exists', () => {
    const dataset: DependencyDataset = {
      datasetId: 'diamond-test',
      version: '1.0.0',
      nodes: [
        { id: 'ROOT', code: 'P-1', name: 'Root', type: 'COMPONENT' },
        { id: 'MID', code: 'M-1', name: 'Mid', type: 'COMPONENT' },
        { id: 'TARGET', code: 'T-1', name: 'Target', type: 'VEHICLE_VARIANT' },
      ],
      dependencies: [
        {
          id: 'D1',
          sourceId: 'ROOT',
          targetId: 'TARGET',
          relationType: 'USED_IN',
          classification: 'POTENTIAL',
          evidenceIds: ['EV-POT'],
        },
        {
          id: 'D2',
          sourceId: 'ROOT',
          targetId: 'MID',
          relationType: 'USED_IN',
          classification: 'CONFIRMED',
          evidenceIds: ['EV-C1'],
        },
        {
          id: 'D3',
          sourceId: 'MID',
          targetId: 'TARGET',
          relationType: 'USED_IN',
          classification: 'CONFIRMED',
          evidenceIds: ['EV-C2'],
        },
      ],
      evidence: [],
    };

    const result = engine.traverse(dataset, 'ROOT');
    const target = result.findings.find((f) => f.nodeId === 'TARGET');
    expect(target?.classification).toBe('CONFIRMED');
    expect(target?.depth).toBe(2);
    expect(target?.alternatePathCount).toBe(1);
    expect(target?.evidenceIds).toEqual(['EV-C1', 'EV-C2', 'EV-POT']);
  });

  it('handles components with no downstream dependencies cleanly', () => {
    const result = engine.traverse(SYNTHETIC_SEED_DATASET, 'P-999');
    expect(result.findings).toEqual([]);
    expect(result.warnings.some((w) => w.includes('No downstream dependencies'))).toBe(
      true
    );
  });

  it('throws when start node is missing and handles empty dependency graphs', () => {
    const emptyGraph: DependencyDataset = {
      datasetId: 'empty-graph',
      version: '1.0.0',
      nodes: [{ id: 'ONLY', code: 'P-ONLY', name: 'Only Node', type: 'COMPONENT' }],
      dependencies: [],
      evidence: [],
    };

    expect(() => engine.traverse(emptyGraph, 'DOES-NOT-EXIST')).toThrow(
      /not found/i
    );

    const emptyResult = engine.traverse(emptyGraph, 'P-ONLY');
    expect(emptyResult.findings).toEqual([]);
    expect(emptyResult.warnings.some((w) => w.includes('No downstream dependencies'))).toBe(
      true
    );
  });

  it('preserves per-edge classifications along best paths including POTENTIAL->CONFIRMED and UNKNOWN->CONFIRMED', () => {
    const dataset: DependencyDataset = {
      datasetId: 'edge-fidelity-test',
      version: '1.0.0',
      nodes: [
        { id: 'ROOT', code: 'ROOT', name: 'Root', type: 'COMPONENT' },
        { id: 'M-CONF', code: 'M-CONF', name: 'Confirmed Mid', type: 'COMPONENT' },
        { id: 'M-POT', code: 'M-POT', name: 'Potential Mid', type: 'COMPONENT' },
        { id: 'M-UNK', code: 'M-UNK', name: 'Unknown Mid', type: 'COMPONENT' },
        { id: 'T-CP', code: 'T-CP', name: 'Confirmed then Potential', type: 'VEHICLE_VARIANT' },
        { id: 'T-PC', code: 'T-PC', name: 'Potential then Confirmed', type: 'VEHICLE_VARIANT' },
        { id: 'T-UC', code: 'T-UC', name: 'Unknown then Confirmed', type: 'VEHICLE_VARIANT' },
        { id: 'T-STRONG', code: 'T-STRONG', name: 'Multi Path Target', type: 'SPECIFICATION' },
      ],
      dependencies: [
        {
          id: 'E-RC',
          sourceId: 'ROOT',
          targetId: 'M-CONF',
          relationType: 'USED_IN',
          classification: 'CONFIRMED',
          evidenceIds: [],
        },
        {
          id: 'E-CP',
          sourceId: 'M-CONF',
          targetId: 'T-CP',
          relationType: 'USED_IN',
          classification: 'POTENTIAL',
          evidenceIds: [],
        },
        {
          id: 'E-RP',
          sourceId: 'ROOT',
          targetId: 'M-POT',
          relationType: 'USED_IN',
          classification: 'POTENTIAL',
          evidenceIds: [],
        },
        {
          id: 'E-PC',
          sourceId: 'M-POT',
          targetId: 'T-PC',
          relationType: 'USED_IN',
          classification: 'CONFIRMED',
          evidenceIds: [],
        },
        {
          id: 'E-RU',
          sourceId: 'ROOT',
          targetId: 'M-UNK',
          relationType: 'INVESTIGATED_IN',
          classification: 'UNKNOWN',
          evidenceIds: [],
        },
        {
          id: 'E-UC',
          sourceId: 'M-UNK',
          targetId: 'T-UC',
          relationType: 'GOVERNED_BY',
          classification: 'CONFIRMED',
          evidenceIds: [],
        },
        // Shorter POTENTIAL path vs longer CONFIRMED path to T-STRONG
        {
          id: 'E-SHORT-POT',
          sourceId: 'ROOT',
          targetId: 'T-STRONG',
          relationType: 'GOVERNED_BY',
          classification: 'POTENTIAL',
          evidenceIds: ['EV-P'],
        },
        {
          id: 'E-LONG-CONF',
          sourceId: 'M-CONF',
          targetId: 'T-STRONG',
          relationType: 'GOVERNED_BY',
          classification: 'CONFIRMED',
          evidenceIds: ['EV-C'],
        },
      ],
      evidence: [],
    };

    const run1 = engine.traverse(dataset, 'ROOT');
    const run2 = engine.traverse(dataset, 'ROOT');
    expect(run1).toEqual(run2);

    const byNode = new Map(run1.findings.map((f) => [f.nodeId, f]));

    const tcp = byNode.get('T-CP')!;
    expect(tcp.edgeIds).toEqual(['E-RC', 'E-CP']);
    expect(tcp.edgeClassifications).toEqual(['CONFIRMED', 'POTENTIAL']);
    expect(tcp.classification).toBe('POTENTIAL');

    const tpc = byNode.get('T-PC')!;
    expect(tpc.edgeIds).toEqual(['E-RP', 'E-PC']);
    expect(tpc.edgeClassifications).toEqual(['POTENTIAL', 'CONFIRMED']);
    expect(tpc.classification).toBe('POTENTIAL');

    const tuc = byNode.get('T-UC')!;
    expect(tuc.edgeIds).toEqual(['E-RU', 'E-UC']);
    expect(tuc.edgeClassifications).toEqual(['UNKNOWN', 'CONFIRMED']);
    expect(tuc.classification).toBe('UNKNOWN');

    // Stronger CONFIRMED path replaces POTENTIAL path AND updates edgeIds + edgeClassifications in lockstep
    const tstrong = byNode.get('T-STRONG')!;
    expect(tstrong.classification).toBe('CONFIRMED');
    expect(tstrong.edgeIds).toEqual(['E-RC', 'E-LONG-CONF']);
    expect(tstrong.edgeClassifications).toEqual(['CONFIRMED', 'CONFIRMED']);
    expect(tstrong.edgeClassifications).toHaveLength(tstrong.edgeIds.length);
    expect(tstrong.alternatePathCount).toBe(1);
    expect(tstrong.evidenceIds).toEqual(['EV-C', 'EV-P']);
  });
});
