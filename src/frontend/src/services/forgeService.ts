import type { ApiResponse } from '../../../shared/api';
import type { PartscopeService } from './partscopeService';

const PARTSCOPE_ROVO_AGENT_KEY = 'partscope-change-analyst';
const PARTSCOPE_ROVO_AGENT_NAME = 'PARTSCOPE Change Analyst';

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
 */
async function safeInvoke<T>(
  fn: (
    api: typeof import('../api/forgeClient').partscopeApi
  ) => Promise<ApiResponse<T>>
): Promise<ApiResponse<T>> {
  try {
    const { partscopeApi } = await import('../api/forgeClient');
    return await fn(partscopeApi);
  } catch (err: unknown) {
    return toBridgeFailure<T>(err);
  }
}

/**
 * Forge Custom UI resolver adapter wrapping src/frontend/src/api/forgeClient.ts.
 */
export function createForgeService(): PartscopeService {
  return {
    getHealth: () => safeInvoke((api) => api.getHealth()),
    listProjects: () => safeInvoke((api) => api.listProjects()),
    scanLiveProject: (payload) =>
      safeInvoke((api) => api.scanLiveProject(payload)),
    registerLiveChange: (payload) =>
      safeInvoke((api) => api.registerLiveChange(payload)),
    seedLiveSampleData: (payload) =>
      safeInvoke((api) => api.seedLiveSampleData(payload)),
    listChanges: () => safeInvoke((api) => api.listChanges()),
    registerChange: (payload) =>
      safeInvoke((api) => api.registerChange(payload)),
    getChange: (payload) => safeInvoke((api) => api.getChange(payload)),
    analyzeChange: (payload) =>
      safeInvoke((api) => api.analyzeChange(payload)),
    getAssessment: (payload) =>
      safeInvoke((api) => api.getAssessment(payload)),
    getEvidence: (payload) => safeInvoke((api) => api.getEvidence(payload)),
    proposeRemediation: (payload) =>
      safeInvoke((api) => api.proposeRemediation(payload)),
    updateProposalProject: (payload) =>
      safeInvoke((api) => api.updateProposalProject(payload)),
    recordRemediationDecision: (payload) =>
      safeInvoke((api) => api.recordRemediationDecision(payload)),
    createRemediation: (payload) =>
      safeInvoke((api) => api.createRemediation(payload)),
    investigateWithRovo: (payload) =>
      safeInvoke((api) => api.investigateWithRovo(payload)),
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
