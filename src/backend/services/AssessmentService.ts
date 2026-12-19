import {
  buildImpactSummaryReport,
  EvidenceService,
  ImpactEngine,
  ImpactTraversalLimitError,
} from '../../engine/index';
import { rankFindingsByReviewPriority } from '../../shared/impactSummary';
import {
  EVIDENCE_STATUSES,
  IMPACT_NODE_TYPES,
  RELATIONSHIP_CLASSIFICATIONS,
  SAFE_OPERATION_TIME_BUDGET_MS,
} from '../../shared/constants';
import type {
  Assessment,
  AssessmentSummaryCounts,
  DependencyDataset,
  Evidence,
  EvidenceStatus,
  ImpactFinding,
  ImpactNode,
  ImpactNodeType,
  RelationshipClassification,
} from '../../shared/types';
import { PartscopeError } from '../errors';
import { AssessmentRepository } from '../repositories/AssessmentRepository';
import { ChangeService } from './ChangeService';
import { ComponentService } from './ComponentService';
import { LiveProjectService } from './LiveProjectService';

export const FORGE_KVS_RAW_LIMIT_BYTES = 240 * 1024;
export const SAFE_ASSESSMENT_KVS_MAX_BYTES = 180 * 1024;

function truncateStr(value: string | undefined, maxLen: number): string {
  if (typeof value !== 'string') return '';
  if (value.length <= maxLen) return value;
  return `${value.slice(0, Math.max(0, maxLen - 3))}...`;
}

function compactFindingForKvs(finding: ImpactFinding): ImpactFinding {
  const { metadata } = finding.node;
  const compactMeta: Record<string, string | number | boolean> = {};
  if (metadata && typeof metadata === 'object') {
    if (typeof metadata.jiraKey === 'string') compactMeta.jiraKey = metadata.jiraKey;
    if (typeof metadata.url === 'string') compactMeta.url = metadata.url;
    if (typeof metadata.status === 'string') compactMeta.status = metadata.status;
  }

  return {
    ...finding,
    node: {
      id: finding.node.id,
      code: finding.node.code,
      name: truncateStr(finding.node.name, 140),
      type: finding.node.type,
      ...(finding.node.revision ? { revision: finding.node.revision } : {}),
      ...(finding.node.ownerTeam ? { ownerTeam: finding.node.ownerTeam } : {}),
      ...(Object.keys(compactMeta).length > 0 ? { metadata: compactMeta } : {}),
    },
    relationshipPath: finding.relationshipPath.slice(0, 6),
    edgeIds: finding.edgeIds.slice(0, 5),
    edgeClassifications: finding.edgeClassifications.slice(0, 5),
    rationale: truncateStr(finding.rationale, 180),
  };
}

function compactEvidenceForKvs(ev: Evidence): Evidence {
  return {
    ...ev,
    title: truncateStr(ev.title, 120),
    summary: truncateStr(ev.summary, 180),
  };
}

/**
 * Ensures serialized Assessments stay safely below Forge KVS's official 240 KiB
 * per-value limit while preserving aggregate counts, risk-ranked priority items,
 * Jira issue keys, and an explicit compaction warning.
 */
export function compactAssessmentForKvs(assessment: Assessment): Assessment {
  const initialBytes = Buffer.byteLength(JSON.stringify(assessment), 'utf8');
  if (initialBytes <= SAFE_ASSESSMENT_KVS_MAX_BYTES) {
    return assessment;
  }

  const totalFindingsCount = assessment.findings.length;
  const rankedFindings = rankFindingsByReviewPriority(assessment.findings).map((r) =>
    compactFindingForKvs(r.finding)
  );
  const compactEvidenceMap = new Map(
    assessment.evidence.map((ev) => [ev.id, compactEvidenceForKvs(ev)])
  );

  const buildCandidate = (
    keptFindings: ImpactFinding[],
    keptEvidence: Evidence[],
    warningText: string
  ): Assessment => ({
    ...assessment,
    findings: keptFindings,
    evidence: keptEvidence,
    warnings: [
      ...assessment.warnings.filter(
        (w) => !w.startsWith('Persisted assessment compacted')
      ),
      warningText,
    ],
  });

  const stepLimits = [
    rankedFindings.length,
    Math.min(rankedFindings.length, 250),
    Math.min(rankedFindings.length, 150),
    Math.min(rankedFindings.length, 100),
    Math.min(rankedFindings.length, 60),
    Math.min(rankedFindings.length, 35),
    Math.min(rankedFindings.length, 15),
  ];

  for (const limit of stepLimits) {
    const keptFindings = rankedFindings.slice(0, limit);
    const neededEvIds = new Set(keptFindings.flatMap((f) => f.evidenceIds));
    const keptEvidence: Evidence[] = [];
    for (const ev of compactEvidenceMap.values()) {
      if (neededEvIds.has(ev.id) || (ev.status !== 'CURRENT' && keptEvidence.length < 80)) {
        keptEvidence.push(ev);
      }
    }

    const preliminary = buildCandidate(
      keptFindings,
      keptEvidence,
      `Persisted assessment compacted to fit Forge KVS 240 KiB limit.`
    );
    const bytes = Buffer.byteLength(JSON.stringify(preliminary), 'utf8');
    if (bytes <= SAFE_ASSESSMENT_KVS_MAX_BYTES) {
      return buildCandidate(
        keptFindings,
        keptEvidence,
        `Persisted assessment compacted (${Math.round(
          initialBytes / 1024
        )} KB -> ${Math.round(
          bytes / 1024
        )} KB) to fit Forge KVS 240 KiB per-value limit (${keptFindings.length} of ${totalFindingsCount} priority findings stored; full counts preserved).`
      );
    }
  }

  // Final deterministic hard ceiling guarantee
  const minimalFindings = rankedFindings.slice(0, 10).map((f) => ({
    ...f,
    relationshipPath: f.relationshipPath.slice(0, 3),
    edgeIds: f.edgeIds.slice(0, 2),
    edgeClassifications: f.edgeClassifications.slice(0, 2),
  }));
  const minimalEv = [...compactEvidenceMap.values()]
    .filter((e) => e.status !== 'CURRENT')
    .slice(0, 15);
  return buildCandidate(
    minimalFindings,
    minimalEv,
    `Persisted assessment compacted (${Math.round(
      initialBytes / 1024
    )} KB) to fit Forge KVS 240 KiB per-value limit (${minimalFindings.length} of ${totalFindingsCount} priority findings stored; full counts preserved).`
  );
}

function computeSummaryCounts(
  findings: readonly ImpactFinding[],
  evidence: readonly Evidence[]
): AssessmentSummaryCounts {
  const byNodeType = Object.fromEntries(
    IMPACT_NODE_TYPES.map((t) => [t, 0])
  ) as Record<ImpactNodeType, number>;

  const byClassification = Object.fromEntries(
    RELATIONSHIP_CLASSIFICATIONS.map((c) => [c, 0])
  ) as Record<RelationshipClassification, number>;

  const byEvidenceStatus = Object.fromEntries(
    EVIDENCE_STATUSES.map((s) => [s, 0])
  ) as Record<EvidenceStatus, number>;

  for (const finding of findings) {
    byNodeType[finding.node.type] += 1;
    byClassification[finding.classification] += 1;
  }

  let evidenceGapCount = 0;
  for (const ev of evidence) {
    byEvidenceStatus[ev.status] += 1;
    if (ev.status !== 'CURRENT') {
      evidenceGapCount += 1;
    }
  }

  return {
    totalFindings: findings.length,
    byNodeType,
    byClassification,
    byEvidenceStatus,
    evidenceGapCount,
  };
}

export class AssessmentService {
  constructor(
    private readonly changeService: ChangeService,
    private readonly componentService: ComponentService,
    private readonly assessmentRepo: AssessmentRepository,
    private readonly impactEngine: ImpactEngine = new ImpactEngine(),
    private readonly evidenceService: EvidenceService = new EvidenceService(),
    private readonly liveProjectService?: LiveProjectService,
    private readonly options?: {
      nowFn?: () => number;
      timeBudgetMs?: number;
    }
  ) {}

  public async analyzeChange(
    changeId: string,
    callerAccountId?: string
  ): Promise<{
    change: Awaited<ReturnType<ChangeService['updateStatus']>>;
    assessment: Assessment;
  }> {
    const nowFn = this.options?.nowFn ?? (() => Date.now());
    const deadlineMs =
      nowFn() + (this.options?.timeBudgetMs ?? SAFE_OPERATION_TIME_BUDGET_MS);
    const change = await this.changeService.getChange(changeId);
    const mode = change.mode === 'LIVE' ? 'LIVE' : 'DEMO';

    let dataset: DependencyDataset;
    let rootComponent: ImpactNode;
    let rootIssueKey: string | undefined = change.rootIssueKey;
    let sourceWarnings: string[] = [];

    if (mode === 'LIVE') {
      if (!this.liveProjectService || !change.projectKey) {
        throw new PartscopeError(
          'INTERNAL_ERROR',
          'Live Jira project analysis requested without a configured projectKey or LiveProjectService.'
        );
      }
      const prepared = await this.liveProjectService.prepareLiveAssessmentInput({
        projectKey: change.projectKey,
        oldComponentId: change.oldComponentId,
        partNumberPattern: change.partNumberPattern,
        callerAccountId,
      });
      dataset = prepared.dataset;
      rootComponent = prepared.rootComponent;
      rootIssueKey = prepared.rootIssueKey ?? change.rootIssueKey;
      sourceWarnings = prepared.warnings;
    } else {
      const resolved = await this.componentService.resolveChangeComponents(
        change.oldComponentId,
        change.proposedComponentId
      );
      dataset = resolved.dataset;
      rootComponent = resolved.oldComponent;
    }

    let traversal: ReturnType<ImpactEngine['traverse']>;
    try {
      traversal = this.impactEngine.traverse(dataset, rootComponent.id, {
        ...(change.maxDepth !== undefined ? { maxDepth: change.maxDepth } : {}),
        deadlineMs,
        nowFn,
      });
    } catch (err) {
      if (err instanceof ImpactTraversalLimitError) {
        throw new PartscopeError('TRAVERSAL_LIMIT_EXCEEDED', err.message, {
          assessmentIncomplete: true,
          maxStates: err.maxStates,
          observedStates: err.observedStates,
          rootComponentId: err.rootComponentId,
          partialFindingsCount: err.partialFindingsCount,
        });
      }
      throw err;
    }
    const evaluated = this.evidenceService.evaluate(
      traversal.findings,
      dataset.evidence
    );

    const summaryCounts = computeSummaryCounts(
      evaluated.findings,
      evaluated.evidence
    );
    const impactSummary = buildImpactSummaryReport({
      findings: evaluated.findings,
      evidence: evaluated.evidence,
      summaryCounts,
      mode,
      ...(change.projectKey ? { projectKey: change.projectKey } : {}),
    });

    const existing = await this.assessmentRepo.findByChangeId(change.id);
    const combinedWarnings = [
      ...new Set([...sourceWarnings, ...traversal.warnings, ...evaluated.warnings]),
    ].sort();

    const assessment: Assessment = {
      id: existing?.id ?? `ASM-${change.id}`,
      changeId: change.id,
      mode,
      ...(change.projectKey ? { projectKey: change.projectKey } : {}),
      rootComponentId: rootComponent.id,
      ...(rootIssueKey ? { rootIssueKey } : {}),
      analyzedAt: new Date().toISOString(),
      findings: evaluated.findings,
      evidence: evaluated.evidence,
      summaryCounts,
      impactSummary,
      approvalStatus: existing?.approvalStatus ?? 'PENDING',
      ...(existing?.approvedBy ? { approvedBy: existing.approvedBy } : {}),
      ...(existing?.approvedAt ? { approvedAt: existing.approvedAt } : {}),
      createdJiraIssueKeys: existing?.createdJiraIssueKeys ?? [],
      warnings: combinedWarnings,
    };

    const persistedAssessment = compactAssessmentForKvs(assessment);
    await this.assessmentRepo.save(persistedAssessment);
    const updatedChange = await this.changeService.updateStatus(
      change.id,
      existing?.createdJiraIssueKeys.length ? 'REMEDIATION_CREATED' : 'ANALYZED'
    );

    return { change: updatedChange, assessment: persistedAssessment };
  }

  public async findAssessmentOptional(
    changeId: string
  ): Promise<Assessment | undefined> {
    const trimmed = typeof changeId === 'string' ? changeId.trim() : '';
    if (!trimmed || trimmed.length > 128) {
      return undefined;
    }
    return this.assessmentRepo.findByChangeId(trimmed);
  }

  public async getAssessment(changeId: string): Promise<Assessment> {
    const trimmed = typeof changeId === 'string' ? changeId.trim() : '';
    if (!trimmed || trimmed.length > 128) {
      throw new PartscopeError('VALIDATION_ERROR', 'Valid changeId is required.');
    }

    const assessment = await this.assessmentRepo.findByChangeId(trimmed);
    if (!assessment) {
      throw new PartscopeError(
        'NOT_FOUND',
        `No analysis yet for "${trimmed}" — open PARTSCOPE and run the DEMO analysis or scan a Jira project first.`
      );
    }
    return assessment;
  }

  public async getEvidence(
    changeId: string,
    evidenceIds?: string[]
  ): Promise<{
    changeId: string;
    evidence: Evidence[];
    gapSummary: {
      current: number;
      outdated: number;
      missing: number;
      conflicting: number;
    };
  }> {
    const assessment = await this.getAssessment(changeId);
    if (evidenceIds !== undefined && !Array.isArray(evidenceIds)) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        'evidenceIds must be an array of strings when provided.'
      );
    }
    const filtered =
      evidenceIds && evidenceIds.length > 0
        ? assessment.evidence.filter((ev) => evidenceIds.includes(ev.id))
        : assessment.evidence;

    return {
      changeId: assessment.changeId,
      evidence: filtered,
      gapSummary: this.evidenceService.summarizeGaps(filtered),
    };
  }

  public async computeDemoAssessmentReadOnly(
    oldComponentCode: string,
    proposedComponentCode: string,
    canonicalChangeId: string
  ): Promise<Assessment> {
    const resolved = await this.componentService.resolveChangeComponents(
      oldComponentCode,
      proposedComponentCode
    );
    const traversal = this.impactEngine.traverse(
      resolved.dataset,
      resolved.oldComponent.id
    );
    const evaluated = this.evidenceService.evaluate(
      traversal.findings,
      resolved.dataset.evidence
    );
    const summaryCounts = computeSummaryCounts(
      evaluated.findings,
      evaluated.evidence
    );
    const impactSummary = buildImpactSummaryReport({
      findings: evaluated.findings,
      evidence: evaluated.evidence,
      summaryCounts,
      mode: 'DEMO',
    });
    const combinedWarnings = [
      ...new Set([...traversal.warnings, ...evaluated.warnings]),
    ].sort();

    return {
      id: `ASM-ON-DEMAND-${canonicalChangeId}`,
      changeId: canonicalChangeId,
      mode: 'DEMO',
      rootComponentId: resolved.oldComponent.id,
      analyzedAt: new Date().toISOString(),
      findings: evaluated.findings,
      evidence: evaluated.evidence,
      summaryCounts,
      impactSummary,
      approvalStatus: 'PENDING',
      createdJiraIssueKeys: [],
      warnings: [
        'Computed on request from the bundled canonical DEMO dataset (not saved to workspace storage). Open PARTSCOPE in Jira to save an assessment or scan a live Jira project.',
        ...combinedWarnings,
      ],
    };
  }

  public summarizeEvidenceRecords(evidence: readonly Evidence[]) {
    return this.evidenceService.summarizeGaps(evidence);
  }

  public async saveAssessment(assessment: Assessment): Promise<void> {
    await this.assessmentRepo.save(compactAssessmentForKvs(assessment));
  }
}
