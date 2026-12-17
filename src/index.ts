import { ForgeKvsAdapter } from './backend/repositories/ForgeKvsAdapter';
import demoDataset from '../data/fixtures/p204-change-dataset.json';
import type { DependencyDataset } from './shared/types';
import {
  buildForgeResolver,
  createPartscopeContainer,
} from './backend/resolvers/partscopeResolver';
import { JiraIntegrationService } from './backend/services/JiraIntegrationService';
import {
  createRovoActionHandler,
  createRovoActionHandlers,
} from './rovo/rovoActions';

const storage = new ForgeKvsAdapter();
const jiraClient = new JiraIntegrationService();
const container = createPartscopeContainer(storage, jiraClient, demoDataset as DependencyDataset);
const rovoHandlers = createRovoActionHandlers(container.rovoService);

export const handler = buildForgeResolver(container);
export const rovoHandler = createRovoActionHandler(container.rovoService);
export const rovoGetAssessment = rovoHandlers.getAssessment;
export const rovoGetEvidence = rovoHandlers.getEvidence;
export const rovoGetRemediation = rovoHandlers.getRemediation;
