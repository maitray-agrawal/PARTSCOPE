import api, { route } from '@forge/api';
import type { JiraIssueLinkRecord, JiraIssueRecord } from '../../engine/LiveJiraGraphBuilder';
import { SAFE_OPERATION_TIME_BUDGET_MS } from '../../shared/constants';
import { PartscopeError } from '../errors';

export interface CreateJiraIssueInput {
  projectKey: string;
  summary: string;
  description: string;
  issueType: string;
  issueTypeId?: string;
  priority?: 'Highest' | 'High' | 'Medium' | 'Low';
  labels?: string[];
}

export interface CreatedJiraIssue {
  key: string;
  id: string;
  url: string | null;
}

export interface JiraIssueMatch {
  id: string;
  key: string;
  summary?: string;
  projectKey: string;
  labels: string[];
  url?: string | null;
}

export interface JiraProjectIssueTypeSummary {
  id: string;
  name: string;
  subtask: boolean;
  hierarchyLevel?: number;
}

export interface JiraProjectSummary {
  id: string;
  key: string;
  name: string;
  issueTypes?: JiraProjectIssueTypeSummary[];
}

export interface JiraProjectIssuesFetchResult {
  issues: JiraIssueRecord[];
  truncated: boolean;
  warnings: string[];
  pagesFetched: number;
}

export interface JiraIssueLinkTypeSummary {
  id: string;
  name: string;
  inward: string;
  outward: string;
}

export interface JiraClient {
  createIssue(input: CreateJiraIssueInput): Promise<CreatedJiraIssue>;
  findIssuesByLabel(
    projectKey: string,
    label: string,
    maxResults?: number
  ): Promise<JiraIssueMatch[]>;
  verifyProject?(projectKey: string): Promise<JiraProjectSummary>;
  listProjectIssueTypes?(projectKey: string): Promise<JiraProjectIssueTypeSummary[]>;
  listProjects?(maxProjects?: number): Promise<JiraProjectSummary[]>;
  fetchProjectIssuesPaginated?(
    projectKey: string,
    options?: { maxIssues?: number; deadlineMs?: number; nowFn?: () => number }
  ): Promise<JiraProjectIssuesFetchResult>;
  filterVisibleIssueKeys?(
    issueKeys: string[],
    options?: {
      deadlineMs?: number;
      nowFn?: () => number;
      perRequestTimeoutMs?: number;
    }
  ): Promise<Set<string>>;
  listIssueLinkTypes?(): Promise<JiraIssueLinkTypeSummary[]>;
  createIssueLink?(input: {
    typeName: string;
    inwardIssueKey: string;
    outwardIssueKey: string;
  }): Promise<void>;
}

export type JiraResponseHeaders =
  | { get(name: string): string | null }
  | Record<string, string | undefined>;

export interface JiraHttpResponse {
  ok: boolean;
  status: number;
  headers?: JiraResponseHeaders;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export type JiraRequestExecutor = (
  path: ReturnType<typeof route>,
  init: {
    method: 'GET' | 'POST';
    headers: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  }
) => Promise<JiraHttpResponse>;

export interface JiraIntegrationOptions {
  delayFn?: (ms: number) => Promise<void>;
  maxRetries?: number;
  baseRetryDelayMs?: number;
  perRequestTimeoutMs?: number;
}

const PROJECT_KEY_REGEX = /^[A-Z][A-Z0-9_]{0,19}$/;
const CORRELATION_LABEL_REGEX = /^[a-z0-9][a-z0-9_-]{0,254}$/;
const ALLOWED_ISSUE_TYPES = new Set(['Task', 'Bug', 'Story']);
const MAX_SUMMARY_LENGTH = 255;
const MAX_DESCRIPTION_LENGTH = 30000;
const MAX_ERROR_SNIPPET_LENGTH = 500;
const SEARCH_MAX_RESULTS = 10;
const LIVE_ISSUE_PAGE_SIZE = 100;
const DEFAULT_MAX_LIVE_ISSUES = 500;
const MAX_ALLOWED_LIVE_ISSUES = 1000;
const DEFAULT_MAX_PROJECTS = 100;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BASE_RETRY_DELAY_MS = 250;
const MAX_RETRY_WAIT_MS = 5000;
const DEFAULT_VISIBILITY_TIMEOUT_MS = 4_000;

interface RequestControlOptions {
  timeoutMs?: number;
  deadlineMs?: number;
  nowFn?: () => number;
}

class RequestTimeoutError extends Error {
  constructor(label: string, timeoutMs: number) {
    super(`Timed out after ${timeoutMs}ms ${label}.`);
    this.name = 'RequestTimeoutError';
  }
}

async function runWithTimeout<T>(
  operation: (signal?: AbortSignal) => Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  const controller =
    typeof AbortController !== 'undefined' ? new AbortController() : undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller?.abort();
      reject(new RequestTimeoutError(label, timeoutMs));
    }, timeoutMs);
  });
  try {
    return await Promise.race([operation(controller?.signal), timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export function escapeJqlString(value: string): string {
  return value
    .replace(/[\r\n\0]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"');
}

export function formatJiraLabel(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 255);
}

function buildAdfDescription(text: string) {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);

  return {
    type: 'doc',
    version: 1,
    content: (paragraphs.length > 0 ? paragraphs : [text]).map((para) => ({
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: para,
        },
      ],
    })),
  };
}

function sanitizeResponseSnippet(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, MAX_ERROR_SNIPPET_LENGTH);
}

function deriveBrowseUrl(selfUrl: unknown, issueKey: string): string | null {
  if (typeof selfUrl !== 'string' || !selfUrl.trim()) {
    return null;
  }
  try {
    const parsed = new URL(selfUrl);
    if (
      parsed.origin &&
      parsed.origin !== 'null' &&
      parsed.hostname.toLowerCase() !== 'api.atlassian.com'
    ) {
      return `${parsed.origin}/browse/${issueKey}`;
    }
    return null;
  } catch {
    return null;
  }
}

function validateProjectKey(rawProjectKey: unknown): string {
  const projectKey =
    typeof rawProjectKey === 'string' ? rawProjectKey.trim().toUpperCase() : '';
  if (!PROJECT_KEY_REGEX.test(projectKey)) {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      `Invalid Jira projectKey "${projectKey}". Expected 1-20 uppercase alphanumeric/underscore characters starting with A-Z.`
    );
  }
  return projectKey;
}

function validateCorrelationLabel(rawLabel: unknown): string {
  const trimmed = typeof rawLabel === 'string' ? rawLabel.trim() : '';
  if (!trimmed || !CORRELATION_LABEL_REGEX.test(trimmed)) {
    throw new PartscopeError(
      'VALIDATION_ERROR',
      `Invalid Jira correlation label "${trimmed}". Expected 1-255 lowercase alphanumeric, hyphen, or underscore characters.`
    );
  }
  return trimmed;
}

function readHeader(response: JiraHttpResponse, name: string): string | null {
  const headers = response.headers;
  if (!headers) return null;
  if (typeof (headers as { get?: unknown }).get === 'function') {
    const getter = (headers as { get: (n: string) => string | null }).get.bind(headers);
    const val =
      getter(name) ?? getter(name.toLowerCase()) ?? getter(name.toUpperCase());
    return typeof val === 'string' ? val : null;
  }
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers as Record<string, string | undefined>)) {
    if (k.toLowerCase() === lower && typeof v === 'string') {
      return v;
    }
  }
  return null;
}

function parseRetryDelayMs(
  response: JiraHttpResponse,
  attempt: number,
  baseDelayMs: number
): number {
  const rawRetryAfter = readHeader(response, 'Retry-After');
  if (rawRetryAfter) {
    const trimmed = rawRetryAfter.trim();
    const numericSeconds = Number(trimmed);
    if (Number.isFinite(numericSeconds) && numericSeconds >= 0) {
      return Math.min(MAX_RETRY_WAIT_MS, Math.max(10, Math.round(numericSeconds * 1000)));
    }
    const targetMs = Date.parse(trimmed);
    if (Number.isFinite(targetMs)) {
      return Math.min(MAX_RETRY_WAIT_MS, Math.max(10, targetMs - Date.now()));
    }
  }
  return Math.min(MAX_RETRY_WAIT_MS, baseDelayMs * Math.pow(2, attempt));
}

function extractAdfText(node: unknown, depth = 0): string {
  if (depth > 20 || node === null || node === undefined) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) {
    return node.map((item) => extractAdfText(item, depth + 1)).filter(Boolean).join(' ');
  }
  if (typeof node === 'object') {
    const obj = node as { text?: unknown; content?: unknown };
    const parts: string[] = [];
    if (typeof obj.text === 'string' && obj.text.trim()) {
      parts.push(obj.text.trim());
    }
    if (Array.isArray(obj.content)) {
      const inner = extractAdfText(obj.content, depth + 1);
      if (inner) parts.push(inner);
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }
  return '';
}

function extractNamedList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const names: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      names.push(item.trim());
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const name = (item as { name?: unknown }).name;
      if (typeof name === 'string' && name.trim()) {
        names.push(name.trim());
      }
    }
  }
  return [...new Set(names)];
}

/**
 * Production Jira integration using @forge/api `api.asUser().requestJira()`.
 */
export class JiraIntegrationService implements JiraClient {
  private readonly executeRequest: JiraRequestExecutor;
  private readonly delayFn: (ms: number) => Promise<void>;
  private readonly maxRetries: number;
  private readonly baseRetryDelayMs: number;
  private readonly perRequestTimeoutMs: number;

  constructor(
    executor?: JiraRequestExecutor,
    options?: JiraIntegrationOptions
  ) {
    this.executeRequest =
      executor ??
      ((path, init) => api.asUser().requestJira(path, init));
    this.delayFn =
      options?.delayFn ??
      ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.maxRetries = options?.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.baseRetryDelayMs =
      options?.baseRetryDelayMs ?? DEFAULT_BASE_RETRY_DELAY_MS;
    this.perRequestTimeoutMs =
      options?.perRequestTimeoutMs ?? DEFAULT_VISIBILITY_TIMEOUT_MS;
  }

  private async requestWithRetry(
    path: ReturnType<typeof route>,
    init: {
      method: 'GET' | 'POST';
      headers: Record<string, string>;
      body?: string;
    },
    operationLabel: string,
    mode: 'IDEMPOTENT_READ' | 'RATE_LIMIT_ONLY' = 'IDEMPOTENT_READ',
    control?: RequestControlOptions
  ): Promise<JiraHttpResponse> {
    const nowFn = control?.nowFn ?? (() => Date.now());
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      const remainingBudget =
        control?.deadlineMs !== undefined
          ? control.deadlineMs - nowFn()
          : undefined;
      if (remainingBudget !== undefined && remainingBudget <= 0) {
        throw new PartscopeError(
          'JIRA_API_ERROR',
          `Deadline exceeded before ${operationLabel}.`
        );
      }

      let response: JiraHttpResponse;
      try {
        const effectiveTimeoutMs =
          control?.timeoutMs !== undefined && remainingBudget !== undefined
            ? Math.max(1, Math.min(control.timeoutMs, remainingBudget))
            : control?.timeoutMs !== undefined
              ? Math.max(1, control.timeoutMs)
              : remainingBudget !== undefined
                ? Math.max(1, remainingBudget)
                : undefined;

        if (effectiveTimeoutMs !== undefined) {
          response = await runWithTimeout(
            (signal) =>
              this.executeRequest(path, signal ? { ...init, signal } : init),
            effectiveTimeoutMs,
            operationLabel
          );
        } else {
          response = await this.executeRequest(path, init);
        }
      } catch (err) {
        lastError = err;
        // Fail fast on per-request timeout so callers can fall back or stop before deadline.
        if (err instanceof RequestTimeoutError) {
          throw new PartscopeError(
            'JIRA_API_ERROR',
            `Request timed out ${operationLabel}.`,
            { cause: err.message }
          );
        }
        // Never retry ambiguous network failures on non-idempotent POST createIssue.
        if (mode === 'IDEMPOTENT_READ' && attempt < this.maxRetries) {
          const retryWaitMs = this.baseRetryDelayMs * Math.pow(2, attempt);
          if (
            control?.deadlineMs !== undefined &&
            nowFn() + retryWaitMs >= control.deadlineMs
          ) {
            throw new PartscopeError(
              'JIRA_API_ERROR',
              `Deadline exceeded while retrying ${operationLabel}.`,
              { cause: lastError instanceof Error ? lastError.message : String(lastError) }
            );
          }
          await this.delayFn(retryWaitMs);
          continue;
        }
        throw new PartscopeError(
          'JIRA_API_ERROR',
          `Network or runtime failure ${operationLabel}.`,
          { cause: lastError instanceof Error ? lastError.message : String(lastError) }
        );
      }

      const retryable =
        mode === 'RATE_LIMIT_ONLY'
          ? response.status === 429
          : response.status === 429 ||
            response.status === 502 ||
            response.status === 503 ||
            response.status === 504;

      if (retryable && attempt < this.maxRetries) {
        const waitMs = parseRetryDelayMs(response, attempt, this.baseRetryDelayMs);
        if (
          control?.deadlineMs !== undefined &&
          nowFn() + waitMs >= control.deadlineMs
        ) {
          return response;
        }
        await this.delayFn(waitMs);
        continue;
      }

      return response;
    }

    throw new PartscopeError(
      'JIRA_API_ERROR',
      `Exhausted Jira retries ${operationLabel}.`
    );
  }

  public async createIssue(
    input: CreateJiraIssueInput
  ): Promise<CreatedJiraIssue> {
    const projectKey = validateProjectKey(input?.projectKey);
    const summary = typeof input?.summary === 'string' ? input.summary.trim() : '';
    const description =
      typeof input?.description === 'string' ? input.description.trim() : '';
    const issueType = typeof input?.issueType === 'string' ? input.issueType.trim() : '';
    const issueTypeId =
      typeof input?.issueTypeId === 'string' ? input.issueTypeId.trim() : '';

    if (issueTypeId) {
      if (
        !issueType ||
        issueType.toLowerCase() === 'epic' ||
        /sub[- ]?task/i.test(issueType)
      ) {
        throw new PartscopeError(
          'VALIDATION_ERROR',
          `Unsupported Jira issueType "${issueType}".`
        );
      }
    } else if (!ALLOWED_ISSUE_TYPES.has(issueType)) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        `Unsupported Jira issueType "${String(input?.issueType)}".`
      );
    }

    if (!summary || summary.length > MAX_SUMMARY_LENGTH) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        `Jira issue summary is required and must be at most ${MAX_SUMMARY_LENGTH} characters.`
      );
    }

    if (!description || description.length > MAX_DESCRIPTION_LENGTH) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        `Jira issue description is required and must be at most ${MAX_DESCRIPTION_LENGTH} characters.`
      );
    }

    const sanitizedLabels = Array.isArray(input.labels)
      ? [...new Set(input.labels.map(formatJiraLabel).filter(Boolean))]
      : [];

    const payload = {
      fields: {
        project: {
          key: projectKey,
        },
        summary,
        issuetype: issueTypeId ? { id: issueTypeId } : { name: issueType },
        description: buildAdfDescription(description),
        ...(input.priority ? { priority: { name: input.priority } } : {}),
        ...(sanitizedLabels.length > 0 ? { labels: sanitizedLabels } : {}),
      },
    };

    const response = await this.requestWithRetry(
      route`/rest/api/3/issue`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      },
      'calling Jira REST API',
      'RATE_LIMIT_ONLY'
    );

    if (!response.ok) {
      let rawBody = '';
      let bodySnippet = '';
      try {
        rawBody = await response.text();
        bodySnippet = sanitizeResponseSnippet(rawBody);
      } catch {
        rawBody = '';
        bodySnippet = '';
      }

      if (response.status === 401 || response.status === 403) {
        throw new PartscopeError(
          'PERMISSION_DENIED',
          `Jira rejected issue creation with HTTP ${response.status}. Verify user permissions and write:jira-work scope.`,
          { status: response.status, ...(bodySnippet ? { responseSnippet: bodySnippet } : {}) }
        );
      }

      if (response.status === 400) {
        let fieldErrors: Record<string, string> = {};
        let errorMessages: string[] = [];
        try {
          const errJson = JSON.parse(rawBody) as {
            errors?: Record<string, unknown>;
            errorMessages?: unknown[];
          };
          if (errJson.errors && typeof errJson.errors === 'object' && !Array.isArray(errJson.errors)) {
            for (const [k, v] of Object.entries(errJson.errors)) {
              if (typeof v === 'string' && v.trim()) {
                fieldErrors[k] = v.trim();
              }
            }
          }
          if (Array.isArray(errJson.errorMessages)) {
            errorMessages = errJson.errorMessages
              .filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
              .map((m) => m.trim());
          }
        } catch {
          fieldErrors = {};
        }

        const parts = [
          ...Object.entries(fieldErrors).map(([k, v]) => `${k}: ${v}`),
          ...errorMessages,
        ];
        const friendlySuffix =
          parts.length > 0
            ? ` Blocked by project rules/required fields: ${parts.join('; ')}`
            : '';

        throw new PartscopeError(
          'JIRA_API_ERROR',
          `Jira issue creation failed with HTTP 400.${friendlySuffix}`,
          {
            status: response.status,
            ...(Object.keys(fieldErrors).length > 0 ? { fieldErrors } : {}),
            ...(bodySnippet ? { responseSnippet: bodySnippet } : {}),
          }
        );
      }

      throw new PartscopeError(
        'JIRA_API_ERROR',
        `Jira issue creation failed with HTTP ${response.status}.`,
        { status: response.status, ...(bodySnippet ? { responseSnippet: bodySnippet } : {}) }
      );
    }

    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      throw new PartscopeError(
        'JIRA_API_ERROR',
        'Jira API returned a non-JSON or malformed response body.'
      );
    }

    const data =
      parsed && typeof parsed === 'object'
        ? (parsed as { id?: unknown; key?: unknown; self?: unknown })
        : {};

    if (
      typeof data.key !== 'string' ||
      !data.key.trim() ||
      typeof data.id !== 'string' ||
      !data.id.trim()
    ) {
      throw new PartscopeError(
        'JIRA_API_ERROR',
        'Jira API returned an incomplete issue payload without key or id.'
      );
    }

    const browseUrl = deriveBrowseUrl(data.self, data.key);

    return {
      id: data.id,
      key: data.key,
      url: browseUrl,
    };
  }

  /**
   * Searches Jira Cloud via POST /rest/api/3/search/jql for existing issues
   * scoped to an exact project key and PARTSCOPE correlation label.
   */
  public async findIssuesByLabel(
    projectKey: string,
    label: string,
    maxResults: number = SEARCH_MAX_RESULTS
  ): Promise<JiraIssueMatch[]> {
    const validatedProjectKey = validateProjectKey(projectKey);
    const validatedLabel = validateCorrelationLabel(label);
    const boundedMaxResults = Math.max(1, Math.min(50, Math.floor(maxResults)));

    const payload = {
      jql: `project = "${escapeJqlString(validatedProjectKey)}" AND labels = "${escapeJqlString(validatedLabel)}"`,
      maxResults: boundedMaxResults,
      fields: ['summary', 'labels', 'project'],
    };

    const response = await this.requestWithRetry(
      route`/rest/api/3/search/jql`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      },
      'searching Jira REST API'
    );

    if (!response.ok) {
      let bodySnippet = '';
      try {
        bodySnippet = sanitizeResponseSnippet(await response.text());
      } catch {
        bodySnippet = '';
      }

      if (response.status === 401 || response.status === 403) {
        throw new PartscopeError(
          'PERMISSION_DENIED',
          `Jira rejected correlation search with HTTP ${response.status}. Verify user permissions and read:jira-work scope.`,
          {
            status: response.status,
            ...(bodySnippet ? { responseSnippet: bodySnippet } : {}),
          }
        );
      }

      throw new PartscopeError(
        'JIRA_API_ERROR',
        `Jira correlation search failed with HTTP ${response.status}.`,
        {
          status: response.status,
          ...(bodySnippet ? { responseSnippet: bodySnippet } : {}),
        }
      );
    }

    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      throw new PartscopeError(
        'JIRA_API_ERROR',
        'Jira search API returned a non-JSON or malformed response body.'
      );
    }

    if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { issues?: unknown }).issues)) {
      throw new PartscopeError(
        'JIRA_API_ERROR',
        'Jira search API returned a malformed payload without an issues array.'
      );
    }

    const rawIssues = (parsed as { issues: unknown[] }).issues;
    const verifiedMatches: JiraIssueMatch[] = [];

    for (const rawEntry of rawIssues) {
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
        throw new PartscopeError(
          'JIRA_API_ERROR',
          'Jira search API returned a malformed issue entry.'
        );
      }

      const entry = rawEntry as {
        id?: unknown;
        key?: unknown;
        self?: unknown;
        fields?: unknown;
      };
      const id = typeof entry.id === 'string' ? entry.id.trim() : '';
      const key = typeof entry.key === 'string' ? entry.key.trim() : '';
      const fields =
        entry.fields && typeof entry.fields === 'object' && !Array.isArray(entry.fields)
          ? (entry.fields as { summary?: unknown; labels?: unknown; project?: unknown })
          : null;

      if (!id || !key || !fields || !Array.isArray(fields.labels)) {
        throw new PartscopeError(
          'JIRA_API_ERROR',
          'Jira search API returned an incomplete issue entry missing id, key, or fields.labels.'
        );
      }

      const projectObj =
        fields.project && typeof fields.project === 'object' && !Array.isArray(fields.project)
          ? (fields.project as { key?: unknown })
          : null;
      const entryProjectKey =
        projectObj && typeof projectObj.key === 'string'
          ? projectObj.key.trim().toUpperCase()
          : '';
      if (!entryProjectKey) {
        throw new PartscopeError(
          'JIRA_API_ERROR',
          `Jira search API returned issue "${key}" without fields.project.key.`
        );
      }

      const labels: string[] = [];
      for (const lbl of fields.labels) {
        if (typeof lbl !== 'string') {
          throw new PartscopeError(
            'JIRA_API_ERROR',
            `Jira search API returned a non-string label on issue "${key}".`
          );
        }
        labels.push(lbl);
      }

      if (entryProjectKey !== validatedProjectKey || !labels.includes(validatedLabel)) {
        continue;
      }

      verifiedMatches.push({
        id,
        key,
        ...(typeof fields.summary === 'string' ? { summary: fields.summary } : {}),
        projectKey: entryProjectKey,
        labels,
        url: deriveBrowseUrl(entry.self, key),
      });
    }

    return verifiedMatches;
  }

  /**
   * Verifies that the target Jira project exists and is accessible to the active user
   * via GET /rest/api/3/project/{projectKey} (`read:jira-work` scope).
   */
  public async verifyProject(projectKey: string): Promise<JiraProjectSummary> {
    const validatedProjectKey = validateProjectKey(projectKey);

    const response = await this.requestWithRetry(
      route`/rest/api/3/project/${validatedProjectKey}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
        },
      },
      `verifying Jira project "${validatedProjectKey}"`
    );

    if (!response.ok) {
      let bodySnippet = '';
      try {
        bodySnippet = sanitizeResponseSnippet(await response.text());
      } catch {
        bodySnippet = '';
      }

      if (response.status === 404) {
        throw new PartscopeError(
          'NOT_FOUND',
          `Jira project "${validatedProjectKey}" does not exist or is not accessible to your account.`,
          {
            status: response.status,
            projectKey: validatedProjectKey,
            ...(bodySnippet ? { responseSnippet: bodySnippet } : {}),
          }
        );
      }

      if (response.status === 401 || response.status === 403) {
        throw new PartscopeError(
          'PERMISSION_DENIED',
          `Jira rejected access to project "${validatedProjectKey}" with HTTP ${response.status}. Verify Browse Projects permission and read:jira-work scope.`,
          {
            status: response.status,
            projectKey: validatedProjectKey,
            ...(bodySnippet ? { responseSnippet: bodySnippet } : {}),
          }
        );
      }

      throw new PartscopeError(
        'JIRA_API_ERROR',
        `Jira project verification for "${validatedProjectKey}" failed with HTTP ${response.status}.`,
        {
          status: response.status,
          projectKey: validatedProjectKey,
          ...(bodySnippet ? { responseSnippet: bodySnippet } : {}),
        }
      );
    }

    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      throw new PartscopeError(
        'JIRA_API_ERROR',
        'Jira project API returned a non-JSON or malformed response body.'
      );
    }

    const data =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as {
            id?: unknown;
            key?: unknown;
            name?: unknown;
            issueTypes?: unknown[];
          })
        : {};
    const id = typeof data.id === 'string' ? data.id.trim() : '';
    const key = typeof data.key === 'string' ? data.key.trim().toUpperCase() : '';
    const name = typeof data.name === 'string' ? data.name.trim() : key;

    if (!id || !key) {
      throw new PartscopeError(
        'JIRA_API_ERROR',
        'Jira project API returned an incomplete payload without project id or key.'
      );
    }

    const issueTypes: JiraProjectIssueTypeSummary[] | undefined = Array.isArray(
      data.issueTypes
    )
      ? data.issueTypes
          .filter(
            (t): t is Record<string, unknown> =>
              Boolean(t) && typeof t === 'object' && !Array.isArray(t)
          )
          .map((t) => ({
            id: typeof t.id === 'string' ? t.id.trim() : String(t.id ?? ''),
            name: typeof t.name === 'string' ? t.name.trim() : '',
            subtask: Boolean(t.subtask),
            ...(typeof t.hierarchyLevel === 'number'
              ? { hierarchyLevel: t.hierarchyLevel }
              : {}),
          }))
          .filter((t) => t.id.length > 0 && t.name.length > 0)
      : undefined;

    return {
      id,
      key,
      name,
      ...(issueTypes !== undefined ? { issueTypes } : {}),
    };
  }

  /**
   * Discovers creatable issue types for a project via
   * GET /rest/api/3/issue/createmeta/{projectKey}/issuetypes when not already present on verifyProject.
   */
  public async listProjectIssueTypes(
    projectKey: string
  ): Promise<JiraProjectIssueTypeSummary[]> {
    const validatedProjectKey = validateProjectKey(projectKey);
    const response = await this.requestWithRetry(
      route`/rest/api/3/issue/createmeta/${validatedProjectKey}/issuetypes`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
        },
      },
      `listing issue types for Jira project "${validatedProjectKey}"`
    );

    if (!response.ok) {
      if (response.status === 404) {
        return [];
      }
      if (response.status === 401 || response.status === 403) {
        throw new PartscopeError(
          'PERMISSION_DENIED',
          `Jira rejected issue type discovery for "${validatedProjectKey}" with HTTP ${response.status}.`
        );
      }
      return [];
    }

    try {
      const parsed = (await response.json()) as {
        issueTypes?: unknown[];
        values?: unknown[];
      };
      const raw = Array.isArray(parsed?.issueTypes)
        ? parsed.issueTypes
        : Array.isArray(parsed?.values)
        ? parsed.values
        : [];
      return raw
        .filter(
          (t): t is Record<string, unknown> =>
            Boolean(t) && typeof t === 'object' && !Array.isArray(t)
        )
        .map((t) => ({
          id: typeof t.id === 'string' ? t.id.trim() : String(t.id ?? ''),
          name: typeof t.name === 'string' ? t.name.trim() : '',
          subtask: Boolean(t.subtask),
          ...(typeof t.hierarchyLevel === 'number'
            ? { hierarchyLevel: t.hierarchyLevel }
            : {}),
        }))
        .filter((t) => t.id.length > 0 && t.name.length > 0);
    } catch {
      return [];
    }
  }

  /**
   * Lists configured Jira issue link types via GET /rest/api/3/issueLinkType.
   * Returns an empty list if link types are unavailable or disabled (404).
   */
  public async listIssueLinkTypes(): Promise<JiraIssueLinkTypeSummary[]> {
    const response = await this.requestWithRetry(
      route`/rest/api/3/issueLinkType`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
        },
      },
      'listing Jira issue link types'
    );

    if (response.status === 404) {
      return [];
    }

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new PartscopeError(
          'PERMISSION_DENIED',
          `Jira rejected issue link type lookup with HTTP ${response.status}.`
        );
      }
      return [];
    }

    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      return [];
    }

    const rawTypes =
      parsed &&
      typeof parsed === 'object' &&
      Array.isArray((parsed as { issueLinkTypes?: unknown }).issueLinkTypes)
        ? ((parsed as { issueLinkTypes: unknown[] }).issueLinkTypes)
        : [];

    const types: JiraIssueLinkTypeSummary[] = [];
    for (const raw of rawTypes) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const obj = raw as {
        id?: unknown;
        name?: unknown;
        inward?: unknown;
        outward?: unknown;
      };
      const name = typeof obj.name === 'string' ? obj.name.trim() : '';
      if (!name) continue;
      types.push({
        id: typeof obj.id === 'string' ? obj.id : String(obj.id ?? name),
        name,
        inward: typeof obj.inward === 'string' ? obj.inward : name,
        outward: typeof obj.outward === 'string' ? obj.outward : name,
      });
    }
    return types;
  }

  /**
   * Creates an issue link via POST /rest/api/3/issueLink with HTTP 429-only retry
   * (never retries 5xx or network errors on POST).
   */
  public async createIssueLink(input: {
    typeName: string;
    inwardIssueKey: string;
    outwardIssueKey: string;
  }): Promise<void> {
    const typeName = typeof input?.typeName === 'string' ? input.typeName.trim() : '';
    const inwardKey =
      typeof input?.inwardIssueKey === 'string'
        ? input.inwardIssueKey.trim().toUpperCase()
        : '';
    const outwardKey =
      typeof input?.outwardIssueKey === 'string'
        ? input.outwardIssueKey.trim().toUpperCase()
        : '';

    if (!typeName || !inwardKey || !outwardKey) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        'Issue link creation requires valid typeName, inwardIssueKey, and outwardIssueKey.'
      );
    }

    const response = await this.requestWithRetry(
      route`/rest/api/3/issueLink`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          type: { name: typeName },
          inwardIssue: { key: inwardKey },
          outwardIssue: { key: outwardKey },
        }),
      },
      'creating Jira issue link',
      'RATE_LIMIT_ONLY'
    );

    if (!response.ok) {
      let bodySnippet = '';
      try {
        bodySnippet = sanitizeResponseSnippet(await response.text());
      } catch {
        bodySnippet = '';
      }
      if (response.status === 401 || response.status === 403) {
        throw new PartscopeError(
          'PERMISSION_DENIED',
          `Jira rejected issue link creation with HTTP ${response.status}.`,
          { status: response.status, ...(bodySnippet ? { responseSnippet: bodySnippet } : {}) }
        );
      }
      throw new PartscopeError(
        'JIRA_API_ERROR',
        `Jira issue link creation failed with HTTP ${response.status}.`,
        { status: response.status, ...(bodySnippet ? { responseSnippet: bodySnippet } : {}) }
      );
    }
  }

  /**
   * Lists accessible Jira projects via GET /rest/api/3/project/search
   * (`read:jira-work` scope), with pagination and 429 backoff.
   */
  public async listProjects(
    maxProjects: number = DEFAULT_MAX_PROJECTS
  ): Promise<JiraProjectSummary[]> {
    const cap = Math.max(1, Math.min(200, Math.floor(maxProjects)));
    const projects: JiraProjectSummary[] = [];
    const seenKeys = new Set<string>();
    let startAt = 0;

    while (projects.length < cap) {
      const pageLimit = Math.min(50, cap - projects.length);
      const response = await this.requestWithRetry(
        route`/rest/api/3/project/search?maxResults=${pageLimit}&startAt=${startAt}&orderBy=name`,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
        },
        'listing accessible Jira projects'
      );

      if (!response.ok) {
        let bodySnippet = '';
        try {
          bodySnippet = sanitizeResponseSnippet(await response.text());
        } catch {
          bodySnippet = '';
        }
        if (response.status === 401 || response.status === 403) {
          throw new PartscopeError(
            'PERMISSION_DENIED',
            `Jira rejected project listing with HTTP ${response.status}. Verify Browse Projects permission and read:jira-work scope.`,
            {
              status: response.status,
              ...(bodySnippet ? { responseSnippet: bodySnippet } : {}),
            }
          );
        }
        throw new PartscopeError(
          'JIRA_API_ERROR',
          `Jira project search failed with HTTP ${response.status}.`,
          {
            status: response.status,
            ...(bodySnippet ? { responseSnippet: bodySnippet } : {}),
          }
        );
      }

      let parsed: unknown;
      try {
        parsed = await response.json();
      } catch {
        throw new PartscopeError(
          'JIRA_API_ERROR',
          'Jira project search returned a non-JSON or malformed response body.'
        );
      }

      if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { values?: unknown }).values)) {
        throw new PartscopeError(
          'JIRA_API_ERROR',
          'Jira project search returned a malformed payload without a values array.'
        );
      }

      const pageObj = parsed as { values: unknown[]; isLast?: unknown; total?: unknown };
      for (const rawProj of pageObj.values) {
        if (!rawProj || typeof rawProj !== 'object' || Array.isArray(rawProj)) continue;
        const proj = rawProj as { id?: unknown; key?: unknown; name?: unknown };
        const id = typeof proj.id === 'string' ? proj.id.trim() : String(proj.id ?? '');
        const key = typeof proj.key === 'string' ? proj.key.trim().toUpperCase() : '';
        const name = typeof proj.name === 'string' && proj.name.trim() ? proj.name.trim() : key;
        if (!id || !key || !PROJECT_KEY_REGEX.test(key) || seenKeys.has(key)) continue;
        seenKeys.add(key);
        projects.push({ id, key, name });
      }

      const isLast =
        pageObj.isLast === true ||
        (pageObj.isLast !== false && pageObj.values.length < pageLimit);
      if (isLast || pageObj.values.length === 0) break;
      startAt += pageObj.values.length;
    }

    return projects;
  }

  /**
   * Fetches Jira issues for a project via cursor-paginated POST /rest/api/3/search/jql
   * with HTTP 429 Retry-After / 5xx backoff and defensive field normalization.
   */
  public async fetchProjectIssuesPaginated(
    projectKey: string,
    options?: { maxIssues?: number; deadlineMs?: number; nowFn?: () => number }
  ): Promise<JiraProjectIssuesFetchResult> {
    const validatedProjectKey = validateProjectKey(projectKey);
    const maxIssues = Math.max(
      1,
      Math.min(
        MAX_ALLOWED_LIVE_ISSUES,
        Math.floor(options?.maxIssues ?? DEFAULT_MAX_LIVE_ISSUES)
      )
    );
    const nowFn = options?.nowFn ?? (() => Date.now());
    const deadlineMs = options?.deadlineMs;

    const issues: JiraIssueRecord[] = [];
    const seenKeys = new Set<string>();
    const warnings: string[] = [];
    let nextPageToken: string | undefined;
    let pagesFetched = 0;
    let truncated = false;

    while (issues.length < maxIssues) {
      if (deadlineMs !== undefined && nowFn() >= deadlineMs) {
        truncated = true;
        warnings.push(
          `Stopped scanning "${validatedProjectKey}" early after ${pagesFetched} page(s) to stay within Forge's 25s execution time budget; showing ${issues.length} partial issue(s).`
        );
        break;
      }

      const remaining = maxIssues - issues.length;
      const pageMaxResults = Math.min(LIVE_ISSUE_PAGE_SIZE, remaining);

      const payload: Record<string, unknown> = {
        jql: `project = "${escapeJqlString(validatedProjectKey)}" ORDER BY updated DESC`,
        maxResults: pageMaxResults,
        fields: [
          'summary',
          'description',
          'issuetype',
          'status',
          'priority',
          'components',
          'labels',
          'fixVersions',
          'updated',
          'issuelinks',
          'project',
        ],
        ...(nextPageToken ? { nextPageToken } : {}),
      };

      const response = await this.requestWithRetry(
        route`/rest/api/3/search/jql`,
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        },
        `fetching issues for Jira project "${validatedProjectKey}"`
      );

      if (!response.ok) {
        let bodySnippet = '';
        try {
          bodySnippet = sanitizeResponseSnippet(await response.text());
        } catch {
          bodySnippet = '';
        }

        if (response.status === 401 || response.status === 403) {
          throw new PartscopeError(
            'PERMISSION_DENIED',
            `Jira rejected issue scan for "${validatedProjectKey}" with HTTP ${response.status}. Verify Browse Projects permission and read:jira-work scope.`,
            {
              status: response.status,
              projectKey: validatedProjectKey,
              ...(bodySnippet ? { responseSnippet: bodySnippet } : {}),
            }
          );
        }

        if (response.status === 404) {
          throw new PartscopeError(
            'NOT_FOUND',
            `Jira project "${validatedProjectKey}" was not found or is not accessible.`,
            {
              status: response.status,
              projectKey: validatedProjectKey,
              ...(bodySnippet ? { responseSnippet: bodySnippet } : {}),
            }
          );
        }

        throw new PartscopeError(
          'JIRA_API_ERROR',
          `Jira issue scan for "${validatedProjectKey}" failed with HTTP ${response.status}.`,
          {
            status: response.status,
            projectKey: validatedProjectKey,
            ...(bodySnippet ? { responseSnippet: bodySnippet } : {}),
          }
        );
      }

      let parsed: unknown;
      try {
        parsed = await response.json();
      } catch {
        throw new PartscopeError(
          'JIRA_API_ERROR',
          'Jira issue search returned a non-JSON or malformed response body.'
        );
      }

      if (
        !parsed ||
        typeof parsed !== 'object' ||
        !Array.isArray((parsed as { issues?: unknown }).issues)
      ) {
        throw new PartscopeError(
          'JIRA_API_ERROR',
          'Jira issue search returned a malformed payload without an issues array.'
        );
      }

      pagesFetched += 1;
      const pageBody = parsed as {
        issues: unknown[];
        nextPageToken?: unknown;
        isLast?: unknown;
      };

      for (const rawIssue of pageBody.issues) {
        if (issues.length >= maxIssues) {
          truncated = true;
          warnings.push(
            `Project scan reached the configured ${maxIssues}-issue cap; additional Jira issues in "${validatedProjectKey}" were not fetched.`
          );
          break;
        }
        if (!rawIssue || typeof rawIssue !== 'object' || Array.isArray(rawIssue)) {
          warnings.push('Skipped malformed Jira issue entry in search response.');
          continue;
        }
        const entry = rawIssue as {
          id?: unknown;
          key?: unknown;
          self?: unknown;
          fields?: unknown;
        };

        const key = typeof entry.key === 'string' ? entry.key.trim().toUpperCase() : '';
        const id =
          typeof entry.id === 'string' && entry.id.trim()
            ? entry.id.trim()
            : key;

        if (!key) {
          warnings.push('Skipped Jira issue entry missing issue key.');
          continue;
        }
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);

        const fields =
          entry.fields && typeof entry.fields === 'object' && !Array.isArray(entry.fields)
            ? (entry.fields as Record<string, unknown>)
            : {};

        const summary =
          typeof fields.summary === 'string' && fields.summary.trim()
            ? fields.summary.trim()
            : key;

        const descriptionText =
          typeof fields.description === 'string'
            ? fields.description.trim()
            : extractAdfText(fields.description);

        const issueTypeObj =
          fields.issuetype && typeof fields.issuetype === 'object' && !Array.isArray(fields.issuetype)
            ? (fields.issuetype as { name?: unknown })
            : {};
        const issueType =
          typeof issueTypeObj.name === 'string' && issueTypeObj.name.trim()
            ? issueTypeObj.name.trim()
            : 'Task';

        const statusObj =
          fields.status && typeof fields.status === 'object' && !Array.isArray(fields.status)
            ? (fields.status as {
                name?: unknown;
                statusCategory?: { key?: unknown } | null;
              })
            : {};
        const status =
          typeof statusObj.name === 'string' && statusObj.name.trim()
            ? statusObj.name.trim()
            : 'Unknown';
        const statusCategory =
          statusObj.statusCategory &&
          typeof statusObj.statusCategory === 'object' &&
          typeof statusObj.statusCategory.key === 'string'
            ? statusObj.statusCategory.key.trim()
            : 'undefined';

        const priorityObj =
          fields.priority && typeof fields.priority === 'object' && !Array.isArray(fields.priority)
            ? (fields.priority as { name?: unknown })
            : {};
        const priority =
          typeof priorityObj.name === 'string' && priorityObj.name.trim()
            ? priorityObj.name.trim()
            : undefined;

        const components = extractNamedList(fields.components);
        const labels = extractNamedList(fields.labels);
        const fixVersions = extractNamedList(fields.fixVersions);
        const updated =
          typeof fields.updated === 'string' && Number.isFinite(Date.parse(fields.updated))
            ? new Date(Date.parse(fields.updated)).toISOString()
            : null;
        const url = deriveBrowseUrl(entry.self, key);

        const links: JiraIssueLinkRecord[] = [];
        if (Array.isArray(fields.issuelinks)) {
          for (const rawLink of fields.issuelinks) {
            if (!rawLink || typeof rawLink !== 'object' || Array.isArray(rawLink)) {
              warnings.push(`Skipped malformed issuelink entry on ${key}.`);
              continue;
            }
            const linkObj = rawLink as {
              id?: unknown;
              type?: { name?: unknown; inward?: unknown; outward?: unknown };
              outwardIssue?: {
                key?: unknown;
                self?: unknown;
                fields?: {
                  summary?: unknown;
                  status?: { name?: unknown; statusCategory?: { key?: unknown } };
                };
              };
              inwardIssue?: {
                key?: unknown;
                self?: unknown;
                fields?: {
                  summary?: unknown;
                  status?: { name?: unknown; statusCategory?: { key?: unknown } };
                };
              };
            };

            const typeName =
              typeof linkObj.type?.name === 'string' && linkObj.type.name.trim()
                ? linkObj.type.name.trim()
                : 'Relates';

            const pushTarget = (
              direction: 'outward' | 'inward',
              target: typeof linkObj.outwardIssue,
              linkLabel: string
            ) => {
              if (!target || typeof target.key !== 'string' || !target.key.trim()) {
                return;
              }
              const targetKey = target.key.trim().toUpperCase();
              links.push({
                id: typeof linkObj.id === 'string' ? linkObj.id : undefined,
                typeName,
                direction,
                linkLabel,
                targetKey,
                targetSummary:
                  typeof target.fields?.summary === 'string'
                    ? target.fields.summary.trim()
                    : undefined,
                targetStatus:
                  typeof target.fields?.status?.name === 'string'
                    ? target.fields.status.name.trim()
                    : undefined,
                targetStatusCategory:
                  typeof target.fields?.status?.statusCategory?.key === 'string'
                    ? target.fields.status.statusCategory.key.trim()
                    : undefined,
                targetUrl: deriveBrowseUrl(target.self, targetKey),
              });
            };

            if (linkObj.outwardIssue) {
              pushTarget(
                'outward',
                linkObj.outwardIssue,
                typeof linkObj.type?.outward === 'string'
                  ? linkObj.type.outward
                  : typeName
              );
            }
            if (linkObj.inwardIssue) {
              pushTarget(
                'inward',
                linkObj.inwardIssue,
                typeof linkObj.type?.inward === 'string'
                  ? linkObj.type.inward
                  : typeName
              );
            }
          }
        } else if (fields.issuelinks !== undefined && fields.issuelinks !== null) {
          warnings.push(`Ignored non-array fields.issuelinks on ${key}.`);
        }

        issues.push({
          id,
          key,
          summary,
          descriptionText,
          issueType,
          status,
          statusCategory,
          ...(priority ? { priority } : {}),
          components,
          labels,
          fixVersions,
          updated,
          url,
          links,
        });
      }

      const rawToken =
        typeof pageBody.nextPageToken === 'string' && pageBody.nextPageToken.trim()
          ? pageBody.nextPageToken.trim()
          : undefined;
      const isLast = pageBody.isLast === true || !rawToken;

      if (!isLast && issues.length >= maxIssues) {
        truncated = true;
        warnings.push(
          `Project scan reached the configured ${maxIssues}-issue cap; additional Jira issues in "${validatedProjectKey}" were not fetched.`
        );
        break;
      }

      if (isLast || pageBody.issues.length === 0) {
        break;
      }
      nextPageToken = rawToken;
    }

    return {
      issues,
      truncated,
      warnings: [...new Set(warnings)],
      pagesFetched,
    };
  }

  /**
   * Checks a single issue key via `GET /rest/api/3/issue/{key}?fields=id` (api.asUser()).
   * Returns 'visible' on 200, 'hidden' on 403/404, and 'failed' (treated as hidden) on
   * any other status, timeout, or transport error. Retries HTTP 429 only.
   */
  private async checkSingleIssueVisibility(
    key: string,
    control: RequestControlOptions
  ): Promise<'visible' | 'hidden' | 'failed'> {
    try {
      const response = await this.requestWithRetry(
        route`/rest/api/3/issue/${key}?fields=id`,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
          },
        },
        'verifying Jira issue visibility',
        'RATE_LIMIT_ONLY',
        control
      );
      if (response.status === 200) {
        try {
          const remaining =
            control.deadlineMs !== undefined
              ? control.deadlineMs - (control.nowFn ?? (() => Date.now()))()
              : control.timeoutMs;
          const jsonTimeout =
            remaining !== undefined && control.timeoutMs !== undefined
              ? Math.max(1, Math.min(control.timeoutMs, remaining))
              : control.timeoutMs !== undefined
                ? Math.max(1, control.timeoutMs)
                : remaining !== undefined
                  ? Math.max(1, remaining)
                  : undefined;
          const body = (jsonTimeout !== undefined
            ? await runWithTimeout(() => response.json(), jsonTimeout, 'parsing Jira issue visibility')
            : await response.json()) as { id?: unknown; key?: unknown } | null;
          if (!body || typeof body !== 'object') return 'failed';
          return 'visible';
        } catch {
          return 'failed';
        }
      }
      if (response.status === 403 || response.status === 404) return 'hidden';
      return 'failed';
    } catch {
      return 'failed';
    }
  }

  /**
   * Re-verifies issue-level visibility for the calling user (api.asUser()) using
   * strongly consistent `POST /rest/api/3/issue/bulkfetch` (avoids JQL index lag).
   * If bulkfetch fails with a non-2xx status, unexpected body shape, timeout, or thrown error,
   * falls back to per-key `GET /rest/api/3/issue/{key}?fields=id` (concurrency <= 5,
   * memoized within this call, 429 retry only). Enforces a per-request timeout and an
   * overall deadline bounded by `SAFE_OPERATION_TIME_BUDGET_MS`. Fails closed on any error/timeout.
   */
  public async filterVisibleIssueKeys(
    issueKeys: string[],
    options?: {
      deadlineMs?: number;
      nowFn?: () => number;
      perRequestTimeoutMs?: number;
    }
  ): Promise<Set<string>> {
    const ISSUE_KEY_REGEX = /^[A-Z][A-Z0-9_]{0,19}-\d{1,10}$/;
    const uniqueKeys = [
      ...new Set(
        issueKeys
          .map((k) => (typeof k === 'string' ? k.trim().toUpperCase() : ''))
          .filter((k) => ISSUE_KEY_REGEX.test(k))
      ),
    ];
    const visible = new Set<string>();
    if (uniqueKeys.length === 0) return visible;

    const nowFn = options?.nowFn ?? (() => Date.now());
    const deadlineMs =
      options?.deadlineMs ?? nowFn() + SAFE_OPERATION_TIME_BUDGET_MS;
    const perRequestTimeoutMs =
      options?.perRequestTimeoutMs ?? this.perRequestTimeoutMs;
    const control: RequestControlOptions = {
      timeoutMs: perRequestTimeoutMs,
      deadlineMs,
      nowFn,
    };
    const chunkSize = 100;
    const fallbackConcurrency = 5;
    const localMemo = new Map<string, 'visible' | 'hidden' | 'failed'>();

    let usedFallback = false;
    let deadlineHit = false;
    let failedCount = 0;
    let lastBulkStatus: string | number = 'none';

    const runGetFallback = async (keys: string[]) => {
      if (nowFn() >= deadlineMs) {
        deadlineHit = true;
        return;
      }
      usedFallback = true;
      let cursor = 0;
      const workerCount = Math.min(fallbackConcurrency, keys.length);
      const workers = Array.from({ length: workerCount }, async () => {
        while (cursor < keys.length) {
          if (nowFn() >= deadlineMs) {
            deadlineHit = true;
            break;
          }
          const idx = cursor;
          cursor += 1;
          const key = keys[idx];
          const cached = localMemo.get(key);
          if (cached) {
            if (cached === 'visible') visible.add(key);
            continue;
          }
          const outcome = await this.checkSingleIssueVisibility(key, control);
          localMemo.set(key, outcome);
          if (outcome === 'visible') {
            visible.add(key);
          } else if (outcome === 'failed') {
            failedCount += 1;
          }
        }
      });
      await Promise.all(workers);
    };

    for (let i = 0; i < uniqueKeys.length; i += chunkSize) {
      if (nowFn() >= deadlineMs) {
        deadlineHit = true;
        break;
      }
      const chunk = uniqueKeys.slice(i, i + chunkSize);
      const requested = new Set(chunk);
      let response: JiraHttpResponse;
      try {
        response = await this.requestWithRetry(
          route`/rest/api/3/issue/bulkfetch`,
          {
            method: 'POST',
            headers: {
              Accept: 'application/json',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              issueIdsOrKeys: chunk,
              fields: ['id'],
              fieldsByKeys: false,
            }),
          },
          'verifying Jira issue visibility',
          'IDEMPOTENT_READ',
          control
        );
      } catch (err) {
        const isTimeout =
          err instanceof PartscopeError &&
          /timed out|deadline/i.test(err.message);
        lastBulkStatus = isTimeout ? 'timeout' : 'throw';
        if (nowFn() >= deadlineMs) {
          deadlineHit = true;
          break;
        }
        await runGetFallback(chunk);
        continue;
      }

      lastBulkStatus = response.status;
      if (!response.ok) {
        await runGetFallback(chunk);
        continue;
      }

      let parsed: unknown;
      try {
        const remaining = Math.max(1, deadlineMs - nowFn());
        parsed = await runWithTimeout(
          () => response.json(),
          Math.max(1, Math.min(perRequestTimeoutMs, remaining)),
          'parsing Jira bulkfetch visibility'
        );
      } catch (err) {
        lastBulkStatus =
          err instanceof RequestTimeoutError ? 'timeout' : 'malformed_json';
        if (nowFn() >= deadlineMs) {
          deadlineHit = true;
          break;
        }
        await runGetFallback(chunk);
        continue;
      }

      const body = parsed as { issues?: unknown; issueErrors?: unknown };
      if (!Array.isArray(body?.issues)) {
        lastBulkStatus = 'unexpected_shape';
        await runGetFallback(chunk);
        continue;
      }

      const errored = new Set<string>();
      if (Array.isArray(body.issueErrors)) {
        for (const errEntry of body.issueErrors) {
          const errKey =
            (errEntry as { issueIdOrKey?: unknown; key?: unknown })?.issueIdOrKey ??
            (errEntry as { key?: unknown })?.key;
          if (typeof errKey === 'string') {
            errored.add(errKey.trim().toUpperCase());
          }
        }
      }

      for (const item of body.issues) {
        const key = (item as { key?: unknown })?.key;
        if (typeof key !== 'string') continue;
        const norm = key.trim().toUpperCase();
        if (
          ISSUE_KEY_REGEX.test(norm) &&
          requested.has(norm) &&
          !errored.has(norm)
        ) {
          localMemo.set(norm, 'visible');
          visible.add(norm);
        }
      }
      for (const k of chunk) {
        if (!localMemo.has(k)) {
          localMemo.set(k, 'hidden');
        }
      }
    }

    const hiddenCount = Math.max(0, uniqueKeys.length - visible.size - failedCount);
    const pathLabel = deadlineHit
      ? usedFallback
        ? 'bulkfetch+get_fallback+deadline'
        : 'deadline'
      : usedFallback
        ? 'bulkfetch+get_fallback'
        : 'bulkfetch';
    console.log(
      `[PARTSCOPE visibility] path=${pathLabel} bulkStatus=${lastBulkStatus} requested=${uniqueKeys.length} visible=${visible.size} hidden=${hiddenCount} failed=${failedCount}`
    );

    return visible;
  }
}
