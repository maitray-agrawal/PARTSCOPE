import { describe, expect, it } from 'vitest';
import { DependencyDatasetValidator } from '../../src/engine/DependencyDatasetValidator';
import { EvidenceService } from '../../src/engine/EvidenceService';
import { ImpactEngine } from '../../src/engine/ImpactEngine';
import { SYNTHETIC_SEED_DATASET } from '../../src/backend/fixtures/syntheticSeed';
import { GraphRepository } from '../../src/backend/repositories/GraphRepository';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import type { DependencyDataset } from '../../src/shared/types';

function makeMinimalValidDataset(): DependencyDataset {
  return {
    datasetId: 'ds-valid-1',
    version: '1.2.3',
    nodes: [
      { id: 'N1', code: 'P-1', name: 'Part 1', type: 'COMPONENT' },
      { id: 'N2', code: 'V-1', name: 'Variant 1', type: 'VEHICLE_VARIANT' },
    ],
    dependencies: [
      {
        id: 'D1',
        sourceId: 'N1',
        targetId: 'N2',
        relationType: 'USED_IN',
        classification: 'CONFIRMED',
        evidenceIds: ['E1'],
      },
    ],
    evidence: [
      {
        id: 'E1',
        title: 'BOM Release',
        sourceReference: 'PLM-1',
        sourceType: 'BOM_RECORD',
        revision: 'Rev 1',
        status: 'CURRENT',
        reviewDate: '2026-10-01',
        summary: 'Active release',
      },
    ],
  };
}

describe('DependencyDatasetValidator & Graph Integrity', () => {
  const validator = new DependencyDatasetValidator();
  const impactEngine = new ImpactEngine();
  const evidenceService = new EvidenceService();

  it('validates the synthetic seed dataset deterministically without mutating it', () => {
    const snapshot = JSON.stringify(SYNTHETIC_SEED_DATASET);
    const result = validator.validate(SYNTHETIC_SEED_DATASET);

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.nodeCount).toBe(SYNTHETIC_SEED_DATASET.nodes.length);
    expect(result.dependencyCount).toBe(SYNTHETIC_SEED_DATASET.dependencies.length);
    expect(result.evidenceCount).toBe(SYNTHETIC_SEED_DATASET.evidence.length);
    expect(result.uniqueNodeCount).toBe(SYNTHETIC_SEED_DATASET.nodes.length);
    expect(result.duplicateIdentifierCount).toBe(0);
    expect(JSON.stringify(SYNTHETIC_SEED_DATASET)).toBe(snapshot);
  });

  it('1. accepts an empty dataset structurally with a diagnostic warning', () => {
    const empty: DependencyDataset = {
      datasetId: 'ds-empty',
      version: '1.0.0',
      nodes: [],
      dependencies: [],
      evidence: [],
    };
    const res = validator.validate(empty);
    expect(res.valid).toBe(true);
    expect(res.nodeCount).toBe(0);
    expect(res.warnings.some((w) => w.includes('0 nodes'))).toBe(true);
  });

  it('2-4. rejects duplicate node, dependency, and evidence IDs', () => {
    const dupNodes = makeMinimalValidDataset();
    dupNodes.nodes.push({ ...dupNodes.nodes[0], code: 'P-1B' });
    const resNodes = validator.validate(dupNodes);
    expect(resNodes.valid).toBe(false);
    expect(resNodes.duplicateIdentifierCount).toBe(1);

    const dupDeps = makeMinimalValidDataset();
    dupDeps.dependencies.push({ ...dupDeps.dependencies[0] });
    const resDeps = validator.validate(dupDeps);
    expect(resDeps.valid).toBe(false);
    expect(resDeps.duplicateIdentifierCount).toBe(1);

    const dupEv = makeMinimalValidDataset();
    dupEv.evidence.push({ ...dupEv.evidence[0] });
    const resEv = validator.validate(dupEv);
    expect(resEv.valid).toBe(false);
    expect(resEv.duplicateIdentifierCount).toBe(1);
  });

  it('5-7. rejects missing source node, missing target node, and invalid relationship classification', () => {
    const missingSrc = makeMinimalValidDataset();
    missingSrc.dependencies[0].sourceId = 'NO-SUCH-SOURCE';
    expect(validator.validate(missingSrc).valid).toBe(false);

    const missingTgt = makeMinimalValidDataset();
    missingTgt.dependencies[0].targetId = 'NO-SUCH-TARGET';
    expect(validator.validate(missingTgt).valid).toBe(false);

    const badClass = makeMinimalValidDataset();
    (badClass.dependencies[0] as unknown as { classification: string }).classification =
      'LIKELY';
    expect(validator.validate(badClass).valid).toBe(false);
  });

  it('8. emits non-fatal warning for unknown evidence reference and allows EvidenceService to synthesize MISSING', () => {
    const ds = makeMinimalValidDataset();
    ds.dependencies[0].evidenceIds = ['EV-UNKNOWN-REF'];

    const val = validator.validate(ds);
    expect(val.valid).toBe(true);
    expect(val.unresolvedEvidenceReferenceCount).toBe(1);
    expect(val.warnings.some((w) => w.includes('EV-UNKNOWN-REF'))).toBe(true);

    const traversal = impactEngine.traverse(ds, 'N1');
    const evaluated = evidenceService.evaluate(traversal.findings, ds.evidence);
    expect(evaluated.evidence[0].id).toBe('EV-UNKNOWN-REF');
    expect(evaluated.evidence[0].status).toBe('MISSING');
  });

  it('9-14. diagnoses cycles without failing validation and preserves multi-path, POTENTIAL, UNKNOWN, CONFLICTING, and MISSING semantics', () => {
    const complex: DependencyDataset = {
      datasetId: 'ds-complex',
      version: '2.0.0',
      nodes: [
        { id: 'ROOT', code: 'P-1', name: 'Root', type: 'COMPONENT' },
        { id: 'A', code: 'A-1', name: 'Sub', type: 'COMPONENT' },
        { id: 'V1', code: 'V-1', name: 'Variant', type: 'VEHICLE_VARIANT' },
        { id: 'S1', code: 'S-1', name: 'Spec', type: 'SPECIFICATION' },
        { id: 'Q1', code: 'Q-1', name: 'Investigation', type: 'QUALITY_INVESTIGATION' },
      ],
      dependencies: [
        {
          id: 'D1',
          sourceId: 'ROOT',
          targetId: 'A',
          relationType: 'USED_IN',
          classification: 'CONFIRMED',
          evidenceIds: ['E-CONF'],
        },
        {
          id: 'D2',
          sourceId: 'A',
          targetId: 'ROOT',
          relationType: 'DEPENDS_ON',
          classification: 'CONFIRMED',
          evidenceIds: ['E-CONF'],
        },
        {
          id: 'D3',
          sourceId: 'A',
          targetId: 'V1',
          relationType: 'USED_IN',
          classification: 'POTENTIAL',
          evidenceIds: ['E-MISS'],
        },
        {
          id: 'D4',
          sourceId: 'ROOT',
          targetId: 'V1',
          relationType: 'USED_IN',
          classification: 'POTENTIAL',
          evidenceIds: ['E-MISS'],
        },
        {
          id: 'D5',
          sourceId: 'ROOT',
          targetId: 'S1',
          relationType: 'GOVERNED_BY',
          classification: 'CONFIRMED',
          evidenceIds: ['E-CONFLICT'],
        },
        {
          id: 'D6',
          sourceId: 'ROOT',
          targetId: 'Q1',
          relationType: 'INVESTIGATED_IN',
          classification: 'UNKNOWN',
          evidenceIds: [],
        },
      ],
      evidence: [
        {
          id: 'E-CONF',
          title: 'Current Spec',
          sourceReference: 'PLM-10',
          sourceType: 'BOM_RECORD',
          revision: 'Rev 1',
          status: 'CURRENT',
          reviewDate: '2026-10-01',
          summary: 'OK',
        },
        {
          id: 'E-CONFLICT',
          title: 'Conflicting Datasheet',
          sourceReference: 'SUP-99',
          sourceType: 'SUPPLIER_NOTICE',
          revision: 'Rev 2',
          status: 'CONFLICTING',
          reviewDate: '2026-11-01',
          summary: 'Rating mismatch',
        },
        {
          id: 'E-MISS',
          title: 'Missing Test',
          sourceReference: 'MISSING',
          sourceType: 'TEST_REPORT',
          revision: 'N/A',
          status: 'MISSING',
          reviewDate: null,
          summary: 'Missing',
        },
      ],
    };

    const val = validator.validate(complex);
    expect(val.valid).toBe(true);
    expect(val.warnings.some((w) => w.includes('cycle'))).toBe(true);

    const traversal = impactEngine.traverse(complex, 'ROOT');
    const evaluated = evidenceService.evaluate(traversal.findings, complex.evidence);
    const byId = new Map(evaluated.findings.map((f) => [f.nodeId, f]));

    expect(byId.get('V1')?.classification).toBe('POTENTIAL');
    expect(byId.get('V1')?.alternatePathCount).toBe(1);
    expect(byId.get('S1')?.evidenceStatusSummary).toBe('CONFLICTING');
    expect(byId.get('Q1')?.classification).toBe('UNKNOWN');
    expect(byId.get('Q1')?.evidenceStatusSummary).toBe('MISSING');
  });

  it('15. rejects missing/empty dataset version and integrates validation into GraphRepository', async () => {
    const badVersion = { ...makeMinimalValidDataset(), version: '   ' };
    expect(validator.validate(badVersion).valid).toBe(false);

    const storage = new InMemoryStorageAdapter();
    const repo = new GraphRepository(storage);

    // Valid fallback dataset works
    const fallback = await repo.getActiveDataset();
    expect(fallback.datasetId).toBe(SYNTHETIC_SEED_DATASET.datasetId);

    // Invalid write rejected without mutating storage
    await expect(
      repo.saveActiveDataset(badVersion as DependencyDataset)
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    // Save valid custom dataset
    const custom = makeMinimalValidDataset();
    await repo.saveActiveDataset(custom);
    expect(await repo.getActiveDataset()).toEqual(custom);

    // Simulate corrupted dataset already sitting in storage -> getActiveDataset rejects,
    // diagnostics reports INVALID without overwriting storage
    await storage.set('dataset:active', { datasetId: '', version: '', nodes: [] });
    await expect(repo.getActiveDataset()).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });

    const diag = await repo.getActiveDatasetDiagnostics();
    expect(diag.source).toBe('storage');
    expect(diag.validation.valid).toBe(false);
    expect(diag.validation.errors.length).toBeGreaterThan(0);
    // Stored value was preserved, not overwritten
    expect(await storage.get('dataset:active')).toEqual({
      datasetId: '',
      version: '',
      nodes: [],
    });
  });

  it('handles deep 5,000-node chains with iterative cycle detection without stack overflow', () => {
    const count = 5000;
    const nodes = Array.from({ length: count }, (_, i) => ({
      id: `N-${i}`,
      code: `C-${i}`,
      name: `Node ${i}`,
      type: 'COMPONENT' as const,
    }));
    const dependencies = Array.from({ length: count - 1 }, (_, i) => ({
      id: `D-${i}`,
      sourceId: `N-${i}`,
      targetId: `N-${i + 1}`,
      relationType: 'USED_IN' as const,
      classification: 'CONFIRMED' as const,
      evidenceIds: ['E1'],
    }));
    const deepDataset: DependencyDataset = {
      datasetId: 'ds-deep-5000',
      version: '1.0.0',
      nodes,
      dependencies,
      evidence: makeMinimalValidDataset().evidence,
    };

    const res = validator.validate(deepDataset);
    expect(res.valid).toBe(true);
    expect(res.nodeCount).toBe(count);
    expect(res.dependencyCount).toBe(count - 1);
  });
});
