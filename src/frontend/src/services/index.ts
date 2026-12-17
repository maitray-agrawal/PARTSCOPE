import { createForgeService } from './forgeService';
import { createMockService } from './mockService';
import type {
  MockServiceOptions,
  PartscopeService,
  ServiceMode,
} from './partscopeService';

export interface ServiceEnvConfig {
  PROD?: boolean;
  VITE_PARTSCOPE_SERVICE_MODE?: string;
}

function readRuntimeEnv(): ServiceEnvConfig {
  const metaEnv = (
    import.meta as ImportMeta & {
      env?: { PROD?: boolean; VITE_PARTSCOPE_SERVICE_MODE?: string };
    }
  ).env;
  return {
    PROD: Boolean(metaEnv?.PROD),
    VITE_PARTSCOPE_SERVICE_MODE: metaEnv?.VITE_PARTSCOPE_SERVICE_MODE,
  };
}

/**
 * Resolves the active PARTSCOPE UI service mode.
 * Production builds (Vite PROD=true) enforce 'forge' and reject mock configuration.
 */
export function resolveServiceMode(envOverride?: ServiceEnvConfig): ServiceMode {
  const env = envOverride ?? readRuntimeEnv();
  const isProd = Boolean(env.PROD);
  const configured = env.VITE_PARTSCOPE_SERVICE_MODE?.trim();

  if (isProd) {
    if (configured === 'mock') {
      throw new Error(
        'Invalid PARTSCOPE configuration: VITE_PARTSCOPE_SERVICE_MODE=mock is forbidden in production builds.'
      );
    }
    if (configured && configured !== 'forge') {
      throw new Error(
        `Invalid PARTSCOPE configuration: unsupported VITE_PARTSCOPE_SERVICE_MODE="${configured}".`
      );
    }
    return 'forge';
  }

  if (configured === 'forge' || configured === 'mock') {
    return configured;
  }

  return 'mock';
}

export const DEFAULT_SERVICE_MODE: ServiceMode = resolveServiceMode();

export function createPartscopeService(
  mode: ServiceMode = DEFAULT_SERVICE_MODE,
  mockOptions?: MockServiceOptions
): PartscopeService {
  if (mode === 'mock' && Boolean(readRuntimeEnv().PROD)) {
    throw new Error(
      'Invalid PARTSCOPE configuration: mock service mode is disabled in production builds.'
    );
  }
  if (mode === 'forge') {
    return createForgeService();
  }
  return createMockService(mockOptions);
}

export const partscopeService: PartscopeService = createPartscopeService(
  DEFAULT_SERVICE_MODE
);

export type {
  MockFaultMode,
  MockServiceOptions,
  PartscopeService,
  ServiceMode,
} from './partscopeService';
export {
  checkRovoEnabled,
  enableHostTheme,
  getHostProjectKey,
  openPartscopeRovoChat,
} from './forgeService';
export { createForgeService } from './forgeService';
export { createMockService } from './mockService';
