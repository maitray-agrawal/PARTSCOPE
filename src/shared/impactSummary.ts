import {
  CLASSIFICATION_PATH_WEAKNESS_RANK,
  EVIDENCE_SEVERITY_RANK,
} from './constants';
import type {
  AnalysisDataMode,
  Assessment,
  AssessmentSummaryCounts,
  Evidence,
  EvidenceStatus,
  ImpactFinding,
  ImpactNodeType,
  ImpactSummaryReport,
  RankedReviewItem,
  RelationshipClassification,
} from './types';

const NODE_TYPE_URGENCY: Record<ImpactNodeType, number> = {
  QUALITY_INVESTIGATION: 5,
  VEHICLE_VARIANT: 4,
  VALIDATION_PROCEDURE: 3,
  SPECIFICATION: 2,
  COMPONENT: 1,
};

function computeSummaryCountsFromArrays(
  findings: readonly ImpactFinding[],
  evidence: readonly Evidence[]
): AssessmentSummaryCounts {
  const byNodeType: Record<ImpactNodeType, number> = {
    COMPONENT: 0,
    VEHICLE_VARIANT: 0,
    SPECIFICATION: 0,
    VALIDATION_PROCEDURE: 0,
    QUALITY_INVESTIGATION: 0,
  };
  const byClassification: Record<RelationshipClassification, number> = {
    CONFIRMED: 0,
    POTENTIAL: 0,
    UNKNOWN: 0,
  };
  const byEvidenceStatus: Record<EvidenceStatus, number> = {
    CURRENT: 0,
    OUTDATED: 0,
    MISSING: 0,
    CONFLICTING: 0,
  };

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

function scoreFindingForReview(finding: ImpactFinding): {
  score: number;
  reasons: string[];
} {
  const evidenceRank = EVIDENCE_SEVERITY_RANK[finding.evidenceStatusSummary];
  const uncertaintyRank = CLASSIFICATION_PATH_WEAKNESS_RANK[finding.classification];
  const nodeUrgency = NODE_TYPE_URGENCY[finding.node.type];
  const depthFactor = Math.max(0, 6 - finding.depth);

  // Evidence conflicts and missing/outdated records dominate human review priority,
  // followed by uncertain reachability, critical engineering entity type, and proximity.
  const score =
    evidenceRank * 1000 +
    uncertaintyRank * 200 +
    nodeUrgency * 30 +
    depthFactor;

  const reasons: string[] = [];
  if (finding.evidenceStatusSummary === 'CONFLICTING') {
    reasons.push('Conflicting evidence requires engineering reconciliation');
  } else if (finding.evidenceStatusSummary === 'MISSING') {
    reasons.push('Missing supporting evidence');
  } else if (finding.evidenceStatusSummary === 'OUTDATED') {
    reasons.push('Outdated evidence predates change');
  }

  if (finding.classification === 'UNKNOWN') {
    reasons.push('Unknown dependency link requires verification');
  } else if (finding.classification === 'POTENTIAL') {
    reasons.push('Potential dependency based on shared metadata or text match');
  } else {
    reasons.push('Confirmed dependency path');
  }

  if (
    finding.node.type === 'QUALITY_INVESTIGATION' ||
    finding.node.type === 'VEHICLE_VARIANT'
  ) {
    reasons.push(
      finding.node.type === 'QUALITY_INVESTIGATION'
        ? 'Active quality investigation impacted'
        : 'Vehicle variant potentially affected'
    );
  }

  if (finding.depth === 1) {
    reasons.push('Direct (depth 1) impact');
  }

  return { score, reasons };
}

export interface RankedFindingEntry {
  finding: ImpactFinding;
  score: number;
  reasons: string[];
}

export function rankFindingsByReviewPriority(
  findings: readonly ImpactFinding[]
): RankedFindingEntry[] {
  return findings
    .map((finding) => {
      const { score, reasons } = scoreFindingForReview(finding);
      return { finding, score, reasons };
    })
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.finding.depth !== b.finding.depth) return a.finding.depth - b.finding.depth;
      return a.finding.node.code.localeCompare(b.finding.node.code);
    });
}

/**
 * Deterministically computes an executive impact summary and ranked human review
 * queue strictly from persisted/calculated Assessment findings and evidence.
 */
export function buildImpactSummaryReport(
  input: Pick<Assessment, 'findings' | 'evidence'> & {
    summaryCounts?: AssessmentSummaryCounts;
    mode?: AnalysisDataMode;
    projectKey?: string;
  },
  maxQueueItems = 5
): ImpactSummaryReport {
  const counts =
    input.summaryCounts ??
    computeSummaryCountsFromArrays(input.findings, input.evidence);

  const scored = rankFindingsByReviewPriority(input.findings);

  const needsHumanReviewFirst: RankedReviewItem[] = scored
    .slice(0, Math.max(0, maxQueueItems))
    .map((entry, idx) => ({
      findingId: entry.finding.id,
      nodeId: entry.finding.node.id,
      code: entry.finding.node.code,
      name: entry.finding.node.name,
      type: entry.finding.node.type,
      classification: entry.finding.classification,
      evidenceStatus: entry.finding.evidenceStatusSummary,
      depth: entry.finding.depth,
      priorityRank: idx + 1,
      reasons: entry.reasons,
    }));

  return {
    mode: input.mode ?? 'DEMO',
    ...(input.projectKey ? { projectKey: input.projectKey } : {}),
    totalImpactedEntities: counts.totalFindings,
    vehicleVariantsAffected: counts.byNodeType.VEHICLE_VARIANT,
    componentsAffected: counts.byNodeType.COMPONENT,
    specificationsAndValidationAffected:
      counts.byNodeType.SPECIFICATION + counts.byNodeType.VALIDATION_PROCEDURE,
    qualityInvestigationsAffected: counts.byNodeType.QUALITY_INVESTIGATION,
    confirmedCount: counts.byClassification.CONFIRMED,
    potentialCount: counts.byClassification.POTENTIAL,
    unknownCount: counts.byClassification.UNKNOWN,
    evidenceGapCount: counts.evidenceGapCount,
    needsHumanReviewFirst,
  };
}
