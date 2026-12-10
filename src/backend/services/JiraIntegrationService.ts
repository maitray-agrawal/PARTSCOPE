import api, { route } from '@forge/api';
import { PartscopeError } from '../errors.js';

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

/**
 * Production Jira integration using @forge/api `api.asUser().requestJira()`.
 */
export class JiraIntegrationService implements JiraClient {
  public async createIssue(
    input: CreateJiraIssueInput
  ): Promise<CreatedJiraIssue> {
    const payload = {
      fields: {
        project: {
          key: input.projectKey,
        },
        summary: input.summary,
        issuetype: {
          name: input.issueType,
        },
        description: buildAdfDescription(input.description),
        ...(input.priority ? { priority: { name: input.priority } } : {}),
        ...(input.labels && input.labels.length > 0
          ? { labels: input.labels }
          : {}),
      },
    };

    let response: Awaited<ReturnType<ReturnType<typeof api.asUser>['requestJira']>>;
    try {
      response = await api.asUser().requestJira(route`/rest/api/3/issue`, {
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
      let bodyText = '';
      try {
        bodyText = await response.text();
      } catch {
        bodyText = '';
      }

      if (response.status === 401 || response.status === 403) {
        throw new PartscopeError(
          'PERMISSION_DENIED',
          `Jira rejected issue creation with HTTP ${response.status}. Verify user permissions and write:jira-work scope.`,
          { status: response.status, responseBody: bodyText }
        );
      }

      throw new PartscopeError(
        'JIRA_API_ERROR',
        `Jira issue creation failed with HTTP ${response.status}.`,
        { status: response.status, responseBody: bodyText }
      );
    }

    const data = (await response.json()) as {
      id?: string;
      key?: string;
      self?: string;
    };

    if (!data.key || !data.id) {
      throw new PartscopeError(
        'JIRA_API_ERROR',
        'Jira API returned an incomplete issue payload without key or id.'
      );
    }

    let browseUrl: string | null = null;
    if (data.self) {
      try {
        const origin = new URL(data.self).origin;
        browseUrl = `${origin}/browse/${data.key}`;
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
