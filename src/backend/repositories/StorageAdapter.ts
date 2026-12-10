/**
 * Storage abstraction decoupling domain repositories from @forge/kvs.
 */
export interface StorageEntry<T> {
  key: string;
  value: T;
}

export interface StorageAdapter {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
  queryPrefix<T>(prefix: string): Promise<StorageEntry<T>[]>;
}
