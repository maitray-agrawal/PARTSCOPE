import { ForgeKvsAdapter } from './backend/repositories/ForgeKvsAdapter.js';
import {
  buildForgeResolver,
  createPartscopeContainer,
} from './backend/resolvers/partscopeResolver.js';
import { JiraIntegrationService } from './backend/services/JiraIntegrationService.js';
import {
  createRovoActionHandler,
  createRovoActionHandlers,
} from './rovo/rovoActions.js';

const storage = new ForgeKvsAdapter();
const jiraClient = new JiraIntegrationService();
const container = createPartscopeContainer(storage, jiraClient);
const rovoHandlers = createRovoActionHandlers(container.rovoService);

export const handler = buildForgeResolver(container);
export const rovoHandler = createRovoActionHandler(container.rovoService);
export const rovoGetAssessment = rovoHandlers.getAssessment;
export const rovoGetEvidence = rovoHandlers.getEvidence;
export const rovoGetRemediation = rovoHandlers.getRemediation;
