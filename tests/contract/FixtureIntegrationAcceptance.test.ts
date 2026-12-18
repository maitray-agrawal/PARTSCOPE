import { describe, expect, it } from 'vitest';
import productionRuntimeDataset from '../../data/fixtures/p204-change-dataset.json';
import { SYNTHETIC_SEED_DATASET } from '../../src/backend/fixtures/syntheticSeed';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import { createPartscopeContainer } from '../../src/backend/resolvers/partscopeResolver';
import type { JiraClient } from '../../src/backend/services/JiraIntegrationService';
import { validateExternalFixtureDataset } from '../../src/engine/DependencyDatasetValidator';
import { MOCK_DEPENDENCY_DATASET } from '../../src/frontend/src/services/mockFixtures';
import { DEMO_CHANGE_PRESETS } from '../../src/shared/constants';
import type { DependencyDataset } from '../../src/shared/types';

function cloneDataset(dataset: DependencyDataset): DependencyDataset {
  return JSON.parse(JSON.stringify(dataset)) as DependencyDataset;
}

describe('[contract] External Fixture Dataset Integration Acceptance', () => {
  it('validates the canonical synthetic seed without mutating it and captures unresolved evidence warnings', () => {
    const beforeSnapshot = JSON.stringify(SYNTHETIC_SEED_DATASET);
    const report = validateExternalFixtureDataset(SYNTHETIC_SEED_DATASET);
    const afterSnapshot = JSON.stringify(SYNTHETIC_SEED_DATASET);

    expect(afterSnapshot).toBe(beforeSnapshot);
    expect(report.valid).toBe(true);
    expect(report.datasetId).toBe(SYNTHETIC_SEED_DATASET.datasetId);
    expect(report.version).toBe(SYNTHETIC_SEED_DATASET.version);
    expect(report.validation.errors).toEqual([]);
    expect(report.unresolvedEvidenceWarnings).toEqual([]);
    expect(report.classificationCounts).toEqual({
      CONFIRMED: 6,
      POTENTIAL: 1,
      UNKNOWN: 1,
    });
    expect(report.evidenceStatusCounts).toEqual({
      CURRENT: 3,
      OUTDATED: 1,
      MISSING: 1,
      CONFLICTING: 1,
    });

    const withUnresolvedRef = cloneDataset(SYNTHETIC_SEED_DATASET);
    withUnresolvedRef.dependencies[0].evidenceIds.push('EV-UNCATALOGED-999');
    const unresolvedReport = validateExternalFixtureDataset(withUnresolvedRef);
    expect(unresolvedReport.valid).toBe(true);
    expect(unresolvedReport.unresolvedEvidenceWarnings).toHaveLength(1);
    expect(unresolvedReport.unresolvedEvidenceWarnings[0]).toContain('EV-UNCATALOGED-999');
  });

  it('preserves cycle diagnostics as non-fatal warnings for valid external cyclic fixtures', () => {
    const cyclic = cloneDataset(SYNTHETIC_SEED_DATASET);
    cyclic.datasetId = 'external-cyclic-fixture-v1';
    cyclic.dependencies.push({
      id: 'DEP-CYCLE-1',
      sourceId: 'COMP-H-410',
      targetId: 'COMP-P-204',
      relationType: 'DEPENDS_ON',
      classification: 'POTENTIAL',
      evidenceIds: ['EV-BOM-101'],
    });

    const report = validateExternalFixtureDataset(cyclic);
    expect(report.valid).toBe(true);
    expect(report.cycleWarnings.length).toBeGreaterThan(0);
  });

  it('rejects malformed node types, relationship classifications, evidence enums, duplicate IDs, and broken endpoints', () => {
    const invalidNodeType = cloneDataset(SYNTHETIC_SEED_DATASET);
    (invalidNodeType.nodes[0] as unknown as { type: string }).type = 'UNKNOWN_TYPE';
    expect(validateExternalFixtureDataset(invalidNodeType).valid).toBe(false);

    const invalidClassification = cloneDataset(SYNTHETIC_SEED_DATASET);
    (
      invalidClassification.dependencies[0] as unknown as { classification: string }
    ).classification = 'ASSUMED';
    expect(validateExternalFixtureDataset(invalidClassification).valid).toBe(false);

    const invalidEvidenceSource = cloneDataset(SYNTHETIC_SEED_DATASET);
    (
      invalidEvidenceSource.evidence[0] as unknown as { sourceType: string }
    ).sourceType = 'SPREADSHEET';
    expect(validateExternalFixtureDataset(invalidEvidenceSource).valid).toBe(false);

    const invalidEvidenceStatus = cloneDataset(SYNTHETIC_SEED_DATASET);
    (invalidEvidenceStatus.evidence[0] as unknown as { status: string }).status =
      'APPROVED';
    expect(validateExternalFixtureDataset(invalidEvidenceStatus).valid).toBe(false);

    const duplicateNodeId = cloneDataset(SYNTHETIC_SEED_DATASET);
    duplicateNodeId.nodes.push({ ...duplicateNodeId.nodes[0] });
    const dupReport = validateExternalFixtureDataset(duplicateNodeId);
    expect(dupReport.valid).toBe(false);
    expect(dupReport.validation.duplicateIdentifierCount).toBeGreaterThanOrEqual(1);

    const brokenEndpoint = cloneDataset(SYNTHETIC_SEED_DATASET);
    brokenEndpoint.dependencies[0].targetId = 'NODE-DOES-NOT-EXIST';
    expect(validateExternalFixtureDataset(brokenEndpoint).valid).toBe(false);
  });

  it('resolves and analyzes every UI DEMO_CHANGE_PRESET consistently across production runtime, legacy seed, and UI mock datasets', async () => {
    const unusedJira: JiraClient = {
      createIssue: async () => {
        throw new Error('Not used');
      },
      findIssuesByLabel: async () => [],
    };

    const datasets: Array<{
      label: string;
      dataset?: DependencyDataset;
      p204Count: number;
    }> = [
      {
        label: 'default production GraphRepository (data/fixtures/p204-change-dataset.json)',
        p204Count: 8,
      },
      {
        label: 'explicit production JSON fixture',
        dataset: productionRuntimeDataset as DependencyDataset,
        p204Count: 8,
      },
      {
        label: 'SYNTHETIC_SEED_DATASET',
        dataset: SYNTHETIC_SEED_DATASET,
        p204Count: 7,
      },
      {
        label: 'MOCK_DEPENDENCY_DATASET',
        dataset: MOCK_DEPENDENCY_DATASET,
        p204Count: 8,
      },
    ];

    for (const entry of datasets) {
      for (const preset of DEMO_CHANGE_PRESETS) {
        const storage = new InMemoryStorageAdapter();
        const container = createPartscopeContainer(storage, unusedJira, entry.dataset);
        const reg = await container.changeService.registerChange({
          supplier: preset.supplier,
          changeReference: preset.changeReference,
          oldComponentId: preset.oldComponentId,
          proposedComponentId: preset.proposedComponentId,
          summary: preset.summary,
        });
        const analyzed = await container.assessmentService.analyzeChange(reg.id);
        const expected =
          preset.id === 'P204_CONNECTOR' ? entry.p204Count : preset.expectedFindingsCount;
        expect(analyzed.assessment.findings, `${entry.label} / ${preset.id}`).toHaveLength(
          expected
        );
      }
    }
  });
});
