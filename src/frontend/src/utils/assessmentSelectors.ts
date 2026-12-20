import type { ApiError } from '../../../shared/api';
import {
  CLASSIFICATION_PATH_WEAKNESS_RANK,
  EVIDENCE_SEVERITY_RANK,
} from '../../../shared/constants';
import { buildImpactSummaryReport } from '../../../shared/impactSummary';
import type {
  Assessment,
  AssessmentSummaryCounts,
  EngineeringChange,
  Evidence,
  EvidenceStatus,
  ImpactFinding,
  ImpactNodeType,
  ImpactSummaryReport,
  RelationshipClassification,
  RemediationProposal,
} from '../../../shared/types';

export interface CockpitMetrics {
  totalChanges: number;
  analyzedChanges: number;
  totalFindings: number;
  confirmedFindings: number;
  potentialFindings: number;
  unknownFindings: number;
  evidenceGapCount: number;
  createdRemediationCount: number;
  recentIssueKeys: string[];
}

export function deriveSummaryCounts(assessment: Assessment): AssessmentSummaryCounts {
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

  for (const finding of assessment.findings ?? []) {
    byNodeType[finding.node.type] += 1;
    byClassification[finding.classification] += 1;
  }

  for (const ev of assessment.evidence ?? []) {
    byEvidenceStatus[ev.status] += 1;
  }

  return {
    totalFindings: (assessment.findings ?? []).length,
    byNodeType,
    byClassification,
    byEvidenceStatus,
    evidenceGapCount:
      byEvidenceStatus.OUTDATED +
      byEvidenceStatus.MISSING +
      byEvidenceStatus.CONFLICTING,
  };
}

export function computeCockpitMetrics(
  changes: EngineeringChange[],
  assessmentsByChangeId: Record<string, Assessment | undefined>
): CockpitMetrics {
  let analyzedChanges = 0;
  let totalFindings = 0;
  let confirmedFindings = 0;
  let potentialFindings = 0;
  let unknownFindings = 0;
  let evidenceGapCount = 0;
  const issueKeySet = new Set<string>();

  for (const change of changes) {
    const assessment = assessmentsByChangeId[change.id];
    if (!assessment) continue;
    analyzedChanges += 1;
    const counts = deriveSummaryCounts(assessment);
    totalFindings += counts.totalFindings;
    confirmedFindings += counts.byClassification.CONFIRMED;
    potentialFindings += counts.byClassification.POTENTIAL;
    unknownFindings += counts.byClassification.UNKNOWN;
    evidenceGapCount += counts.evidenceGapCount;
    for (const key of assessment.createdJiraIssueKeys ?? []) {
      issueKeySet.add(key);
    }
  }

  const recentIssueKeys = Array.from(issueKeySet);
  return {
    totalChanges: changes.length,
    analyzedChanges,
    totalFindings,
    confirmedFindings,
    potentialFindings,
    unknownFindings,
    evidenceGapCount,
    createdRemediationCount: recentIssueKeys.length,
    recentIssueKeys,
  };
}

export function groupFindingsByType(
  findings: ImpactFinding[]
): Record<ImpactNodeType, ImpactFinding[]> {
  const grouped: Record<ImpactNodeType, ImpactFinding[]> = {
    VEHICLE_VARIANT: [],
    COMPONENT: [],
    SPECIFICATION: [],
    VALIDATION_PROCEDURE: [],
    QUALITY_INVESTIGATION: [],
  };

  for (const finding of findings) {
    grouped[finding.node.type].push(finding);
  }
  return grouped;
}

export interface GraphNodeView {
  id: string;
  code: string;
  name: string;
  type: ImpactNodeType | 'ROOT';
  depth: number;
  classification: RelationshipClassification;
  evidenceStatus: EvidenceStatus;
  alternatePathCount: number;
  findingId?: string;
}

export interface GraphEdgeView {
  id: string;
  sourceId: string;
  targetId: string;
  classification: RelationshipClassification;
}

export interface DependencyGraphModel {
  rootId: string;
  nodes: GraphNodeView[];
  edges: GraphEdgeView[];
  maxDepth: number;
}

export function buildDependencyGraphModel(
  assessment: Assessment
): DependencyGraphModel {
  const nodeMap = new Map<string, GraphNodeView>();
  nodeMap.set(assessment.rootComponentId, {
    id: assessment.rootComponentId,
    code: assessment.rootComponentId.replace(/^COMP-/, ''),
    name: `Root Change Component (${assessment.rootComponentId})`,
    type: 'ROOT',
    depth: 0,
    classification: 'CONFIRMED',
    evidenceStatus: 'CURRENT',
    alternatePathCount: 0,
  });

  const edgeMap = new Map<string, GraphEdgeView>();
  let maxDepth = 0;

  for (const finding of assessment.findings) {
    if (finding.depth > maxDepth) {
      maxDepth = finding.depth;
    }

    nodeMap.set(finding.nodeId, {
      id: finding.nodeId,
      code: finding.node.code,
      name: finding.node.name,
      type: finding.node.type,
      depth: finding.depth,
      classification: finding.classification,
      evidenceStatus: finding.evidenceStatusSummary,
      alternatePathCount: finding.alternatePathCount,
      findingId: finding.id,
    });

    for (let i = 0; i < finding.relationshipPath.length - 1; i += 1) {
      const sourceId = finding.relationshipPath[i];
      const targetId = finding.relationshipPath[i + 1];
      const edgeId = finding.edgeIds[i] ?? `${sourceId}->${targetId}`;
      const existingEdge = edgeMap.get(edgeId);
      const edgeClassification: RelationshipClassification =
        finding.edgeClassifications[i] ?? 'UNKNOWN';

      if (!existingEdge) {
        edgeMap.set(edgeId, {
          id: edgeId,
          sourceId,
          targetId,
          classification: edgeClassification,
        });
      }
    }
  }

  return {
    rootId: assessment.rootComponentId,
    nodes: Array.from(nodeMap.values()).sort(
      (a, b) => a.depth - b.depth || a.code.localeCompare(b.code)
    ),
    edges: Array.from(edgeMap.values()),
    maxDepth,
  };
}

export interface EvidenceMatrixRow {
  rowId: string;
  findingId: string;
  nodeCode: string;
  nodeName: string;
  nodeType: ImpactNodeType;
  classification: RelationshipClassification;
  evidenceId: string;
  evidenceTitle: string;
  sourceReference: string;
  revision: string;
  evidenceStatus: EvidenceStatus;
  reviewDate: string | null;
  summary: string;
  url?: string;
  conflictingWithIds: string[];
}

export interface EvidenceMatrixFilter {
  status: EvidenceStatus | 'ALL';
  classification: RelationshipClassification | 'ALL';
  search: string;
  gapsOnly: boolean;
}

export type EvidenceSortField =
  | 'severity'
  | 'classification'
  | 'nodeCode'
  | 'sourceReference'
  | 'revision';

export function buildEvidenceMatrixRows(
  assessment: Assessment
): EvidenceMatrixRow[] {
  const evidenceById = new Map<string, Evidence>(
    assessment.evidence.map((ev) => [ev.id, ev])
  );
  const rows: EvidenceMatrixRow[] = [];

  for (const finding of assessment.findings) {
    if (finding.evidenceIds.length === 0) {
      rows.push({
        rowId: `${finding.id}::MISSING`,
        findingId: finding.id,
        nodeCode: finding.node.code,
        nodeName: finding.node.name,
        nodeType: finding.node.type,
        classification: finding.classification,
        evidenceId: 'UNLINKED',
        evidenceTitle: 'No cited evidence record',
        sourceReference: 'MISSING',
        revision: 'N/A',
        evidenceStatus: 'MISSING',
        reviewDate: null,
        summary: finding.rationale,
        conflictingWithIds: [],
      });
      continue;
    }

    for (const evId of finding.evidenceIds) {
      const ev = evidenceById.get(evId);
      if (!ev) {
        rows.push({
          rowId: `${finding.id}::${evId}`,
          findingId: finding.id,
          nodeCode: finding.node.code,
          nodeName: finding.node.name,
          nodeType: finding.node.type,
          classification: finding.classification,
          evidenceId: evId,
          evidenceTitle: 'Unresolved evidence reference',
          sourceReference: 'MISSING',
          revision: 'N/A',
          evidenceStatus: 'MISSING',
          reviewDate: null,
          summary: `Referenced evidence ID ${evId} could not be resolved.`,
          conflictingWithIds: [],
        });
        continue;
      }

      rows.push({
        rowId: `${finding.id}::${ev.id}`,
        findingId: finding.id,
        nodeCode: finding.node.code,
        nodeName: finding.node.name,
        nodeType: finding.node.type,
        classification: finding.classification,
        evidenceId: ev.id,
        evidenceTitle: ev.title,
        sourceReference: ev.sourceReference,
        revision: ev.revision,
        evidenceStatus: ev.status,
        reviewDate: ev.reviewDate,
        summary: ev.summary,
        ...(ev.url ? { url: ev.url } : {}),
        conflictingWithIds: ev.conflictingWithIds ?? [],
      });
    }
  }

  return rows;
}

export function filterAndSortEvidenceRows(
  rows: EvidenceMatrixRow[],
  filter: EvidenceMatrixFilter,
  sortField: EvidenceSortField,
  sortDirection: 'asc' | 'desc' = 'desc'
): EvidenceMatrixRow[] {
  const query = filter.search.trim().toLowerCase();
  const filtered = rows.filter((row) => {
    if (filter.gapsOnly && row.evidenceStatus === 'CURRENT') {
      return false;
    }
    if (filter.status !== 'ALL' && row.evidenceStatus !== filter.status) {
      return false;
    }
    if (
      filter.classification !== 'ALL' &&
      row.classification !== filter.classification
    ) {
      return false;
    }
    if (query) {
      const haystack = [
        row.nodeCode,
        row.nodeName,
        row.evidenceId,
        row.evidenceTitle,
        row.sourceReference,
        row.summary,
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });

  const factor = sortDirection === 'asc' ? 1 : -1;
  return [...filtered].sort((a, b) => {
    let cmp = 0;
    if (sortField === 'severity') {
      cmp =
        EVIDENCE_SEVERITY_RANK[a.evidenceStatus] -
        EVIDENCE_SEVERITY_RANK[b.evidenceStatus];
    } else if (sortField === 'classification') {
      cmp =
        CLASSIFICATION_PATH_WEAKNESS_RANK[a.classification] -
        CLASSIFICATION_PATH_WEAKNESS_RANK[b.classification];
    } else if (sortField === 'sourceReference') {
      cmp = a.sourceReference.localeCompare(b.sourceReference);
    } else if (sortField === 'revision') {
      cmp = a.revision.localeCompare(b.revision);
    } else {
      cmp = a.nodeCode.localeCompare(b.nodeCode);
    }
    if (cmp !== 0) return cmp * factor;
    return a.rowId.localeCompare(b.rowId);
  });
}

export interface RemediationCounts {
  totalTasks: number;
  proposed: number;
  approved: number;
  rejected: number;
  created: number;
  failed: number;
}

export function summarizeRemediationProposal(
  proposal: RemediationProposal | null
): RemediationCounts {
  if (!proposal) {
    return {
      totalTasks: 0,
      proposed: 0,
      approved: 0,
      rejected: 0,
      created: 0,
      failed: 0,
    };
  }
  const counts: RemediationCounts = {
    totalTasks: proposal.tasks.length,
    proposed: 0,
    approved: 0,
    rejected: 0,
    created: 0,
    failed: 0,
  };
  for (const task of proposal.tasks) {
    if (task.approvalState === 'PROPOSED') counts.proposed += 1;
    else if (task.approvalState === 'APPROVED') counts.approved += 1;
    else if (task.approvalState === 'REJECTED') counts.rejected += 1;
    else if (task.approvalState === 'CREATED') counts.created += 1;
    else if (task.approvalState === 'FAILED') counts.failed += 1;
  }
  return counts;
}

export function describeApiError(error?: ApiError): {
  title: string;
  message: string;
  code: string;
} {
  if (!error) {
    return {
      title: 'Unexpected error',
      message: 'An unknown service error occurred.',
      code: 'INTERNAL_ERROR',
    };
  }
  switch (error.code) {
    case 'PERMISSION_DENIED':
      return {
        title: 'Permission required',
        message: `${error.message} Ask a Jira admin for Browse Projects or Create Issues access, or switch to DEMO (Seeded Data) to explore without Jira writes.`,
        code: error.code,
      };
    case 'ROVO_UNAVAILABLE':
      return {
        title: 'Rovo unavailable',
        message: error.message,
        code: error.code,
      };
    case 'APPROVAL_REQUIRED':
      return {
        title: 'Server-side approval required',
        message: error.message,
        code: error.code,
      };
    case 'CONFLICT':
      return {
        title: 'Action conflict',
        message: error.message,
        code: error.code,
      };
    case 'VALIDATION_ERROR':
      return {
        title: 'Validation error',
        message: error.message,
        code: error.code,
      };
    case 'TRAVERSAL_LIMIT_EXCEEDED':
      return {
        title: 'Assessment incomplete (graph complexity limit)',
        message: `${error.message} No partial findings were persisted.`,
        code: error.code,
      };
    case 'NOT_FOUND':
      return {
        title: 'Record not found',
        message: error.message,
        code: error.code,
      };
    case 'STORAGE_ERROR':
      return {
        title: 'Storage error',
        message: error.message,
        code: error.code,
      };
    case 'JIRA_API_ERROR':
      return {
        title: 'Jira issue creation error',
        message: error.message,
        code: error.code,
      };
    default:
      return {
        title: 'Service error',
        message: error.message,
        code: error.code,
      };
  }
}

const SAFE_JIRA_HOST_PATTERN =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:atlassian\.net|jira\.com)$/i;

export function isSafeJiraUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'https:' &&
      SAFE_JIRA_HOST_PATTERN.test(parsed.hostname)
    );
  } catch {
    return false;
  }
}

export function resolveImpactSummary(
  assessment: Assessment,
  change?: EngineeringChange | null
): ImpactSummaryReport {
  if (assessment.impactSummary) {
    return assessment.impactSummary;
  }
  return buildImpactSummaryReport({
    findings: assessment.findings,
    evidence: assessment.evidence,
    mode: assessment.mode ?? change?.mode ?? 'DEMO',
    projectKey: assessment.projectKey ?? change?.projectKey,
  });
}
