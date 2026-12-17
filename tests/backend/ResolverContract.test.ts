import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PartscopeError } from '../../src/backend/errors';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import { createPartscopeContainer, createPartscopeHandlers } from '../../src/backend/resolvers/partscopeResolver';
import type { JiraClient } from '../../src/backend/services/JiraIntegrationService';
import { RESOLVER_OPERATIONS } from '../../src/shared/constants';

const unusedJira: JiraClient = {
  createIssue: async () => {
    throw new Error('Jira should not be invoked in contract tests.');
  },
  findIssuesByLabel: async () => [],
};

describe('Frontend/Backend Resolver Contracts & Health Diagnostics', () => {
  it('verifies every RESOLVER_OPERATIONS constant has a backend handler and frontend client method', () => {
    const storage = new InMemoryStorageAdapter();
    const container = createPartscopeContainer(storage, unusedJira);
    const handlers = createPartscopeHandlers(container);

    const clientSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/frontend/src/api/forgeClient.ts'),
      'utf8'
    );

    for (const [key, opName] of Object.entries(RESOLVER_OPERATIONS)) {
      expect(typeof handlers[opName]).toBe('function');
      expect(clientSource).toContain(`RESOLVER_OPERATIONS.${key}`);
    }
  });

  it('reports valid dataset diagnostics, invalid dataset diagnostics, and storage failures in GET_HEALTH', async () => {
    const storage = new InMemoryStorageAdapter();
    const container = createPartscopeContainer(storage, unusedJira);
    const handlers = createPartscopeHandlers(container);

    const healthy = await handlers[RESOLVER_OPERATIONS.GET_HEALTH]();
    expect(healthy.ok).toBe(true);
    expect(healthy.data?.storageReady).toBe(true);
    expect(healthy.data?.activeDatasetId).toBe('partscope-synthetic-seed-v1');
    expect(healthy.data?.activeDatasetVersion).toBe('1.0.0');
    expect(healthy.data?.datasetValidationStatus).toBe('VALID');
    expect(healthy.data?.datasetValidationErrorCount).toBe(0);
    expect(healthy.data?.datasetNodeCount).toBe(10);
    expect(healthy.data?.datasetDependencyCount).toBe(8);
    expect(healthy.data?.datasetEvidenceCount).toBe(6);
    expect(healthy.data?.rovoConfiguredInManifest).toBe(true);
    expect(healthy.data?.rovoAvailabilityMode).toBe('JIRA_RUNTIME_BRIDGE');
    expect(healthy.data).not.toHaveProperty('rovoVerifiedInSite');

    // Invalid stored dataset surfaces INVALID health status without crashing or mutating storage
    await storage.set('dataset:active', {
      datasetId: 'broken-ds',
      version: '0.0.1',
      nodes: [{ id: 'N1', code: 'C1', name: 'Only', type: 'INVALID_TYPE' }],
      dependencies: [],
      evidence: [],
    });

    const invalidHealth = await handlers[RESOLVER_OPERATIONS.GET_HEALTH]();
    expect(invalidHealth.ok).toBe(true);
    expect(invalidHealth.data?.storageReady).toBe(true);
    expect(invalidHealth.data?.activeDatasetId).toBe('broken-ds');
    expect(invalidHealth.data?.datasetValidationStatus).toBe('INVALID');
    expect(invalidHealth.data?.datasetValidationErrorCount).toBeGreaterThan(0);
    expect(invalidHealth.data?.diagnosticError).toBeTruthy();

    // Unavailable storage surfaces structured STORAGE_ERROR
    const unavailableStorage = {
      get: async () => {
        throw new PartscopeError('STORAGE_ERROR', 'Forge KVS unavailable');
      },
      set: async () => {
        throw new PartscopeError('STORAGE_ERROR', 'Forge KVS unavailable');
      },
      delete: async () => {
        throw new PartscopeError('STORAGE_ERROR', 'Forge KVS unavailable');
      },
      queryPrefix: async () => {
        throw new PartscopeError('STORAGE_ERROR', 'Forge KVS unavailable');
      },
      transact: async () => {
        throw new PartscopeError('STORAGE_ERROR', 'Forge KVS unavailable');
      },
    };
    const brokenContainer = createPartscopeContainer(unavailableStorage, unusedJira);
    const brokenHandlers = createPartscopeHandlers(brokenContainer);
    const downHealth = await brokenHandlers[RESOLVER_OPERATIONS.GET_HEALTH]();

    expect(downHealth.ok).toBe(false);
    expect(downHealth.error?.code).toBe('STORAGE_ERROR');
  });
});
