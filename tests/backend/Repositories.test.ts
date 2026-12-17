import { describe, expect, it } from 'vitest';
import demoDataset from '../../data/fixtures/p204-change-dataset.json';
import { GraphRepository } from '../../src/backend/repositories/GraphRepository';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import { RemediationRepository } from '../../src/backend/repositories/RemediationRepository';
import {
  KVS_MAX_KEY_LENGTH,
  KVS_TRANSACTION_MAX_OPS,
  validateTransactionOperations,
} from '../../src/backend/repositories/StorageAdapter';
import type { DependencyDataset, RemediationProposal } from '../../src/shared/types';

function makeProposal(id = 'PROP-EC-1', changeId = 'EC-1'): RemediationProposal {
  return {
    id,
    changeId,
    assessmentId: `ASM-${changeId}`,
    createdAt: '2026-12-11T00:00:00.000Z',
    updatedAt: '2026-12-11T00:00:00.000Z',
    status: 'PENDING_APPROVAL',
    approvedBy: null,
    approvedAt: null,
    rejectedBy: null,
    rejectedAt: null,
    rejectionReason: null,
    tasks: [],
  };
}

describe('Repositories & KVS Transactions', () => {
  it('saves proposal and change index atomically and retrieves both', async () => {
    const storage = new InMemoryStorageAdapter();
    const repo = new RemediationRepository(storage);
    const proposal = makeProposal();

    await repo.save(proposal);

    expect(await repo.findById(proposal.id)).toEqual(proposal);
    expect(await repo.findLatestByChangeId(proposal.changeId)).toEqual(proposal);
  });

  it('rolls back atomic transaction completely on simulated KVS failure', async () => {
    const storage = new InMemoryStorageAdapter();
    const repo = new RemediationRepository(storage);
    const initial = makeProposal('PROP-EC-1', 'EC-1');
    await repo.save(initial);

    const updated: RemediationProposal = {
      ...initial,
      status: 'APPROVED',
      approvedBy: 'acct-1',
    };

    storage.failNextTransaction = true;
    await expect(
      repo.saveWithIdempotency(updated, 'idem-1', {
        fingerprint: 'T1',
        issueKeys: ['ENG-1'],
      })
    ).rejects.toMatchObject({ code: 'STORAGE_ERROR' });

    // Original proposal must remain untouched and no idempotency record written
    expect(await repo.findById(initial.id)).toEqual(initial);
    expect(await repo.getIdempotencyRecord(initial.id, 'idem-1')).toBeUndefined();
  });

  it('enforces Forge KVS transaction limits (max ops, key length, unique keys)', () => {
    const tooManyOps = Array.from({ length: KVS_TRANSACTION_MAX_OPS + 1 }, (_, i) => ({
      type: 'set' as const,
      key: `k-${i}`,
      value: i,
    }));
    expect(() => validateTransactionOperations(tooManyOps)).toThrow(/at most/i);

    expect(() =>
      validateTransactionOperations([
        { type: 'set', key: 'dup', value: 1 },
        { type: 'set', key: 'dup', value: 2 },
      ])
    ).toThrow(/Duplicate key/i);

    expect(() =>
      validateTransactionOperations([
        { type: 'set', key: 'x'.repeat(KVS_MAX_KEY_LENGTH + 1), value: 1 },
      ])
    ).toThrow(/key length/i);
  });

  it('initializes deterministically from bundled synthetic fallback on empty KVS without writing storage', async () => {
    const storage = new InMemoryStorageAdapter();
    const graphRepo = new GraphRepository(
      storage,
      demoDataset as DependencyDataset
    );

    const firstDiag = await graphRepo.getActiveDatasetDiagnostics();
    const firstDataset = await graphRepo.getActiveDataset();
    const secondDataset = await graphRepo.getActiveDataset();

    expect(firstDiag.source).toBe('fallback');
    expect(firstDiag.datasetId).toBe('partscope-p204-external-v1');
    expect(firstDiag.version).toBe('1.0.0');
    expect(firstDiag.validation.valid).toBe(true);
    expect(firstDataset).toEqual(secondDataset);
    expect(await storage.get('dataset:active')).toBeUndefined();
  });

  it('preserves persisted KVS active dataset precedence over fallback across repeated reads', async () => {
    const storage = new InMemoryStorageAdapter();
    const fallback = demoDataset as DependencyDataset;
    const customStored: DependencyDataset = {
      ...fallback,
      datasetId: 'custom-persisted-dataset',
      version: '2.1.0',
    };
    const graphRepo = new GraphRepository(storage, fallback);

    await graphRepo.saveActiveDataset(customStored);
    const diag = await graphRepo.getActiveDatasetDiagnostics();
    const active = await graphRepo.getActiveDataset();

    expect(diag.source).toBe('storage');
    expect(diag.datasetId).toBe('custom-persisted-dataset');
    expect(diag.version).toBe('2.1.0');
    expect(active.datasetId).toBe('custom-persisted-dataset');
  });
});
