import api, { route } from '@forge/api';
import { PartscopeError } from '../errors';

export interface CreateJiraIssueInput {
  projectKey: string;
  summary: string;
  description: string;
  issueType: 'Task' | 'Bug' | 'Story';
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

export interface JiraProjectSummary {
  id: string;
  key: string;
  name: string;
}

export interface JiraClient {
  createIssue(input: CreateJiraIssueInput): Promise<CreatedJiraIssue>;
  findIssuesByLabel(projectKey: string, label: string): Promise<JiraIssueMatch[]>;
  verifyProject?(projectKey: string): Promise<JiraProjectSummary>;
}

export interface JiraHttpResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export type JiraRequestExecutor = (
  path: ReturnType<typeof route>,
  init: {
    method: 'GET' | 'POST';
    headers: Record<string, string>;
    body?: string;
  }
) => Promise<JiraHttpResponse>;

const PROJECT_KEY_REGEX = /^[A-Z][A-Z0-9_]{0,19}$/;
const CORRELATION_LABEL_REGEX = /^[a-z0-9][a-z0-9_-]{0,254}$/;
const ALLOWED_ISSUE_TYPES = new Set(['Task', 'Bug', 'Story']);
const MAX_SUMMARY_LENGTH = 255;
const MAX_DESCRIPTION_LENGTH = 30000;
const MAX_ERROR_SNIPPET_LENGTH = 500;
const SEARCH_MAX_RESULTS = 10;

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

/**
 * Production Jira integration using @forge/api `api.asUser().requestJira()`.
 */
export class JiraIntegrationService implements JiraClient {
  private readonly executeRequest: JiraRequestExecutor;

  constructor(executor?: JiraRequestExecutor) {
    this.executeRequest =
      executor ??
      ((path, init) => api.asUser().requestJira(path, init));
  }

  public async createIssue(
    input: CreateJiraIssueInput
  ): Promise<CreatedJiraIssue> {
    const projectKey = validateProjectKey(input?.projectKey);
    const summary = typeof input?.summary === 'string' ? input.summary.trim() : '';
    const description =
      typeof input?.description === 'string' ? input.description.trim() : '';
    const issueType = input?.issueType;

    if (!ALLOWED_ISSUE_TYPES.has(issueType)) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        `Unsupported Jira issueType "${String(issueType)}".`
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
        issuetype: {
          name: issueType,
        },
        description: buildAdfDescription(description),
        ...(input.priority ? { priority: { name: input.priority } } : {}),
        ...(sanitizedLabels.length > 0 ? { labels: sanitizedLabels } : {}),
      },
    };

    let response: JiraHttpResponse;
    try {
      response = await this.executeRequest(route`/rest/api/3/issue`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
    } catch (error) {
      throw new PartscopeError(
        'JIRA_API_ERROR',
        'Network or runtime failure calling Jira REST API.',
        { cause: error instanceof Error ? error.message : String(error) }
      );
    }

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
          `Jira rejected issue creation with HTTP ${response.status}. Verify user permissions and write:jira-work scope.`,
          { status: response.status, ...(bodySnippet ? { responseSnippet: bodySnippet } : {}) }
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
    label: string
  ): Promise<JiraIssueMatch[]> {
    const validatedProjectKey = validateProjectKey(projectKey);
    const validatedLabel = validateCorrelationLabel(label);

    const payload = {
      jql: `project = "${validatedProjectKey}" AND labels = "${validatedLabel}"`,
      maxResults: SEARCH_MAX_RESULTS,
      fields: ['summary', 'labels', 'project'],
    };

    let response: JiraHttpResponse;
    try {
      response = await this.executeRequest(route`/rest/api/3/search/jql`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
    } catch (error) {
      throw new PartscopeError(
        'JIRA_API_ERROR',
        'Network or runtime failure searching Jira REST API.',
        { cause: error instanceof Error ? error.message : String(error) }
      );
    }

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

    let response: JiraHttpResponse;
    try {
      response = await this.executeRequest(
        route`/rest/api/3/project/${validatedProjectKey}`,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
          },
        }
      );
    } catch (error) {
      throw new PartscopeError(
        'JIRA_API_ERROR',
        `Network or runtime failure verifying Jira project "${validatedProjectKey}".`,
        { cause: error instanceof Error ? error.message : String(error) }
      );
    }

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
        ? (parsed as { id?: unknown; key?: unknown; name?: unknown })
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

    return { id, key, name };
  }
}
