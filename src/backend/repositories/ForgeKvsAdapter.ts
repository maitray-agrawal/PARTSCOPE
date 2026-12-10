import { kvs, WhereConditions } from '@forge/kvs';
import { PartscopeError } from '../errors.js';
import type { StorageAdapter, StorageEntry } from './StorageAdapter.js';

/**
 * Production Forge Key-Value Store adapter backed by @forge/kvs.
 */
export class ForgeKvsAdapter implements StorageAdapter {
  public async get<T>(key: string): Promise<T | undefined> {
    try {
      const value = await kvs.get<T>(key);
      return value ?? undefined;
    } catch (error) {
      throw new PartscopeError(
        'STORAGE_ERROR',
        `Failed to read key "${key}" from Forge KVS.`,
        { cause: error instanceof Error ? error.message : String(error) }
      );
    }
  }

  public async set<T>(key: string, value: T): Promise<void> {
    try {
      await kvs.set<T>(key, value);
    } catch (error) {
      throw new PartscopeError(
        'STORAGE_ERROR',
        `Failed to write key "${key}" to Forge KVS.`,
        { cause: error instanceof Error ? error.message : String(error) }
      );
    }
  }

  public async delete(key: string): Promise<void> {
    try {
      await kvs.delete(key);
    } catch (error) {
      throw new PartscopeError(
        'STORAGE_ERROR',
        `Failed to delete key "${key}" from Forge KVS.`,
        { cause: error instanceof Error ? error.message : String(error) }
      );
    }
  }

  public async queryPrefix<T>(prefix: string): Promise<StorageEntry<T>[]> {
    try {
      const entries: StorageEntry<T>[] = [];
      let cursor: string | undefined;

      do {
        const query = kvs
          .query()
          .where('key', WhereConditions.beginsWith(prefix))
          .limit(50);

        const page = cursor ? await query.cursor(cursor).getMany() : await query.getMany();
        for (const item of page.results) {
          entries.push({
            key: item.key,
            value: item.value as T,
          });
        }
        cursor = page.nextCursor;
      } while (cursor);

      return entries;
    } catch (error) {
      throw new PartscopeError(
        'STORAGE_ERROR',
        `Failed to query prefix "${prefix}" from Forge KVS.`,
        { cause: error instanceof Error ? error.message : String(error) }
      );
    }
  }
}
