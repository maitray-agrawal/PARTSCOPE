/**
 * Storage abstraction decoupling domain repositories from @forge/kvs.
 */
export interface StorageEntry<T> {
  key: string;
  value: T;
}

export type StorageTransactionOp =
  | { type: 'set'; key: string; value: unknown }
  | { type: 'delete'; key: string };

/**
 * Documented Atlassian Forge KVS transaction limits:
 * - Maximum 25 operations per transaction
 * - Maximum 4 MB total payload per transaction
 * - Maximum 500 characters per key
 * - Unique keys per transaction
 */
export const KVS_TRANSACTION_MAX_OPS = 25;
export const KVS_MAX_KEY_LENGTH = 500;
export const KVS_TRANSACTION_MAX_BYTES = 4 * 1024 * 1024;

export interface StorageAdapter {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
  queryPrefix<T>(prefix: string): Promise<StorageEntry<T>[]>;
  transact(operations: StorageTransactionOp[]): Promise<void>;
}

export function validateTransactionOperations(
  operations: readonly StorageTransactionOp[]
): void {
  if (operations.length > KVS_TRANSACTION_MAX_OPS) {
    throw new Error(
      `KVS transaction supports at most ${KVS_TRANSACTION_MAX_OPS} operations (received ${operations.length}).`
    );
  }

  const seenKeys = new Set<string>();
  let totalBytes = 0;

  for (const op of operations) {
    if (!op.key || op.key.length > KVS_MAX_KEY_LENGTH) {
      throw new Error(
        `Invalid KVS key length (${op.key?.length ?? 0}); must be 1..${KVS_MAX_KEY_LENGTH} chars.`
      );
    }
    if (seenKeys.has(op.key)) {
      throw new Error(
        `Duplicate key "${op.key}" in single KVS transaction.`
      );
    }
    seenKeys.add(op.key);

    if (op.type === 'set') {
      const serialized = JSON.stringify(op.value);
      if (serialized === undefined) {
        throw new Error(`Value for KVS key "${op.key}" is not JSON-serializable.`);
      }
      totalBytes += Buffer.byteLength(op.key, 'utf8') + Buffer.byteLength(serialized, 'utf8');
    }
  }

  if (totalBytes > KVS_TRANSACTION_MAX_BYTES) {
    throw new Error(
      `KVS transaction payload exceeds ${KVS_TRANSACTION_MAX_BYTES} bytes.`
    );
  }
}
