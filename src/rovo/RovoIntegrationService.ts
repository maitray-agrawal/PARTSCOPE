import { ROVO_GUARDRAILS } from '../shared/constants';
import type {
  RovoContextInvestigation,
  RovoDependencyPathView,
  RovoEvidenceActionResponse,
  RovoEvidenceRecord,
  RovoFindingView,
  RovoRemediationActionResponse,
  RovoRemediationSummary,
} from '../shared/api';
import type {
  Assessment,
  EngineeringChange,
  Evidence,
  ImpactFinding,
  RemediationProposal,
} from '../shared/types';
import { PartscopeError } from '../backend/errors';
import { AssessmentService } from '../backend/services/AssessmentService';
import { ChangeService } from '../backend/services/ChangeService';
import { RemediationService } from '../backend/services/RemediationService';

function toRovoEvidenceRecord(ev: Evidence): RovoEvidenceRecord {
  return {
    evidenceId: ev.id,
    title: ev.title,
    sourceReference: ev.sourceReference,
    sourceType: ev.sourceType,
    revision: ev.revision,
    status: ev.status,
    reviewDate: ev.reviewDate,
    summary: ev.summary,
    ...(ev.url ? { url: ev.url } : {}),
    ...(ev.conflictingWithIds && ev.conflictingWithIds.length > 0
      ? { conflictingWithIds: ev.conflictingWithIds }
      : {}),
  };
}

function toRovoFindingView(
  finding: ImpactFinding,
  evidenceMap: ReadonlyMap<string, Evidence>
): RovoFindingView {
  const evidenceReferences = finding.evidenceIds.map((evId) => {
    const ev = evidenceMap.get(evId);
    return ev ? `${ev.id}:${ev.sourceReference} (${ev.status})` : `${evId}:MISSING`;
  });

  return {
    findingId: finding.id,
    nodeId: finding.node.id,
    code: finding.node.code,
    name: finding.node.name,
    type: finding.node.type,
    classification: finding.classification,
    depth: finding.depth,
    relationshipPath: finding.relationshipPath,
    edgeIds: finding.edgeIds,
    alternatePathCount: finding.alternatePathCount,
    evidenceIds: finding.evidenceIds,
    evidenceReferences,
    evidenceStatus: finding.evidenceStatusSummary,
  };
}

/**
 * Explicit proposal state mapping for Rovo's approvalRequired indicator:
 * - DRAFT / PENDING_APPROVAL: awaiting human approval -> true
 * - APPROVED / PARTIALLY_CREATED / CREATED: server approval already recorded -> false
 * - REJECTED: terminal rejection, no pending approval awaited -> false
 * - FAILED: false when prior server approval remains valid for retry; true otherwise
 */
function resolveApprovalRequired(proposal: RemediationProposal): boolean {
  switch (proposal.status) {
    case 'DRAFT':
    case 'PENDING_APPROVAL':
      return true;
    case 'APPROVED':
    case 'REJECTED':
    case 'PARTIALLY_CREATED':
    case 'CREATED':
      return false;
    case 'FAILED':
      return !proposal.approvedBy;
  }
}

/**
 * Produces a privacy-minimized, read-only Rovo remediation summary.
 * Excludes reviewer account identifiers (approvedBy, rejectedBy) and
 * raw internal RemediationProposal metadata.
 */
function toRovoRemediationSummary(
  proposal: RemediationProposal | undefined
): RovoRemediationSummary | null {
  if (!proposal) return null;

  const createdJiraIssueKeys = proposal.tasks
    .map((t) => t.jiraIssueKey)
    .filter((key): key is string => Boolean(key));

  const targetProjectKey =
    proposal.targetProjectKey ?? proposal.tasks[0]?.targetProjectKey ?? null;

  return {
    proposalId: proposal.id,
    targetProjectKey,
    status: proposal.status,
    approvalRequired: resolveApprovalRequired(proposal),
    taskCount: proposal.tasks.length,
    createdJiraIssueKeys,
    tasks: proposal.tasks.map((t) => ({
      id: t.id,
      title: t.title,
      approvalState: t.approvalState,
      classification: t.classification,
      jiraIssueKey: t.jiraIssueKey,
      ...(t.jiraIssueUrl ? { jiraIssueUrl: t.jiraIssueUrl } : {}),
    })),
  };
}

function normalizeCompactIdentifier(value: string): string {
  return value.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '');
}

/**
 * Read-only Rovo contextual investigation service over persisted PARTSCOPE records.
 * Never alters graph reachability, upgrades uncertainty labels, invents evidence,
 * exposes reviewer account identifiers, writes storage, or authorizes Jira issue creation.
 */
export class RovoIntegrationService {
  constructor(
    private readonly assessmentService: AssessmentService,
    private readonly remediationService: RemediationService,
    private readonly changeService?: ChangeService
  ) {}

  private async resolveAnalyzedAssessment(queryRaw: string): Promise<Assessment> {
    const query = typeof queryRaw === 'string' ? queryRaw.trim() : '';
    if (!query || query.length > 128) {
      throw new PartscopeError('VALIDATION_ERROR', 'Valid changeId is required.');
    }

    const direct = await this.assessmentService.findAssessmentOptional(query);
    if (direct) {
      return direct;
    }

    if (!this.changeService) {
      throw new PartscopeError(
        'NOT_FOUND',
        `No analysis yet — open PARTSCOPE and run the DEMO analysis or scan a Jira project first.`,
        { status: 'NO_ANALYSIS_YET', requestedChangeId: query }
      );
    }

    const allChanges = await this.changeService.listChanges();
    const compactQuery = normalizeCompactIdentifier(query);
    const upperQuery = query.toUpperCase();

    const findMatchedWithAssessments = async (candidates: EngineeringChange[]) => {
      const pairs = await Promise.all(
        candidates.map(async (c) => ({
          change: c,
          assessment: await this.assessmentService.findAssessmentOptional(c.id),
        }))
      );
      return pairs;
    };

    // Tier 1: Compact normalized ID match (e.g. EC-P204-P204B <-> EC-P-204-P-204B)
    const idAliasCandidates = allChanges.filter(
      (c) => normalizeCompactIdentifier(c.id) === compactQuery
    );
    if (idAliasCandidates.length > 0) {
      const resolved = await findMatchedWithAssessments(idAliasCandidates);
      const analyzed = resolved.filter((r) => Boolean(r.assessment));
      if (analyzed.length === 1 && analyzed[0].assessment) {
        return analyzed[0].assessment;
      }
      if (analyzed.length > 1) {
        throw new PartscopeError(
          'CONFLICT',
          `Identifier "${query}" matched multiple analyzed engineering changes (${analyzed
            .map((a) => a.change.id)
            .join(', ')}). Specify the exact Change ID.`,
          { matchingChangeIds: analyzed.map((a) => a.change.id) }
        );
      }
    }

    // Tier 2: Unambiguous changeReference, oldComponentId, or Jira issue key match
    const refOrPartCandidates = allChanges.filter((c) => {
      const oldBare = c.oldComponentId.replace(/^JIRA-|^PART-|^JCOMP-/i, '');
      return (
        c.changeReference.toUpperCase() === upperQuery ||
        c.oldComponentId.toUpperCase() === upperQuery ||
        oldBare.toUpperCase() === upperQuery ||
        normalizeCompactIdentifier(oldBare) === compactQuery ||
        normalizeCompactIdentifier(c.changeReference) === compactQuery
      );
    });

    if (refOrPartCandidates.length > 0) {
      const resolved = await findMatchedWithAssessments(refOrPartCandidates);
      const analyzed = resolved.filter((r) => Boolean(r.assessment));
      if (analyzed.length === 1 && analyzed[0].assessment) {
        return analyzed[0].assessment;
      }
      if (analyzed.length > 1) {
        throw new PartscopeError(
          'CONFLICT',
          `Reference "${query}" is ambiguous across ${analyzed.length} analyzed changes (${analyzed
            .map((a) => a.change.id)
            .join(', ')}). Specify the exact Change ID.`,
          { matchingChangeIds: analyzed.map((a) => a.change.id) }
        );
      }
    }

    const availablePairs = await findMatchedWithAssessments(allChanges.slice(0, 10));
    const availableAnalyzedIds = availablePairs
      .filter((p) => Boolean(p.assessment))
      .map((p) => p.change.id);

    throw new PartscopeError(
      'NOT_FOUND',
      availableAnalyzedIds.length > 0
        ? `No analysis yet for "${query}" — open PARTSCOPE and run the DEMO analysis or scan a Jira project first. Available analyzed changes: ${availableAnalyzedIds.join(', ')}.`
        : 'No analysis yet — open PARTSCOPE and run the DEMO analysis or scan a Jira project first.',
      {
        status: 'NO_ANALYSIS_YET',
        requestedChangeId: query,
        availableChangeIds: availableAnalyzedIds,
      }
    );
  }

  public async getAssessmentContext(
    changeId: string
  ): Promise<RovoContextInvestigation> {
    const assessment = await this.resolveAnalyzedAssessment(changeId);
    const proposal = await this.remediationService.getLatestProposal(assessment.changeId);

    return this.buildInvestigation(assessment, proposal);
  }

  public async getEvidenceContext(
    changeId: string,
    evidenceId?: string
  ): Promise<RovoEvidenceActionResponse> {
    const resolvedAssessment = await this.resolveAnalyzedAssessment(changeId);
    const result = await this.assessmentService.getEvidence(
      resolvedAssessment.changeId,
      evidenceId ? [evidenceId] : undefined
    );

    const warnings: string[] = [];
    if (evidenceId && result.evidence.length === 0) {
      warnings.push(
        `Evidence ID "${evidenceId}" was not found in persisted assessment evidence for change "${result.changeId}".`
      );
    }

    return {
      changeId: result.changeId,
      requestedEvidenceId: evidenceId ?? null,
      evidenceFound: result.evidence.length > 0,
      evidence: result.evidence,
      gapSummary: result.gapSummary,
      warnings,
      guardrails: [...ROVO_GUARDRAILS],
    };
  }

  public async getRemediationContext(
    changeId: string
  ): Promise<RovoRemediationActionResponse> {
    const resolvedAssessment = await this.resolveAnalyzedAssessment(changeId);
    const proposal = await this.remediationService.getLatestProposal(
      resolvedAssessment.changeId
    );
    return {
      changeId: resolvedAssessment.changeId,
      remediationSummary: toRovoRemediationSummary(proposal),
      guardrails: [...ROVO_GUARDRAILS],
    };
  }

  private buildInvestigation(
    assessment: Assessment,
    proposal: RemediationProposal | undefined
  ): RovoContextInvestigation {
    const { byClassification } = assessment.summaryCounts;
    const evidenceMap = new Map<string, Evidence>(
      assessment.evidence.map((ev) => [ev.id, ev])
    );

    const evidenceSources = assessment.evidence.map(toRovoEvidenceRecord);
    const evidenceGaps = evidenceSources.filter((ev) => ev.status !== 'CURRENT');

    const allFindings = assessment.findings.map((f) =>
      toRovoFindingView(f, evidenceMap)
    );

    const affectedVehicleVariants = allFindings.filter(
      (f) => f.type === 'VEHICLE_VARIANT'
    );
    const affectedComponents = allFindings.filter(
      (f) => f.type === 'COMPONENT'
    );
    const relevantProceduresAndSpecs = allFindings.filter(
      (f) => f.type === 'SPECIFICATION' || f.type === 'VALIDATION_PROCEDURE'
    );
    const qualityInvestigations = allFindings.filter(
      (f) => f.type === 'QUALITY_INVESTIGATION'
    );

    const dependencyPaths: RovoDependencyPathView[] = assessment.findings.map(
      (f) => ({
        findingId: f.id,
        nodeId: f.node.id,
        code: f.node.code,
        classification: f.classification,
        depth: f.depth,
        relationshipPath: f.relationshipPath,
        edgeIds: f.edgeIds,
        alternatePathCount: f.alternatePathCount,
      })
    );

    const modeLabel =
      assessment.mode === 'LIVE'
        ? `[LIVE Jira project ${assessment.projectKey ?? 'UNKNOWN'}]`
        : '[DEMO seeded dataset]';

    const summary = [
      `${modeLabel} Change ${assessment.changeId}: ${assessment.summaryCounts.totalFindings} affected downstream record(s)`,
      `(${affectedVehicleVariants.length} vehicle variant(s), ${affectedComponents.length} component(s),`,
      `${relevantProceduresAndSpecs.length} spec/validation procedure(s), ${qualityInvestigations.length} quality investigation(s));`,
      `classifications: ${byClassification.CONFIRMED} CONFIRMED, ${byClassification.POTENTIAL} POTENTIAL, ${byClassification.UNKNOWN} UNKNOWN;`,
      `${evidenceGaps.length} evidence gap(s) detected requiring human review.`,
    ].join(' ');

    return {
      available: true,
      manifestConfigured: true,
      runtimeAvailabilityMode: 'JIRA_RUNTIME_BRIDGE',
      statusMessage:
        'Rovo agent and read-only GET actions are configured in manifest.yml. Rovo availability is checked by the Jira runtime (rovo.isEnabled()) and depends on tenant entitlement.',
      changeId: assessment.changeId,
      mode: assessment.mode ?? 'DEMO',
      ...(assessment.projectKey ? { projectKey: assessment.projectKey } : {}),
      summary,
      confirmedFindingsCount: byClassification.CONFIRMED,
      potentialFindingsCount: byClassification.POTENTIAL,
      unknownFindingsCount: byClassification.UNKNOWN,
      affectedVehicleVariants,
      affectedComponents,
      relevantProceduresAndSpecs,
      qualityInvestigations,
      allFindings,
      evidenceGaps,
      evidenceSources,
      dependencyPaths,
      assessmentWarnings: [...assessment.warnings],
      remediationSummary: toRovoRemediationSummary(proposal),
      guardrails: [...ROVO_GUARDRAILS],
    };
  }
}
