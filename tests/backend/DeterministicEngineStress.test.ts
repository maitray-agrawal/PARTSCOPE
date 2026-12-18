import { describe, expect, it } from 'vitest';
import externalP204Dataset from '../../data/fixtures/p204-change-dataset.json';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import { createPartscopeContainer } from '../../src/backend/resolvers/partscopeResolver';
import type { JiraClient } from '../../src/backend/services/JiraIntegrationService';
import { DependencyDatasetValidator } from '../../src/engine/DependencyDatasetValidator';
import { EvidenceService } from '../../src/engine/EvidenceService';
import { ImpactEngine, ImpactTraversalLimitError } from '../../src/engine/ImpactEngine';
import type { DependencyDataset } from '../../src/shared/types';

const unusedJira: JiraClient = {
  createIssue: async () => {
    throw new Error('Jira should not be invoked during engine stress tests.');
  },
  findIssuesByLabel: async () => [],
};

describe('Deterministic Engine & Integrity Stress Suite (Part 6 & Part 7)', () => {
  const engine = new ImpactEngine();
  const evidenceSvc = new EvidenceService();
  const validator = new DependencyDatasetValidator();

  it('1-5. handles zero impact, linear chains, branching trees, mixed-confidence diamonds, and cycles deterministically', () => {
    const linear: DependencyDataset = {
      datasetId: 'linear-chain',
      version: '1.0.0',
      nodes: [
        { id: 'N0', code: 'C0', name: 'Root', type: 'COMPONENT' },
        { id: 'N1', code: 'C1', name: 'Sub', type: 'COMPONENT' },
        { id: 'N2', code: 'V2', name: 'Spec', type: 'SPECIFICATION' },
        { id: 'ISOLATED', code: 'C-ISO', name: 'Isolated', type: 'COMPONENT' },
      ],
      dependencies: [
        { id: 'D1', sourceId: 'N0', targetId: 'N1', relationType: 'USED_IN', classification: 'CONFIRMED', evidenceIds: ['E1'] },
        { id: 'D2', sourceId: 'N1', targetId: 'N2', relationType: 'GOVERNED_BY', classification: 'CONFIRMED', evidenceIds: ['E2'] },
      ],
      evidence: [
        { id: 'E1', title: 'BOM', sourceReference: 'BOM-1', sourceType: 'BOM_RECORD', revision: '1', status: 'CURRENT', reviewDate: '2026-10-01', summary: 'BOM link' },
        { id: 'E2', title: 'Spec', sourceReference: 'SPC-2', sourceType: 'ENGINEERING_SPEC', revision: '2', status: 'CURRENT', reviewDate: '2026-10-02', summary: 'Spec link' },
      ],
    };

    expect(engine.traverse(linear, 'ISOLATED').findings).toEqual([]);
    const linearRes = engine.traverse(linear, 'N0');
    expect(linearRes.findings.map((f) => [f.nodeId, f.depth, f.relationshipPath])).toEqual([
      ['N1', 1, ['N0', 'N1']],
      ['N2', 2, ['N0', 'N1', 'N2']],
    ]);

    // Multi-path diamond: UNKNOWN path + CONFIRMED path keeps strongest CONFIRMED while retaining both evidence IDs
    const mixedDiamond: DependencyDataset = {
      datasetId: 'mixed-diamond',
      version: '1.0.0',
      nodes: [
        { id: 'R', code: 'R', name: 'Root', type: 'COMPONENT' },
        { id: 'A', code: 'A', name: 'Branch A', type: 'COMPONENT' },
        { id: 'B', code: 'B', name: 'Branch B', type: 'COMPONENT' },
        { id: 'T', code: 'T', name: 'Target Spec', type: 'SPECIFICATION' },
      ],
      dependencies: [
        { id: 'E1', sourceId: 'R', targetId: 'A', relationType: 'USED_IN', classification: 'UNKNOWN', evidenceIds: ['EV-U'] },
        { id: 'E2', sourceId: 'A', targetId: 'T', relationType: 'GOVERNED_BY', classification: 'CONFIRMED', evidenceIds: ['EV-C'] },
        { id: 'E3', sourceId: 'R', targetId: 'B', relationType: 'USED_IN', classification: 'CONFIRMED', evidenceIds: ['EV-C2'] },
        { id: 'E4', sourceId: 'B', targetId: 'T', relationType: 'GOVERNED_BY', classification: 'CONFIRMED', evidenceIds: ['EV-C3'] },
        { id: 'E5', sourceId: 'B', targetId: 'R', relationType: 'DEPENDS_ON', classification: 'CONFIRMED', evidenceIds: ['EV-CYC'] },
      ],
      evidence: [],
    };
    const resA = engine.traverse(mixedDiamond, 'R');
    const resB = engine.traverse(mixedDiamond, 'R');
    expect(resA).toEqual(resB);
    const target = resA.findings.find((f) => f.nodeId === 'T')!;
    expect(target.classification).toBe('CONFIRMED');
    expect(target.alternatePathCount).toBe(1);
    expect(resA.cyclesDetected.length).toBeGreaterThan(0);
  });

  it('6-11. handles parallel edges, missing nodes, unresolved evidence, outdated, conflicting, and unknown semantics', () => {
    const parallelDs: DependencyDataset = {
      datasetId: 'parallel-edges',
      version: '1.0.0',
      nodes: [
        { id: 'ROOT', code: 'P-1', name: 'Root', type: 'COMPONENT' },
        { id: 'TGT', code: 'S-1', name: 'Spec', type: 'SPECIFICATION' },
      ],
      dependencies: [
        { id: 'D-POT', sourceId: 'ROOT', targetId: 'TGT', relationType: 'GOVERNED_BY', classification: 'POTENTIAL', evidenceIds: ['EV-OLD'] },
        { id: 'D-CONF', sourceId: 'ROOT', targetId: 'TGT', relationType: 'GOVERNED_BY', classification: 'CONFIRMED', evidenceIds: ['EV-CONF', 'EV-UNRES'] },
      ],
      evidence: [
        { id: 'EV-OLD', title: 'Old BOM', sourceReference: 'BOM-OLD', sourceType: 'BOM_RECORD', revision: '0.1', status: 'OUTDATED', reviewDate: '2024-01-01', summary: 'Outdated' },
        { id: 'EV-CONF', title: 'Conflict Spec', sourceReference: 'PCN-X', sourceType: 'SUPPLIER_NOTICE', revision: '1.0', status: 'CONFLICTING', reviewDate: '2026-06-01', summary: 'Conflict', conflictingWithIds: ['EV-OLD'] },
      ],
    };

    const traversal = engine.traverse(parallelDs, 'ROOT');
    expect(traversal.findings).toHaveLength(1);
    expect(traversal.findings[0].classification).toBe('CONFIRMED');
    expect(traversal.findings[0].alternatePathCount).toBe(1);

    const evaluated = evidenceSvc.evaluate(traversal.findings, parallelDs.evidence);
    expect(evaluated.findings[0].evidenceStatusSummary).toBe('CONFLICTING');
    expect(evaluated.gapSummary).toEqual({
      current: 0,
      outdated: 1,
      missing: 1, // EV-UNRES synthesized as MISSING
      conflicting: 1,
    });
    expect(evaluated.evidence.find((e) => e.id === 'EV-UNRES')?.sourceReference).toBe('MISSING');

    // Missing root node throws explicit error
    expect(() => engine.traverse(parallelDs, 'DOES-NOT-EXIST')).toThrow(/not found/i);
  });

  it('12-15. enforces traversal cap, duplicate ID rejection, invalid revisions/dates, and distinct assessments per change ID', async () => {
    // Path-explosion diamond chain -> explicit fail-closed ImpactTraversalLimitError
    const denseNodes: DependencyDataset['nodes'] = [
      { id: 'N0', code: 'N0', name: 'N0', type: 'COMPONENT' },
    ];
    const denseDeps: DependencyDataset['dependencies'] = [];
    for (let layer = 1; layer <= 18; layer++) {
      const a = `A${layer}`;
      const b = `B${layer}`;
      denseNodes.push(
        { id: a, code: a, name: a, type: 'COMPONENT' },
        { id: b, code: b, name: b, type: 'COMPONENT' }
      );
      const prevs = layer === 1 ? ['N0'] : [`A${layer - 1}`, `B${layer - 1}`];
      for (const p of prevs) {
        denseDeps.push(
          { id: `D-${p}-${a}`, sourceId: p, targetId: a, relationType: 'DEPENDS_ON', classification: 'CONFIRMED', evidenceIds: [] },
          { id: `D-${p}-${b}`, sourceId: p, targetId: b, relationType: 'DEPENDS_ON', classification: 'CONFIRMED', evidenceIds: [] }
        );
      }
    }
    expect(() =>
      engine.traverse({ datasetId: 'explode', version: '1.0.0', nodes: denseNodes, dependencies: denseDeps, evidence: [] }, 'N0')
    ).toThrow(ImpactTraversalLimitError);

    // Duplicate IDs & invalid dates/empty revision rejected by DependencyDatasetValidator
    const dupNode = structuredClone(externalP204Dataset) as DependencyDataset;
    dupNode.nodes.push({ ...dupNode.nodes[0] });
    expect(validator.validate(dupNode).valid).toBe(false);

    const badDate = structuredClone(externalP204Dataset) as DependencyDataset;
    badDate.evidence[0].reviewDate = '2026-02-31';
    expect(validator.validate(badDate).valid).toBe(false);

    const badRev = structuredClone(externalP204Dataset) as unknown as { evidence: Array<Record<string, unknown>> };
    badRev.evidence[0].revision = 123;
    expect(validator.validate(badRev).valid).toBe(false);

    // Changing input changeId produces genuinely distinct assessments (P-204 vs P-999)
    const storage = new InMemoryStorageAdapter();
    const container = createPartscopeContainer(storage, unusedJira);
    const p204Change = await container.changeService.registerChange({
      changeReference: 'PCN-DIFF-1',
      supplier: 'Kestrel Connect Systems',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-204B',
      summary: 'Impacted P-204 substitution',
    });
    const p999Change = await container.changeService.registerChange({
      changeReference: 'PCN-DIFF-2',
      supplier: 'Meridian Fasteners',
      oldComponentId: 'P-999',
      proposedComponentId: 'P-999B',
      summary: 'Isolated P-999 no-impact substitution',
    });

    const a204 = await container.assessmentService.analyzeChange(p204Change.id);
    const a999 = await container.assessmentService.analyzeChange(p999Change.id);
    expect(a204.assessment.summaryCounts.totalFindings).toBe(8);
    expect(a999.assessment.summaryCounts.totalFindings).toBe(0);
    expect(a204.assessment.id).not.toBe(a999.assessment.id);

    const r204 = await container.rovoService.getAssessmentContext(p204Change.id);
    const r999 = await container.rovoService.getAssessmentContext(p999Change.id);
    expect(r204.allFindings).toHaveLength(8);
    expect(r999.allFindings).toHaveLength(0);
  });
});
