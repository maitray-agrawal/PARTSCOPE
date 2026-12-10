import type { DependencyDataset, ImpactNode } from '../../shared/types';
import { PartscopeError } from '../errors';
import {
  GraphRepository,
  type DatasetDiagnostics,
} from '../repositories/GraphRepository';

export class ComponentService {
  constructor(private readonly graphRepo: GraphRepository) {}

  public async getDataset(): Promise<DependencyDataset> {
    return this.graphRepo.getActiveDataset();
  }

  public async getDatasetDiagnostics(): Promise<DatasetDiagnostics> {
    return this.graphRepo.getActiveDatasetDiagnostics();
  }

  public async resolveComponent(componentIdOrCode: string): Promise<ImpactNode> {
    const query = typeof componentIdOrCode === 'string' ? componentIdOrCode.trim() : '';
    if (!query) {
      throw new PartscopeError('VALIDATION_ERROR', 'Component identifier is required.');
    }

    const dataset = await this.graphRepo.getActiveDataset();
    const upper = query.toUpperCase();
    const match = dataset.nodes.find(
      (node) => node.id === query || node.code.toUpperCase() === upper
    );

    if (!match) {
      throw new PartscopeError(
        'NOT_FOUND',
        `Component "${query}" was not found in the dependency dataset.`
      );
    }

    return match;
  }
}
