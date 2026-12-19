import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { errorResponse } from '../../src/backend/errors';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import {
  createPartscopeContainer,
  createPartscopeHandlers,
} from '../../src/backend/resolvers/partscopeResolver';
import {
  escapeJqlString,
  JiraIntegrationService,
  type JiraClient,
} from '../../src/backend/services/JiraIntegrationService';
import { createRovoActionHandler } from '../../src/rovo/rovoActions';
import { RESOLVER_OPERATIONS } from '../../src/shared/constants';
import type { ApiResponse, RovoContextInvestigation } from '../../src/shared/api';
import type { Assessment, EngineeringChange, RemediationProposal } from '../../src/shared/types';

describe('DEF-04 (B9) & Security/Compat Regressions (B1, B2, A18)', () => {
  it('B9: sanitizes unexpected non-PartscopeError messages so internal paths/tokens never leak', () => {
    const res = errorResponse(
      new Error('INTERNAL_SQL_PATH: /srv/secret/key.pem token=abc123')
    );
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe('INTERNAL_ERROR');
    expect(res.error?.message).toBe('An unexpected internal error occurred.');
    expect(res.error?.message).not.toContain('INTERNAL_SQL_PATH');
    expect(res.error?.message).not.toContain('token=abc123');
  });

  it('B1: escapeJqlString escapes arbitrary quotes/backslashes/newlines (property-based)', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 500 }), (raw) => {
        const escaped = escapeJqlString(raw);
        for (let i = 0; i < escaped.length; i += 1) {
          if (escaped[i] === '"') {
            let backslashes = 0;
            let j = i - 1;
            while (j >= 0 && escaped[j] === '\\') {
              backslashes += 1;
              j -= 1;
            }
            expect(backslashes % 2).toBe(1);
          }
        }
      }),
      { numRuns: 300 }
    );
  });

  it('B1/B2: rejects hostile JQL keys, 100-level nesting, 2MB strings, and __proto__ pollution', async () => {
    let jiraCalls = 0;
    const jira = new JiraIntegrationService(async () => {
      jiraCalls += 1;
      return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) };
    });
    for (const bad of ['KAN" OR project != "', 'KAN\nOR 1=1', 'КAN', 'A'.repeat(10_000)]) {
      await expect(jira.verifyProject(bad)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    }
    expect(jiraCalls).toBe(0);

    const storage = new InMemoryStorageAdapter();
    const container = createPartscopeContainer(storage, jira);
    const handlers = createPartscopeHandlers(container);

    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 100; i += 1) deep = { nested: deep };
    const deepRes = await handlers[RESOLVER_OPERATIONS.REGISTER_CHANGE]({
      payload: deep as never,
      context: { accountId: 'acct-1' },
    });
    expect(deepRes.ok).toBe(false);

    const huge = await handlers[RESOLVER_OPERATIONS.REGISTER_CHANGE]({
      payload: {
        changeReference: 'PCN-BIG',
        supplier: 'Apex',
        oldComponentId: 'P-204',
        proposedComponentId: 'P-204B',
        summary: 'X'.repeat(2 * 1024 * 1024),
      },
      context: { accountId: 'acct-1' },
    });
    expect(huge.ok).toBe(false);
    expect(huge.error?.code).toBe('VALIDATION_ERROR');

    const polluted = JSON.parse(
      '{"__proto__":{"polluted":true},"changeReference":"PCN-P","supplier":"Apex","oldComponentId":"P-204","proposedComponentId":"P-204B","summary":"Valid"}'
    );
    await handlers[RESOLVER_OPERATIONS.REGISTER_CHANGE]({
      payload: polluted,
      context: { accountId: 'acct-1' },
    });
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });

  it('A18: v2.0.0-shaped persisted records (missing mode/projectKey/impactSummary) load cleanly as DEMO', async () => {
    const storage = new InMemoryStorageAdapter();
    const legacyChange: EngineeringChange = {
      id: 'EC-LEGACY-200',
      changeReference: 'PCN-OLD-200',
      supplier: 'Legacy Supplier',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-204B',
      summary: 'Stored under v2.0.0 without mode or projectKey',
      status: 'ANALYZED',
      createdAt: '2026-12-10T00:00:00.000Z',
      updatedAt: '2026-12-10T00:00:00.000Z',
    };
    const legacyAssessment: Assessment = {
      id: 'ASM-EC-LEGACY-200',
      changeId: legacyChange.id,
      rootComponentId: 'COMP-P-204',
      analyzedAt: '2026-12-10T00:00:00.000Z',
      findings: [],
      evidence: [],
      summaryCounts: {
        totalFindings: 0,
        byNodeType: {
          COMPONENT: 0,
          VEHICLE_VARIANT: 0,
          SPECIFICATION: 0,
          VALIDATION_PROCEDURE: 0,
          QUALITY_INVESTIGATION: 0,
        },
        byClassification: { CONFIRMED: 0, POTENTIAL: 0, UNKNOWN: 0 },
        byEvidenceStatus: { CURRENT: 0, OUTDATED: 0, MISSING: 0, CONFLICTING: 0 },
        evidenceGapCount: 0,
      },
      approvalStatus: 'PENDING',
      createdJiraIssueKeys: [],
      warnings: [],
    };
    const legacyProposal: RemediationProposal = {
      id: 'REM-LEGACY-200',
      changeId: legacyChange.id,
      assessmentId: legacyAssessment.id,
      status: 'PENDING_APPROVAL',
      approvedBy: null,
      approvedAt: null,
      rejectedBy: null,
      rejectedAt: null,
      rejectionReason: null,
      tasks: [],
      createdAt: '2026-12-10T00:00:00.000Z',
      updatedAt: '2026-12-10T00:00:00.000Z',
    };
    await storage.set(`change:${legacyChange.id}`, legacyChange);
    await storage.set(`assessment:${legacyChange.id}`, legacyAssessment);
    await storage.set(`remediation:${legacyProposal.id}`, legacyProposal);
    await storage.set(`remediation-by-change:${legacyChange.id}`, legacyProposal.id);

    const jira: JiraClient = {
      createIssue: async () => ({ id: '1', key: 'KAN-1', url: null }),
      findIssuesByLabel: async () => [],
    };
    const container = createPartscopeContainer(storage, jira);
    const rovo = createRovoActionHandler(container.rovoService);
    const res = (await rovo(
      { changeId: legacyChange.id },
      { actionKey: 'get-assessment-context' }
    )) as ApiResponse<RovoContextInvestigation>;
    expect(res.ok).toBe(true);
    expect(res.data?.mode).toBe('DEMO');
  });
});
