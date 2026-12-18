import {
  buildImpactSummaryReport,
  EvidenceService,
  ImpactEngine,
  ImpactTraversalLimitError,
} from '../../engine/index';
import {
  EVIDENCE_STATUSES,
  IMPACT_NODE_TYPES,
  RELATIONSHIP_CLASSIFICATIONS,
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
    private readonly liveProjectService?: LiveProjectService
  ) {}

  public async analyzeChange(
    changeId: string,
    callerAccountId?: string
  ): Promise<{
    change: Awaited<ReturnType<ChangeService['updateStatus']>>;
    assessment: Assessment;
  }> {
    const change = await this.changeService.getChange(changeId);
    const mode = change.mode === 'LIVE' ? 'LIVE' : 'DEMO';

    let dataset: DependencyDataset;
    let rootComponent: ImpactNode;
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

    await this.assessmentRepo.save(assessment);
    const updatedChange = await this.changeService.updateStatus(
      change.id,
      existing?.createdJiraIssueKeys.length ? 'REMEDIATION_CREATED' : 'ANALYZED'
    );

    return { change: updatedChange, assessment };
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

  public async saveAssessment(assessment: Assessment): Promise<void> {
    await this.assessmentRepo.save(assessment);
  }
}
