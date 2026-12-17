import { describe, expect, it } from 'vitest';
import {
  createMockService,
  createPartscopeService,
  DEFAULT_SERVICE_MODE,
  resolveServiceMode,
} from '../../src/frontend/src/services';
import type { Assessment } from '../../src/shared/types';
import {
  buildDependencyGraphModel,
  buildEvidenceMatrixRows,
  computeCockpitMetrics,
  deriveSummaryCounts,
  filterAndSortEvidenceRows,
  groupFindingsByType,
  summarizeRemediationProposal,
} from '../../src/frontend/src/utils/assessmentSelectors';

describe('PARTSCOPE mock service and selectors', () => {
  it('defaults service switch to mock for local execution', () => {
    expect(DEFAULT_SERVICE_MODE).toBe('mock');
    const svc = createPartscopeService('mock', { delayMs: 0 });
    expect(typeof svc.analyzeChange).toBe('function');
  });

  it('covers direct, multi-hop, cycle, duplicate path, POTENTIAL, UNKNOWN, and all evidence states for P-204 -> P-204B', async () => {
    const svc = createMockService({ delayMs: 0 });
    const res = await svc.analyzeChange({ changeId: 'EC-P204-P204B' });
    expect(res.ok).toBe(true);
    if (!res.ok || !res.data) return;

    const { assessment } = res.data;
    const derived = deriveSummaryCounts(assessment);
    expect(assessment.summaryCounts).toEqual(derived);
    expect(derived.totalFindings).toBe(assessment.findings.length);

    // Direct and multi-hop findings
    const depths = assessment.findings.map((f) => f.depth);
    expect(depths).toContain(1);
    expect(depths.some((d) => d > 1)).toBe(true);

    // Duplicate path on SPEC-HV-012
    const specFinding = assessment.findings.find(
      (f) => f.node.code === 'SPEC-HV-012'
    );
    expect(specFinding).toBeDefined();
    expect(specFinding?.alternatePathCount).toBeGreaterThanOrEqual(1);

    // Cycle warning emitted cleanly without infinite loop
    expect(
      assessment.warnings.some((w) => w.toLowerCase().includes('cycle'))
    ).toBe(true);

    // Classifications
    expect(derived.byClassification.CONFIRMED).toBeGreaterThan(0);
    expect(derived.byClassification.POTENTIAL).toBeGreaterThan(0);
    expect(derived.byClassification.UNKNOWN).toBeGreaterThan(0);

    // Evidence states
    expect(derived.byEvidenceStatus.CURRENT).toBeGreaterThan(0);
    expect(derived.byEvidenceStatus.OUTDATED).toBeGreaterThan(0);
    expect(derived.byEvidenceStatus.MISSING).toBeGreaterThan(0);
    expect(derived.byEvidenceStatus.CONFLICTING).toBeGreaterThan(0);

    // Selectors derive groupings, graph model, and evidence matrix rows from data
    const grouped = groupFindingsByType(assessment.findings);
    expect(grouped.VEHICLE_VARIANT.length).toBe(derived.byNodeType.VEHICLE_VARIANT);

    const graph = buildDependencyGraphModel(assessment);
    expect(graph.nodes.length).toBeGreaterThan(assessment.findings.length);
    expect(graph.edges.length).toBeGreaterThan(0);

    const matrixRows = buildEvidenceMatrixRows(assessment);
    const conflictingOnly = filterAndSortEvidenceRows(
      matrixRows,
      {
        status: 'CONFLICTING',
        classification: 'ALL',
        search: '',
        gapsOnly: false,
      },
      'severity',
      'desc'
    );
    expect(conflictingOnly.length).toBeGreaterThan(0);
    expect(conflictingOnly.every((r) => r.evidenceStatus === 'CONFLICTING')).toBe(
      true
    );
  });

  it('computes cockpit metrics strictly from loaded changes and assessments', async () => {
    const svc = createMockService({ delayMs: 0 });
    const listRes = await svc.listChanges();
    expect(listRes.ok).toBe(true);
    if (!listRes.ok || !listRes.data) return;

    const assessmentsByChangeId: Record<string, NonNullable<Awaited<ReturnType<typeof svc.getAssessment>>['data']>['assessment']> = {};
    for (const change of listRes.data.changes) {
      const asmRes = await svc.getAssessment({ changeId: change.id });
      if (asmRes.ok && asmRes.data) {
        assessmentsByChangeId[change.id] = asmRes.data.assessment;
      }
    }

    const metrics = computeCockpitMetrics(listRes.data.changes, assessmentsByChangeId);
    expect(metrics.totalChanges).toBe(listRes.data.changes.length);
    expect(metrics.totalFindings).toBe(
      Object.values(assessmentsByChangeId).reduce(
        (sum, a) => sum + a.findings.length,
        0
      )
    );
  });

  it('handles no-impact change P-999 -> P-999B cleanly', async () => {
    const svc = createMockService({ delayMs: 0 });
    const res = await svc.analyzeChange({ changeId: 'EC-P999-P999B' });
    expect(res.ok).toBe(true);
    if (!res.ok || !res.data) return;

    expect(res.data.assessment.findings).toHaveLength(0);
    expect(res.data.assessment.summaryCounts.totalFindings).toBe(0);
    expect(
      res.data.assessment.warnings.some((w) =>
        w.toLowerCase().includes('no downstream')
      )
    ).toBe(true);
  });

  it('validates change registration input', async () => {
    const svc = createMockService({ delayMs: 0 });
    const invalidRes = await svc.registerChange({
      changeReference: 'PCN-TEST-1',
      supplier: 'Test Supplier',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-204',
      summary: 'Same part should fail',
    });
    expect(invalidRes.ok).toBe(false);
    expect(invalidRes.error?.code).toBe('VALIDATION_ERROR');

    const okRes = await svc.registerChange({
      changeReference: 'PCN-TEST-2',
      supplier: 'Kestrel Connect Systems',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-204B',
      summary: 'Valid replacement registration',
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.data?.change.status).toBe('DRAFT');
  });

  it('enforces single proposal CONFLICT, no Jira creation before approval, and rejection creates no issue', async () => {
    const svc = createMockService({ delayMs: 0 });
    const propRes = await svc.proposeRemediation({
      changeId: 'EC-P204-P204B',
      targetProjectKey: 'PS',
    });
    expect(propRes.ok).toBe(true);
    if (!propRes.ok || !propRes.data) return;
    const proposal = propRes.data.proposal;
    expect(proposal.tasks.every((t) => t.jiraIssueKey === null)).toBe(true);

    // Duplicate propose returns CONFLICT
    const dupRes = await svc.proposeRemediation({
      changeId: 'EC-P204-P204B',
      targetProjectKey: 'PS',
    });
    expect(dupRes.ok).toBe(false);
    expect(dupRes.error?.code).toBe('CONFLICT');

    // Creating before approval returns APPROVAL_REQUIRED
    const unapprovedCreate = await svc.createRemediation({
      changeId: 'EC-P204-P204B',
      proposalId: proposal.id,
      idempotencyKey: 'idem-unapproved',
    });
    expect(unapprovedCreate.ok).toBe(false);
    expect(unapprovedCreate.error?.code).toBe('APPROVAL_REQUIRED');

    // Client-side override fields are rejected
    const overrideAttempt = await svc.createRemediation({
      changeId: 'EC-P204-P204B',
      proposalId: proposal.id,
      ...({ approved: true } as Record<string, unknown>),
    });
    expect(overrideAttempt.ok).toBe(false);
    expect(overrideAttempt.error?.code).toBe('VALIDATION_ERROR');

    // Rejecting creates no Jira issues and blocks subsequent createRemediation
    const rejectRes = await svc.recordRemediationDecision({
      changeId: 'EC-P204-P204B',
      proposalId: proposal.id,
      decision: 'REJECT',
      rejectionReason: 'Hold pending supplier thermal re-test.',
    });
    expect(rejectRes.ok).toBe(true);
    expect(rejectRes.data?.proposal.status).toBe('REJECTED');
    expect(
      rejectRes.data?.proposal.tasks.every((t) => t.jiraIssueKey === null)
    ).toBe(true);

    const afterReject = await svc.createRemediation({
      changeId: 'EC-P204-P204B',
      proposalId: proposal.id,
      idempotencyKey: 'idem-after-reject',
    });
    expect(afterReject.ok).toBe(false);
    expect(afterReject.error?.code).toBe('APPROVAL_REQUIRED');
  });

  it('creates Jira issues only for approved task IDs and stays idempotent on retry', async () => {
    const svc = createMockService({ delayMs: 0 });
    const propRes = await svc.proposeRemediation({
      changeId: 'EC-P204-P204B',
      targetProjectKey: 'PS',
    });
    expect(propRes.ok).toBe(true);
    if (!propRes.ok || !propRes.data) return;

    const proposal = propRes.data.proposal;
    expect(proposal.tasks.length).toBeGreaterThanOrEqual(2);
    const approvedIds = [proposal.tasks[0].id];

    const approveRes = await svc.recordRemediationDecision({
      changeId: 'EC-P204-P204B',
      proposalId: proposal.id,
      decision: 'APPROVE',
      approvedTaskIds: approvedIds,
    });
    expect(approveRes.ok).toBe(true);
    const counts = summarizeRemediationProposal(approveRes.data?.proposal ?? null);
    expect(counts.approved).toBe(1);
    expect(counts.rejected).toBe(proposal.tasks.length - 1);

    const createRes = await svc.createRemediation({
      changeId: 'EC-P204-P204B',
      proposalId: proposal.id,
      idempotencyKey: 'idem-approve-1',
    });
    expect(createRes.ok).toBe(true);
    expect(createRes.data?.createdIssueKeys).toHaveLength(1);
    expect(createRes.data?.alreadyCreatedIssueKeys).toHaveLength(0);

    // Retry with same idempotencyKey does not duplicate
    const retrySameKey = await svc.createRemediation({
      changeId: 'EC-P204-P204B',
      proposalId: proposal.id,
      idempotencyKey: 'idem-approve-1',
    });
    expect(retrySameKey.ok).toBe(true);
    expect(retrySameKey.data?.createdIssueKeys).toHaveLength(0);
    expect(retrySameKey.data?.alreadyCreatedIssueKeys).toEqual(
      createRes.data?.createdIssueKeys
    );

    // Retry with a new idempotencyKey still does not duplicate already-created task
    const retryNewKey = await svc.createRemediation({
      changeId: 'EC-P204-P204B',
      proposalId: proposal.id,
      idempotencyKey: 'idem-approve-2',
    });
    expect(retryNewKey.ok).toBe(true);
    expect(retryNewKey.data?.createdIssueKeys).toHaveLength(0);
    expect(retryNewKey.data?.alreadyCreatedIssueKeys).toEqual(
      createRes.data?.createdIssueKeys
    );
  });

  it('simulates permission failure, API failure, Rovo unavailable, and sanitized Rovo context', async () => {
    const permSvc = createMockService({
      delayMs: 0,
      faultMode: 'permission_denied',
    });
    const propPerm = await permSvc.proposeRemediation({
      changeId: 'EC-P204-P204B',
      targetProjectKey: 'PS',
    });
    expect(propPerm.ok).toBe(false);
    expect(propPerm.error?.code).toBe('PERMISSION_DENIED');

    const apiSvc = createMockService({ delayMs: 0, faultMode: 'api_error' });
    const apiRes = await apiSvc.listChanges();
    expect(apiRes.ok).toBe(false);
    expect(apiRes.error?.code).toBe('STORAGE_ERROR');

    const rovoDownSvc = createMockService({
      delayMs: 0,
      faultMode: 'rovo_unavailable',
    });
    const rovoDown = await rovoDownSvc.investigateWithRovo({
      changeId: 'EC-P204-P204B',
    });
    expect(rovoDown.ok).toBe(false);
    expect(rovoDown.error?.code).toBe('ROVO_UNAVAILABLE');

    const rovoOkSvc = createMockService({ delayMs: 0 });
    const rovoOk = await rovoOkSvc.investigateWithRovo({
      changeId: 'EC-P204-P204B',
    });
    expect(rovoOk.ok).toBe(true);
    expect(rovoOk.data?.potentialFindingsCount).toBeGreaterThan(0);
    expect(rovoOk.data?.unknownFindingsCount).toBeGreaterThan(0);
    expect(rovoOk.data?.guardrails.length).toBeGreaterThan(0);
  });

  it('enforces Forge mode in production builds and preserves per-edge graph classifications', () => {
    expect(resolveServiceMode({ PROD: true })).toBe('forge');
    expect(
      resolveServiceMode({ PROD: true, VITE_PARTSCOPE_SERVICE_MODE: 'forge' })
    ).toBe('forge');
    expect(() =>
      resolveServiceMode({ PROD: true, VITE_PARTSCOPE_SERVICE_MODE: 'mock' })
    ).toThrow(/forbidden in production/i);
    expect(resolveServiceMode({ PROD: false })).toBe('mock');

    const syntheticAssessment: Assessment = {
      id: 'ASM-EDGE-1',
      changeId: 'EC-EDGE-1',
      rootComponentId: 'COMP-ROOT',
      analyzedAt: '2026-12-16T00:00:00.000Z',
      findings: [
        {
          id: 'F-UC',
          nodeId: 'VAR-FINAL',
          node: {
            id: 'VAR-FINAL',
            code: 'VAR-FINAL',
            name: 'Final Variant',
            type: 'VEHICLE_VARIANT',
          },
          depth: 2,
          relationshipPath: ['COMP-ROOT', 'COMP-MID', 'VAR-FINAL'],
          edgeIds: ['E-UNKNOWN-1', 'E-CONF-2'],
          edgeClassifications: ['UNKNOWN', 'CONFIRMED'],
          alternatePathCount: 0,
          classification: 'UNKNOWN',
          evidenceIds: [],
          evidenceStatusSummary: 'MISSING',
          rationale: 'Uncertain root leg.',
        },
      ],
      evidence: [],
      summaryCounts: {
        totalFindings: 1,
        byNodeType: {
          COMPONENT: 0,
          VEHICLE_VARIANT: 1,
          SPECIFICATION: 0,
          VALIDATION_PROCEDURE: 0,
          QUALITY_INVESTIGATION: 0,
        },
        byClassification: { CONFIRMED: 0, POTENTIAL: 0, UNKNOWN: 1 },
        byEvidenceStatus: { CURRENT: 0, OUTDATED: 0, MISSING: 1, CONFLICTING: 0 },
        evidenceGapCount: 1,
      },
      approvalStatus: 'PENDING',
      createdJiraIssueKeys: [],
      warnings: [],
    };

    const graph = buildDependencyGraphModel(syntheticAssessment);
    const byEdgeId = new Map(graph.edges.map((e) => [e.id, e]));
    expect(byEdgeId.get('E-UNKNOWN-1')?.classification).toBe('UNKNOWN');
    expect(byEdgeId.get('E-CONF-2')?.classification).toBe('CONFIRMED');
  });
});
