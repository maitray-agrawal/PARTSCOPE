import type {
  ApiErrorCode,
  ApiResponse,
  AppHealthResponse,
  CreateRemediationRequest,
  CreateRemediationResponse,
  ListProjectsResponse,
  ProposeRemediationRequest,
  RecordRemediationDecisionRequest,
  RegisterChangeRequest,
  RegisterLiveChangeRequest,
  RovoContextInvestigation,
  RovoDependencyPathView,
  RovoEvidenceRecord,
  RovoFindingView,
  RovoRemediationSummary,
  ScanLiveProjectRequest,
  ScanLiveProjectResponse,
  SeedLiveSampleDataRequest,
  SeedLiveSampleDataResponse,
  UpdateProposalProjectRequest,
} from '../../../shared/api';
import {
  CLASSIFICATION_PATH_WEAKNESS_RANK,
  EVIDENCE_SEVERITY_RANK,
  ROVO_GUARDRAILS,
} from '../../../shared/constants';
import { buildImpactSummaryReport } from '../../../shared/impactSummary';
import type {
  Assessment,
  AssessmentSummaryCounts,
  Dependency,
  EngineeringChange,
  Evidence,
  EvidenceStatus,
  ImpactFinding,
  ImpactNode,
  ImpactNodeType,
  RelationshipClassification,
  RemediationProposal,
  RemediationTask,
} from '../../../shared/types';
import {
  INITIAL_SEEDED_CHANGES,
  MOCK_DEPENDENCY_DATASET,
} from './mockFixtures';
import type {
  MockFaultMode,
  MockServiceOptions,
  PartscopeService,
} from './partscopeService';

const DEFAULT_DELAY_MS = 90;
const DEFAULT_CALLER_ACCOUNT_ID = 'mock-engineer-01';

const DISALLOWED_CREATE_OVERRIDE_KEYS = [
  'approved',
  'approvedBy',
  'approvedAt',
  'rejectedBy',
  'rejectedAt',
  'tasks',
  'targetProjectKey',
  'status',
  'accountId',
] as const;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function ok<T>(data: T): ApiResponse<T> {
  return { ok: true, data };
}

function fail<T>(
  code: ApiErrorCode,
  message: string,
  details?: Record<string, unknown>
): ApiResponse<T> {
  return { ok: false, error: { code, message, details } };
}

async function wait(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveComponentNode(ref: string): ImpactNode | undefined {
  const normalized = ref.trim().toLowerCase();
  return MOCK_DEPENDENCY_DATASET.nodes.find(
    (node) =>
      node.id.toLowerCase() === normalized ||
      node.code.toLowerCase() === normalized
  );
}

function combinePathClassification(
  current: RelationshipClassification,
  edge: RelationshipClassification
): RelationshipClassification {
  return CLASSIFICATION_PATH_WEAKNESS_RANK[edge] >
    CLASSIFICATION_PATH_WEAKNESS_RANK[current]
    ? edge
    : current;
}

function chooseStrongerAcrossPaths(
  existing: RelationshipClassification,
  candidate: RelationshipClassification
): RelationshipClassification {
  return CLASSIFICATION_PATH_WEAKNESS_RANK[candidate] <
    CLASSIFICATION_PATH_WEAKNESS_RANK[existing]
    ? candidate
    : existing;
}

function summarizeEvidenceStatus(evidenceList: Evidence[]): EvidenceStatus {
  if (evidenceList.length === 0) return 'MISSING';
  let worst: EvidenceStatus = 'CURRENT';
  for (const item of evidenceList) {
    if (EVIDENCE_SEVERITY_RANK[item.status] > EVIDENCE_SEVERITY_RANK[worst]) {
      worst = item.status;
    }
  }
  return worst;
}

function computeSummaryCounts(
  findings: ImpactFinding[],
  evidence: Evidence[]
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

  for (const ev of evidence) {
    byEvidenceStatus[ev.status] += 1;
  }

  return {
    totalFindings: findings.length,
    byNodeType,
    byClassification,
    byEvidenceStatus,
    evidenceGapCount:
      byEvidenceStatus.OUTDATED +
      byEvidenceStatus.MISSING +
      byEvidenceStatus.CONFLICTING,
  };
}

function buildAssessmentFromDataset(
  change: EngineeringChange,
  existing?: Assessment
): Assessment {
  const nodeMap = new Map<string, ImpactNode>(
    MOCK_DEPENDENCY_DATASET.nodes.map((n) => [n.id, n])
  );
  const evidenceMap = new Map<string, Evidence>(
    MOCK_DEPENDENCY_DATASET.evidence.map((e) => [e.id, e])
  );
  const adjacency = new Map<string, Dependency[]>();
  for (const dep of MOCK_DEPENDENCY_DATASET.dependencies) {
    const bucket = adjacency.get(dep.sourceId) ?? [];
    bucket.push(dep);
    adjacency.set(dep.sourceId, bucket);
  }
  for (const bucket of adjacency.values()) {
    bucket.sort((a, b) => a.id.localeCompare(b.id));
  }

  interface TraversalState {
    nodeId: string;
    path: string[];
    edgeIds: string[];
    edgeClassifications: RelationshipClassification[];
    classification: RelationshipClassification;
    evidenceIds: string[];
  }

  interface AggregatedNode {
    primaryPath: string[];
    primaryEdgeIds: string[];
    edgeClassifications: RelationshipClassification[];
    depth: number;
    rank: number;
    classification: RelationshipClassification;
    evidenceIds: Set<string>;
    alternatePathCount: number;
    rationales: string[];
  }

  const aggregated = new Map<string, AggregatedNode>();
  const warnings: string[] = [];
  const cycleWarnings = new Set<string>();
  const queue: TraversalState[] = [
    {
      nodeId: change.oldComponentId,
      path: [change.oldComponentId],
      edgeIds: [],
      edgeClassifications: [],
      classification: 'CONFIRMED',
      evidenceIds: [],
    },
  ];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const outgoing = adjacency.get(current.nodeId) ?? [];

    for (const dep of outgoing) {
      if (current.path.includes(dep.targetId)) {
        const cycleMsg = `Cycle detected on edge ${dep.id} (${dep.sourceId} -> ${dep.targetId}); traversal terminated cleanly.`;
        if (!cycleWarnings.has(cycleMsg)) {
          cycleWarnings.add(cycleMsg);
          warnings.push(cycleMsg);
        }
        continue;
      }

      const nextPath = [...current.path, dep.targetId];
      const nextEdges = [...current.edgeIds, dep.id];
      const nextEdgeClassifications = [
        ...current.edgeClassifications,
        dep.classification,
      ];
      const nextClassification = combinePathClassification(
        current.classification,
        dep.classification
      );
      const nextRank = CLASSIFICATION_PATH_WEAKNESS_RANK[nextClassification];
      const nextDepth = nextPath.length - 1;
      const nextEvidence = [...current.evidenceIds, ...dep.evidenceIds];
      const existing = aggregated.get(dep.targetId);

      if (!existing) {
        aggregated.set(dep.targetId, {
          primaryPath: nextPath,
          primaryEdgeIds: nextEdges,
          edgeClassifications: nextEdgeClassifications,
          depth: nextDepth,
          rank: nextRank,
          classification: nextClassification,
          evidenceIds: new Set(nextEvidence),
          alternatePathCount: 0,
          rationales: dep.rationale ? [dep.rationale] : [],
        });
      } else {
        existing.alternatePathCount += 1;
        const isBetterRank = nextRank < existing.rank;
        const isSameRankShorter =
          nextRank === existing.rank && nextDepth < existing.depth;
        if (isBetterRank || isSameRankShorter) {
          existing.primaryPath = nextPath;
          existing.primaryEdgeIds = nextEdges;
          existing.edgeClassifications = nextEdgeClassifications;
          existing.depth = nextDepth;
          existing.rank = nextRank;
          existing.classification = nextClassification;
        }
        for (const evId of nextEvidence) {
          existing.evidenceIds.add(evId);
        }
        if (dep.rationale && !existing.rationales.includes(dep.rationale)) {
          existing.rationales.push(dep.rationale);
        }
      }

      queue.push({
        nodeId: dep.targetId,
        path: nextPath,
        edgeIds: nextEdges,
        edgeClassifications: nextEdgeClassifications,
        classification: nextClassification,
        evidenceIds: nextEvidence,
      });
    }
  }

  const citedEvidenceIds = new Set<string>();
  const findings: ImpactFinding[] = [];

  for (const [nodeId, record] of aggregated.entries()) {
    const node = nodeMap.get(nodeId);
    if (!node) continue;

    const evidenceIds = Array.from(record.evidenceIds);
    const resolvedEvidence: Evidence[] = [];
    for (const evId of evidenceIds) {
      const ev = evidenceMap.get(evId);
      if (ev) {
        resolvedEvidence.push(ev);
        citedEvidenceIds.add(ev.id);
      }
    }

    findings.push({
      id: `FND-${change.id}-${nodeId}`,
      nodeId,
      node: clone(node),
      depth: record.depth,
      relationshipPath: record.primaryPath,
      edgeIds: record.primaryEdgeIds,
      edgeClassifications: record.edgeClassifications,
      alternatePathCount: record.alternatePathCount,
      classification: record.classification,
      evidenceIds,
      evidenceStatusSummary: summarizeEvidenceStatus(resolvedEvidence),
      rationale:
        record.rationales.join(' ') ||
        `Downstream ${node.type.toLowerCase()} reached in ${record.depth} hop(s).`,
    });
  }

  findings.sort((a, b) => a.depth - b.depth || a.nodeId.localeCompare(b.nodeId));

  const evidence = Array.from(citedEvidenceIds)
    .map((id) => evidenceMap.get(id))
    .filter((item): item is Evidence => Boolean(item))
    .map((item) => clone(item));

  const summaryCounts = computeSummaryCounts(findings, evidence);

  if (findings.length === 0) {
    warnings.push(
      `No downstream dependencies found for ${change.oldComponentId}.`
    );
  }
  if (summaryCounts.byClassification.POTENTIAL > 0) {
    warnings.push(
      `${summaryCounts.byClassification.POTENTIAL} finding(s) are POTENTIAL and require human verification.`
    );
  }
  if (summaryCounts.byClassification.UNKNOWN > 0) {
    warnings.push(
      `${summaryCounts.byClassification.UNKNOWN} finding(s) have UNKNOWN classification due to insufficient evidence.`
    );
  }
  if (summaryCounts.evidenceGapCount > 0) {
    warnings.push(
      `${summaryCounts.evidenceGapCount} cited evidence record(s) are OUTDATED, MISSING, or CONFLICTING.`
    );
  }

  return {
    id: existing?.id ?? `ASM-${change.id}`,
    changeId: change.id,
    rootComponentId: change.oldComponentId,
    analyzedAt: new Date().toISOString(),
    findings,
    evidence,
    summaryCounts,
    approvalStatus: existing?.approvalStatus ?? 'PENDING',
    ...(existing?.approvedBy ? { approvedBy: existing.approvedBy } : {}),
    ...(existing?.approvedAt ? { approvedAt: existing.approvedAt } : {}),
    createdJiraIssueKeys: existing?.createdJiraIssueKeys
      ? [...existing.createdJiraIssueKeys]
      : [],
    warnings,
  };
}

function buildRemediationTasks(
  proposalId: string,
  assessment: Assessment,
  targetProjectKey: string
): RemediationTask[] {
  const tasks: RemediationTask[] = [];
  const evidenceById = new Map(assessment.evidence.map((e) => [e.id, e]));

  for (const finding of assessment.findings) {
    const hasGap = finding.evidenceStatusSummary !== 'CURRENT';
    const isUncertain = finding.classification !== 'CONFIRMED';

    if (
      finding.node.type === 'VEHICLE_VARIANT' &&
      (hasGap || isUncertain)
    ) {
      tasks.push({
        id: `TASK-${finding.node.code}`,
        proposalId,
        title: `Verify ${finding.node.code} harness compatibility (${finding.classification})`,
        description: `Review ${finding.node.name} impact (${finding.classification}) and close ${finding.evidenceStatusSummary} evidence before substitution.`,
        issueType: 'Task',
        priority: finding.classification === 'CONFIRMED' ? 'High' : 'Medium',
        targetProjectKey,
        linkedFindingIds: [finding.id],
        linkedEvidenceIds: finding.evidenceIds,
        classification: finding.classification,
        approvalState: 'PROPOSED',
        jiraIssueKey: null,
        jiraIssueUrl: null,
        lastError: null,
      });
    } else if (
      finding.node.type === 'SPECIFICATION' ||
      finding.node.type === 'VALIDATION_PROCEDURE'
    ) {
      const gapDetails = finding.evidenceIds
        .map((id) => evidenceById.get(id))
        .filter((e): e is Evidence => Boolean(e))
        .filter((e) => e.status !== 'CURRENT')
        .map((e) => `${e.sourceReference} (${e.status})`)
        .join(', ');
      tasks.push({
        id: `TASK-${finding.node.code}`,
        proposalId,
        title: `Resolve ${finding.node.code} (${finding.evidenceStatusSummary} evidence)`,
        description: `Engineering review required for ${finding.node.name}. Cited evidence status: ${gapDetails || finding.evidenceStatusSummary}.`,
        issueType: finding.evidenceStatusSummary === 'CONFLICTING' ? 'Bug' : 'Task',
        priority:
          finding.evidenceStatusSummary === 'CONFLICTING' ? 'Highest' : 'High',
        targetProjectKey,
        linkedFindingIds: [finding.id],
        linkedEvidenceIds: finding.evidenceIds,
        classification: finding.classification,
        approvalState: 'PROPOSED',
        jiraIssueKey: null,
        jiraIssueUrl: null,
        lastError: null,
      });
    } else if (finding.node.type === 'QUALITY_INVESTIGATION') {
      tasks.push({
        id: `TASK-${finding.node.code}`,
        proposalId,
        title: `Investigate traceability for ${finding.node.code} (${finding.classification})`,
        description: `Confirm or rule out link between replacement part and ${finding.node.name}. Classification must remain ${finding.classification} until verified.`,
        issueType: 'Task',
        priority: 'High',
        targetProjectKey,
        linkedFindingIds: [finding.id],
        linkedEvidenceIds: finding.evidenceIds,
        classification: finding.classification,
        approvalState: 'PROPOSED',
        jiraIssueKey: null,
        jiraIssueUrl: null,
        lastError: null,
      });
    }
  }

  return tasks;
}

function computeGapSummary(evidence: Evidence[]) {
  const gapSummary = {
    current: 0,
    outdated: 0,
    missing: 0,
    conflicting: 0,
  };
  for (const item of evidence) {
    if (item.status === 'CURRENT') gapSummary.current += 1;
    else if (item.status === 'OUTDATED') gapSummary.outdated += 1;
    else if (item.status === 'MISSING') gapSummary.missing += 1;
    else if (item.status === 'CONFLICTING') gapSummary.conflicting += 1;
  }
  return gapSummary;
}

function toRovoEvidenceRecord(item: Evidence): RovoEvidenceRecord {
  return {
    evidenceId: item.id,
    title: item.title,
    sourceReference: item.sourceReference,
    sourceType: item.sourceType,
    revision: item.revision,
    status: item.status,
    reviewDate: item.reviewDate,
    summary: item.summary,
    conflictingWithIds: item.conflictingWithIds,
  };
}

function toRovoFindingView(
  finding: ImpactFinding,
  evidenceMap: Map<string, Evidence>
): RovoFindingView {
  return {
    findingId: finding.id,
    nodeId: finding.nodeId,
    code: finding.node.code,
    name: finding.node.name,
    type: finding.node.type,
    classification: finding.classification,
    depth: finding.depth,
    relationshipPath: finding.relationshipPath,
    edgeIds: finding.edgeIds,
    alternatePathCount: finding.alternatePathCount,
    evidenceIds: finding.evidenceIds,
    evidenceReferences:
      finding.evidenceIds.length > 0
        ? finding.evidenceIds.map((id) => {
            const ev = evidenceMap.get(id);
            return ev ? `${ev.id}:${ev.sourceReference} (${ev.status})` : `${id}:MISSING`;
          })
        : ['NONE:MISSING'],
    evidenceStatus: finding.evidenceStatusSummary,
  };
}

function toSanitizedRemediationSummary(
  proposal: RemediationProposal | undefined
): RovoRemediationSummary | null {
  if (!proposal) return null;
  const approvalRequired =
    proposal.status === 'DRAFT' ||
    proposal.status === 'PENDING_APPROVAL' ||
    (proposal.status === 'FAILED' && !proposal.approvedBy);

  return {
    proposalId: proposal.id,
    targetProjectKey:
      proposal.targetProjectKey ?? proposal.tasks[0]?.targetProjectKey ?? null,
    status: proposal.status,
    approvalRequired,
    taskCount: proposal.tasks.length,
    createdJiraIssueKeys: proposal.tasks
      .map((t) => t.jiraIssueKey)
      .filter((k): k is string => Boolean(k)),
    tasks: proposal.tasks.map((t) => ({
      id: t.id,
      title: t.title,
      approvalState: t.approvalState,
      classification: t.classification,
      jiraIssueKey: t.jiraIssueKey,
      jiraIssueUrl: t.jiraIssueUrl,
    })),
  };
}

export function createMockService(
  options: MockServiceOptions = {}
): PartscopeService {
  const delayMs = options.delayMs ?? DEFAULT_DELAY_MS;
  const faultMode: MockFaultMode = options.faultMode ?? 'none';
  const callerAccountId = options.callerAccountId ?? DEFAULT_CALLER_ACCOUNT_ID;

  const changes = new Map<string, EngineeringChange>();
  const assessments = new Map<string, Assessment>();
  const proposals = new Map<string, RemediationProposal>();
  const idempotencyCache = new Map<string, CreateRemediationResponse>();
  let jiraIssueCounter = 100;

  for (const seeded of INITIAL_SEEDED_CHANGES) {
    const copy = clone(seeded);
    copy.status = 'ANALYZED';
    changes.set(copy.id, copy);
    assessments.set(copy.id, buildAssessmentFromDataset(copy));
  }

  return {
    async listProjects(): Promise<ApiResponse<ListProjectsResponse>> {
      await wait(delayMs);
      if (faultMode === 'api_error') {
        return fail('JIRA_API_ERROR', 'Simulated failure listing Jira projects.');
      }
      if (faultMode === 'permission_denied') {
        return fail('PERMISSION_DENIED', 'Caller lacks permission to list Jira projects.');
      }
      return ok({
        projects: [{ id: '10001', key: 'PSQA', name: 'PARTSCOPE QA Sandbox' }],
        hostProjectKey: 'PSQA',
      });
    },

    async scanLiveProject(
      payload: ScanLiveProjectRequest
    ): Promise<ApiResponse<ScanLiveProjectResponse>> {
      await wait(delayMs);
      if (faultMode === 'api_error') {
        return fail('JIRA_API_ERROR', 'Simulated failure scanning live Jira project.');
      }
      if (faultMode === 'permission_denied') {
        return fail('PERMISSION_DENIED', 'Caller lacks Browse Projects permission.');
      }
      const key = payload.projectKey?.trim().toUpperCase() || 'PSQA';
      return ok({
        project: { id: '10001', key, name: `${key} Project` },
        scannedAt: new Date().toISOString(),
        cacheHit: false,
        issueCount: 0,
        truncated: false,
        nodeCount: 0,
        dependencyCount: 0,
        evidenceCount: 0,
        candidates: [],
        warnings: [
          `Local mock adapter returned 0 Jira issues for "${key}". Use Forge mode inside Jira for real project issues or switch to DEMO mode.`,
        ],
      });
    },

    async registerLiveChange(payload: RegisterLiveChangeRequest) {
      await wait(delayMs);
      return fail(
        'NOT_FOUND',
        `Live Jira project scanning is only populated inside Jira Forge runtime (project "${payload.projectKey}").`
      );
    },

    async getHealth(): Promise<ApiResponse<AppHealthResponse>> {
      await wait(delayMs);
      if (faultMode === 'api_error') {
        return fail('INTERNAL_ERROR', 'Simulated service health failure.');
      }
      return ok({
        service: 'PARTSCOPE (Mock Adapter)',
        version: '0.1.0',
        timestamp: new Date().toISOString(),
        storageReady: true,
        datasetNodeCount: MOCK_DEPENDENCY_DATASET.nodes.length,
        rovoConfiguredInManifest: true,
        rovoAvailabilityMode: 'JIRA_RUNTIME_BRIDGE',
        activeDatasetId: MOCK_DEPENDENCY_DATASET.datasetId,
        activeDatasetVersion: MOCK_DEPENDENCY_DATASET.version,
        datasetValidationStatus: 'VALID',
        datasetValidationWarnings: [],
        datasetValidationErrorCount: 0,
        datasetDependencyCount: MOCK_DEPENDENCY_DATASET.dependencies.length,
        datasetEvidenceCount: MOCK_DEPENDENCY_DATASET.evidence.length,
      });
    },

    async listChanges() {
      await wait(delayMs);
      if (faultMode === 'api_error') {
        return fail('STORAGE_ERROR', 'Simulated API failure loading engineering changes.');
      }
      if (faultMode === 'permission_denied') {
        return fail('PERMISSION_DENIED', 'Caller lacks permission to read PARTSCOPE changes.');
      }
      return ok({ changes: clone(Array.from(changes.values())) });
    },

    async registerChange(payload: RegisterChangeRequest) {
      await wait(delayMs);
      if (faultMode === 'api_error') {
        return fail('STORAGE_ERROR', 'Simulated API failure while registering change.');
      }
      if (faultMode === 'permission_denied') {
        return fail('PERMISSION_DENIED', 'Caller lacks permission to register engineering changes.');
      }

      const changeReference = payload.changeReference.trim();
      const supplier = payload.supplier.trim();
      const oldInput = payload.oldComponentId.trim();
      const proposedInput = payload.proposedComponentId.trim();
      const summary = payload.summary.trim();

      if (
        !changeReference ||
        !supplier ||
        !oldInput ||
        !proposedInput ||
        !summary
      ) {
        return fail(
          'VALIDATION_ERROR',
          'All required change fields (reference, supplier, old part, proposed part, summary) must be non-empty.'
        );
      }

      const oldNode = resolveComponentNode(oldInput);
      if (!oldNode) {
        return fail(
          'NOT_FOUND',
          `Old component '${oldInput}' was not found in the active synthetic dataset.`
        );
      }
      if (oldNode.type !== 'COMPONENT') {
        return fail(
          'VALIDATION_ERROR',
          `Old component '${oldInput}' resolved to ${oldNode.type}; expected COMPONENT.`
        );
      }

      const proposedNode = resolveComponentNode(proposedInput);
      if (!proposedNode) {
        return fail(
          'NOT_FOUND',
          `Proposed component '${proposedInput}' was not found in the active synthetic dataset.`
        );
      }
      if (proposedNode.type !== 'COMPONENT') {
        return fail(
          'VALIDATION_ERROR',
          `Proposed component '${proposedInput}' resolved to ${proposedNode.type}; expected COMPONENT.`
        );
      }

      if (oldNode.id === proposedNode.id) {
        return fail(
          'VALIDATION_ERROR',
          'Old component and proposed replacement component must be different.'
        );
      }

      const duplicate = Array.from(changes.values()).find(
        (c) => c.changeReference.toLowerCase() === changeReference.toLowerCase()
      );
      if (duplicate) {
        return fail(
          'CONFLICT',
          `Change reference '${changeReference}' is already registered (${duplicate.id}).`
        );
      }

      const now = new Date().toISOString();
      const id = `EC-${oldNode.code}-${proposedNode.code}-${changes.size + 1}`;
      const created: EngineeringChange = {
        id,
        changeReference,
        supplier,
        oldComponentId: oldNode.id,
        proposedComponentId: proposedNode.id,
        summary,
        status: 'DRAFT',
        projectKey: payload.projectKey?.trim() || 'PS',
        createdBy: callerAccountId,
        createdAt: now,
        updatedAt: now,
      };
      changes.set(created.id, created);
      return ok({ change: clone(created) });
    },

    async getChange({ changeId }) {
      await wait(delayMs);
      if (faultMode === 'api_error') {
        return fail('STORAGE_ERROR', 'Simulated API failure loading change.');
      }
      const found = changes.get(changeId);
      if (!found) {
        return fail('NOT_FOUND', `Engineering change '${changeId}' not found.`);
      }
      return ok({ change: clone(found) });
    },

    async analyzeChange({ changeId }) {
      await wait(delayMs);
      if (faultMode === 'api_error') {
        return fail('INTERNAL_ERROR', 'Simulated API failure running impact analysis.');
      }
      if (faultMode === 'permission_denied') {
        return fail('PERMISSION_DENIED', 'Caller lacks permission to analyze engineering changes.');
      }
      const change = changes.get(changeId);
      if (!change) {
        return fail('NOT_FOUND', `Engineering change '${changeId}' not found.`);
      }
      const existingAssessment = assessments.get(change.id);
      const assessment = buildAssessmentFromDataset(change, existingAssessment);
      change.status = existingAssessment?.createdJiraIssueKeys.length
        ? 'REMEDIATION_CREATED'
        : 'ANALYZED';
      change.updatedAt = new Date().toISOString();
      assessments.set(change.id, assessment);
      return ok({ change: clone(change), assessment: clone(assessment) });
    },

    async getAssessment({ changeId }) {
      await wait(delayMs);
      if (faultMode === 'api_error') {
        return fail('STORAGE_ERROR', 'Simulated API failure retrieving assessment.');
      }
      const assessment = assessments.get(changeId);
      if (!assessment) {
        return fail(
          'NOT_FOUND',
          `No impact assessment found for change '${changeId}'. Run impact analysis first.`
        );
      }
      return ok({ assessment: clone(assessment) });
    },

    async getEvidence({ changeId, evidenceIds }) {
      await wait(delayMs);
      if (faultMode === 'api_error') {
        return fail('STORAGE_ERROR', 'Simulated API failure retrieving evidence.');
      }
      const assessment = assessments.get(changeId);
      if (!assessment) {
        return fail(
          'NOT_FOUND',
          `No assessment found for change '${changeId}'.`
        );
      }
      const filterSet =
        evidenceIds && evidenceIds.length > 0 ? new Set(evidenceIds) : null;
      const filtered = filterSet
        ? assessment.evidence.filter((ev) => filterSet.has(ev.id))
        : assessment.evidence;

      return ok({
        changeId,
        evidence: clone(filtered),
        gapSummary: computeGapSummary(filtered),
      });
    },

    async proposeRemediation(payload: ProposeRemediationRequest) {
      await wait(delayMs);
      if (faultMode === 'api_error') {
        return fail('STORAGE_ERROR', 'Simulated API failure proposing remediation.');
      }
      if (faultMode === 'permission_denied') {
        return fail('PERMISSION_DENIED', 'Caller lacks permission to propose remediation.');
      }
      const change = changes.get(payload.changeId);
      const assessment = assessments.get(payload.changeId);
      if (!change || !assessment) {
        return fail(
          'NOT_FOUND',
          `Analyzed assessment for '${payload.changeId}' not found.`
        );
      }
      if (proposals.has(payload.changeId)) {
        return fail(
          'CONFLICT',
          `A remediation proposal already exists for '${payload.changeId}'.`
        );
      }

      const targetProjectKey = payload.targetProjectKey.trim().toUpperCase();
      if (!/^[A-Z][A-Z0-9_]{0,19}$/.test(targetProjectKey)) {
        return fail('VALIDATION_ERROR', 'Target Jira project key is invalid.');
      }

      const now = new Date().toISOString();
      const proposalId = `PROP-${payload.changeId}`;
      const tasks = buildRemediationTasks(
        proposalId,
        assessment,
        targetProjectKey
      );
      const proposal: RemediationProposal = {
        id: proposalId,
        changeId: payload.changeId,
        assessmentId: assessment.id,
        targetProjectKey,
        createdAt: now,
        updatedAt: now,
        status: 'PENDING_APPROVAL',
        approvedBy: null,
        approvedAt: null,
        rejectedBy: null,
        rejectedAt: null,
        rejectionReason: null,
        tasks,
      };
      proposals.set(payload.changeId, proposal);
      change.status = 'IN_REVIEW';
      change.updatedAt = now;
      assessment.approvalStatus = 'PROPOSED';

      return ok({ proposal: clone(proposal) });
    },

    async updateProposalProject(payload: UpdateProposalProjectRequest) {
      await wait(delayMs);
      if (faultMode === 'api_error') {
        return fail('STORAGE_ERROR', 'Simulated API failure updating target project.');
      }
      if (faultMode === 'permission_denied') {
        return fail(
          'PERMISSION_DENIED',
          'Permission denied: caller is not authorized to change target project.'
        );
      }

      const targetProjectKey = payload.targetProjectKey.trim().toUpperCase();
      if (!/^[A-Z][A-Z0-9_]{0,19}$/.test(targetProjectKey)) {
        return fail('VALIDATION_ERROR', 'Target Jira project key is invalid.');
      }

      const proposal = proposals.get(payload.changeId);
      const assessment = assessments.get(payload.changeId);
      if (!proposal || !assessment || proposal.id !== payload.proposalId) {
        return fail(
          'NOT_FOUND',
          `Remediation proposal '${payload.proposalId}' not found for change '${payload.changeId}'.`
        );
      }

      const hasCreatedTask = proposal.tasks.some(
        (t) => t.approvalState === 'CREATED' || Boolean(t.jiraIssueKey)
      );
      if (
        hasCreatedTask ||
        proposal.status === 'CREATED' ||
        proposal.status === 'PARTIALLY_CREATED' ||
        proposal.status === 'REJECTED'
      ) {
        return fail(
          'CONFLICT',
          `Cannot update target Jira project when proposal is '${proposal.status}'.`
        );
      }

      const now = new Date().toISOString();
      const requiresReapproval =
        proposal.status === 'APPROVED' || proposal.status === 'FAILED';
      proposal.targetProjectKey = targetProjectKey;
      proposal.status = 'PENDING_APPROVAL';
      proposal.approvedBy = null;
      proposal.approvedAt = null;
      proposal.updatedAt = now;
      for (const task of proposal.tasks) {
        task.targetProjectKey = targetProjectKey;
        task.lastError = null;
        if (requiresReapproval) {
          task.approvalState = 'PROPOSED';
        }
      }
      if (requiresReapproval) {
        assessment.approvalStatus = 'PROPOSED';
        delete assessment.approvedBy;
        delete assessment.approvedAt;
      }

      return ok({ proposal: clone(proposal) });
    },

    async recordRemediationDecision(payload: RecordRemediationDecisionRequest) {
      await wait(delayMs);
      if (faultMode === 'api_error') {
        return fail('STORAGE_ERROR', 'Simulated API failure recording decision.');
      }
      if (faultMode === 'permission_denied') {
        return fail(
          'PERMISSION_DENIED',
          'Permission denied: caller is not authorized to approve or reject remediation.'
        );
      }

      const proposal = proposals.get(payload.changeId);
      const assessment = assessments.get(payload.changeId);
      if (!proposal || !assessment || proposal.id !== payload.proposalId) {
        return fail(
          'NOT_FOUND',
          `Remediation proposal '${payload.proposalId}' not found for change '${payload.changeId}'.`
        );
      }

      if (
        proposal.status === 'REJECTED' ||
        proposal.status === 'PARTIALLY_CREATED' ||
        proposal.status === 'CREATED' ||
        proposal.status === 'FAILED'
      ) {
        return fail(
          'CONFLICT',
          `Cannot record decision when proposal is in state '${proposal.status}'.`
        );
      }

      if (payload.decision !== 'APPROVE' && payload.decision !== 'REJECT') {
        return fail(
          'VALIDATION_ERROR',
          `Invalid decision '${String(payload.decision)}'. Expected 'APPROVE' or 'REJECT'.`
        );
      }

      const now = new Date().toISOString();

      if (payload.decision === 'REJECT') {
        proposal.status = 'REJECTED';
        proposal.approvedBy = null;
        proposal.approvedAt = null;
        proposal.rejectedBy = callerAccountId;
        proposal.rejectedAt = now;
        proposal.rejectionReason =
          payload.rejectionReason?.trim() || 'Rejected by engineering reviewer.';
        proposal.updatedAt = now;
        for (const task of proposal.tasks) {
          if (!task.jiraIssueKey) {
            task.approvalState = 'REJECTED';
          }
        }
        assessment.approvalStatus = 'REJECTED';
        delete assessment.approvedBy;
        delete assessment.approvedAt;
        return ok({ proposal: clone(proposal) });
      }

      if (payload.approvedTaskIds !== undefined) {
        if (payload.approvedTaskIds.length === 0) {
          return fail(
            'VALIDATION_ERROR',
            'approvedTaskIds cannot be empty when approving selected tasks.'
          );
        }
        const taskIdSet = new Set(proposal.tasks.map((t) => t.id));
        for (const id of payload.approvedTaskIds) {
          if (!taskIdSet.has(id)) {
            return fail(
              'VALIDATION_ERROR',
              `Unknown remediation task ID '${id}'.`
            );
          }
        }
      }

      const selectedSet = payload.approvedTaskIds
        ? new Set(payload.approvedTaskIds)
        : new Set(proposal.tasks.map((t) => t.id));

      for (const task of proposal.tasks) {
        task.approvalState = selectedSet.has(task.id) ? 'APPROVED' : 'REJECTED';
      }

      proposal.status = 'APPROVED';
      proposal.approvedBy = callerAccountId;
      proposal.approvedAt = now;
      proposal.rejectedBy = null;
      proposal.rejectedAt = null;
      proposal.rejectionReason = null;
      proposal.updatedAt = now;

      assessment.approvalStatus = 'APPROVED';
      assessment.approvedBy = callerAccountId;
      assessment.approvedAt = now;

      return ok({ proposal: clone(proposal) });
    },

    async createRemediation(payload: CreateRemediationRequest) {
      await wait(delayMs);

      const rawPayload = payload as unknown as Record<string, unknown>;
      for (const forbiddenKey of DISALLOWED_CREATE_OVERRIDE_KEYS) {
        if (forbiddenKey in rawPayload) {
          return fail(
            'VALIDATION_ERROR',
            `Client payload must not include server-managed field '${forbiddenKey}'.`
          );
        }
      }

      if (faultMode === 'permission_denied') {
        return fail(
          'PERMISSION_DENIED',
          'Jira write permission denied for remediation creation.'
        );
      }
      if (faultMode === 'api_error') {
        return fail(
          'JIRA_API_ERROR',
          'Simulated Jira REST API failure during remediation issue creation.'
        );
      }

      const change = changes.get(payload.changeId);
      const assessment = assessments.get(payload.changeId);
      const proposal = proposals.get(payload.changeId);

      if (!change || !assessment || !proposal || proposal.id !== payload.proposalId) {
        return fail(
          'NOT_FOUND',
          `Remediation proposal '${payload.proposalId}' not found for change '${payload.changeId}'.`
        );
      }

      if (
        proposal.status !== 'APPROVED' &&
        proposal.status !== 'PARTIALLY_CREATED' &&
        proposal.status !== 'CREATED' &&
        !(proposal.status === 'FAILED' && proposal.approvedBy)
      ) {
        return fail(
          'APPROVAL_REQUIRED',
          `Server-side human approval is required before creating Jira issues (current status: ${proposal.status}).`
        );
      }

      if (proposal.approvedBy !== callerAccountId) {
        return fail(
          'PERMISSION_DENIED',
          'Only the approving engineer account may execute remediation creation.'
        );
      }

      const idempotencyKey = payload.idempotencyKey?.trim();
      if (idempotencyKey && idempotencyCache.has(idempotencyKey)) {
        const cached = idempotencyCache.get(idempotencyKey)!;
        return ok(
          clone({
            proposal,
            createdIssueKeys: [],
            alreadyCreatedIssueKeys: [
              ...cached.createdIssueKeys,
              ...cached.alreadyCreatedIssueKeys,
            ],
            failedTasks: [],
          })
        );
      }

      const requestedIds = payload.taskIds
        ? new Set(payload.taskIds)
        : null;
      const targetTasks = proposal.tasks.filter((task) => {
        if (requestedIds && !requestedIds.has(task.id)) return false;
        return (
          task.approvalState === 'APPROVED' ||
          task.approvalState === 'CREATED' ||
          task.approvalState === 'FAILED'
        );
      });

      if (targetTasks.length === 0) {
        return fail(
          'APPROVAL_REQUIRED',
          'No approved remediation tasks are eligible for Jira creation.'
        );
      }

      const createdIssueKeys: string[] = [];
      const alreadyCreatedIssueKeys: string[] = [];
      const failedTasks: CreateRemediationResponse['failedTasks'] = [];

      let createdInThisCall = 0;
      for (const task of targetTasks) {
        if (task.jiraIssueKey) {
          alreadyCreatedIssueKeys.push(task.jiraIssueKey);
          continue;
        }

        if (faultMode === 'partial_jira_failure' && createdInThisCall >= 1) {
          task.approvalState = 'FAILED';
          task.lastError = 'Simulated partial Jira API timeout on subsequent task.';
          failedTasks.push({
            taskId: task.id,
            code: 'JIRA_API_ERROR',
            message: task.lastError,
          });
          continue;
        }

        jiraIssueCounter += 1;
        const issueKey = `${task.targetProjectKey}-${jiraIssueCounter}`;
        task.jiraIssueKey = issueKey;
        task.jiraIssueUrl = `https://partscope-demo.atlassian.net/browse/${issueKey}`;
        task.approvalState = 'CREATED';
        task.lastError = null;
        createdIssueKeys.push(issueKey);
        createdInThisCall += 1;

        if (!assessment.createdJiraIssueKeys.includes(issueKey)) {
          assessment.createdJiraIssueKeys.push(issueKey);
        }
      }

      const remainingUncreatedApproved = proposal.tasks.some(
        (t) => t.approvalState === 'APPROVED' || t.approvalState === 'FAILED'
      );

      if (failedTasks.length > 0 || remainingUncreatedApproved) {
        proposal.status =
          createdIssueKeys.length > 0 || alreadyCreatedIssueKeys.length > 0
            ? 'PARTIALLY_CREATED'
            : 'FAILED';
      } else {
        proposal.status = 'CREATED';
        change.status = 'REMEDIATION_CREATED';
        assessment.approvalStatus = 'REMEDIATION_CREATED';
      }

      const now = new Date().toISOString();
      proposal.updatedAt = now;
      change.updatedAt = now;

      const responseData: CreateRemediationResponse = {
        proposal: clone(proposal),
        createdIssueKeys,
        alreadyCreatedIssueKeys,
        failedTasks,
      };

      if (idempotencyKey && failedTasks.length === 0) {
        idempotencyCache.set(idempotencyKey, clone(responseData));
      }

      return ok(responseData);
    },

    async investigateWithRovo({ changeId }) {
      await wait(delayMs);
      if (faultMode === 'rovo_unavailable') {
        return fail(
          'ROVO_UNAVAILABLE',
          'Rovo investigation is not enabled or unreachable on this Jira site. Deterministic impact findings remain available.'
        );
      }
      if (faultMode === 'api_error') {
        return fail(
          'INTERNAL_ERROR',
          'Simulated API failure querying Rovo investigation context.'
        );
      }

      const change = changes.get(changeId);
      const assessment = assessments.get(changeId);
      if (!change || !assessment) {
        return fail(
          'NOT_FOUND',
          `Analyzed assessment for '${changeId}' not found.`
        );
      }

      const evidenceMap = new Map(assessment.evidence.map((e) => [e.id, e]));
      const allFindings = assessment.findings.map((f) =>
        toRovoFindingView(f, evidenceMap)
      );
      const dependencyPaths: RovoDependencyPathView[] = assessment.findings.map(
        (f) => ({
          findingId: f.id,
          nodeId: f.nodeId,
          code: f.node.code,
          classification: f.classification,
          depth: f.depth,
          relationshipPath: f.relationshipPath,
          edgeIds: f.edgeIds,
          alternatePathCount: f.alternatePathCount,
        })
      );

      const impactSummary = buildImpactSummaryReport({
        findings: assessment.findings,
        evidence: assessment.evidence,
        summaryCounts: assessment.summaryCounts,
        mode: assessment.mode ?? 'DEMO',
        ...(assessment.projectKey ? { projectKey: assessment.projectKey } : {}),
      });

      const investigation: RovoContextInvestigation = {
        available: true,
        manifestConfigured: true,
        runtimeAvailabilityMode: 'JIRA_RUNTIME_BRIDGE',
        statusMessage:
          'Simulated read-only Rovo summary over retrieved synthetic PARTSCOPE records; runtime availability is checked by the Jira runtime.',
        changeId: change.id,
        mode: change.mode ?? 'DEMO',
        ...(change.projectKey ? { projectKey: change.projectKey } : {}),
        summary: change.summary,
        confirmedFindingsCount: assessment.summaryCounts.byClassification.CONFIRMED,
        potentialFindingsCount: assessment.summaryCounts.byClassification.POTENTIAL,
        unknownFindingsCount: assessment.summaryCounts.byClassification.UNKNOWN,
        impactSummary,
        needsHumanReviewFirst: impactSummary.needsHumanReviewFirst,
        affectedVehicleVariants: allFindings.filter(
          (f) => f.type === 'VEHICLE_VARIANT'
        ),
        affectedComponents: allFindings.filter((f) => f.type === 'COMPONENT'),
        relevantProceduresAndSpecs: allFindings.filter(
          (f) =>
            f.type === 'SPECIFICATION' || f.type === 'VALIDATION_PROCEDURE'
        ),
        qualityInvestigations: allFindings.filter(
          (f) => f.type === 'QUALITY_INVESTIGATION'
        ),
        allFindings,
        evidenceGaps: assessment.evidence
          .filter((e) => e.status !== 'CURRENT')
          .map(toRovoEvidenceRecord),
        evidenceSources: assessment.evidence.map(toRovoEvidenceRecord),
        dependencyPaths,
        assessmentWarnings: [...assessment.warnings],
        remediationSummary: toSanitizedRemediationSummary(
          proposals.get(change.id)
        ),
        truncated: false,
        totalAvailableCount: allFindings.length,
        guardrails: [...ROVO_GUARDRAILS],
      };

      return ok(investigation);
    },

    async seedLiveSampleData(payload: SeedLiveSampleDataRequest) {
      await wait(delayMs);
      if (faultMode === 'permission_denied') {
        return fail(
          'PERMISSION_DENIED',
          'Simulated permission error creating Jira sample issues.'
        );
      }
      if (faultMode === 'api_error') {
        return fail(
          'INTERNAL_ERROR',
          'Simulated error seeding Jira sample engineering issues.'
        );
      }
      const key = (payload?.projectKey ?? '').trim().toUpperCase();
      if (!/^[A-Z][A-Z0-9_]{0,19}$/.test(key)) {
        return fail('VALIDATION_ERROR', `Invalid projectKey "${key}".`);
      }
      const data: SeedLiveSampleDataResponse = {
        project: { id: key, key, name: `${key} Sandbox` },
        correlationLabel: `partscope-sample-${key.toLowerCase()}`,
        alreadyExisted: false,
        createdIssueKeys: Array.from({ length: 10 }, (_, i) => `${key}-${i + 1}`),
        reusedIssueKeys: [],
        rootIssueKey: `${key}-1`,
        linksCreatedCount: 10,
        linksSkippedCount: 0,
        linkTypeUsed: 'Relates',
        warnings: [],
      };
      return ok(data);
    },
  };
}
