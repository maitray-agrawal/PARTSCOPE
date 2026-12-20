import type { ApiResponse } from '../../../shared/api';
import type { PartscopeService } from './partscopeService';

const PARTSCOPE_ROVO_AGENT_KEY = 'partscope-change-analyst';
const PARTSCOPE_ROVO_AGENT_NAME = 'PARTSCOPE Change Analyst';
export const DEFAULT_RESOLVER_TIMEOUT_MS = 28_000;

function toBridgeFailure<T>(err: unknown): ApiResponse<T> {
  return {
    ok: false,
    error: {
      code: 'INTERNAL_ERROR',
      message:
        err instanceof Error
          ? err.message
          : 'Forge bridge call failed outside Jira host context.',
    },
  };
}

/**
 * Dynamically imports forgeClient only when a Forge resolver call is actually executed.
 * Prevents @forge/bridge from throwing at module load time in local mock mode or tests.
 * Bounds calls with a timeout so a hung bridge call never leaves an infinite spinner.
 */
async function safeInvoke<T>(
  fn: (
    api: typeof import('../api/forgeClient').partscopeApi
  ) => Promise<ApiResponse<T>>,
  timeoutMs: number = DEFAULT_RESOLVER_TIMEOUT_MS
): Promise<ApiResponse<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const { partscopeApi } = await import('../api/forgeClient');
    const timeoutPromise = new Promise<ApiResponse<T>>((resolve) => {
      timer = setTimeout(() => {
        resolve({
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            message:
              'Request timed out waiting for the Jira backend. Check your connection and click Retry.',
          },
        });
      }, Math.max(1, timeoutMs));
    });
    return await Promise.race([fn(partscopeApi), timeoutPromise]);
  } catch (err: unknown) {
    return toBridgeFailure<T>(err);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Forge Custom UI resolver adapter wrapping src/frontend/src/api/forgeClient.ts.
 */
export function createForgeService(options?: {
  timeoutMs?: number;
}): PartscopeService {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_RESOLVER_TIMEOUT_MS;
  return {
    getHealth: () => safeInvoke((api) => api.getHealth(), timeoutMs),
    listProjects: () => safeInvoke((api) => api.listProjects(), timeoutMs),
    scanLiveProject: (payload) =>
      safeInvoke((api) => api.scanLiveProject(payload), timeoutMs),
    registerLiveChange: (payload) =>
      safeInvoke((api) => api.registerLiveChange(payload), timeoutMs),
    seedLiveSampleData: (payload) =>
      safeInvoke((api) => api.seedLiveSampleData(payload), timeoutMs),
    listChanges: () => safeInvoke((api) => api.listChanges(), timeoutMs),
    registerChange: (payload) =>
      safeInvoke((api) => api.registerChange(payload), timeoutMs),
    getChange: (payload) => safeInvoke((api) => api.getChange(payload), timeoutMs),
    analyzeChange: (payload) =>
      safeInvoke((api) => api.analyzeChange(payload), timeoutMs),
    getAssessment: (payload) =>
      safeInvoke((api) => api.getAssessment(payload), timeoutMs),
    getEvidence: (payload) =>
      safeInvoke((api) => api.getEvidence(payload), timeoutMs),
    proposeRemediation: (payload) =>
      safeInvoke((api) => api.proposeRemediation(payload), timeoutMs),
    updateProposalProject: (payload) =>
      safeInvoke((api) => api.updateProposalProject(payload), timeoutMs),
    recordRemediationDecision: (payload) =>
      safeInvoke((api) => api.recordRemediationDecision(payload), timeoutMs),
    createRemediation: (payload) =>
      safeInvoke((api) => api.createRemediation(payload), timeoutMs),
    investigateWithRovo: (payload) =>
      safeInvoke((api) => api.investigateWithRovo(payload), timeoutMs),
  };
}

/**
 * Syncs Jira host theme tokens inside Forge Custom UI.
 * Never throws when executed locally outside a Jira iframe.
 */
export async function enableHostTheme(): Promise<boolean> {
  try {
    const { view } = await import('@forge/bridge');
    await view.theme.enable();
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads active Jira project key when hosted inside a jira:projectPage context.
 * Returns null on jira:globalPage or outside Jira host contexts.
 */
export async function getHostProjectKey(): Promise<string | null> {
  try {
    const { view } = await import('@forge/bridge');
    const ctx = (await view.getContext()) as {
      extension?: { project?: { key?: unknown } };
    } | null;
    const rawKey = ctx?.extension?.project?.key;
    if (typeof rawKey !== 'string') return null;
    const normalized = rawKey.trim().toUpperCase();
    return /^[A-Z][A-Z0-9_]{0,19}$/.test(normalized) ? normalized : null;
  } catch {
    return null;
  }
}

/**
 * Checks whether Rovo is enabled on the current Atlassian site via @forge/bridge.
 * Returns false safely outside Jira or when Rovo is unavailable.
 */
export async function checkRovoEnabled(): Promise<boolean> {
  try {
    const { rovo } = await import('@forge/bridge');
    return await rovo.isEnabled();
  } catch {
    return false;
  }
}

/**
 * Opens the read-only PARTSCOPE Rovo agent chat sidebar with a pre-filled prompt.
 */
export async function openPartscopeRovoChat(prompt: string): Promise<boolean> {
  try {
    const { rovo } = await import('@forge/bridge');
    await rovo.open({
      type: 'forge',
      agentKey: PARTSCOPE_ROVO_AGENT_KEY,
      agentName: PARTSCOPE_ROVO_AGENT_NAME,
      prompt,
    });
    return true;
  } catch {
    return false;
  }
}
