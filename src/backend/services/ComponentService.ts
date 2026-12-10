import type { DependencyDataset, ImpactNode } from '../../shared/types.js';
import { PartscopeError } from '../errors.js';
import { GraphRepository } from '../repositories/GraphRepository.js';

export class ComponentService {
  constructor(private readonly graphRepo: GraphRepository) {}

  public async getDataset(): Promise<DependencyDataset> {
    return this.graphRepo.getActiveDataset();
  }

  public async resolveComponent(componentIdOrCode: string): Promise<ImpactNode> {
    const query = componentIdOrCode?.trim();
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
