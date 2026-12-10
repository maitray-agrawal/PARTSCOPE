import { describe, expect, it } from 'vitest';
import {
  formatJiraLabel,
  JiraIntegrationService,
  type JiraHttpResponse,
} from '../../src/backend/services/JiraIntegrationService';

function jsonResponse(
  status: number,
  body: unknown,
  ok: boolean = status >= 200 && status < 300
): JiraHttpResponse {
  return {
    ok,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    json: async () => body,
  };
}

describe('JiraIntegrationService', () => {
  it('validates projectKey, issueType, summary, and description before calling Jira', async () => {
    let called = false;
    const service = new JiraIntegrationService(async () => {
      called = true;
      return jsonResponse(201, { id: '1', key: 'ENG-1' });
    });

    await expect(
      service.createIssue({
        projectKey: 'bad-key!',
        summary: 'Valid summary',
        description: 'Valid description',
        issueType: 'Task',
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      service.createIssue({
        projectKey: 'ENG',
        summary: '   ',
        description: 'Valid description',
        issueType: 'Task',
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      service.createIssue({
        projectKey: 'ENG',
        summary: 'Valid summary',
        description: '',
        issueType: 'Task',
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      service.createIssue({
        projectKey: 'ENG',
        summary: 'Valid summary',
        description: 'Valid description',
        issueType: 'Epic' as 'Task',
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    expect(called).toBe(false);
  });

  it('sends valid ADF description and sanitized labels and handles valid or malformed self URLs', async () => {
    let capturedBody = '';
    const service = new JiraIntegrationService(async (_path, init) => {
      capturedBody = init.body;
      return jsonResponse(201, {
        id: '10042',
        key: 'ENG-42',
        self: 'https://one-atlas-euxm.atlassian.net/rest/api/3/issue/10042',
      });
    });

    const created = await service.createIssue({
      projectKey: 'eng',
      summary: 'Review thermal spec conflict',
      description: 'First paragraph.\n\nSecond paragraph.',
      issueType: 'Task',
      priority: 'Highest',
      labels: ['PARTSCOPE', 'partscope-change-EC-P204-P204B', 'PARTSCOPE'],
    });

    expect(created).toEqual({
      id: '10042',
      key: 'ENG-42',
      url: 'https://one-atlas-euxm.atlassian.net/browse/ENG-42',
    });

    const parsed = JSON.parse(capturedBody) as {
      fields: {
        project: { key: string };
        description: { type: string; version: number; content: unknown[] };
        labels: string[];
      };
    };
    expect(parsed.fields.project.key).toBe('ENG');
    expect(parsed.fields.description.type).toBe('doc');
    expect(parsed.fields.description.version).toBe(1);
    expect(parsed.fields.description.content).toHaveLength(2);
    expect(parsed.fields.labels).toEqual([
      'partscope',
      'partscope-change-ec-p204-p204b',
    ]);
    expect(formatJiraLabel('  Prop:EC/1  ')).toBe('prop-ec-1');

    // Invalid self URL still succeeds with url: null
    const badUrlService = new JiraIntegrationService(async () =>
      jsonResponse(201, { id: '10043', key: 'ENG-43', self: 'not-a-valid-url' })
    );
    const createdBadUrl = await badUrlService.createIssue({
      projectKey: 'ENG',
      summary: 'Test bad self URL',
      description: 'Details',
      issueType: 'Task',
    });
    expect(createdBadUrl).toEqual({ id: '10043', key: 'ENG-43', url: null });
  });

  it('distinguishes 401/403 PERMISSION_DENIED from 400, 429, 500, network, and malformed body failures', async () => {
    for (const status of [401, 403]) {
      const svc = new JiraIntegrationService(async () =>
        jsonResponse(status, { errorMessages: ['Unauthorized'] }, false)
      );
      await expect(
        svc.createIssue({
          projectKey: 'ENG',
          summary: 'Test auth',
          description: 'Desc',
          issueType: 'Task',
        })
      ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    }

    for (const status of [400, 429, 500]) {
      const svc = new JiraIntegrationService(async () =>
        jsonResponse(status, { errorMessages: [`HTTP ${status}`] }, false)
      );
      await expect(
        svc.createIssue({
          projectKey: 'ENG',
          summary: 'Test API error',
          description: 'Desc',
          issueType: 'Task',
        })
      ).rejects.toMatchObject({
        code: 'JIRA_API_ERROR',
        details: { status },
      });
    }

    const networkSvc = new JiraIntegrationService(async () => {
      throw new Error('ECONNRESET');
    });
    await expect(
      networkSvc.createIssue({
        projectKey: 'ENG',
        summary: 'Test network error',
        description: 'Desc',
        issueType: 'Task',
      })
    ).rejects.toMatchObject({ code: 'JIRA_API_ERROR' });

    const invalidJsonSvc = new JiraIntegrationService(async () => ({
      ok: true,
      status: 201,
      text: async () => '<html>bad</html>',
      json: async () => {
        throw new SyntaxError('Unexpected token <');
      },
    }));
    await expect(
      invalidJsonSvc.createIssue({
        projectKey: 'ENG',
        summary: 'Test invalid JSON',
        description: 'Desc',
        issueType: 'Task',
      })
    ).rejects.toMatchObject({ code: 'JIRA_API_ERROR' });

    const missingKeySvc = new JiraIntegrationService(async () =>
      jsonResponse(201, { id: '123' })
    );
    await expect(
      missingKeySvc.createIssue({
        projectKey: 'ENG',
        summary: 'Test missing key',
        description: 'Desc',
        issueType: 'Task',
      })
    ).rejects.toMatchObject({ code: 'JIRA_API_ERROR' });
  });
});
