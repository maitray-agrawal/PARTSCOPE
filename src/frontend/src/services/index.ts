import { createForgeService } from './forgeService';
import { createMockService } from './mockService';
import type {
  MockServiceOptions,
  PartscopeService,
  ServiceMode,
} from './partscopeService';

/**
 * Single service switch for PARTSCOPE UI.
 * Maitray: flip DEFAULT_SERVICE_MODE to 'forge' (or build with VITE_PARTSCOPE_SERVICE_MODE=forge) at integration.
 */
export const DEFAULT_SERVICE_MODE: ServiceMode = 'mock';

function resolveInitialServiceMode(): ServiceMode {
  const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;
  const configured = env?.VITE_PARTSCOPE_SERVICE_MODE;
  if (configured === 'forge' || configured === 'mock') {
    return configured;
  }
  return DEFAULT_SERVICE_MODE;
}

export function createPartscopeService(
  mode: ServiceMode = resolveInitialServiceMode(),
  mockOptions?: MockServiceOptions
): PartscopeService {
  if (mode === 'forge') {
    return createForgeService();
  }
  return createMockService(mockOptions);
}

export const partscopeService: PartscopeService = createPartscopeService();

export type {
  MockFaultMode,
  MockServiceOptions,
  PartscopeService,
  ServiceMode,
} from './partscopeService';
export {
  checkRovoEnabled,
  enableHostTheme,
  openPartscopeRovoChat,
} from './forgeService';
export { createForgeService } from './forgeService';
export { createMockService } from './mockService';
