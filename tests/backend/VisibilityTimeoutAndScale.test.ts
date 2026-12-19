import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  JiraIntegrationService,
  type JiraHttpResponse,
} from '../../src/backend/services/JiraIntegrationService';
import { SAFE_OPERATION_TIME_BUDGET_MS } from '../../src/shared/constants';

function jsonResponse(status: number, body: unknown, headers?: Record<string, string>): JiraHttpResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    ...(headers ? { headers } : {}),
    text: async () => JSON.stringify(body),
    json: async () => body,
  };
}

function makeKeys(count: number, prefix = 'SC'): string[] {
  return Array.from({ length: count }, (_, idx) => `${prefix}-${idx + 1}`);
}

describe('Task 3: Visibility per-request timeout, deadline, and scale tests (mocked)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('aborts never-resolving bulkfetch and GET requests within budget and fails closed', async () => {
    vi.useFakeTimers();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const signals: Array<boolean> = [];
    let calls = 0;

    const svc = new JiraIntegrationService(
      (_path, init) => {
        calls += 1;
        init.signal?.addEventListener('abort', () => signals.push(true));
        return new Promise<JiraHttpResponse>(() => {
          // Intentionally never resolves
        });
      },
      { perRequestTimeoutMs: 4_000, maxRetries: 3, baseRetryDelayMs: 50 }
    );

    const start = Date.now();
    const promise = svc.filterVisibleIssueKeys(['SC-1', 'SC-2'], {
      deadlineMs: start + SAFE_OPERATION_TIME_BUDGET_MS,
      nowFn: () => Date.now(),
    });

    await vi.advanceTimersByTimeAsync(SAFE_OPERATION_TIME_BUDGET_MS + 1_000);
    const visible = await promise;

    expect(visible.size).toBe(0);
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(signals.length).toBe(calls);
    expect(Date.now() - start).toBeLessThanOrEqual(SAFE_OPERATION_TIME_BUDGET_MS + 1_000);
    expect(logSpy).toHaveBeenCalled();
  });

  it('falls back to per-key GET when bulkfetch hangs past 4s and still returns visible keys', async () => {
    vi.useFakeTimers();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    let bulkCalls = 0;
    let getCalls = 0;

    const svc = new JiraIntegrationService(
      (path, init) => {
        if (init.method === 'POST') {
          bulkCalls += 1;
          return new Promise<JiraHttpResponse>(() => {
            // Slow/hung bulkfetch
          });
        }
        getCalls += 1;
        const m = path.value.match(/\/issue\/([A-Z0-9_]+-\d+)/);
        const key = m?.[1] ?? '';
        return Promise.resolve(jsonResponse(200, { id: '1', key }));
      },
      { perRequestTimeoutMs: 4_000, maxRetries: 2, baseRetryDelayMs: 10 }
    );

    const start = Date.now();
    const promise = svc.filterVisibleIssueKeys(['SC-1', 'SC-2', 'SC-3'], {
      deadlineMs: start + SAFE_OPERATION_TIME_BUDGET_MS,
      nowFn: () => Date.now(),
    });

    await vi.advanceTimersByTimeAsync(4_100);
    const visible = await promise;

    expect(bulkCalls).toBe(1);
    expect(getCalls).toBe(3);
    expect([...visible].sort()).toEqual(['SC-1', 'SC-2', 'SC-3']);
    expect(logSpy.mock.calls.some((c) => String(c[0]).includes('bulkStatus=timeout'))).toBe(true);
  });

  it('handles 3 consecutive 429 responses on per-key GET fallback without hanging past deadline', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const delays: number[] = [];
    let getCalls = 0;

    const svc = new JiraIntegrationService(
      (_path, init) => {
        if (init.method === 'POST') {
          return Promise.resolve(jsonResponse(503, { error: 'unavailable' }));
        }
        getCalls += 1;
        if (getCalls <= 3) {
          return Promise.resolve(
            jsonResponse(429, { error: 'rate limited' }, { 'Retry-After': '1' })
          );
        }
        return Promise.resolve(jsonResponse(200, { id: '1', key: 'SC-1' }));
      },
      {
        maxRetries: 3,
        baseRetryDelayMs: 100,
        delayFn: async (ms) => {
          delays.push(ms);
        },
        perRequestTimeoutMs: 4_000,
      }
    );

    const start = Date.now();
    const visible = await svc.filterVisibleIssueKeys(['SC-1'], {
      deadlineMs: start + SAFE_OPERATION_TIME_BUDGET_MS,
      nowFn: () => Date.now(),
    });

    expect(getCalls).toBe(4);
    expect(delays.length).toBeGreaterThanOrEqual(3);
    expect([...visible]).toEqual(['SC-1']);

    // Now ensure 429 Retry-After exceeding remaining budget stops immediately instead of sleeping past deadline
    let stoppedGetCalls = 0;
    const tightSvc = new JiraIntegrationService(
      (_path, init) => {
        if (init.method === 'POST') return Promise.resolve(jsonResponse(400, {}));
        stoppedGetCalls += 1;
        return Promise.resolve(
          jsonResponse(429, {}, { 'Retry-After': '5' })
        );
      },
      { maxRetries: 3, baseRetryDelayMs: 100, perRequestTimeoutMs: 4_000 }
    );
    const tightVisible = await tightSvc.filterVisibleIssueKeys(['SC-9'], {
      deadlineMs: Date.now() + 500,
      nowFn: () => Date.now(),
    });
    expect(tightVisible.size).toBe(0);
    expect(stoppedGetCalls).toBe(1);
  });

  it('classifies mixed 200/403/404/500/503 responses accurately without retrying 5xx on per-key GET', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const statusByKey: Record<string, number> = {
      'SC-1': 200,
      'SC-2': 403,
      'SC-3': 404,
      'SC-4': 500,
      'SC-5': 503,
    };
    const hitsByKey = new Map<string, number>();

    const svc = new JiraIntegrationService(
      (path, init) => {
        if (init.method === 'POST') {
          return Promise.resolve(jsonResponse(400, { error: 'bad request' }));
        }
        const m = path.value.match(/\/issue\/([A-Z0-9_]+-\d+)/);
        const key = m?.[1] ?? '';
        hitsByKey.set(key, (hitsByKey.get(key) ?? 0) + 1);
        const status = statusByKey[key] ?? 404;
        return Promise.resolve(jsonResponse(status, status === 200 ? { id: '1', key } : {}));
      },
      { maxRetries: 3, baseRetryDelayMs: 1, delayFn: async () => {}, perRequestTimeoutMs: 4_000 }
    );

    const visible = await svc.filterVisibleIssueKeys(Object.keys(statusByKey));
    expect([...visible]).toEqual(['SC-1']);
    for (const key of Object.keys(statusByKey)) {
      expect(hitsByKey.get(key)).toBe(1);
    }
  });

  it.each([100, 500, 1000])('bounds bulkfetch chunk calls and time for %i keys', async (count) => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    let bulkCalls = 0;

    const svc = new JiraIntegrationService(
      (_path, init) => {
        bulkCalls += 1;
        const body = JSON.parse(init.body ?? '{}') as { issueIdsOrKeys: string[] };
        return Promise.resolve(
          jsonResponse(200, {
            issues: body.issueIdsOrKeys.map((key, i) => ({ id: String(i), key })),
          })
        );
      },
      { perRequestTimeoutMs: 4_000 }
    );

    const keys = makeKeys(count);
    const start = Date.now();
    const visible = await svc.filterVisibleIssueKeys(keys, {
      deadlineMs: start + SAFE_OPERATION_TIME_BUDGET_MS,
      nowFn: () => Date.now(),
    });
    const elapsed = Date.now() - start;

    expect(visible.size).toBe(count);
    expect(bulkCalls).toBe(Math.ceil(count / 100));
    expect(elapsed).toBeLessThan(SAFE_OPERATION_TIME_BUDGET_MS);
  });

  it('keeps fast visible owner keys when other keys hang past per-request timeout', async () => {
    vi.useFakeTimers();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const svc = new JiraIntegrationService(
      (path, init) => {
        if (init.method === 'POST') {
          return Promise.resolve(jsonResponse(500, {}));
        }
        const m = path.value.match(/\/issue\/([A-Z0-9_]+-\d+)/);
        const key = m?.[1] ?? '';
        if (key === 'SC-2') {
          return new Promise<JiraHttpResponse>(() => {
            // Hangs indefinitely
          });
        }
        return Promise.resolve(jsonResponse(200, { id: '1', key }));
      },
      { maxRetries: 1, baseRetryDelayMs: 1, delayFn: async () => {}, perRequestTimeoutMs: 4_000 }
    );

    const start = Date.now();
    const promise = svc.filterVisibleIssueKeys(['SC-1', 'SC-2', 'SC-3'], {
      deadlineMs: start + SAFE_OPERATION_TIME_BUDGET_MS,
      nowFn: () => Date.now(),
    });

    await vi.advanceTimersByTimeAsync(4_500);
    const visible = await promise;

    expect([...visible].sort()).toEqual(['SC-1', 'SC-3']);
    expect(Date.now() - start).toBeLessThan(SAFE_OPERATION_TIME_BUDGET_MS);
    expect(logSpy.mock.calls.some((c) => String(c[0]).includes('failed=1'))).toBe(true);
  });
});
