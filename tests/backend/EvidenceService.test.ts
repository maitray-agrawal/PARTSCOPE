import { describe, expect, it } from 'vitest';
import { EvidenceService } from '../../src/engine/EvidenceService';
import { ImpactEngine } from '../../src/engine/ImpactEngine';
import { SYNTHETIC_SEED_DATASET } from '../../src/backend/fixtures/syntheticSeed';
import type { Evidence, ImpactFinding } from '../../src/shared/types';

describe('EvidenceService', () => {
  const impactEngine = new ImpactEngine();
  const evidenceService = new EvidenceService();

  it('classifies CURRENT, OUTDATED, MISSING, and CONFLICTING evidence on the seed dataset', () => {
    const traversal = impactEngine.traverse(SYNTHETIC_SEED_DATASET, 'P-204');
    const result = evidenceService.evaluate(
      traversal.findings,
      SYNTHETIC_SEED_DATASET.evidence
    );

    expect(result.gapSummary).toEqual({
      current: 3,
      outdated: 1,
      missing: 2, // EV-VAL-501 (MISSING in catalog) + EV-MISSING-QI-2026-07 (no evidence linked)
      conflicting: 1,
    });

    const byNodeId = new Map(result.findings.map((f) => [f.nodeId, f]));
    expect(byNodeId.get('VAR-EV-SEDAN')?.evidenceStatusSummary).toBe('CURRENT');
    expect(byNodeId.get('VAR-FLEET-VAN')?.evidenceStatusSummary).toBe('OUTDATED');
    // VAL-THERM-09 traverses SPEC-HV-012 (CONFLICTING) and EV-VAL-501 (MISSING); CONFLICTING > MISSING.
    expect(byNodeId.get('VAL-THERM-09')?.evidenceStatusSummary).toBe('CONFLICTING');
    expect(byNodeId.get('QI-2026-07')?.evidenceStatusSummary).toBe('MISSING');
    expect(byNodeId.get('SPEC-HV-012')?.evidenceStatusSummary).toBe('CONFLICTING');
  });

  it('synthesizes MISSING evidence when a finding cites an unknown evidence ID', () => {
    const findings: ImpactFinding[] = [
      {
        id: 'FIND-1',
        nodeId: 'N1',
        node: { id: 'N1', code: 'SPEC-X', name: 'Spec X', type: 'SPECIFICATION' },
        depth: 1,
        relationshipPath: ['ROOT', 'N1'],
        edgeIds: ['DEP-X'],
        edgeClassifications: ['CONFIRMED'],
        alternatePathCount: 0,
        classification: 'CONFIRMED',
        evidenceIds: ['EV-DOES-NOT-EXIST'],
        evidenceStatusSummary: 'CURRENT',
        rationale: 'Test',
      },
    ];

    const catalog: Evidence[] = [];
    const result = evidenceService.evaluate(findings, catalog);

    expect(result.findings[0].evidenceStatusSummary).toBe('MISSING');
    expect(result.evidence[0].id).toBe('EV-DOES-NOT-EXIST');
    expect(result.evidence[0].status).toBe('MISSING');
    expect(result.gapSummary.missing).toBe(1);
  });

  it('handles empty findings and empty evidence catalog gracefully', () => {
    const result = evidenceService.evaluate([], []);
    expect(result.findings).toEqual([]);
    expect(result.evidence).toEqual([]);
    expect(result.gapSummary).toEqual({
      current: 0,
      outdated: 0,
      missing: 0,
      conflicting: 0,
    });
  });
});
