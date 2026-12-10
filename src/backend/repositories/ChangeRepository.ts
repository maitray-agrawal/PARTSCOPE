import type { EngineeringChange } from '../../shared/types.js';
import type { StorageAdapter } from './StorageAdapter.js';

const CHANGE_PREFIX = 'change:';

export class ChangeRepository {
  constructor(private readonly storage: StorageAdapter) {}

  public async save(change: EngineeringChange): Promise<void> {
    await this.storage.set(`${CHANGE_PREFIX}${change.id}`, change);
  }

  public async findById(id: string): Promise<EngineeringChange | undefined> {
    return this.storage.get<EngineeringChange>(`${CHANGE_PREFIX}${id}`);
  }

  public async listAll(): Promise<EngineeringChange[]> {
    const entries = await this.storage.queryPrefix<EngineeringChange>(CHANGE_PREFIX);
    return entries
      .map((entry) => entry.value)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
}
