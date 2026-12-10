import { EvidenceService, ImpactEngine } from '../../engine/index.js';
import {
  EVIDENCE_STATUSES,
  IMPACT_NODE_TYPES,
  RELATIONSHIP_CLASSIFICATIONS,
} from '../../shared/constants.js';
import type {
  Assessment,
  AssessmentSummaryCounts,
  Evidence,
  EvidenceStatus,
  ImpactFinding,
  ImpactNodeType,
  RelationshipClassification,
} from '../../shared/types.js';
import { PartscopeError } from '../errors.js';
import { AssessmentRepository } from '../repositories/AssessmentRepository.js';
import { ChangeService } from './ChangeService.js';
import { ComponentService } from './ComponentService.js';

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
    private readonly evidenceService: EvidenceService = new EvidenceService()
  ) {}

  public async analyzeChange(changeId: string): Promise<{
    change: Awaited<ReturnType<ChangeService['updateStatus']>>;
    assessment: Assessment;
  }> {
    const change = await this.changeService.getChange(changeId);
    const dataset = await this.componentService.getDataset();
    const rootComponent = await this.componentService.resolveComponent(
      change.oldComponentId
    );

    const traversal = this.impactEngine.traverse(dataset, rootComponent.id);
    const evaluated = this.evidenceService.evaluate(
      traversal.findings,
      dataset.evidence
    );

    const summaryCounts = computeSummaryCounts(
      evaluated.findings,
      evaluated.evidence
    );

    const existing = await this.assessmentRepo.findByChangeId(change.id);
    const combinedWarnings = [
      ...new Set([...traversal.warnings, ...evaluated.warnings]),
    ].sort();

    const assessment: Assessment = {
      id: existing?.id ?? `ASM-${change.id}`,
      changeId: change.id,
      rootComponentId: rootComponent.id,
      analyzedAt: new Date().toISOString(),
      findings: evaluated.findings,
      evidence: evaluated.evidence,
      summaryCounts,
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

  public async getAssessment(changeId: string): Promise<Assessment> {
    const trimmed = changeId?.trim();
    if (!trimmed) {
      throw new PartscopeError('VALIDATION_ERROR', 'changeId is required.');
    }

    const assessment = await this.assessmentRepo.findByChangeId(trimmed);
    if (!assessment) {
      throw new PartscopeError(
        'NOT_FOUND',
        `No impact assessment exists yet for engineering change "${trimmed}". Run analyzeChange first.`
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
