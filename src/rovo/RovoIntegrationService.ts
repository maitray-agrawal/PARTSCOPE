import { EVIDENCE_SEVERITY_RANK, ROVO_GUARDRAILS } from '../shared/constants';
import {
  buildImpactSummaryReport,
  rankFindingsByReviewPriority,
} from '../shared/impactSummary';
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
  AnalysisDataMode,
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

/**
 * Forge documents a 5 MB Rovo action response limit. Bound well below 5 MB (~250 KB)
 * and cap arrays deterministically by risk priority so responses stay concise and never fail.
 */
export const ROVO_MAX_BOUND_ITEMS = 40;
export const ROVO_SAFE_RESPONSE_BYTES = 250 * 1024;

function formatModeLabel(mode: AnalysisDataMode, projectKey?: string): string {
  return mode === 'LIVE'
    ? `[LIVE Jira project ${projectKey ?? 'UNKNOWN'}]`
    : '[DEMO seeded dataset]';
}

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

function resolveFindingCitationUrl(
  finding: ImpactFinding,
  evidenceMap: ReadonlyMap<string, Evidence>
): string | undefined {
  const metaUrl = finding.node.metadata?.url;
  if (typeof metaUrl === 'string' && metaUrl.trim()) {
    return metaUrl.trim();
  }
  for (const evId of finding.evidenceIds) {
    const ev = evidenceMap.get(evId);
    if (ev?.url && ev.url.trim()) {
      return ev.url.trim();
    }
  }
  return undefined;
}

function toRovoFindingView(
  finding: ImpactFinding,
  evidenceMap: ReadonlyMap<string, Evidence>
): RovoFindingView {
  const citationUrl = resolveFindingCitationUrl(finding, evidenceMap);
  const evidenceReferences = finding.evidenceIds.map((evId) => {
    const ev = evidenceMap.get(evId);
    if (!ev) return `${evId} · MISSING [MISSING]`;
    return `${ev.id} · ${ev.sourceReference} [${ev.status}]${ev.url ? ` (${ev.url})` : ''}`;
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
    ...(citationUrl ? { url: citationUrl } : {}),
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
    const mode: AnalysisDataMode = resolvedAssessment.mode ?? 'DEMO';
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

    const sortedEvidence = [...result.evidence].sort((a, b) => {
      const rankDiff = EVIDENCE_SEVERITY_RANK[b.status] - EVIDENCE_SEVERITY_RANK[a.status];
      return rankDiff !== 0 ? rankDiff : a.id.localeCompare(b.id);
    });
    const totalSummaryEvidence = Object.values(
      resolvedAssessment.summaryCounts.byEvidenceStatus
    ).reduce((sum, n) => sum + n, 0);
    const totalAvailableCount = evidenceId
      ? sortedEvidence.length
      : Math.max(sortedEvidence.length, totalSummaryEvidence);
    const modeLabel = formatModeLabel(mode, resolvedAssessment.projectKey);

    const buildBoundedEvidence = (limit: number): RovoEvidenceActionResponse => {
      const bounded = sortedEvidence.slice(0, limit);
      const isTruncated = bounded.length < totalAvailableCount;
      const truncationNotice = isTruncated
        ? `Showing top ${bounded.length} of ${totalAvailableCount} evidence records ordered by gap severity (CONFLICTING > MISSING > OUTDATED > CURRENT) to remain safely within Forge payload limits.`
        : undefined;
      const summary = `${modeLabel} Change ${result.changeId}: ${result.evidence.length} matching evidence record(s) (${result.gapSummary.conflicting} CONFLICTING, ${result.gapSummary.missing} MISSING, ${result.gapSummary.outdated} OUTDATED, ${result.gapSummary.current} CURRENT).`;

      return {
        changeId: result.changeId,
        mode,
        ...(resolvedAssessment.projectKey
          ? { projectKey: resolvedAssessment.projectKey }
          : {}),
        summary,
        requestedEvidenceId: evidenceId ?? null,
        evidenceFound: result.evidence.length > 0,
        evidence: bounded,
        gapSummary: result.gapSummary,
        truncated: isTruncated,
        totalAvailableCount,
        ...(truncationNotice ? { truncationNotice } : {}),
        warnings,
        guardrails: [...ROVO_GUARDRAILS],
      };
    };

    for (const limit of [ROVO_MAX_BOUND_ITEMS, 25, 15, 8, 3]) {
      const candidate = buildBoundedEvidence(limit);
      if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') <= ROVO_SAFE_RESPONSE_BYTES) {
        return candidate;
      }
    }
    return buildBoundedEvidence(3);
  }

  public async getRemediationContext(
    changeId: string
  ): Promise<RovoRemediationActionResponse> {
    const resolvedAssessment = await this.resolveAnalyzedAssessment(changeId);
    const mode: AnalysisDataMode = resolvedAssessment.mode ?? 'DEMO';
    const proposal = await this.remediationService.getLatestProposal(
      resolvedAssessment.changeId
    );
    const rawSummary = toRovoRemediationSummary(proposal);
    const remediationSummary =
      rawSummary && rawSummary.tasks.length > ROVO_MAX_BOUND_ITEMS
        ? {
            ...rawSummary,
            tasks: rawSummary.tasks.slice(0, ROVO_MAX_BOUND_ITEMS),
          }
        : rawSummary;

    const modeLabel = formatModeLabel(mode, resolvedAssessment.projectKey);
    const summary = remediationSummary
      ? `${modeLabel} Change ${resolvedAssessment.changeId}: remediation proposal ${remediationSummary.proposalId} (${remediationSummary.status}, ${remediationSummary.taskCount} task(s), ${remediationSummary.createdJiraIssueKeys.length} Jira issue(s) created).`
      : `${modeLabel} Change ${resolvedAssessment.changeId}: impact analysis exists, no remediation proposal created yet.`;

    return {
      changeId: resolvedAssessment.changeId,
      mode,
      ...(resolvedAssessment.projectKey
        ? { projectKey: resolvedAssessment.projectKey }
        : {}),
      summary,
      remediationSummary,
      guardrails: [...ROVO_GUARDRAILS],
    };
  }

  private buildInvestigation(
    assessment: Assessment,
    proposal: RemediationProposal | undefined
  ): RovoContextInvestigation {
    const { byClassification } = assessment.summaryCounts;
    const mode: AnalysisDataMode = assessment.mode ?? 'DEMO';
    const evidenceMap = new Map<string, Evidence>(
      assessment.evidence.map((ev) => [ev.id, ev])
    );

    // Order findings deterministically by risk & evidence urgency so bounded output keeps highest-risk items.
    const rankedFindings = rankFindingsByReviewPriority(assessment.findings).map(
      (entry) => entry.finding
    );
    const orderedEvidence = [...assessment.evidence].sort((a, b) => {
      const diff = EVIDENCE_SEVERITY_RANK[b.status] - EVIDENCE_SEVERITY_RANK[a.status];
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });

    const impactSummary =
      assessment.impactSummary ??
      buildImpactSummaryReport({
        findings: assessment.findings,
        evidence: assessment.evidence,
        summaryCounts: assessment.summaryCounts,
        mode,
        ...(assessment.projectKey ? { projectKey: assessment.projectKey } : {}),
      });

    const totalAvailableCount = Math.max(
      rankedFindings.length,
      assessment.summaryCounts.totalFindings
    );
    const totalEvidenceAvailable = Math.max(
      orderedEvidence.length,
      Object.values(assessment.summaryCounts.byEvidenceStatus).reduce(
        (sum, n) => sum + n,
        0
      )
    );
    const modeLabel = formatModeLabel(mode, assessment.projectKey);
    const summary = [
      `${modeLabel} Change ${assessment.changeId}: ${assessment.summaryCounts.totalFindings} affected downstream record(s)`,
      `(${impactSummary.vehicleVariantsAffected} vehicle variant(s), ${impactSummary.componentsAffected} component(s),`,
      `${impactSummary.specificationsAndValidationAffected} spec/validation procedure(s), ${impactSummary.qualityInvestigationsAffected} quality investigation(s));`,
      `classifications: ${byClassification.CONFIRMED} CONFIRMED, ${byClassification.POTENTIAL} POTENTIAL, ${byClassification.UNKNOWN} UNKNOWN;`,
      `${impactSummary.evidenceGapCount} evidence gap(s) detected requiring human review.`,
    ].join(' ');

    const buildBoundedResponse = (itemLimit: number): RovoContextInvestigation => {
      const limitedFindings = rankedFindings.slice(0, itemLimit);
      const allFindings = limitedFindings.map((f) =>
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

      const dependencyPaths: RovoDependencyPathView[] = limitedFindings.map(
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

      const evidenceSources = orderedEvidence
        .slice(0, itemLimit)
        .map(toRovoEvidenceRecord);
      const evidenceGaps = orderedEvidence
        .filter((ev) => ev.status !== 'CURRENT')
        .slice(0, itemLimit)
        .map(toRovoEvidenceRecord);

      const truncated =
        limitedFindings.length < totalAvailableCount ||
        evidenceSources.length < totalEvidenceAvailable;
      const truncationNotice = truncated
        ? `Bounded to top ${limitedFindings.length} of ${totalAvailableCount} findings and ${evidenceSources.length} of ${totalEvidenceAvailable} evidence records ranked by risk priority (CONFLICTING/MISSING/OUTDATED & UNKNOWN/POTENTIAL first) to stay cleanly inside Forge's 5 MB Rovo limit.`
        : undefined;

      return {
        available: true,
        manifestConfigured: true,
        runtimeAvailabilityMode: 'JIRA_RUNTIME_BRIDGE',
        statusMessage:
          'Rovo agent and read-only GET actions are configured in manifest.yml. Rovo availability is checked by the Jira runtime (rovo.isEnabled()) and depends on tenant entitlement.',
        changeId: assessment.changeId,
        mode,
        ...(assessment.projectKey ? { projectKey: assessment.projectKey } : {}),
        summary,
        confirmedFindingsCount: byClassification.CONFIRMED,
        potentialFindingsCount: byClassification.POTENTIAL,
        unknownFindingsCount: byClassification.UNKNOWN,
        impactSummary,
        needsHumanReviewFirst: impactSummary.needsHumanReviewFirst,
        affectedVehicleVariants,
        affectedComponents,
        relevantProceduresAndSpecs,
        qualityInvestigations,
        allFindings,
        evidenceGaps,
        evidenceSources,
        dependencyPaths,
        assessmentWarnings: [...assessment.warnings].slice(0, itemLimit),
        remediationSummary: toRovoRemediationSummary(proposal),
        truncated,
        totalAvailableCount,
        ...(truncationNotice ? { truncationNotice } : {}),
        guardrails: [...ROVO_GUARDRAILS],
      };
    };

    for (const limit of [ROVO_MAX_BOUND_ITEMS, 25, 15, 8, 3]) {
      const candidate = buildBoundedResponse(limit);
      if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') <= ROVO_SAFE_RESPONSE_BYTES) {
        return candidate;
      }
    }
    return buildBoundedResponse(3);
  }
}
