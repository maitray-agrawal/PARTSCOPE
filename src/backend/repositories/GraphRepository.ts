import type { DependencyDataset } from '../../shared/types.js';
import { SYNTHETIC_SEED_DATASET } from '../fixtures/syntheticSeed.js';
import type { StorageAdapter } from './StorageAdapter.js';

const ACTIVE_DATASET_KEY = 'dataset:active';

export class GraphRepository {
  constructor(
    private readonly storage: StorageAdapter,
    private readonly fallbackDataset: DependencyDataset = SYNTHETIC_SEED_DATASET
  ) {}

  public async getActiveDataset(): Promise<DependencyDataset> {
    const stored = await this.storage.get<DependencyDataset>(ACTIVE_DATASET_KEY);
    return stored ?? this.fallbackDataset;
  }

  public async saveActiveDataset(dataset: DependencyDataset): Promise<void> {
    await this.storage.set(ACTIVE_DATASET_KEY, dataset);
  }
}
