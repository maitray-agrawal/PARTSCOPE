import { route } from '@forge/api';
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
      capturedBody = init.body ?? '';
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

    // api.atlassian.com Forge gateway self URL must return null instead of broken api.atlassian.com/browse link
    const gatewaySelfService = new JiraIntegrationService(async () =>
      jsonResponse(201, {
        id: '10044',
        key: 'PSQA-1',
        self: 'https://api.atlassian.com/ex/jira/cloud-1/rest/api/3/issue/10044',
      })
    );
    const createdGateway = await gatewaySelfService.createIssue({
      projectKey: 'PSQA',
      summary: 'Test gateway self URL',
      description: 'Details',
      issueType: 'Task',
    });
    expect(createdGateway).toEqual({ id: '10044', key: 'PSQA-1', url: null });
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

  it('validates inputs, calls POST /rest/api/3/search/jql, filters exact label/project, and handles search failures', async () => {
    let called = false;
    const validationSvc = new JiraIntegrationService(async () => {
      called = true;
      return jsonResponse(200, { issues: [] });
    });

    await expect(
      validationSvc.findIssuesByLabel('bad-key!', 'partscope-task-1')
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(
      validationSvc.findIssuesByLabel('ENG', 'bad label" OR project = OTHER')
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(called).toBe(false);

    // Captures JQL endpoint and filters returned issues strictly by project & correlation label
    let capturedRoute: ReturnType<typeof route> | null = null;
    let capturedPayload = '';
    const matchSvc = new JiraIntegrationService(async (path, init) => {
      capturedRoute = path;
      capturedPayload = init.body ?? '';
      return jsonResponse(200, {
        issues: [
          {
            id: '1001',
            key: 'ENG-101',
            self: 'https://one-atlas-euxm.atlassian.net/rest/api/3/issue/1001',
            fields: {
              summary: 'Matched remediation task',
              labels: ['partscope', 'partscope-task-prop-1-task-1'],
              project: { key: 'ENG' },
            },
          },
          {
            id: '1002',
            key: 'OTHER-99',
            self: 'https://one-atlas-euxm.atlassian.net/rest/api/3/issue/1002',
            fields: {
              summary: 'Wrong project false positive',
              labels: ['partscope-task-prop-1-task-1'],
              project: { key: 'OTHER' },
            },
          },
          {
            id: '1003',
            key: 'ENG-103',
            fields: {
              summary: 'Wrong label prefix',
              labels: ['partscope-task-prop-1-task-10'],
              project: { key: 'ENG' },
            },
          },
        ],
      });
    });

    const matches = await matchSvc.findIssuesByLabel(
      'eng',
      'partscope-task-prop-1-task-1'
    );
    expect(capturedRoute).toEqual(route`/rest/api/3/search/jql`);
    expect(capturedRoute).not.toEqual(route`/rest/api/3/search`);
    const parsedReq = JSON.parse(capturedPayload) as {
      jql: string;
      maxResults: number;
      fields: string[];
    };
    expect(parsedReq.jql).toBe(
      'project = "ENG" AND labels = "partscope-task-prop-1-task-1"'
    );
    expect(parsedReq.maxResults).toBe(10);
    expect(parsedReq.fields).toEqual(['summary', 'labels', 'project']);
    expect(matches).toEqual([
      {
        id: '1001',
        key: 'ENG-101',
        summary: 'Matched remediation task',
        projectKey: 'ENG',
        labels: ['partscope', 'partscope-task-prop-1-task-1'],
        url: 'https://one-atlas-euxm.atlassian.net/browse/ENG-101',
      },
    ]);

    // Permission error (401/403)
    for (const status of [401, 403]) {
      const deniedSvc = new JiraIntegrationService(async () =>
        jsonResponse(status, { errorMessages: ['Forbidden'] }, false)
      );
      await expect(
        deniedSvc.findIssuesByLabel('ENG', 'partscope-task-t1')
      ).rejects.toMatchObject({ code: 'PERMISSION_DENIED', details: { status } });
    }

    // 500, network failure, and malformed payload -> JIRA_API_ERROR
    const serverErrSvc = new JiraIntegrationService(async () =>
      jsonResponse(500, { errorMessages: ['Internal error'] }, false)
    );
    await expect(
      serverErrSvc.findIssuesByLabel('ENG', 'partscope-task-t1')
    ).rejects.toMatchObject({ code: 'JIRA_API_ERROR' });

    const netErrSvc = new JiraIntegrationService(async () => {
      throw new Error('ETIMEDOUT');
    });
    await expect(
      netErrSvc.findIssuesByLabel('ENG', 'partscope-task-t1')
    ).rejects.toMatchObject({ code: 'JIRA_API_ERROR' });

    const malformedSvc = new JiraIntegrationService(async () =>
      jsonResponse(200, { notIssues: [] })
    );
    await expect(
      malformedSvc.findIssuesByLabel('ENG', 'partscope-task-t1')
    ).rejects.toMatchObject({ code: 'JIRA_API_ERROR' });
  });

  it('verifies project existence and permissions via GET /rest/api/3/project/{key}', async () => {
    let called = false;
    const badSyntaxSvc = new JiraIntegrationService(async () => {
      called = true;
      return jsonResponse(200, { id: '1', key: 'ENG', name: 'Engineering' });
    });
    await expect(badSyntaxSvc.verifyProject('bad key!')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(called).toBe(false);

    let capturedRoute: ReturnType<typeof route> | null = null;
    let capturedMethod = '';
    const validSvc = new JiraIntegrationService(async (path, init) => {
      capturedRoute = path;
      capturedMethod = init.method;
      return jsonResponse(200, {
        id: '10010',
        key: 'PSQA',
        name: 'PARTSCOPE QA Sandbox',
      });
    });

    const project = await validSvc.verifyProject('psqa');
    expect(capturedMethod).toBe('GET');
    expect(capturedRoute).toEqual(route`/rest/api/3/project/${'PSQA'}`);
    expect(project).toEqual({
      id: '10010',
      key: 'PSQA',
      name: 'PARTSCOPE QA Sandbox',
    });

    const notFoundSvc = new JiraIntegrationService(async () =>
      jsonResponse(404, { errorMessages: ['No project could be found'] }, false)
    );
    await expect(notFoundSvc.verifyProject('MISSING')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });

    for (const status of [401, 403]) {
      const deniedSvc = new JiraIntegrationService(async () =>
        jsonResponse(status, { errorMessages: ['Forbidden'] }, false)
      );
      await expect(deniedSvc.verifyProject('PSQA')).rejects.toMatchObject({
        code: 'PERMISSION_DENIED',
        details: { status },
      });
    }

    const netErrSvc = new JiraIntegrationService(async () => {
      throw new Error('ENETUNREACH');
    });
    await expect(netErrSvc.verifyProject('PSQA')).rejects.toMatchObject({
      code: 'JIRA_API_ERROR',
    });
  });
});
