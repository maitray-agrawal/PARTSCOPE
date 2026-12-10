import { ForgeKvsAdapter } from './backend/repositories/ForgeKvsAdapter.js';
import {
  buildForgeResolver,
  createPartscopeContainer,
} from './backend/resolvers/partscopeResolver.js';
import { JiraIntegrationService } from './backend/services/JiraIntegrationService.js';
import { createRovoActionHandler } from './rovo/rovoActions.js';

const storage = new ForgeKvsAdapter();
const jiraClient = new JiraIntegrationService();
const container = createPartscopeContainer(storage, jiraClient);

export const handler = buildForgeResolver(container);
export const rovoHandler = createRovoActionHandler(container.rovoService);
