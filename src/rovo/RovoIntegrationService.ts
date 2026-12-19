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
import {
  HIDDEN_ITEMS_NOTE,
  LiveProjectService,
} from '../backend/services/LiveProjectService';
import { RemediationService } from '../backend/services/RemediationService';

/**
 * Forge documents a 5 MB Rovo action response limit. Bound well below 5 MB (~250 KB)
 * and cap arrays deterministically by risk priority so responses stay concise and never fail.
 */
export const ROVO_MAX_BOUND_ITEMS = 40;
export const ROVO_SAFE_RESPONSE_BYTES = 250 * 1024;

function sanitizeRovoText(raw: string | undefined, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 10 || code === 13 || code === 9) {
      cleaned += ' ';
    } else if (code >= 32 && code !== 127) {
      cleaned += raw[i];
    }
  }
  const normalized = cleaned.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, Math.max(0, maxLen - 3))}...`;
}

function formatModeLabel(mode: AnalysisDataMode, projectKey?: string): string {
  return mode === 'LIVE'
    ? `[LIVE Jira project ${projectKey ?? 'UNKNOWN'}]`
    : '[DEMO seeded dataset]';
}

function toRovoEvidenceRecord(ev: Evidence): RovoEvidenceRecord {
  return {
    evidenceId: ev.id,
    title: sanitizeRovoText(ev.title, 160),
    sourceReference: sanitizeRovoText(ev.sourceReference, 160),
    sourceType: ev.sourceType,
    revision: sanitizeRovoText(ev.revision, 64),
    status: ev.status,
    reviewDate: ev.reviewDate,
    summary: sanitizeRovoText(ev.summary, 280),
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
    code: sanitizeRovoText(finding.node.code, 64),
    name: sanitizeRovoText(finding.node.name, 160),
    type: finding.node.type,
    classification: finding.classification,
    depth: finding.depth,
    relationshipPath: finding.relationshipPath,
    edgeIds: finding.edgeIds,
    alternatePathCount: finding.alternatePathCount,
    evidenceIds: finding.evidenceIds,
    evidenceReferences,
    evidenceStatus: finding.evidenceStatusSummary,
    ...(finding.rationale ? { why: sanitizeRovoText(finding.rationale, 240) } : {}),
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

interface CanonicalDemoAliasMatch {
  canonicalChangeId: string;
  oldComponentCode: string;
  proposedComponentCode: string;
}

const THIRD_ROVO_STARTER_COMPACT = normalizeCompactIdentifier(
  'Which findings are POTENTIAL or UNKNOWN and need engineering validation?'
);

/**
 * Matches only canonical bundled DEMO dataset identifiers or the static manifest.yml
 * conversation starters. Unanalyzed LIVE project keys or arbitrary unknown IDs never
 * match here so they continue to return clean NOT_FOUND guidance.
 */
function matchCanonicalDemoColdStart(query: string): CanonicalDemoAliasMatch | null {
  const trimmed = query.trim();
  if (!trimmed) return null;

  const compact = normalizeCompactIdentifier(trimmed);

  // Explicit P-204 -> P-204B aliases, numeric 204 shorthand, and canonical starters
  if (
    compact === 'ECP204P204B' ||
    compact === 'P204' ||
    compact === '204' ||
    compact === 'COMPP204' ||
    compact === 'SCN20260419' ||
    compact === 'PCN2026204BNEW' ||
    compact === THIRD_ROVO_STARTER_COMPACT ||
    /\bEC-?P-?204-?P-?204B\b/i.test(trimmed) ||
    /\bP-?204\b/i.test(trimmed)
  ) {
    return {
      canonicalChangeId: 'EC-P-204-P-204B',
      oldComponentCode: 'P-204',
      proposedComponentCode: 'P-204B',
    };
  }

  if (
    compact === 'ECP999P999B' ||
    compact === 'P999' ||
    compact === '999' ||
    compact === 'COMPP999' ||
    compact === 'PCN2026999BNEW'
  ) {
    return {
      canonicalChangeId: 'EC-P-999-P-999B',
      oldComponentCode: 'P-999',
      proposedComponentCode: 'P-999B',
    };
  }

  return null;
}

/**
 * Read-only Rovo contextual investigation service over persisted PARTSCOPE records
 * (with strict read-only in-memory DEMO computation on cold start for canonical starters).
 * Never alters graph reachability, upgrades uncertainty labels, invents evidence,
 * exposes reviewer account identifiers, writes storage, or authorizes Jira issue creation.
 */
export class RovoIntegrationService {
  constructor(
    private readonly assessmentService: AssessmentService,
    private readonly remediationService: RemediationService,
    private readonly changeService?: ChangeService,
    private readonly liveProjectService?: LiveProjectService
  ) {}

  private createNoAccessOrNotFoundError(
    query: string,
    availableAnalyzedIds: string[] = []
  ): PartscopeError {
    return new PartscopeError(
      'NOT_FOUND',
      availableAnalyzedIds.length > 0
        ? `No analysis yet for "${query}" — open PARTSCOPE and scan a Jira project or run the DEMO analysis first. Available analyzed changes: ${availableAnalyzedIds.join(', ')}.`
        : 'No analysis yet — open PARTSCOPE and run the DEMO analysis or scan a Jira project first. Try "EC-P204-P204B" or "P-204" for the built-in DEMO example.',
      {
        status: 'NO_ANALYSIS_YET',
        requestedChangeId: query || 'LATEST',
        availableChangeIds: availableAnalyzedIds,
      }
    );
  }

  private async verifyLiveProjectAccess(
    assessment: Assessment,
    trustedAccountId?: string,
    memos?: {
      projectAccessMemo: Map<string, boolean>;
      visibilityMemo: Map<string, boolean>;
      fallbackRootIssueKey?: string;
    }
  ): Promise<void> {
    if (assessment.mode !== 'LIVE') {
      return;
    }
    const callerId = typeof trustedAccountId === 'string' ? trustedAccountId.trim() : '';
    if (!callerId || !assessment.projectKey || !this.liveProjectService) {
      // Fail closed and return the same shape as NOT_FOUND so existence is not revealed.
      throw this.createNoAccessOrNotFoundError(assessment.changeId);
    }
    const projectKey = assessment.projectKey.trim().toUpperCase();
    let projectAllowed: boolean;
    if (memos?.projectAccessMemo.has(projectKey)) {
      projectAllowed = Boolean(memos.projectAccessMemo.get(projectKey));
    } else {
      try {
        await this.liveProjectService.verifyProjectAccess(projectKey);
        projectAllowed = true;
      } catch {
        projectAllowed = false;
      }
      memos?.projectAccessMemo.set(projectKey, projectAllowed);
    }
    if (!projectAllowed) {
      throw this.createNoAccessOrNotFoundError(assessment.changeId);
    }
    if (!this.liveProjectService.hasIssueVisibilityCheck()) {
      return;
    }
    const rootKey = this.liveProjectService.resolveEffectiveRootIssueKey(
      assessment,
      memos?.fallbackRootIssueKey
    );
    if (!rootKey) {
      throw this.createNoAccessOrNotFoundError(assessment.changeId);
    }
    const checked = await this.liveProjectService.checkVisibleIssueKeys(
      [rootKey],
      undefined,
      memos?.visibilityMemo
    );
    if (!checked || !checked.has(rootKey)) {
      throw this.createNoAccessOrNotFoundError(assessment.changeId);
    }
  }

  private async canAccessAssessment(
    assessment: Assessment,
    trustedAccountId?: string,
    memos?: {
      projectAccessMemo: Map<string, boolean>;
      visibilityMemo: Map<string, boolean>;
      fallbackRootIssueKey?: string;
    }
  ): Promise<boolean> {
    try {
      await this.verifyLiveProjectAccess(assessment, trustedAccountId, memos);
      return true;
    } catch {
      return false;
    }
  }

  private async resolveAnalyzedAssessment(
    queryRaw: string,
    trustedAccountId?: string,
    memos?: {
      projectAccessMemo: Map<string, boolean>;
      visibilityMemo: Map<string, boolean>;
    }
  ): Promise<{
    assessment: Assessment;
    computedOnDemand: boolean;
    fallbackRootIssueKey?: string;
    resolutionNotes?: string[];
  }> {
    const reqMemos = memos ?? {
      projectAccessMemo: new Map<string, boolean>(),
      visibilityMemo: new Map<string, boolean>(),
    };
    const query = typeof queryRaw === 'string' ? queryRaw.trim() : '';
    if (query.length > 128) {
      throw new PartscopeError('VALIDATION_ERROR', 'Valid changeId is required.');
    }

    const isLatestRequest =
      !query || /^(latest|most\s+recent|recent|current)$/i.test(query);

    if (!isLatestRequest) {
      const direct = await this.assessmentService.findAssessmentOptional(query);
      if (direct) {
        let fallbackRootIssueKey: string | undefined;
        if (direct.mode === 'LIVE' && !direct.rootIssueKey && this.changeService) {
          try {
            const parent = await this.changeService.getChange(direct.changeId);
            fallbackRootIssueKey = parent.rootIssueKey;
          } catch {
            fallbackRootIssueKey = undefined;
          }
        }
        await this.verifyLiveProjectAccess(direct, trustedAccountId, {
          ...reqMemos,
          fallbackRootIssueKey,
        });
        return { assessment: direct, computedOnDemand: false, fallbackRootIssueKey };
      }
    }

    const allChanges = this.changeService ? await this.changeService.listChanges() : [];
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

    const sortNewestFirst = <
      T extends { change: EngineeringChange; assessment?: Assessment }
    >(
      items: T[]
    ): T[] =>
      [...items].sort((a, b) => {
        const aTime = a.assessment?.analyzedAt ?? a.change.updatedAt ?? a.change.createdAt;
        const bTime = b.assessment?.analyzedAt ?? b.change.updatedAt ?? b.change.createdAt;
        const cmp = bTime.localeCompare(aTime);
        return cmp !== 0 ? cmp : b.change.id.localeCompare(a.change.id);
      });

    if (isLatestRequest) {
      const allResolved = sortNewestFirst(
        (await findMatchedWithAssessments(allChanges)).filter((r) => Boolean(r.assessment))
      );
      const accessibleResolved = [];
      for (const item of allResolved) {
        if (
          item.assessment &&
          (await this.canAccessAssessment(item.assessment, trustedAccountId, {
            ...reqMemos,
            fallbackRootIssueKey: item.change.rootIssueKey,
          }))
        ) {
          accessibleResolved.push(item);
        }
      }
      if (accessibleResolved.length >= 1 && accessibleResolved[0].assessment) {
        const others = accessibleResolved.slice(1, 5).map((r) => r.change.id);
        return {
          assessment: accessibleResolved[0].assessment,
          computedOnDemand: false,
          fallbackRootIssueKey: accessibleResolved[0].change.rootIssueKey,
          ...(others.length > 0
            ? {
                resolutionNotes: [
                  `Resolved most recent analyzed change "${accessibleResolved[0].change.id}". Other analyzed IDs: ${others.join(', ')}.`,
                ],
              }
            : {}),
        };
      }
      throw this.createNoAccessOrNotFoundError(query || 'LATEST', []);
    }

    // Tier 1: Compact normalized ID match (e.g. EC-P204-P204B <-> EC-P-204-P-204B)
    const idAliasCandidates = allChanges.filter(
      (c) => normalizeCompactIdentifier(c.id) === compactQuery
    );
    if (idAliasCandidates.length > 0) {
      const resolved = await findMatchedWithAssessments(idAliasCandidates);
      const analyzed = resolved.filter((r) => Boolean(r.assessment));
      const accessible = [];
      for (const item of analyzed) {
        if (
          item.assessment &&
          (await this.canAccessAssessment(item.assessment, trustedAccountId, {
            ...reqMemos,
            fallbackRootIssueKey: item.change.rootIssueKey,
          }))
        ) {
          accessible.push(item);
        }
      }
      if (accessible.length === 1 && accessible[0].assessment) {
        return {
          assessment: accessible[0].assessment,
          computedOnDemand: false,
          fallbackRootIssueKey: accessible[0].change.rootIssueKey,
        };
      }
      if (accessible.length > 1) {
        throw new PartscopeError(
          'CONFLICT',
          `Identifier "${query}" matched multiple analyzed engineering changes (${accessible
            .map((a) => a.change.id)
            .join(', ')}). Specify the exact Change ID.`,
          { matchingChangeIds: accessible.map((a) => a.change.id) }
        );
      }
      if (analyzed.length > 0) {
        throw this.createNoAccessOrNotFoundError(query);
      }
    }

    // Tier 2: Unambiguous changeReference, oldComponentId, numeric part suffix, or Jira key match
    const refOrPartCandidates = allChanges.filter((c) => {
      const oldBare = c.oldComponentId.replace(/^JIRA-|^PART-|^JCOMP-/i, '');
      const numericMatches =
        /^\d{2,6}$/.test(upperQuery) &&
        oldBare.replace(/^[A-Z]+-?/i, '').toUpperCase() === upperQuery;
      return (
        c.changeReference.toUpperCase() === upperQuery ||
        c.oldComponentId.toUpperCase() === upperQuery ||
        oldBare.toUpperCase() === upperQuery ||
        normalizeCompactIdentifier(oldBare) === compactQuery ||
        normalizeCompactIdentifier(c.changeReference) === compactQuery ||
        numericMatches
      );
    });

    if (refOrPartCandidates.length > 0) {
      const resolved = await findMatchedWithAssessments(refOrPartCandidates);
      const analyzed = resolved.filter((r) => Boolean(r.assessment));
      const accessible = [];
      for (const item of analyzed) {
        if (
          item.assessment &&
          (await this.canAccessAssessment(item.assessment, trustedAccountId, {
            ...reqMemos,
            fallbackRootIssueKey: item.change.rootIssueKey,
          }))
        ) {
          accessible.push(item);
        }
      }
      if (accessible.length === 1 && accessible[0].assessment) {
        return {
          assessment: accessible[0].assessment,
          computedOnDemand: false,
          fallbackRootIssueKey: accessible[0].change.rootIssueKey,
        };
      }
      if (accessible.length > 1) {
        throw new PartscopeError(
          'CONFLICT',
          `Reference "${query}" is ambiguous across ${accessible.length} analyzed changes (${accessible
            .map((a) => a.change.id)
            .join(', ')}). Specify the exact Change ID.`,
          { matchingChangeIds: accessible.map((a) => a.change.id) }
        );
      }
      if (analyzed.length > 0) {
        throw this.createNoAccessOrNotFoundError(query);
      }
    }

    // Tier 2b: Bare Jira project key (e.g. "PSQA") -> latest analyzed change for that project
    const projectCandidates = allChanges.filter(
      (c) => (c.projectKey ?? '').toUpperCase() === upperQuery
    );
    if (projectCandidates.length > 0) {
      const projectAnalyzed = sortNewestFirst(
        (await findMatchedWithAssessments(projectCandidates)).filter((r) =>
          Boolean(r.assessment)
        )
      );
      const accessible = [];
      for (const item of projectAnalyzed) {
        if (
          item.assessment &&
          (await this.canAccessAssessment(item.assessment, trustedAccountId, {
            ...reqMemos,
            fallbackRootIssueKey: item.change.rootIssueKey,
          }))
        ) {
          accessible.push(item);
        }
      }
      if (accessible.length >= 1 && accessible[0].assessment) {
        const others = accessible.slice(1, 5).map((r) => r.change.id);
        return {
          assessment: accessible[0].assessment,
          computedOnDemand: false,
          fallbackRootIssueKey: accessible[0].change.rootIssueKey,
          ...(others.length > 0
            ? {
                resolutionNotes: [
                  `Project "${upperQuery}" has ${accessible.length} analyzed change(s); showing most recent "${accessible[0].change.id}". Other IDs: ${others.join(', ')}.`,
                ],
              }
            : {}),
        };
      }
      if (projectAnalyzed.length > 0) {
        throw this.createNoAccessOrNotFoundError(query);
      }
    }

    // Tier 2c: Jira issue key or downstream impacted part/node code inside persisted assessments
    const allAnalyzed = sortNewestFirst(
      (await findMatchedWithAssessments(allChanges)).filter((r) =>
        Boolean(r.assessment)
      )
    );
    const findingMatches = allAnalyzed.filter((pair) => {
      const asm = pair.assessment!;
      if (
        asm.rootComponentId.toUpperCase() === upperQuery ||
        normalizeCompactIdentifier(asm.rootComponentId) === compactQuery ||
        (asm.rootIssueKey ?? pair.change.rootIssueKey ?? '').toUpperCase() === upperQuery
      ) {
        return true;
      }
      return asm.findings.some(
        (f) =>
          f.node.id.toUpperCase() === upperQuery ||
          f.node.code.toUpperCase() === upperQuery ||
          String(f.node.metadata?.jiraKey ?? '').toUpperCase() === upperQuery
      );
    });
    if (findingMatches.length > 0) {
      const accessibleMatches = [];
      for (const m of findingMatches) {
        if (
          m.assessment &&
          (await this.canAccessAssessment(m.assessment, trustedAccountId, {
            ...reqMemos,
            fallbackRootIssueKey: m.change.rootIssueKey,
          }))
        ) {
          accessibleMatches.push(m);
        }
      }
      if (accessibleMatches.length === 1 && accessibleMatches[0].assessment) {
        return {
          assessment: accessibleMatches[0].assessment,
          computedOnDemand: false,
          fallbackRootIssueKey: accessibleMatches[0].change.rootIssueKey,
        };
      }
      if (accessibleMatches.length > 1) {
        throw new PartscopeError(
          'CONFLICT',
          `Issue/part key "${query}" appears in ${accessibleMatches.length} analyzed changes (${accessibleMatches
            .map((m) => m.change.id)
            .join(', ')}). Specify the exact Change ID.`,
          { matchingChangeIds: accessibleMatches.map((m) => m.change.id) }
        );
      }
      throw this.createNoAccessOrNotFoundError(query);
    }

    // Tier 3 (Cold-Start DEMO): If no saved assessment exists and request matches bundled
    // canonical DEMO identifiers / manifest conversation starters, compute read-only in memory.
    const demoColdMatch = matchCanonicalDemoColdStart(query);
    if (demoColdMatch) {
      const assessment = await this.assessmentService.computeDemoAssessmentReadOnly(
        demoColdMatch.oldComponentCode,
        demoColdMatch.proposedComponentCode,
        demoColdMatch.canonicalChangeId
      );
      return { assessment, computedOnDemand: true };
    }

    const accessibleIds: string[] = [];
    for (const p of allAnalyzed) {
      if (
        p.assessment &&
        (await this.canAccessAssessment(p.assessment, trustedAccountId, {
          ...reqMemos,
          fallbackRootIssueKey: p.change.rootIssueKey,
        }))
      ) {
        accessibleIds.push(p.change.id);
      }
      if (accessibleIds.length >= 10) break;
    }

    throw this.createNoAccessOrNotFoundError(query, accessibleIds);
  }

  public async getAssessmentContext(
    changeId: string,
    trustedAccountId?: string
  ): Promise<RovoContextInvestigation> {
    const reqMemos = {
      projectAccessMemo: new Map<string, boolean>(),
      visibilityMemo: new Map<string, boolean>(),
    };
    const resolved = await this.resolveAnalyzedAssessment(
      changeId,
      trustedAccountId,
      reqMemos
    );
    let assessment = resolved.assessment;
    let visibleKeys: Set<string> | null = null;
    const extraNotes: string[] = [...(resolved.resolutionNotes ?? [])];

    if (resolved.assessment.mode === 'LIVE') {
      if (!this.liveProjectService) {
        throw this.createNoAccessOrNotFoundError(changeId);
      }
      const auth = await this.liveProjectService.authorizeAndRedactAssessment(
        resolved.assessment,
        {
          trustedAccountId,
          requireTrustedAccountId: true,
          fallbackRootIssueKey: resolved.fallbackRootIssueKey,
          visibilityMemo: reqMemos.visibilityMemo,
        }
      );
      if (!auth.authorized) {
        throw this.createNoAccessOrNotFoundError(changeId);
      }
      assessment = auth.assessment;
      visibleKeys = auth.visibleKeys;
    }

    const rawProposal = resolved.computedOnDemand
      ? undefined
      : await this.remediationService.getLatestProposal(assessment.changeId);
    let proposal = rawProposal;

    if (rawProposal && resolved.assessment.mode === 'LIVE' && this.liveProjectService) {
      const remRedacted = await this.liveProjectService.redactRemediationProposalForCaller(
        rawProposal,
        resolved.assessment,
        visibleKeys,
        undefined,
        resolved.fallbackRootIssueKey,
        reqMemos.visibilityMemo
      );
      proposal = remRedacted.proposal;
      for (const w of remRedacted.warnings) {
        if (!extraNotes.includes(w)) extraNotes.push(w);
      }
    }

    return this.buildInvestigation(
      assessment,
      proposal,
      resolved.computedOnDemand,
      extraNotes
    );
  }

  public async getEvidenceContext(
    changeId: string,
    evidenceId?: string,
    trustedAccountId?: string
  ): Promise<RovoEvidenceActionResponse> {
    const reqMemos = {
      projectAccessMemo: new Map<string, boolean>(),
      visibilityMemo: new Map<string, boolean>(),
    };
    const resolved = await this.resolveAnalyzedAssessment(
      changeId,
      trustedAccountId,
      reqMemos
    );
    let resolvedAssessment = resolved.assessment;
    if (resolved.assessment.mode === 'LIVE') {
      if (!this.liveProjectService) {
        throw this.createNoAccessOrNotFoundError(changeId);
      }
      const auth = await this.liveProjectService.authorizeAndRedactAssessment(
        resolved.assessment,
        {
          trustedAccountId,
          requireTrustedAccountId: true,
          fallbackRootIssueKey: resolved.fallbackRootIssueKey,
          visibilityMemo: reqMemos.visibilityMemo,
        }
      );
      if (!auth.authorized) {
        throw this.createNoAccessOrNotFoundError(changeId);
      }
      resolvedAssessment = auth.assessment;
    }
    const mode: AnalysisDataMode = resolvedAssessment.mode ?? 'DEMO';
    const matchingEvidence = evidenceId
      ? resolvedAssessment.evidence.filter((ev) => ev.id === evidenceId)
      : resolvedAssessment.evidence;
    const gapSummary = this.assessmentService.summarizeEvidenceRecords(matchingEvidence);

    const warnings: string[] = [...(resolved.resolutionNotes ?? [])];
    for (const w of resolvedAssessment.warnings) {
      if (w.includes('hidden because you lack permission') && !warnings.includes(w)) {
        warnings.push(w);
      }
    }
    if (resolved.computedOnDemand) {
      warnings.push(
        'Computed on request from the bundled canonical DEMO dataset (not saved to workspace storage). Open PARTSCOPE in Jira to save an assessment or scan a live Jira project.'
      );
    }
    if (evidenceId && matchingEvidence.length === 0) {
      warnings.push(
        `Evidence ID "${evidenceId}" was not found in assessment evidence for change "${resolvedAssessment.changeId}".`
      );
    }

    const sortedEvidence = [...matchingEvidence].sort((a, b) => {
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
    const originPrefix = resolved.computedOnDemand
      ? `${modeLabel} [computed on request, not saved]`
      : modeLabel;

    const buildBoundedEvidence = (limit: number): RovoEvidenceActionResponse => {
      const bounded = sortedEvidence.slice(0, limit);
      const isTruncated = bounded.length < totalAvailableCount;
      const truncationNotice = isTruncated
        ? `Showing top ${bounded.length} of ${totalAvailableCount} evidence records ordered by gap severity (CONFLICTING > MISSING > OUTDATED > CURRENT) to remain safely within Forge payload limits.`
        : undefined;
      const hiddenNote =
        'Some items were hidden because you lack permission to view the linked Jira issue(s).';
      const hasHidden = resolvedAssessment.warnings.includes(hiddenNote);
      const liveNote =
        mode === 'LIVE'
          ? ' LIVE evidence is inferred from Jira metadata and needs human confirmation.'
          : '';
      const summary = `${originPrefix} Change ${resolvedAssessment.changeId}: ${matchingEvidence.length} matching evidence record(s) (${gapSummary.conflicting} CONFLICTING, ${gapSummary.missing} MISSING, ${gapSummary.outdated} OUTDATED, ${gapSummary.current} CURRENT).${liveNote}${hasHidden ? ` ${hiddenNote}` : ''}`;

      return {
        summary,
        changeId: resolvedAssessment.changeId,
        mode,
        ...(resolvedAssessment.projectKey
          ? { projectKey: resolvedAssessment.projectKey }
          : {}),
        requestedEvidenceId: evidenceId ?? null,
        evidenceFound: matchingEvidence.length > 0,
        evidence: bounded,
        gapSummary,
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
    changeId: string,
    trustedAccountId?: string
  ): Promise<RovoRemediationActionResponse> {
    const reqMemos = {
      projectAccessMemo: new Map<string, boolean>(),
      visibilityMemo: new Map<string, boolean>(),
    };
    const resolved = await this.resolveAnalyzedAssessment(
      changeId,
      trustedAccountId,
      reqMemos
    );
    let resolvedAssessment = resolved.assessment;
    let visibleKeys: Set<string> | null = null;
    if (resolved.assessment.mode === 'LIVE') {
      if (!this.liveProjectService) {
        throw this.createNoAccessOrNotFoundError(changeId);
      }
      const auth = await this.liveProjectService.authorizeAndRedactAssessment(
        resolved.assessment,
        {
          trustedAccountId,
          requireTrustedAccountId: true,
          fallbackRootIssueKey: resolved.fallbackRootIssueKey,
          visibilityMemo: reqMemos.visibilityMemo,
        }
      );
      if (!auth.authorized) {
        throw this.createNoAccessOrNotFoundError(changeId);
      }
      resolvedAssessment = auth.assessment;
      visibleKeys = auth.visibleKeys;
    }
    const mode: AnalysisDataMode = resolvedAssessment.mode ?? 'DEMO';
    const rawProposal = resolved.computedOnDemand
      ? undefined
      : await this.remediationService.getLatestProposal(resolvedAssessment.changeId);
    let proposal = rawProposal;
    let hasHidden = resolvedAssessment.warnings.includes(HIDDEN_ITEMS_NOTE);

    if (rawProposal && resolved.assessment.mode === 'LIVE' && this.liveProjectService) {
      const remRedacted = await this.liveProjectService.redactRemediationProposalForCaller(
        rawProposal,
        resolved.assessment,
        visibleKeys,
        undefined,
        resolved.fallbackRootIssueKey,
        reqMemos.visibilityMemo
      );
      proposal = remRedacted.proposal;
      if (remRedacted.hiddenTaskCount > 0) {
        hasHidden = true;
      }
    }
    const rawSummary = toRovoRemediationSummary(proposal);
    const remediationSummary =
      rawSummary && rawSummary.tasks.length > ROVO_MAX_BOUND_ITEMS
        ? {
            ...rawSummary,
            tasks: rawSummary.tasks.slice(0, ROVO_MAX_BOUND_ITEMS),
          }
        : rawSummary;

    const modeLabel = formatModeLabel(mode, resolvedAssessment.projectKey);
    const hiddenSuffix = hasHidden ? ` ${HIDDEN_ITEMS_NOTE}` : '';
    const summary = remediationSummary
      ? `${modeLabel} Change ${resolvedAssessment.changeId}: remediation proposal ${remediationSummary.proposalId} (${remediationSummary.status}, ${remediationSummary.taskCount} task(s), ${remediationSummary.createdJiraIssueKeys.length} Jira issue(s) created).${hiddenSuffix}`
      : resolved.computedOnDemand
        ? `${modeLabel} [computed on request, not saved] Change ${resolvedAssessment.changeId}: impact analysis computed in memory (${resolvedAssessment.summaryCounts.totalFindings} findings, ${resolvedAssessment.summaryCounts.evidenceGapCount} evidence gaps); no remediation proposal saved yet. Open PARTSCOPE in Jira to propose or approve remediation tasks.`
        : `${modeLabel} Change ${resolvedAssessment.changeId}: impact analysis exists, no visible remediation proposal available.${hiddenSuffix}`;

    return {
      summary,
      changeId: resolvedAssessment.changeId,
      mode,
      ...(resolvedAssessment.projectKey
        ? { projectKey: resolvedAssessment.projectKey }
        : {}),
      remediationSummary,
      guardrails: [...ROVO_GUARDRAILS],
    };
  }

  private buildInvestigation(
    assessment: Assessment,
    proposal: RemediationProposal | undefined,
    computedOnDemand = false,
    resolutionNotes: string[] = []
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
    const originPrefix = computedOnDemand
      ? `${modeLabel} [computed on request, not saved]`
      : modeLabel;
    const hiddenNote =
      'Some items were hidden because you lack permission to view the linked Jira issue(s).';
    const hasHidden =
      assessment.warnings.includes(hiddenNote) ||
      resolutionNotes.some((n) => n.includes('hidden because you lack permission'));
    const confirmedSummaryLabel =
      mode === 'LIVE'
        ? 'Confirmed in Jira (explicit dependency link)'
        : 'CONFIRMED';
    const liveNote =
      mode === 'LIVE'
        ? ' LIVE evidence is inferred from Jira metadata and needs human confirmation. A recorded Jira dependency relationship still needs engineering review.'
        : '';
    const summary = [
      `${originPrefix} Change ${assessment.changeId}: ${assessment.summaryCounts.totalFindings} affected downstream record(s)`,
      `(${impactSummary.vehicleVariantsAffected} vehicle variant(s), ${impactSummary.componentsAffected} component(s),`,
      `${impactSummary.specificationsAndValidationAffected} spec/validation procedure(s), ${impactSummary.qualityInvestigationsAffected} quality investigation(s));`,
      `classifications: ${byClassification.CONFIRMED} ${confirmedSummaryLabel}, ${byClassification.POTENTIAL} POTENTIAL, ${byClassification.UNKNOWN} UNKNOWN;`,
      `${impactSummary.evidenceGapCount} evidence gap(s) detected requiring human review.${liveNote}${hasHidden ? ` ${hiddenNote}` : ''}`,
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
        summary,
        changeId: assessment.changeId,
        mode,
        ...(assessment.projectKey ? { projectKey: assessment.projectKey } : {}),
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
        assessmentWarnings: [...resolutionNotes, ...assessment.warnings].slice(0, itemLimit),
        remediationSummary: toRovoRemediationSummary(proposal),
        truncated,
        totalAvailableCount,
        ...(truncationNotice ? { truncationNotice } : {}),
        guardrails: [...ROVO_GUARDRAILS],
        available: true,
        manifestConfigured: true,
        runtimeAvailabilityMode: 'JIRA_RUNTIME_BRIDGE',
        statusMessage:
          'Rovo agent and read-only GET actions are configured in manifest.yml. Rovo availability is checked by the Jira runtime (rovo.isEnabled()) and depends on tenant entitlement.',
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
