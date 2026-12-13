import { rovo, view } from '@forge/bridge';
import type { ApiResponse } from '../../../shared/api';
import { partscopeApi } from '../api/forgeClient';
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

async function safeInvoke<T>(
  fn: () => Promise<ApiResponse<T>>
): Promise<ApiResponse<T>> {
  try {
    return await fn();
  } catch (err: unknown) {
    return toBridgeFailure<T>(err);
  }
}

/**
 * Forge Custom UI resolver adapter wrapping src/frontend/src/api/forgeClient.ts.
 */
export function createForgeService(): PartscopeService {
  return {
    getHealth: () => safeInvoke(() => partscopeApi.getHealth()),
    listChanges: () => safeInvoke(() => partscopeApi.listChanges()),
    registerChange: (payload) =>
      safeInvoke(() => partscopeApi.registerChange(payload)),
    getChange: (payload) => safeInvoke(() => partscopeApi.getChange(payload)),
    analyzeChange: (payload) =>
      safeInvoke(() => partscopeApi.analyzeChange(payload)),
    getAssessment: (payload) =>
      safeInvoke(() => partscopeApi.getAssessment(payload)),
    getEvidence: (payload) =>
      safeInvoke(() => partscopeApi.getEvidence(payload)),
    proposeRemediation: (payload) =>
      safeInvoke(() => partscopeApi.proposeRemediation(payload)),
    recordRemediationDecision: (payload) =>
      safeInvoke(() => partscopeApi.recordRemediationDecision(payload)),
    createRemediation: (payload) =>
      safeInvoke(() => partscopeApi.createRemediation(payload)),
    investigateWithRovo: (payload) =>
      safeInvoke(() => partscopeApi.investigateWithRovo(payload)),
  };
}

/**
 * Syncs Jira host theme tokens inside Forge Custom UI.
 * Never throws when executed locally outside a Jira iframe.
 */
export async function enableHostTheme(): Promise<boolean> {
  try {
    await view.theme.enable();
    return true;
  } catch {
    return false;
  }
}

/**
 * Checks whether Rovo is enabled on the current Atlassian site via @forge/bridge.
 * Returns false safely outside Jira or when Rovo is unavailable.
 */
export async function checkRovoEnabled(): Promise<boolean> {
  try {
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
