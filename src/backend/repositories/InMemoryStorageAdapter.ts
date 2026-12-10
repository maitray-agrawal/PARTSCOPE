import { PartscopeError } from '../errors';
import {
  validateTransactionOperations,
  type StorageAdapter,
  type StorageEntry,
  type StorageTransactionOp,
} from './StorageAdapter';

/**
 * Deterministic in-memory storage adapter for unit and integration tests.
 * Stores deep-cloned JSON values and supports atomic transactions to match Forge KVS semantics.
 */
export class InMemoryStorageAdapter implements StorageAdapter {
  private readonly store = new Map<string, string>();
  public failNextTransaction = false;

  public async get<T>(key: string): Promise<T | undefined> {
    const raw = this.store.get(key);
    return raw === undefined ? undefined : (JSON.parse(raw) as T);
  }

  public async set<T>(key: string, value: T): Promise<void> {
    this.store.set(key, JSON.stringify(value));
  }

  public async delete(key: string): Promise<void> {
    this.store.delete(key);
  }

  public async queryPrefix<T>(prefix: string): Promise<StorageEntry<T>[]> {
    const results: StorageEntry<T>[] = [];
    for (const [key, raw] of this.store.entries()) {
      if (key.startsWith(prefix)) {
        results.push({ key, value: JSON.parse(raw) as T });
      }
    }
    return results.sort((a, b) => a.key.localeCompare(b.key));
  }

  public async transact(operations: StorageTransactionOp[]): Promise<void> {
    if (operations.length === 0) return;

    if (this.failNextTransaction) {
      this.failNextTransaction = false;
      throw new PartscopeError(
        'STORAGE_ERROR',
        'Simulated KVS transaction failure (rolled back).'
      );
    }

    try {
      validateTransactionOperations(operations);

      // Prepare serialized values before mutating store so failures never leave partial state.
      const staged = operations.map((op) =>
        op.type === 'set'
          ? { type: 'set' as const, key: op.key, raw: JSON.stringify(op.value) }
          : { type: 'delete' as const, key: op.key }
      );

      for (const item of staged) {
        if (item.type === 'set') {
          this.store.set(item.key, item.raw);
        } else {
          this.store.delete(item.key);
        }
      }
    } catch (error) {
      throw new PartscopeError(
        'STORAGE_ERROR',
        'Failed to execute KVS transaction.',
        { cause: error instanceof Error ? error.message : String(error) }
      );
    }
  }
}
