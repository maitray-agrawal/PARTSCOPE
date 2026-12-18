import {
  DependencyDatasetValidator,
  type DatasetValidationResult,
} from '../../engine/DependencyDatasetValidator';
import type { DependencyDataset } from '../../shared/types';
import { PartscopeError } from '../errors';
import demoDataset from '../../../data/fixtures/p204-change-dataset.json';
import type { StorageAdapter } from './StorageAdapter';

const ACTIVE_DATASET_KEY = 'dataset:active';

export interface DatasetDiagnostics {
  datasetId: string;
  version: string;
  source: 'storage' | 'fallback';
  validation: DatasetValidationResult;
}

export class GraphRepository {
  constructor(
    private readonly storage: StorageAdapter,
    private readonly fallbackDataset: DependencyDataset = demoDataset as DependencyDataset,
    private readonly validator: DependencyDatasetValidator = new DependencyDatasetValidator()
  ) {}

  public async getActiveDataset(): Promise<DependencyDataset> {
    const stored = await this.storage.get<DependencyDataset>(ACTIVE_DATASET_KEY);
    const candidate = stored ?? this.fallbackDataset;
    const validation = this.validator.validate(candidate);

    if (!validation.valid) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        `Active dependency dataset is invalid: ${validation.errors[0]}`,
        {
          source: stored ? 'storage' : 'fallback',
          validation,
        }
      );
    }

    return candidate;
  }

  public async saveActiveDataset(dataset: DependencyDataset): Promise<DatasetValidationResult> {
    const validation = this.validator.validate(dataset);
    if (!validation.valid) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        `Cannot save invalid dependency dataset: ${validation.errors[0]}`,
        { validation }
      );
    }

    await this.storage.set(ACTIVE_DATASET_KEY, dataset);
    return validation;
  }

  public async getActiveDatasetDiagnostics(): Promise<DatasetDiagnostics> {
    const stored = await this.storage.get<DependencyDataset>(ACTIVE_DATASET_KEY);
    const candidate = stored ?? this.fallbackDataset;
    const validation = this.validator.validate(candidate);

    const raw =
      candidate && typeof candidate === 'object'
        ? (candidate as Partial<DependencyDataset>)
        : {};

    return {
      datasetId:
        typeof raw.datasetId === 'string' && raw.datasetId.trim()
          ? raw.datasetId
          : 'UNKNOWN',
      version:
        typeof raw.version === 'string' && raw.version.trim()
          ? raw.version
          : 'UNKNOWN',
      source: stored ? 'storage' : 'fallback',
      validation,
    };
  }
}
