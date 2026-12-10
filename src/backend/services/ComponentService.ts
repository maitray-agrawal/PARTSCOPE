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

  public resolveComponentFromDataset(
    dataset: DependencyDataset,
    componentIdOrCode: string
  ): ImpactNode {
    const query = typeof componentIdOrCode === 'string' ? componentIdOrCode.trim() : '';
    if (!query) {
      throw new PartscopeError('VALIDATION_ERROR', 'Component identifier is required.');
    }

    const upper = query.toUpperCase();
    const match =
      dataset.nodes.find((node) => node.id === query) ??
      dataset.nodes.find(
        (node) =>
          node.id.toUpperCase() === upper || node.code.toUpperCase() === upper
      );

    if (!match) {
      throw new PartscopeError(
        'NOT_FOUND',
        `Component "${query}" was not found in the active dependency dataset.`
      );
    }

    if (match.type !== 'COMPONENT') {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        `Node "${match.id}" (${match.code}) has type "${match.type}" and is not a COMPONENT.`,
        { nodeId: match.id, nodeCode: match.code, nodeType: match.type }
      );
    }

    return match;
  }

  public async resolveComponent(componentIdOrCode: string): Promise<ImpactNode> {
    const query = typeof componentIdOrCode === 'string' ? componentIdOrCode.trim() : '';
    if (!query) {
      throw new PartscopeError('VALIDATION_ERROR', 'Component identifier is required.');
    }

    const dataset = await this.graphRepo.getActiveDataset();
    return this.resolveComponentFromDataset(dataset, query);
  }

  public async resolveChangeComponents(
    oldComponentIdOrCode: string,
    proposedComponentIdOrCode: string
  ): Promise<{
    dataset: DependencyDataset;
    oldComponent: ImpactNode;
    proposedComponent: ImpactNode;
  }> {
    const dataset = await this.graphRepo.getActiveDataset();
    const oldComponent = this.resolveComponentFromDataset(
      dataset,
      oldComponentIdOrCode
    );
    const proposedComponent = this.resolveComponentFromDataset(
      dataset,
      proposedComponentIdOrCode
    );

    if (oldComponent.id === proposedComponent.id) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        `oldComponentId ("${oldComponentIdOrCode}") and proposedComponentId ("${proposedComponentIdOrCode}") resolve to the same canonical component "${oldComponent.id}".`,
        { canonicalComponentId: oldComponent.id }
      );
    }

    return { dataset, oldComponent, proposedComponent };
  }
}
