import { describe, expect, it } from 'vitest';
import { PartscopeError } from '../../src/backend/errors';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import { createPartscopeContainer } from '../../src/backend/resolvers/partscopeResolver';
import type { JiraClient } from '../../src/backend/services/JiraIntegrationService';
import { SYNTHETIC_SEED_DATASET } from '../../src/backend/fixtures/syntheticSeed';
import type { DependencyDataset } from '../../src/shared/types';

const unusedJira: JiraClient = {
  createIssue: async () => {
    throw new Error('Jira should not be invoked during component integrity tests.');
  },
  findIssuesByLabel: async () => [],
};

describe('Engineering Component Integrity (ChangeService, ComponentService, AssessmentService)', () => {
  it('1, 6, 7, 9. registers valid components by code, ID, and case-insensitive match without mutating input', async () => {
    const storage = new InMemoryStorageAdapter();
    const container = createPartscopeContainer(storage, unusedJira);

    // Code-based lookup
    const byCode = await container.changeService.registerChange({
      changeReference: 'SCN-100',
      supplier: 'Apex Interconnects',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-204B',
      summary: 'Code lookup registration',
    });
    expect(byCode.oldComponentId).toBe('P-204');
    expect(byCode.proposedComponentId).toBe('P-204B');

    // ID-based lookup + mixed casing
    const byId = await container.changeService.registerChange({
      changeReference: 'SCN-101',
      supplier: 'Apex Interconnects',
      oldComponentId: 'comp-p-204',
      proposedComponentId: 'COMP-P-204B',
      summary: 'ID lookup registration',
    });
    expect(byId.oldComponentId).toBe('comp-p-204');
    expect(byId.proposedComponentId).toBe('COMP-P-204B');
  });

  it('2-5, 8. rejects absent components, non-COMPONENT nodes, and same canonical component via ID vs code', async () => {
    const storage = new InMemoryStorageAdapter();
    const container = createPartscopeContainer(storage, unusedJira);

    // 2. Original component absent -> NOT_FOUND
    await expect(
      container.changeService.registerChange({
        changeReference: 'SCN-2',
        supplier: 'Apex',
        oldComponentId: 'NONEXISTENT-OLD',
        proposedComponentId: 'P-204B',
        summary: 'Missing old',
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    // 3. Proposed component absent -> NOT_FOUND
    await expect(
      container.changeService.registerChange({
        changeReference: 'SCN-3',
        supplier: 'Apex',
        oldComponentId: 'P-204',
        proposedComponentId: 'NONEXISTENT-NEW',
        summary: 'Missing new',
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    // 4. Original reference points to VEHICLE_VARIANT -> VALIDATION_ERROR
    await expect(
      container.changeService.registerChange({
        changeReference: 'SCN-4',
        supplier: 'Apex',
        oldComponentId: 'VAR-EV-SEDAN',
        proposedComponentId: 'P-204B',
        summary: 'Variant as old component',
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    // 5. Proposed reference points to SPECIFICATION -> VALIDATION_ERROR
    await expect(
      container.changeService.registerChange({
        changeReference: 'SCN-5',
        supplier: 'Apex',
        oldComponentId: 'P-204',
        proposedComponentId: 'SPEC-HV-012',
        summary: 'Spec as proposed component',
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    // 8. ID and code resolving to the same canonical node (COMP-P-204 and p-204) -> VALIDATION_ERROR
    await expect(
      container.changeService.registerChange({
        changeReference: 'SCN-8',
        supplier: 'Apex',
        oldComponentId: 'COMP-P-204',
        proposedComponentId: 'p-204',
        summary: 'Same canonical component via ID and code',
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('10. re-validates both components before analysis if dataset changes after registration', async () => {
    const storage = new InMemoryStorageAdapter();
    const container = createPartscopeContainer(storage, unusedJira);

    const change = await container.changeService.registerChange({
      changeReference: 'SCN-10',
      supplier: 'Apex',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-204B',
      summary: 'Valid at registration',
    });

    // Update active dataset removing proposed component P-204B
    const reducedDataset: DependencyDataset = {
      datasetId: 'ds-reduced',
      version: '1.0.1',
      nodes: SYNTHETIC_SEED_DATASET.nodes.filter((n) => n.id !== 'COMP-P-204B'),
      dependencies: SYNTHETIC_SEED_DATASET.dependencies,
      evidence: SYNTHETIC_SEED_DATASET.evidence,
    };
    await storage.set('dataset:active', reducedDataset);

    await expect(
      container.assessmentService.analyzeChange(change.id)
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    // Replace proposed component with a non-COMPONENT node -> VALIDATION_ERROR at analysis time
    const wrongTypeDataset: DependencyDataset = {
      ...reducedDataset,
      nodes: [
        ...reducedDataset.nodes,
        {
          id: 'COMP-P-204B',
          code: 'P-204B',
          name: 'Reclassified Spec',
          type: 'SPECIFICATION',
        },
      ],
    };
    await storage.set('dataset:active', wrongTypeDataset);

    await expect(
      container.assessmentService.analyzeChange(change.id)
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('11-12. rejects invalid stored active dataset and surfaces storage failures cleanly', async () => {
    const storage = new InMemoryStorageAdapter();
    const container = createPartscopeContainer(storage, unusedJira);

    // 11. Invalid stored active dataset -> VALIDATION_ERROR
    await storage.set('dataset:active', { datasetId: '', version: '', nodes: [] });
    await expect(
      container.changeService.registerChange({
        changeReference: 'SCN-11',
        supplier: 'Apex',
        oldComponentId: 'P-204',
        proposedComponentId: 'P-204B',
        summary: 'Corrupt dataset',
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    // 12. Storage failure -> STORAGE_ERROR
    const failingStorage = {
      get: async () => {
        throw new PartscopeError('STORAGE_ERROR', 'KVS read error');
      },
      set: async () => {
        throw new PartscopeError('STORAGE_ERROR', 'KVS write error');
      },
      delete: async () => {
        throw new PartscopeError('STORAGE_ERROR', 'KVS delete error');
      },
      queryPrefix: async () => {
        throw new PartscopeError('STORAGE_ERROR', 'KVS query error');
      },
      transact: async () => {
        throw new PartscopeError('STORAGE_ERROR', 'KVS tx error');
      },
    };
    const failingContainer = createPartscopeContainer(failingStorage, unusedJira);
    await expect(
      failingContainer.changeService.registerChange({
        changeReference: 'SCN-12',
        supplier: 'Apex',
        oldComponentId: 'P-204',
        proposedComponentId: 'P-204B',
        summary: 'Storage down',
      })
    ).rejects.toMatchObject({ code: 'STORAGE_ERROR' });
  });

  it('13. handles component resolution precedence and rejects ambiguous code/ID matches cleanly', async () => {
    const storage = new InMemoryStorageAdapter();
    const datasetWithCollisions: DependencyDataset = {
      datasetId: 'ds-ambiguity-test',
      version: '1.0.0',
      nodes: [
        {
          id: 'COMP-ALPHA',
          code: 'SHARED-CODE',
          name: 'Alpha Connector',
          type: 'COMPONENT',
        },
        {
          id: 'COMP-BETA',
          code: 'SHARED-CODE',
          name: 'Beta Connector',
          type: 'COMPONENT',
        },
        {
          id: 'X-CODE',
          code: 'CANONICAL-X',
          name: 'Exact ID Priority Component',
          type: 'COMPONENT',
        },
        {
          id: 'COMP-OTHER',
          code: 'X-CODE',
          name: 'Colliding Code Component',
          type: 'COMPONENT',
        },
        {
          id: 'COMP-CASE-A',
          code: 'UNIQUE-A',
          name: 'Case Variant A',
          type: 'COMPONENT',
        },
        {
          id: 'comp-case-a',
          code: 'UNIQUE-B',
          name: 'Case Variant B',
          type: 'COMPONENT',
        },
        {
          id: 'SPEC-SHARED',
          code: 'SPEC-1',
          name: 'Spec Node',
          type: 'SPECIFICATION',
        },
      ],
      dependencies: [],
      evidence: [],
    };
    await storage.set('dataset:active', datasetWithCollisions);
    const container = createPartscopeContainer(storage, unusedJira);

    // Exact ID wins over colliding code on another node
    const exactMatch = await container.componentService.resolveComponent('X-CODE');
    expect(exactMatch.id).toBe('X-CODE');

    // Exact ID priority also works for canonical casing even when case-insensitive ID sibling exists
    const exactCaseMatch = await container.componentService.resolveComponent('comp-case-a');
    expect(exactCaseMatch.id).toBe('comp-case-a');

    // Unique code match works
    const codeMatch = await container.componentService.resolveComponent('unique-a');
    expect(codeMatch.id).toBe('COMP-CASE-A');

    // Duplicate component code -> CONFLICT (never picks first match arbitrarily)
    await expect(
      container.componentService.resolveComponent('SHARED-CODE')
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    // Duplicate case-insensitive ID match when exact ID is absent -> CONFLICT
    await expect(
      container.componentService.resolveComponent('Comp-Case-A')
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    // Registration rejects ambiguous component references too
    await expect(
      container.changeService.registerChange({
        changeReference: 'SCN-AMBIG',
        supplier: 'Apex',
        oldComponentId: 'SHARED-CODE',
        proposedComponentId: 'UNIQUE-A',
        summary: 'Ambiguous old component',
      })
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    // Non-COMPONENT exact ID still returns VALIDATION_ERROR
    await expect(
      container.componentService.resolveComponent('SPEC-SHARED')
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
