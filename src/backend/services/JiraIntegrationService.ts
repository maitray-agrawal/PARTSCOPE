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

export interface JiraClient {
  createIssue(input: CreateJiraIssueInput): Promise<CreatedJiraIssue>;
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
    method: 'POST';
    headers: Record<string, string>;
    body: string;
  }
) => Promise<JiraHttpResponse>;

const PROJECT_KEY_REGEX = /^[A-Z][A-Z0-9_]{0,19}$/;
const ALLOWED_ISSUE_TYPES = new Set(['Task', 'Bug', 'Story']);
const MAX_SUMMARY_LENGTH = 255;
const MAX_DESCRIPTION_LENGTH = 30000;
const MAX_ERROR_SNIPPET_LENGTH = 500;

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
    const projectKey =
      typeof input?.projectKey === 'string' ? input.projectKey.trim().toUpperCase() : '';
    const summary = typeof input?.summary === 'string' ? input.summary.trim() : '';
    const description =
      typeof input?.description === 'string' ? input.description.trim() : '';
    const issueType = input?.issueType;

    if (!PROJECT_KEY_REGEX.test(projectKey)) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        `Invalid Jira projectKey "${projectKey}". Expected 1-20 uppercase alphanumeric/underscore characters starting with A-Z.`
      );
    }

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

    let browseUrl: string | null = null;
    if (typeof data.self === 'string' && data.self.trim()) {
      try {
        const origin = new URL(data.self).origin;
        if (origin && origin !== 'null') {
          browseUrl = `${origin}/browse/${data.key}`;
        }
      } catch {
        browseUrl = null;
      }
    }

    return {
      id: data.id,
      key: data.key,
      url: browseUrl,
    };
  }
}
