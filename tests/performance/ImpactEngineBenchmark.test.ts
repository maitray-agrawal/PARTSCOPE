import { describe, expect, it } from 'vitest';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import {
  createPartscopeContainer,
  createPartscopeHandlers,
} from '../../src/backend/resolvers/partscopeResolver';
import type { JiraClient } from '../../src/backend/services/JiraIntegrationService';
import {
  ImpactEngine,
  ImpactTraversalLimitError,
  MAX_TRAVERSAL_STATES,
} from '../../src/engine/ImpactEngine';
import { RESOLVER_OPERATIONS } from '../../src/shared/constants';
import type { DependencyDataset } from '../../src/shared/types';

interface BenchmarkRecord {
  scenario: string;
  nodeCount: number;
  edgeCount: number;
  traversalStates: number;
  findingCount: number;
  alternatePathCount: number;
  limitReached: boolean;
  elapsedMs: number;
}

const unusedJira: JiraClient = {
  createIssue: async () => {
    throw new Error('Jira should not be invoked during benchmark tests.');
  },
  findIssuesByLabel: async () => [],
};

function buildSparseChainTree(nodeCount: number): DependencyDataset {
  const nodes: DependencyDataset['nodes'] = [
    { id: 'N-0', code: 'N-0', name: 'Root Component', type: 'COMPONENT' },
    { id: 'PROP-0', code: 'PROP-0', name: 'Proposed Replacement', type: 'COMPONENT' },
  ];
  const dependencies: DependencyDataset['dependencies'] = [];

  for (let i = 1; i < nodeCount - 1; i++) {
    const id = `N-${i}`;
    nodes.push({
      id,
      code: id,
      name: `Downstream Node ${i}`,
      type: i % 3 === 0 ? 'VEHICLE_VARIANT' : 'COMPONENT',
    });
    const parentId = i === 1 ? 'N-0' : `N-${Math.floor((i - 1) / 2)}`;
    dependencies.push({
      id: `DEP-${i}`,
      sourceId: parentId,
      targetId: id,
      relationType: 'USED_IN',
      classification: 'CONFIRMED',
      evidenceIds: ['EV-PERF-1'],
    });
  }

  return {
    datasetId: `sparse-${nodeCount}`,
    version: '1.0.0',
    nodes,
    dependencies,
    evidence: [
      {
        id: 'EV-PERF-1',
        title: 'Benchmark Evidence',
        sourceReference: 'SYN-PERF-1',
        sourceType: 'BOM_RECORD',
        revision: '1',
        status: 'CURRENT',
        reviewDate: '2026-10-01',
        summary: 'Synthetic benchmark evidence.',
      },
    ],
  };
}

function buildDiamondGraph(layers: number): DependencyDataset {
  const nodes: DependencyDataset['nodes'] = [
    { id: 'ROOT', code: 'ROOT', name: 'Root', type: 'COMPONENT' },
  ];
  const dependencies: DependencyDataset['dependencies'] = [];
  let prevLayer = ['ROOT'];
  let edgeSeq = 0;

  for (let layer = 0; layer < layers; layer++) {
    const nextLayer = [`L${layer}-A`, `L${layer}-B`];
    for (const id of nextLayer) {
      nodes.push({ id, code: id, name: id, type: 'COMPONENT' });
    }
    for (const src of prevLayer) {
      for (const dst of nextLayer) {
        edgeSeq += 1;
        dependencies.push({
          id: `D-${edgeSeq}`,
          sourceId: src,
          targetId: dst,
          relationType: 'DEPENDS_ON',
          classification: 'CONFIRMED',
          evidenceIds: ['EV-PERF-1'],
        });
      }
    }
    prevLayer = nextLayer;
  }

  return {
    datasetId: `diamond-${layers}`,
    version: '1.0.0',
    nodes,
    dependencies,
    evidence: [
      {
        id: 'EV-PERF-1',
        title: 'Diamond Evidence',
        sourceReference: 'SYN-DIAMOND-1',
        sourceType: 'BOM_RECORD',
        revision: '1',
        status: 'CURRENT',
        reviewDate: '2026-10-01',
        summary: 'Diamond graph benchmark evidence.',
      },
    ],
  };
}

describe('[performance] ImpactEngine deterministic scaling and traversal bounds', () => {
  it('benchmarks sparse, diamond, dense multi-path, cyclic, and capped path-explosion graphs deterministically', async () => {
    const engine = new ImpactEngine();
    const records: BenchmarkRecord[] = [];

    // 1. 100-node sparse graph
    const sparse100 = buildSparseChainTree(100);
    let t0 = performance.now();
    const res100 = engine.traverseWithMetrics(sparse100, 'N-0');
    records.push({
      scenario: '100-node sparse tree',
      nodeCount: res100.metrics.nodeCount,
      edgeCount: res100.metrics.edgeCount,
      traversalStates: res100.metrics.traversalStates,
      findingCount: res100.metrics.findingCount,
      alternatePathCount: res100.metrics.totalAlternatePathCount,
      limitReached: res100.metrics.limitReached,
      elapsedMs: Number((performance.now() - t0).toFixed(2)),
    });
    expect(res100.metrics.findingCount).toBe(98);
    expect(res100.metrics.totalAlternatePathCount).toBe(0);

    // 2. 1,000-node sparse graph
    const sparse1000 = buildSparseChainTree(1000);
    t0 = performance.now();
    const res1000 = engine.traverseWithMetrics(sparse1000, 'N-0');
    records.push({
      scenario: '1,000-node sparse tree',
      nodeCount: res1000.metrics.nodeCount,
      edgeCount: res1000.metrics.edgeCount,
      traversalStates: res1000.metrics.traversalStates,
      findingCount: res1000.metrics.findingCount,
      alternatePathCount: res1000.metrics.totalAlternatePathCount,
      limitReached: res1000.metrics.limitReached,
      elapsedMs: Number((performance.now() - t0).toFixed(2)),
    });
    expect(res1000.metrics.findingCount).toBe(998);
    expect(res1000.metrics.totalAlternatePathCount).toBe(0);

    // 3. Diamond-shaped branching graph (4 layers = 1 + 2^1 + ... simple paths)
    const diamond4 = buildDiamondGraph(4);
    t0 = performance.now();
    const resDiamond = engine.traverseWithMetrics(diamond4, 'ROOT');
    records.push({
      scenario: 'Diamond branching (4 layers)',
      nodeCount: resDiamond.metrics.nodeCount,
      edgeCount: resDiamond.metrics.edgeCount,
      traversalStates: resDiamond.metrics.traversalStates,
      findingCount: resDiamond.metrics.findingCount,
      alternatePathCount: resDiamond.metrics.totalAlternatePathCount,
      limitReached: resDiamond.metrics.limitReached,
      elapsedMs: Number((performance.now() - t0).toFixed(2)),
    });
    expect(resDiamond.metrics.findingCount).toBe(8);
    expect(resDiamond.metrics.totalAlternatePathCount).toBeGreaterThan(0);

    // 4. Dense multi-path graph within cap (10 layers => 2047 states)
    const dense10 = buildDiamondGraph(10);
    t0 = performance.now();
    const resDense = engine.traverseWithMetrics(dense10, 'ROOT');
    records.push({
      scenario: 'Dense multi-path DAG (10 layers)',
      nodeCount: resDense.metrics.nodeCount,
      edgeCount: resDense.metrics.edgeCount,
      traversalStates: resDense.metrics.traversalStates,
      findingCount: resDense.metrics.findingCount,
      alternatePathCount: resDense.metrics.totalAlternatePathCount,
      limitReached: resDense.metrics.limitReached,
      elapsedMs: Number((performance.now() - t0).toFixed(2)),
    });
    expect(resDense.metrics.findingCount).toBe(20);
    expect(resDense.metrics.traversalStates).toBe(2047);

    // 5. Cyclic graph (terminates cleanly with cycle diagnostics)
    const cyclic = buildDiamondGraph(3);
    cyclic.dependencies.push(
      {
        id: 'CYC-1',
        sourceId: 'L2-A',
        targetId: 'ROOT',
        relationType: 'DEPENDS_ON',
        classification: 'POTENTIAL',
        evidenceIds: ['EV-PERF-1'],
      },
      {
        id: 'CYC-2',
        sourceId: 'L2-B',
        targetId: 'L0-A',
        relationType: 'DEPENDS_ON',
        classification: 'CONFIRMED',
        evidenceIds: ['EV-PERF-1'],
      }
    );
    t0 = performance.now();
    const resCyclic = engine.traverseWithMetrics(cyclic, 'ROOT');
    records.push({
      scenario: 'Cyclic branching graph',
      nodeCount: resCyclic.metrics.nodeCount,
      edgeCount: resCyclic.metrics.edgeCount,
      traversalStates: resCyclic.metrics.traversalStates,
      findingCount: resCyclic.metrics.findingCount,
      alternatePathCount: resCyclic.metrics.totalAlternatePathCount,
      limitReached: resCyclic.metrics.limitReached,
      elapsedMs: Number((performance.now() - t0).toFixed(2)),
    });
    expect(resCyclic.result.cyclesDetected.length).toBeGreaterThanOrEqual(2);
    expect(resCyclic.metrics.limitReached).toBe(false);

    // 6. Path-explosion graph exceeding MAX_TRAVERSAL_STATES (17 diamond layers => >131k states)
    const explosion = buildDiamondGraph(17);
    explosion.nodes.push({
      id: 'PROP-TARGET',
      code: 'PROP-TARGET',
      name: 'Proposed Replacement',
      type: 'COMPONENT',
    });
    t0 = performance.now();
    let caughtLimit: ImpactTraversalLimitError | null = null;
    try {
      engine.traverseWithMetrics(explosion, 'ROOT');
    } catch (err) {
      if (err instanceof ImpactTraversalLimitError) {
        caughtLimit = err;
      } else {
        throw err;
      }
    }
    expect(caughtLimit).toBeInstanceOf(ImpactTraversalLimitError);
    expect(caughtLimit?.maxStates).toBe(MAX_TRAVERSAL_STATES);
    records.push({
      scenario: 'Path-explosion graph (17 layers)',
      nodeCount: explosion.nodes.length,
      edgeCount: explosion.dependencies.length,
      traversalStates: caughtLimit?.observedStates ?? 0,
      findingCount: caughtLimit?.partialFindingsCount ?? 0,
      alternatePathCount: 0,
      limitReached: true,
      elapsedMs: Number((performance.now() - t0).toFixed(2)),
    });

    // Ensure resolver boundary exposes TRAVERSAL_LIMIT_EXCEEDED without storing a partial assessment
    const storage = new InMemoryStorageAdapter();
    await storage.set('dataset:active', explosion);
    const container = createPartscopeContainer(storage, unusedJira);
    const handlers = createPartscopeHandlers(container);

    const reg = await handlers[RESOLVER_OPERATIONS.REGISTER_CHANGE]({
      payload: {
        changeReference: 'SCN-EXPLODE-1',
        supplier: 'Apex',
        oldComponentId: 'ROOT',
        proposedComponentId: 'PROP-TARGET',
        summary: 'Traversal limit contract test',
      },
      context: { accountId: 'acct-bench' },
    });
    expect(reg.ok).toBe(true);
    const changeId = reg.data!.change.id;

    const analyzed = await handlers[RESOLVER_OPERATIONS.ANALYZE_CHANGE]({
      payload: { changeId },
    });
    expect(analyzed.ok).toBe(false);
    expect(analyzed.error?.code).toBe('TRAVERSAL_LIMIT_EXCEEDED');
    expect(analyzed.error?.details?.assessmentIncomplete).toBe(true);

    const afterFailChange = await container.changeService.getChange(changeId);
    expect(afterFailChange.status).toBe('DRAFT');

    const storedAsm = await handlers[RESOLVER_OPERATIONS.GET_ASSESSMENT]({
      payload: { changeId },
    });
    expect(storedAsm.ok).toBe(false);
    expect(storedAsm.error?.code).toBe('NOT_FOUND');

    console.info('[PARTSCOPE ImpactEngine Benchmark]', JSON.stringify(records));
  });
});
