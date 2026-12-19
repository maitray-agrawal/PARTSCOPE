import { createHash } from 'crypto';
import {
  DEFAULT_LIVE_MAX_DEPTH,
  DEFAULT_LIVE_MAX_ISSUES,
  DEFAULT_PART_NUMBER_REGEX,
  SAFE_OPERATION_TIME_BUDGET_MS,
} from '../../shared/constants';
import type {
  ListProjectsResponse,
  LiveJiraProjectSummary,
  ScanLiveProjectRequest,
  ScanLiveProjectResponse,
} from '../../shared/api';
import type {
  Assessment,
  AssessmentSummaryCounts,
  DependencyDataset,
  EngineeringChange,
  Evidence,
  ImpactFinding,
  ImpactNode,
  ImpactNodeType,
  RemediationProposal,
  RemediationProposalStatus,
} from '../../shared/types';
import { buildImpactSummaryReport } from '../../shared/impactSummary';
import {
  DependencyDatasetValidator,
} from '../../engine/DependencyDatasetValidator';
import {
  buildFocusedLiveDataset,
  buildLiveProjectGraph,
  compilePartNumberRegex,
  InvalidPartNumberRegexError,
  type LiveProjectGraphBundle,
} from '../../engine/LiveJiraGraphBuilder';
import { PartscopeError } from '../errors';
import type { StorageAdapter } from '../repositories/StorageAdapter';
import type { JiraClient } from './JiraIntegrationService';

const PROJECT_KEY_REGEX = /^[A-Z][A-Z0-9_]{0,19}$/;
const ISSUE_KEY_EXACT_REGEX = /^[A-Z][A-Z0-9_]{0,19}-\d{1,10}$/;
const ISSUE_KEY_PREFIX_REGEX = /^([A-Z][A-Z0-9_]{0,19}-\d{1,10})(?:\b|$)/;
export const HIDDEN_ITEMS_NOTE =
  'Some items were hidden because you lack permission to view the linked Jira issue(s).';
const LIVE_PROJECT_CACHE_PREFIX = 'live-project:';
const LIVE_CACHE_TTL_MS = 5 * 60 * 1000;
const SAFE_KVS_VALUE_MAX_BYTES = 200 * 1024;

interface StoredLiveProjectCache {
  project: LiveJiraProjectSummary;
  scannedAt: string;
  scannedAtMs: number;
  maxIssues: number;
  partNumberPattern: string;
  issueCount: number;
  truncated: boolean;
  warnings: string[];
  bundle: LiveProjectGraphBundle;
}

export interface LiveProjectScanResult {
  response: ScanLiveProjectResponse;
  bundle: LiveProjectGraphBundle;
}

function normalizeProjectKey(raw: unknown): string {
  const normalized = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!PROJECT_KEY_REGEX.test(normalized)) {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      `Invalid Jira projectKey "${normalized}". Expected 1-20 uppercase alphanumeric or underscore characters starting with A-Z.`
    );
  }
  return normalized;
}

function normalizeMaxIssues(raw: unknown): number {
  if (raw === undefined || raw === null) return DEFAULT_LIVE_MAX_ISSUES;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      'maxIssues must be a valid finite number.'
    );
  }
  return Math.max(1, Math.min(1000, Math.floor(raw)));
}

export function normalizeMaxDepth(raw: unknown): number {
  if (raw === undefined || raw === null) return DEFAULT_LIVE_MAX_DEPTH;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      'maxDepth must be a valid finite number.'
    );
  }
  return Math.max(1, Math.min(6, Math.floor(raw)));
}

function normalizePartNumberPattern(raw: unknown): string {
  if (raw === undefined || raw === null) return DEFAULT_PART_NUMBER_REGEX;
  if (typeof raw !== 'string') {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      'partNumberPattern must be a string when provided.'
    );
  }
  const trimmed = raw.trim();
  const effective = trimmed.length > 0 ? trimmed : DEFAULT_PART_NUMBER_REGEX;
  try {
    compilePartNumberRegex(effective);
  } catch (err) {
    if (err instanceof InvalidPartNumberRegexError) {
      throw new PartscopeError('VALIDATION_ERROR', err.message);
    }
    throw err;
  }
  return effective;
}

function hashCallerAccountId(callerAccountId?: string): string | null {
  const trimmed = typeof callerAccountId === 'string' ? callerAccountId.trim() : '';
  if (!trimmed) return null;
  return createHash('sha256').update(trimmed).digest('hex').slice(0, 16);
}

function getCacheKey(projectKey: string, callerHash: string): string {
  return `${LIVE_PROJECT_CACHE_PREFIX}${projectKey}:${callerHash}`;
}

/**
 * Manages live Jira project discovery, paginated issue ingestion, project-isolated
 * KVS TTL caching, and deterministic focused dependency graph construction.
 */
export class LiveProjectService {
  private readonly validator = new DependencyDatasetValidator();

  constructor(
    private readonly storage: StorageAdapter,
    private readonly jiraClient: JiraClient,
    private readonly cacheTtlMs: number = LIVE_CACHE_TTL_MS,
    private readonly nowFn: () => number = () => Date.now(),
    private readonly timeBudgetMs: number = SAFE_OPERATION_TIME_BUDGET_MS
  ) {}

  public async listAccessibleProjects(
    hostProjectKey?: string | null
  ): Promise<ListProjectsResponse> {
    if (!this.jiraClient.listProjects) {
      return {
        projects: [],
        hostProjectKey: hostProjectKey ?? null,
      };
    }

    const projects = await this.jiraClient.listProjects();
    return {
      projects,
      hostProjectKey: hostProjectKey ?? null,
    };
  }

  public async verifyProjectAccess(projectKey: string): Promise<void> {
    const normalized = normalizeProjectKey(projectKey);
    if (this.jiraClient.verifyProject) {
      await this.jiraClient.verifyProject(normalized);
    }
  }

  public async scanProject(
    request: ScanLiveProjectRequest,
    callerAccountId?: string
  ): Promise<LiveProjectScanResult> {
    const projectKey = normalizeProjectKey(request?.projectKey);
    const maxIssues = normalizeMaxIssues(request?.maxIssues);
    const partNumberPattern = normalizePartNumberPattern(request?.partNumberPattern);
    const forceRefresh = Boolean(request?.forceRefresh);
    const callerHash = hashCallerAccountId(callerAccountId);
    const cacheKey = callerHash ? getCacheKey(projectKey, callerHash) : null;

    // Re-verify caller project access on every scan (including cache hits and bypassed cache).
    const project = this.jiraClient.verifyProject
      ? await this.jiraClient.verifyProject(projectKey)
      : { id: projectKey, key: projectKey, name: projectKey };

    if (!forceRefresh && cacheKey) {
      const cached = await this.storage.get<StoredLiveProjectCache>(cacheKey);
      if (
        cached &&
        cached.project?.key === project.key &&
        cached.maxIssues === maxIssues &&
        cached.partNumberPattern === partNumberPattern &&
        Number.isFinite(cached.scannedAtMs) &&
        this.nowFn() - cached.scannedAtMs < this.cacheTtlMs
      ) {
        return {
          response: {
            project,
            scannedAt: cached.scannedAt,
            cacheHit: true,
            issueCount: cached.issueCount,
            truncated: cached.truncated,
            nodeCount: cached.bundle.dataset.nodes.length,
            dependencyCount: cached.bundle.dataset.dependencies.length,
            evidenceCount: cached.bundle.dataset.evidence.length,
            candidates: cached.bundle.candidates,
            warnings: cached.warnings,
          },
          bundle: cached.bundle,
        };
      }
    }

    if (!this.jiraClient.fetchProjectIssuesPaginated) {
      throw new PartscopeError(
        'JIRA_API_ERROR',
        'Configured Jira client does not support paginated issue scanning.'
      );
    }

    const fetchResult = await this.jiraClient.fetchProjectIssuesPaginated(
      project.key,
      {
        maxIssues,
        deadlineMs: this.nowFn() + this.timeBudgetMs,
        nowFn: this.nowFn,
      }
    );

    const nowMs = this.nowFn();
    const nowIso = new Date(nowMs).toISOString();

    let bundle: LiveProjectGraphBundle;
    try {
      bundle = buildLiveProjectGraph({
        projectKey: project.key,
        projectName: project.name,
        issues: fetchResult.issues,
        partNumberPattern,
        nowIso,
      });
    } catch (err) {
      if (err instanceof InvalidPartNumberRegexError) {
        throw new PartscopeError('VALIDATION_ERROR', err.message);
      }
      throw err;
    }

    const validation = this.validator.validate(bundle.dataset);
    if (!validation.valid) {
      throw new PartscopeError(
        'INTERNAL_ERROR',
        `Constructed live Jira graph failed validation: ${validation.errors[0]}`,
        { validation }
      );
    }

    const combinedWarnings = [
      ...new Set([...fetchResult.warnings, ...bundle.warnings]),
    ];

    const record: StoredLiveProjectCache = {
      project,
      scannedAt: nowIso,
      scannedAtMs: nowMs,
      maxIssues,
      partNumberPattern,
      issueCount: fetchResult.issues.length,
      truncated: fetchResult.truncated,
      warnings: combinedWarnings,
      bundle,
    };

    if (cacheKey) {
      try {
        const serializedBytes = Buffer.byteLength(JSON.stringify(record), 'utf8');
        if (serializedBytes <= SAFE_KVS_VALUE_MAX_BYTES) {
          await this.storage.set(cacheKey, record);
        } else {
          combinedWarnings.push(
            `Project cache omitted because serialized graph (${Math.round(
              serializedBytes / 1024
            )} KB) exceeds safe KVS per-key ceiling.`
          );
        }
      } catch {
        // Cache persistence is best-effort; never fail an active live analysis.
        combinedWarnings.push(
          'Unable to persist project scan cache in KVS; using live scan result directly.'
        );
      }
    }

    return {
      response: {
        project,
        scannedAt: nowIso,
        cacheHit: false,
        issueCount: fetchResult.issues.length,
        truncated: fetchResult.truncated,
        nodeCount: bundle.dataset.nodes.length,
        dependencyCount: bundle.dataset.dependencies.length,
        evidenceCount: bundle.dataset.evidence.length,
        candidates: bundle.candidates,
        warnings: combinedWarnings,
      },
      bundle,
    };
  }

  public resolveRootFromBundle(
    bundle: LiveProjectGraphBundle,
    projectKey: string,
    queryRaw: string
  ): ImpactNode {
    const query = typeof queryRaw === 'string' ? queryRaw.trim() : '';
    if (!query) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        'Changed component, part token, or Jira issue key is required.'
      );
    }

    const selectableNodes = bundle.dataset.nodes.filter(
      (n) => n.metadata?.source !== 'UNRESOLVED_JIRA_LINK'
    );

    const exactId = selectableNodes.find((n) => n.id === query);
    if (exactId) return exactId;

    const upper = query.toUpperCase();
    const matches = selectableNodes.filter(
      (n) => n.id.toUpperCase() === upper || n.code.toUpperCase() === upper
    );

    if (matches.length === 0) {
      throw new PartscopeError(
        'NOT_FOUND',
        `Part or issue "${query}" was not found in Jira project "${projectKey}".`,
        { projectKey, query }
      );
    }

    if (matches.length > 1) {
      throw new PartscopeError(
        'CONFLICT',
        `Identifier "${query}" matched ${matches.length} items in "${projectKey}" (${matches
          .map((m) => `${m.id} [${m.code}]`)
          .join(', ')}). Select a specific item ID.`,
        {
          projectKey,
          query,
          matchedNodeIds: matches.map((m) => m.id),
        }
      );
    }

    return matches[0];
  }

  public hasIssueVisibilityCheck(): boolean {
    return Boolean(this.jiraClient.filterVisibleIssueKeys);
  }

  /**
   * Resolves the authoritative Jira issue key backing a LIVE root node (supports
   * JIRA_ISSUE nodes directly, plus PART_TOKEN / JIRA_COMPONENT candidate nodes).
   */
  public resolveRootIssueKeyFromBundle(
    bundle: LiveProjectGraphBundle,
    rootNode: ImpactNode
  ): string | undefined {
    const metaKey = rootNode.metadata?.jiraKey;
    if (typeof metaKey === 'string' && ISSUE_KEY_EXACT_REGEX.test(metaKey.trim().toUpperCase())) {
      return metaKey.trim().toUpperCase();
    }
    const direct = this.extractRootJiraIssueKey(rootNode.id);
    if (direct) return direct;

    const candidate = bundle.candidates.find(
      (c) =>
        (c.id === rootNode.id || c.code.toUpperCase() === rootNode.code.toUpperCase()) &&
        typeof c.issueKey === 'string' &&
        ISSUE_KEY_EXACT_REGEX.test(c.issueKey.trim().toUpperCase())
    );
    if (candidate?.issueKey) {
      return candidate.issueKey.trim().toUpperCase();
    }

    const linkedKeys: string[] = [];
    for (const dep of bundle.dataset.dependencies) {
      if (dep.sourceId !== rootNode.id) continue;
      const targetKey = this.extractRootJiraIssueKey(dep.targetId);
      if (targetKey && bundle.issuesByKey[targetKey]) {
        linkedKeys.push(targetKey);
      }
    }
    linkedKeys.sort();
    return linkedKeys[0];
  }

  public resolveEffectiveRootIssueKey(
    record: { rootIssueKey?: string; rootComponentId?: string; oldComponentId?: string },
    fallbackRootIssueKey?: string
  ): string | null {
    const candidates = [
      record.rootIssueKey,
      fallbackRootIssueKey,
      record.rootComponentId,
      record.oldComponentId,
    ];
    for (const raw of candidates) {
      const key = this.extractRootJiraIssueKey(raw);
      if (key) return key;
    }
    return null;
  }

  public async prepareLiveAssessmentInput(params: {
    projectKey: string;
    oldComponentId: string;
    partNumberPattern?: string;
    forceRefresh?: boolean;
    callerAccountId?: string;
  }): Promise<{
    dataset: DependencyDataset;
    rootComponent: ImpactNode;
    rootIssueKey?: string;
    warnings: string[];
  }> {
    const scan = await this.scanProject(
      {
        projectKey: params.projectKey,
        partNumberPattern: params.partNumberPattern,
        forceRefresh: params.forceRefresh,
      },
      params.callerAccountId
    );

    const rootComponent = this.resolveRootFromBundle(
      scan.bundle,
      scan.response.project.key,
      params.oldComponentId
    );
    const rootIssueKey = this.resolveRootIssueKeyFromBundle(scan.bundle, rootComponent);

    const focusedDataset = buildFocusedLiveDataset(
      scan.bundle,
      rootComponent.id,
      new Date(this.nowFn()).toISOString()
    );

    const validation = this.validator.validate(focusedDataset);
    if (!validation.valid) {
      throw new PartscopeError(
        'INTERNAL_ERROR',
        `Focused live dataset validation failed: ${validation.errors[0]}`
      );
    }

    return {
      dataset: focusedDataset,
      rootComponent,
      ...(rootIssueKey ? { rootIssueKey } : {}),
      warnings: scan.response.warnings,
    };
  }

  public extractRootJiraIssueKey(rootComponentId?: string | null): string | null {
    if (typeof rootComponentId !== 'string') return null;
    const trimmed = rootComponentId.trim().toUpperCase();
    if (!trimmed) return null;
    const stripped = trimmed.startsWith('JIRA-') ? trimmed.slice(5) : trimmed;
    return ISSUE_KEY_EXACT_REGEX.test(stripped) ? stripped : null;
  }

  private extractIssueKeysFromFinding(finding: ImpactFinding): string[] {
    const keys = new Set<string>();
    const metaKey = finding.node.metadata?.jiraKey;
    if (typeof metaKey === 'string' && ISSUE_KEY_EXACT_REGEX.test(metaKey.trim().toUpperCase())) {
      keys.add(metaKey.trim().toUpperCase());
    }
    const sourceIssueKeys = finding.node.metadata?.sourceIssueKeys;
    if (typeof sourceIssueKeys === 'string' && sourceIssueKeys.trim()) {
      for (const raw of sourceIssueKeys.split(',')) {
        const norm = raw.trim().toUpperCase();
        if (ISSUE_KEY_EXACT_REGEX.test(norm)) {
          keys.add(norm);
        }
      }
    }
    const source = finding.node.metadata?.source;
    const isDerivedNode = source === 'PART_TOKEN' || source === 'JIRA_COMPONENT';
    if (!isDerivedNode) {
      const codeKey = finding.node.code.trim().toUpperCase();
      if (ISSUE_KEY_EXACT_REGEX.test(codeKey)) {
        keys.add(codeKey);
      }
    }
    const idRoot = this.extractRootJiraIssueKey(finding.node.id);
    if (idRoot) {
      keys.add(idRoot);
    }
    for (const hop of finding.relationshipPath ?? []) {
      const hopKey = this.extractRootJiraIssueKey(hop);
      if (hopKey) {
        keys.add(hopKey);
      }
    }
    return [...keys];
  }

  private extractIssueKeysFromEvidence(ev: Evidence): string[] {
    const keys = new Set<string>();
    const src = ev.sourceReference?.trim().toUpperCase() ?? '';
    const srcMatch = src.match(ISSUE_KEY_PREFIX_REGEX);
    if (srcMatch?.[1]) {
      keys.add(srcMatch[1]);
    }
    const evIdUpper = ev.id.trim().toUpperCase();
    if (evIdUpper.startsWith('EV-JIRA-')) {
      const k = evIdUpper.slice('EV-JIRA-'.length);
      if (ISSUE_KEY_EXACT_REGEX.test(k)) keys.add(k);
    } else if (evIdUpper.startsWith('EV-UNRES-')) {
      const k = evIdUpper.slice('EV-UNRES-'.length);
      if (ISSUE_KEY_EXACT_REGEX.test(k)) keys.add(k);
    }
    if (typeof ev.url === 'string') {
      const match = ev.url.match(/\/browse\/([A-Z][A-Z0-9_]{0,19}-\d{1,10})(?:[/?#]|$)/i);
      if (match?.[1]) {
        keys.add(match[1].toUpperCase());
      }
    }
    return [...keys];
  }

  /**
   * Calls JiraClient.filterVisibleIssueKeys failing closed on timeout, error, or malformed response.
   * Returns null ONLY when the configured JiraClient has no filterVisibleIssueKeys implementation.
   */
  public async checkVisibleIssueKeys(
    issueKeys: readonly string[],
    deadlineMs?: number,
    requestMemo?: Map<string, boolean>
  ): Promise<Set<string> | null> {
    if (!this.jiraClient.filterVisibleIssueKeys) {
      return null;
    }
    const unique = [
      ...new Set(
        issueKeys
          .map((k) => (typeof k === 'string' ? k.trim().toUpperCase() : ''))
          .filter((k) => ISSUE_KEY_EXACT_REGEX.test(k))
      ),
    ];
    if (unique.length === 0) return new Set<string>();

    const visible = new Set<string>();
    const toFetch: string[] = [];
    for (const k of unique) {
      if (requestMemo?.has(k)) {
        if (requestMemo.get(k)) visible.add(k);
      } else {
        toFetch.push(k);
      }
    }
    if (toFetch.length === 0) return visible;

    const effectiveDeadline = deadlineMs ?? this.nowFn() + this.timeBudgetMs;
    if (this.nowFn() >= effectiveDeadline) {
      return visible;
    }
    try {
      const result = await this.jiraClient.filterVisibleIssueKeys(toFetch, {
        deadlineMs: effectiveDeadline,
        nowFn: this.nowFn,
      });
      if (!(result instanceof Set)) {
        return visible;
      }
      const fetchedVisible = new Set(
        [...result]
          .filter((k): k is string => typeof k === 'string')
          .map((k) => k.trim().toUpperCase())
          .filter((k) => ISSUE_KEY_EXACT_REGEX.test(k))
      );
      for (const k of toFetch) {
        const ok = fetchedVisible.has(k);
        requestMemo?.set(k, ok);
        if (ok) visible.add(k);
      }
      return visible;
    } catch {
      return visible;
    }
  }

  /**
   * Verifies caller identity, Jira project access, and authoritative root issue visibility
   * for a single LIVE EngineeringChange. Fails closed if any check is missing, unmappable, or fails.
   */
  public async isLiveChangeAuthorized(
    change: EngineeringChange,
    trustedAccountId?: string,
    options?: {
      projectAccessMemo?: Map<string, boolean>;
      visibilityMemo?: Map<string, boolean>;
      deadlineMs?: number;
    }
  ): Promise<boolean> {
    if (change.mode !== 'LIVE') return true;
    const callerId = typeof trustedAccountId === 'string' ? trustedAccountId.trim() : '';
    if (!callerId || !change.projectKey) return false;

    const projectKey = change.projectKey.trim().toUpperCase();
    const memo = options?.projectAccessMemo;
    let projectAllowed: boolean;
    if (memo?.has(projectKey)) {
      projectAllowed = Boolean(memo.get(projectKey));
    } else {
      try {
        await this.verifyProjectAccess(projectKey);
        projectAllowed = true;
      } catch {
        projectAllowed = false;
      }
      memo?.set(projectKey, projectAllowed);
    }
    if (!projectAllowed) return false;

    if (!this.jiraClient.filterVisibleIssueKeys) {
      return true;
    }
    const rootKey = this.resolveEffectiveRootIssueKey(change);
    if (!rootKey) return false;

    const visibleKeys = await this.checkVisibleIssueKeys(
      [rootKey],
      options?.deadlineMs,
      options?.visibilityMemo
    );
    return Boolean(visibleKeys && visibleKeys.has(rootKey));
  }

  /**
   * Filters a mixed DEMO/LIVE list of EngineeringChanges using memoized project checks
   * and a single batched root-issue visibility check bounded by the operation time budget.
   */
  public async filterAuthorizedChanges(
    changes: readonly EngineeringChange[],
    trustedAccountId?: string
  ): Promise<EngineeringChange[]> {
    const deadlineMs = this.nowFn() + this.timeBudgetMs;
    const callerId = typeof trustedAccountId === 'string' ? trustedAccountId.trim() : '';
    const projectMemo = new Map<string, boolean>();
    const projectAuthorizedLive: Array<{ change: EngineeringChange; rootKey: string }> = [];
    const results: EngineeringChange[] = [];

    for (const change of changes) {
      if (change.mode !== 'LIVE') {
        results.push(change);
        continue;
      }
      if (!callerId || !change.projectKey) continue;
      if (this.nowFn() >= deadlineMs) continue;

      const projectKey = change.projectKey.trim().toUpperCase();
      let projectAllowed: boolean;
      if (projectMemo.has(projectKey)) {
        projectAllowed = Boolean(projectMemo.get(projectKey));
      } else {
        try {
          await this.verifyProjectAccess(projectKey);
          projectAllowed = true;
        } catch {
          projectAllowed = false;
        }
        projectMemo.set(projectKey, projectAllowed);
      }
      if (!projectAllowed) continue;

      if (!this.jiraClient.filterVisibleIssueKeys) {
        results.push(change);
        continue;
      }
      const rootKey = this.resolveEffectiveRootIssueKey(change);
      if (!rootKey) continue;
      projectAuthorizedLive.push({ change, rootKey });
    }

    if (projectAuthorizedLive.length > 0) {
      const visibleRoots = await this.checkVisibleIssueKeys(
        projectAuthorizedLive.map((item) => item.rootKey),
        deadlineMs
      );
      if (visibleRoots) {
        for (const item of projectAuthorizedLive) {
          if (visibleRoots.has(item.rootKey)) {
            results.push(item.change);
          }
        }
      }
    }

    // Preserve original ordering from changeService.listChanges()
    const allowedIds = new Set(results.map((c) => c.id));
    return changes.filter((c) => allowedIds.has(c.id));
  }

  /**
   * Re-verifies LIVE root issue, finding, evidence, and created Jira key visibility.
   * Returns `authorized: false` when the root issue is unmappable, inaccessible, or fails verification.
   */
  public async authorizeAndRedactAssessment(
    assessment: Assessment,
    options?: {
      trustedAccountId?: string;
      requireTrustedAccountId?: boolean;
      fallbackRootIssueKey?: string;
      visibilityMemo?: Map<string, boolean>;
      deadlineMs?: number;
    }
  ): Promise<{
    authorized: boolean;
    assessment: Assessment;
    visibleKeys: Set<string> | null;
    hiddenCount: number;
  }> {
    if (assessment.mode !== 'LIVE') {
      return { authorized: true, assessment, visibleKeys: null, hiddenCount: 0 };
    }
    if (options?.requireTrustedAccountId) {
      const callerId =
        typeof options.trustedAccountId === 'string'
          ? options.trustedAccountId.trim()
          : '';
      if (!callerId) {
        return {
          authorized: false,
          assessment,
          visibleKeys: new Set<string>(),
          hiddenCount: assessment.findings.length + assessment.evidence.length,
        };
      }
    }
    if (!this.jiraClient.filterVisibleIssueKeys) {
      return { authorized: true, assessment, visibleKeys: null, hiddenCount: 0 };
    }

    const rootKey = this.resolveEffectiveRootIssueKey(
      assessment,
      options?.fallbackRootIssueKey
    );
    if (!rootKey) {
      return {
        authorized: false,
        assessment,
        visibleKeys: new Set<string>(),
        hiddenCount: assessment.findings.length + assessment.evidence.length + 1,
      };
    }

    const keysToCheck = new Set<string>([rootKey]);
    for (const f of assessment.findings) {
      for (const k of this.extractIssueKeysFromFinding(f)) keysToCheck.add(k);
    }
    for (const ev of assessment.evidence) {
      for (const k of this.extractIssueKeysFromEvidence(ev)) keysToCheck.add(k);
    }
    for (const createdKey of assessment.createdJiraIssueKeys ?? []) {
      const norm = createdKey.trim().toUpperCase();
      if (ISSUE_KEY_EXACT_REGEX.test(norm)) keysToCheck.add(norm);
    }

    const visibleKeys = await this.checkVisibleIssueKeys(
      [...keysToCheck],
      options?.deadlineMs,
      options?.visibilityMemo
    );
    if (!visibleKeys || !visibleKeys.has(rootKey)) {
      return {
        authorized: false,
        assessment,
        visibleKeys: visibleKeys ?? new Set<string>(),
        hiddenCount: assessment.findings.length + assessment.evidence.length + 1,
      };
    }

    // Explicit fail-closed unmapped-record policy:
    // - A LIVE finding is visible ONLY when at least one authoritative Jira issue key
    //   (direct jiraKey, path hop, or derived node sourceIssueKeys) is extracted AND all are visible.
    // - A LIVE evidence record is visible ONLY when at least one Jira issue key is extracted
    //   AND all are visible. Empty key sets never pass implicitly.
    const visibleFindings = assessment.findings.filter((f) => {
      const keys = this.extractIssueKeysFromFinding(f);
      return keys.length > 0 && keys.every((k) => visibleKeys.has(k));
    });
    const visibleEvidence = assessment.evidence.filter((ev) => {
      const keys = this.extractIssueKeysFromEvidence(ev);
      return keys.length > 0 && keys.every((k) => visibleKeys.has(k));
    });
    const visibleCreatedKeys = (assessment.createdJiraIssueKeys ?? []).filter((k) =>
      visibleKeys.has(k.trim().toUpperCase())
    );

    const droppedFindings = assessment.findings.length - visibleFindings.length;
    const droppedEvidence = assessment.evidence.length - visibleEvidence.length;
    const droppedCreated =
      (assessment.createdJiraIssueKeys?.length ?? 0) - visibleCreatedKeys.length;
    const hiddenCount = droppedFindings + droppedEvidence + droppedCreated;
    if (hiddenCount === 0) {
      return { authorized: true, assessment, visibleKeys, hiddenCount: 0 };
    }

    const visibleEvidenceIdSet = new Set(visibleEvidence.map((ev) => ev.id));
    const cleanedFindings = visibleFindings.map((f) => {
      const filteredEvIds = f.evidenceIds.filter((id) => visibleEvidenceIdSet.has(id));
      return filteredEvIds.length === f.evidenceIds.length
        ? f
        : { ...f, evidenceIds: filteredEvIds };
    });

    const byNodeType: Record<ImpactNodeType, number> = {
      COMPONENT: 0,
      VEHICLE_VARIANT: 0,
      SPECIFICATION: 0,
      VALIDATION_PROCEDURE: 0,
      QUALITY_INVESTIGATION: 0,
    };
    const byClassification = { CONFIRMED: 0, POTENTIAL: 0, UNKNOWN: 0 };
    for (const f of cleanedFindings) {
      byNodeType[f.node.type] += 1;
      byClassification[f.classification] += 1;
    }
    const byEvidenceStatus = { CURRENT: 0, OUTDATED: 0, MISSING: 0, CONFLICTING: 0 };
    for (const ev of visibleEvidence) {
      byEvidenceStatus[ev.status] += 1;
    }
    const summaryCounts: AssessmentSummaryCounts = {
      totalFindings: cleanedFindings.length,
      byNodeType,
      byClassification,
      byEvidenceStatus,
      evidenceGapCount:
        byEvidenceStatus.OUTDATED +
        byEvidenceStatus.MISSING +
        byEvidenceStatus.CONFLICTING,
    };
    const warnings = assessment.warnings.includes(HIDDEN_ITEMS_NOTE)
      ? assessment.warnings
      : [...assessment.warnings, HIDDEN_ITEMS_NOTE];

    const impactSummary = buildImpactSummaryReport({
      findings: cleanedFindings,
      evidence: visibleEvidence,
      summaryCounts,
      mode: 'LIVE',
      ...(assessment.projectKey ? { projectKey: assessment.projectKey } : {}),
    });

    return {
      authorized: true,
      visibleKeys,
      hiddenCount,
      assessment: {
        ...assessment,
        findings: cleanedFindings,
        evidence: visibleEvidence,
        createdJiraIssueKeys: visibleCreatedKeys,
        summaryCounts,
        impactSummary,
        warnings,
      },
    };
  }

  public async redactAssessmentForCaller(assessment: Assessment): Promise<Assessment> {
    const res = await this.authorizeAndRedactAssessment(assessment);
    return res.assessment;
  }

  /**
   * Filters a LIVE RemediationProposal task-by-task using persisted finding/evidence links
   * and created Jira issue keys. Fails closed if any linked source is missing, unmappable,
   * or inaccessible, and returns `proposal: null` when zero tasks remain visible.
   */
  public async redactRemediationProposalForCaller(
    proposal: RemediationProposal | undefined,
    rawAssessment: Assessment,
    precheckedVisibleKeys?: Set<string> | null,
    deadlineMs?: number,
    fallbackRootIssueKey?: string,
    visibilityMemo?: Map<string, boolean>
  ): Promise<{
    proposal: RemediationProposal | undefined;
    hiddenTaskCount: number;
    warnings: string[];
  }> {
    if (
      !proposal ||
      rawAssessment.mode !== 'LIVE' ||
      !this.jiraClient.filterVisibleIssueKeys
    ) {
      return { proposal, hiddenTaskCount: 0, warnings: [] };
    }

    const rootKey = this.resolveEffectiveRootIssueKey(
      rawAssessment,
      fallbackRootIssueKey
    );
    if (!rootKey) {
      return {
        proposal: undefined,
        hiddenTaskCount: proposal.tasks.length,
        warnings: [HIDDEN_ITEMS_NOTE],
      };
    }

    const findingMap = new Map(rawAssessment.findings.map((f) => [f.id, f]));
    const evidenceMap = new Map(rawAssessment.evidence.map((e) => [e.id, e]));

    const keysNeeded = new Set<string>([rootKey]);
    const taskKeyRequirements = proposal.tasks.map((task) => {
      const taskKeys = new Set<string>();
      let unmappable = false;

      if (
        task.linkedFindingIds.length === 0 &&
        task.linkedEvidenceIds.length === 0 &&
        !task.jiraIssueKey
      ) {
        unmappable = true;
      }

      for (const fId of task.linkedFindingIds) {
        const finding = findingMap.get(fId);
        if (!finding) {
          unmappable = true;
          continue;
        }
        const fKeys = this.extractIssueKeysFromFinding(finding);
        if (fKeys.length === 0) {
          unmappable = true;
          continue;
        }
        for (const k of fKeys) {
          taskKeys.add(k);
          keysNeeded.add(k);
        }
      }

      for (const evId of task.linkedEvidenceIds) {
        const ev = evidenceMap.get(evId);
        if (!ev) {
          unmappable = true;
          continue;
        }
        const eKeys = this.extractIssueKeysFromEvidence(ev);
        if (eKeys.length === 0) {
          unmappable = true;
          continue;
        }
        for (const k of eKeys) {
          taskKeys.add(k);
          keysNeeded.add(k);
        }
      }

      if (task.jiraIssueKey) {
        const normKey = task.jiraIssueKey.trim().toUpperCase();
        if (!ISSUE_KEY_EXACT_REGEX.test(normKey)) {
          unmappable = true;
        } else {
          taskKeys.add(normKey);
          keysNeeded.add(normKey);
        }
      }

      return { task, taskKeys, unmappable };
    });

    const missingFromPrecheck = precheckedVisibleKeys
      ? [...keysNeeded].filter((k) => !precheckedVisibleKeys.has(k))
      : [...keysNeeded];

    let visibleKeys: Set<string>;
    if (precheckedVisibleKeys && missingFromPrecheck.length === 0) {
      visibleKeys = precheckedVisibleKeys;
    } else if (precheckedVisibleKeys) {
      const checked = await this.checkVisibleIssueKeys(
        missingFromPrecheck,
        deadlineMs,
        visibilityMemo
      );
      visibleKeys = new Set<string>([
        ...precheckedVisibleKeys,
        ...(checked ?? []),
      ]);
    } else {
      visibleKeys =
        (await this.checkVisibleIssueKeys([...keysNeeded], deadlineMs, visibilityMemo)) ??
        new Set<string>();
    }

    if (!visibleKeys.has(rootKey)) {
      return {
        proposal: undefined,
        hiddenTaskCount: proposal.tasks.length,
        warnings: [HIDDEN_ITEMS_NOTE],
      };
    }

    const visibleTasks = taskKeyRequirements
      .filter(
        ({ taskKeys, unmappable }) =>
          !unmappable &&
          taskKeys.size > 0 &&
          [...taskKeys].every((k) => visibleKeys.has(k))
      )
      .map(({ task }) => task);

    const hiddenTaskCount = proposal.tasks.length - visibleTasks.length;
    if (visibleTasks.length === 0) {
      return {
        proposal: undefined,
        hiddenTaskCount,
        warnings: hiddenTaskCount > 0 ? [HIDDEN_ITEMS_NOTE] : [],
      };
    }

    if (hiddenTaskCount === 0) {
      return { proposal, hiddenTaskCount: 0, warnings: [] };
    }

    // Recompute status from visible tasks only so hidden task outcomes never leak.
    const createdCount = visibleTasks.filter((t) => t.approvalState === 'CREATED').length;
    const failedCount = visibleTasks.filter((t) => t.approvalState === 'FAILED').length;
    const rejectedCount = visibleTasks.filter(
      (t) => t.approvalState === 'REJECTED'
    ).length;
    const approvedCount = visibleTasks.filter(
      (t) => t.approvalState === 'APPROVED'
    ).length;
    let status: RemediationProposalStatus = 'PENDING_APPROVAL';
    if (rejectedCount === visibleTasks.length) {
      status = 'REJECTED';
    } else if (createdCount > 0 && createdCount === visibleTasks.length - rejectedCount) {
      status = 'CREATED';
    } else if (createdCount > 0) {
      status = 'PARTIALLY_CREATED';
    } else if (failedCount > 0) {
      status = 'FAILED';
    } else if (approvedCount > 0) {
      status = 'APPROVED';
    }

    return {
      proposal: {
        ...proposal,
        status,
        tasks: visibleTasks,
      },
      hiddenTaskCount,
      warnings: [HIDDEN_ITEMS_NOTE],
    };
  }

  public async redactEvidenceForCaller(
    evidence: Evidence[]
  ): Promise<{ evidence: Evidence[]; hiddenCount: number; warnings: string[] }> {
    if (!this.jiraClient.filterVisibleIssueKeys || evidence.length === 0) {
      return { evidence, hiddenCount: 0, warnings: [] };
    }
    const keysToCheck = new Set<string>();
    for (const ev of evidence) {
      for (const k of this.extractIssueKeysFromEvidence(ev)) keysToCheck.add(k);
    }
    if (keysToCheck.size === 0) {
      return { evidence: [], hiddenCount: evidence.length, warnings: [HIDDEN_ITEMS_NOTE] };
    }
    const visibleKeys =
      (await this.checkVisibleIssueKeys([...keysToCheck])) ?? new Set<string>();
    const visible = evidence.filter((ev) => {
      const keys = this.extractIssueKeysFromEvidence(ev);
      return keys.length > 0 && keys.every((k) => visibleKeys.has(k));
    });
    const hiddenCount = evidence.length - visible.length;
    return {
      evidence: visible,
      hiddenCount,
      warnings: hiddenCount > 0 ? [HIDDEN_ITEMS_NOTE] : [],
    };
  }
}
