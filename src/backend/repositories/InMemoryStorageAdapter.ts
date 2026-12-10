import type { StorageAdapter, StorageEntry } from './StorageAdapter.js';

/**
 * Deterministic in-memory storage adapter for unit and integration tests.
 * Stores deep-cloned JSON values to match Forge KVS serialization semantics.
 */
export class InMemoryStorageAdapter implements StorageAdapter {
  private readonly store = new Map<string, string>();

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
}
