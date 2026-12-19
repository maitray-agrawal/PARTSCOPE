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
  Evidence,
  ImpactFinding,
  ImpactNode,
  ImpactNodeType,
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

  public async prepareLiveAssessmentInput(params: {
    projectKey: string;
    oldComponentId: string;
    partNumberPattern?: string;
    forceRefresh?: boolean;
    callerAccountId?: string;
  }): Promise<{
    dataset: DependencyDataset;
    rootComponent: ImpactNode;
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
      warnings: scan.response.warnings,
    };
  }

  private extractIssueKeysFromFinding(finding: ImpactFinding): string[] {
    const ISSUE_KEY_REGEX = /^[A-Z][A-Z0-9_]{0,19}-\d{1,10}$/;
    const keys = new Set<string>();
    const metaKey = finding.node.metadata?.jiraKey;
    if (typeof metaKey === 'string' && ISSUE_KEY_REGEX.test(metaKey.trim().toUpperCase())) {
      keys.add(metaKey.trim().toUpperCase());
    }
    if (ISSUE_KEY_REGEX.test(finding.node.code.trim().toUpperCase())) {
      keys.add(finding.node.code.trim().toUpperCase());
    }
    return [...keys];
  }

  private extractIssueKeysFromEvidence(ev: Evidence): string[] {
    const ISSUE_KEY_REGEX = /^[A-Z][A-Z0-9_]{0,19}-\d{1,10}$/;
    const keys = new Set<string>();
    const src = ev.sourceReference?.trim().toUpperCase() ?? '';
    if (ISSUE_KEY_REGEX.test(src)) {
      keys.add(src);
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
   * Re-verifies issue-level visibility for LIVE records via JiraClient.filterVisibleIssueKeys.
   * Drops findings and evidence tied to invisible issues, recomputes counts/summary so
   * nothing leaks through counts/titles/links, and adds a hidden-items warning note.
   */
  public async redactAssessmentForCaller(assessment: Assessment): Promise<Assessment> {
    if (assessment.mode !== 'LIVE' || !this.jiraClient.filterVisibleIssueKeys) {
      return assessment;
    }

    const keysToCheck = new Set<string>();
    for (const f of assessment.findings) {
      for (const k of this.extractIssueKeysFromFinding(f)) keysToCheck.add(k);
    }
    for (const ev of assessment.evidence) {
      for (const k of this.extractIssueKeysFromEvidence(ev)) keysToCheck.add(k);
    }
    if (keysToCheck.size === 0) return assessment;

    const visibleKeys = await this.jiraClient.filterVisibleIssueKeys([...keysToCheck], {
      deadlineMs: this.nowFn() + this.timeBudgetMs,
      nowFn: this.nowFn,
    });

    const visibleFindings = assessment.findings.filter((f) => {
      const keys = this.extractIssueKeysFromFinding(f);
      return keys.every((k) => visibleKeys.has(k));
    });
    const visibleEvidence = assessment.evidence.filter((ev) => {
      const keys = this.extractIssueKeysFromEvidence(ev);
      return keys.every((k) => visibleKeys.has(k));
    });

    const droppedFindings = assessment.findings.length - visibleFindings.length;
    const droppedEvidence = assessment.evidence.length - visibleEvidence.length;
    if (droppedFindings === 0 && droppedEvidence === 0) {
      return assessment;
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
    const hiddenNote =
      'Some items were hidden because you lack permission to view the linked Jira issue(s).';
    const warnings = assessment.warnings.includes(hiddenNote)
      ? assessment.warnings
      : [...assessment.warnings, hiddenNote];

    const impactSummary = buildImpactSummaryReport({
      findings: cleanedFindings,
      evidence: visibleEvidence,
      summaryCounts,
      mode: 'LIVE',
      ...(assessment.projectKey ? { projectKey: assessment.projectKey } : {}),
    });

    return {
      ...assessment,
      findings: cleanedFindings,
      evidence: visibleEvidence,
      summaryCounts,
      impactSummary,
      warnings,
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
      return { evidence, hiddenCount: 0, warnings: [] };
    }
    const visibleKeys = await this.jiraClient.filterVisibleIssueKeys([...keysToCheck], {
      deadlineMs: this.nowFn() + this.timeBudgetMs,
      nowFn: this.nowFn,
    });
    const visible = evidence.filter((ev) =>
      this.extractIssueKeysFromEvidence(ev).every((k) => visibleKeys.has(k))
    );
    const hiddenCount = evidence.length - visible.length;
    return {
      evidence: visible,
      hiddenCount,
      warnings:
        hiddenCount > 0
          ? ['Some items were hidden because you lack permission to view the linked Jira issue(s).']
          : [],
    };
  }
}
