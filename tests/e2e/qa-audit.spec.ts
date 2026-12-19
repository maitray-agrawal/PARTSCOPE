import os from 'node:os';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const SCREENSHOT_DIR = path.join(
  process.env.QA_OUTPUT_DIR ?? path.join(os.tmpdir(), 'partscope-qa'),
  'screenshots'
);

function trackNetworkAndConsole(page: Page) {
  const consoleErrors: string[] = [];
  const externalRequests: string[] = [];
  const failedRequests: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => {
    consoleErrors.push(`pageerror: ${err.message}`);
  });
  page.on('request', (req) => {
    const url = req.url();
    if (
      !url.startsWith('http://127.0.0.1:4173') &&
      !url.startsWith('http://localhost:4173') &&
      !url.startsWith('data:') &&
      !url.startsWith('blob:')
    ) {
      externalRequests.push(url);
    }
  });
  page.on('requestfailed', (req) => {
    failedRequests.push(`${req.url()} -> ${req.failure()?.errorText ?? 'failed'}`);
  });

  return { consoleErrors, externalRequests, failedRequests };
}

test.describe('PARTSCOPE Red-Team E2E Audit (Mock Mode)', () => {
  test('A1/A2/A15/C1: first run, DEMO P-204 & P-999 flows, zero external requests, zero console errors', async ({
    page,
    browserName,
  }) => {
    const telemetry = trackNetworkAndConsole(page);
    const startMs = Date.now();

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'PARTSCOPE' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Engineering Cockpit', exact: true })).toBeVisible();

    const loadMs = Date.now() - startMs;
    console.log(`[QA][${browserName}] First load: ${loadMs}ms`);

    await page.screenshot({
      path: `${SCREENSHOT_DIR}/${browserName}-A1-cockpit.png`,
      fullPage: true,
    });

    // Register & analyze P-204 -> P-204B
    await page.getByRole('button', { name: 'Register Change', exact: true }).click();
    await page.getByRole('button', { name: /Fill P-204 → P-204B example/i }).click();
    await page.getByRole('button', { name: /^Register change$/ }).click();
    await page.getByRole('button', { name: /Run impact analysis/i }).click();
    await expect(page.getByText(/Analysis complete:/i)).toBeVisible();

    const p204InsightMs = Date.now() - startMs;
    console.log(`[QA][${browserName}] P-204 first insight: ${p204InsightMs}ms`);

    await page.getByRole('button', { name: /Open Impact Explorer/i }).click();
    await expect(
      page.getByRole('region', { name: /Impact summary and review priority/i })
    ).toBeVisible();
    await page.screenshot({
      path: `${SCREENSHOT_DIR}/${browserName}-A2-impact-p204.png`,
      fullPage: true,
    });

    // Verify Evidence Matrix
    await page.getByRole('button', { name: 'Evidence Matrix', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Evidence Matrix' })).toBeVisible();
    await page.screenshot({
      path: `${SCREENSHOT_DIR}/${browserName}-A2-evidence.png`,
      fullPage: true,
    });

    // Register & analyze P-999 -> P-999B (no-impact check)
    await page.getByRole('button', { name: 'Register Change', exact: true }).click();
    await page.getByRole('button', { name: /Fill P-999 → P-999B/i }).click();
    await page.getByRole('button', { name: /^Register change$/ }).click();
    await page.getByRole('button', { name: /Run impact analysis/i }).click();
    await expect(page.getByText(/No downstream dependencies/i)).toBeVisible();

    expect(telemetry.externalRequests, 'External origin requests').toEqual([]);
    expect(telemetry.failedRequests, 'Failed network requests').toEqual([]);
    expect(telemetry.consoleErrors, 'Console/page errors').toEqual([]);
  });

  test('A3: standalone mock LIVE empty state + Decision Room two-step approval & lock', async ({
    page,
    browserName,
  }) => {
    const telemetry = trackNetworkAndConsole(page);
    await page.goto('/');

    // In standalone mock mode, LIVE scan honestly reports 0 issues (never fabricates live Jira data)
    await page.getByRole('button', { name: 'LIVE Jira Project' }).click();
    await page.getByRole('button', { name: 'Register Change', exact: true }).click();
    await expect(page.getByLabel(/Accessible Jira projects/i)).toBeVisible();
    await page.getByRole('button', { name: /Scan Jira project/i }).click();
    await expect(page.getByText(/No issues found in PSQA/i)).toBeVisible();

    // Verify full Decision Room approval -> Jira create -> lock on P-204
    await page.getByRole('button', { name: 'DEMO (Seeded Data)', exact: true }).click();
    await page.getByRole('button', { name: 'Register Change', exact: true }).click();
    await page.getByRole('button', { name: /Fill P-204 → P-204B example/i }).click();
    await page.getByRole('button', { name: /^Register change$/ }).click();
    await page.getByRole('button', { name: /Run impact analysis/i }).click();
    await expect(page.getByText(/Analysis complete:/i)).toBeVisible();

    await page.getByRole('button', { name: 'Decision Room', exact: true }).click();
    const targetInput = page.getByLabel(/Target Jira project key/i);
    if ((await targetInput.inputValue()) === '') {
      await targetInput.fill('PSQA');
    }
    await page.getByRole('button', { name: /Propose Remediation Tasks/i }).click();
    await page.getByRole('button', { name: 'Approve All Tasks' }).click();
    await page.getByRole('button', { name: 'Confirm Approval' }).click();
    await page.getByRole('button', { name: /^Create Jira Tasks/i }).click();
    await page.getByRole('button', { name: 'Confirm Jira Issue Creation' }).click();
    await expect(page.getByText(/Locked after Jira issue creation/i)).toBeVisible();

    await page.screenshot({
      path: `${SCREENSHOT_DIR}/${browserName}-A3-decision-locked.png`,
      fullPage: true,
    });

    expect(telemetry.externalRequests).toEqual([]);
    expect(telemetry.consoleErrors).toEqual([]);
  });

  test('A6: axe-core accessibility sweep across all 5 screens', async ({
    page,
    browserName,
  }) => {
    await page.goto('/');

    const allViolations: Array<{ screen: string; count: number; ids: string[] }> = [];
    for (const [label, tabName] of [
      ['cockpit', 'Engineering Cockpit'],
      ['register', 'Register Change'],
      ['impact', 'Impact Explorer'],
      ['evidence', 'Evidence Matrix'],
      ['decision', 'Decision Room'],
    ] as const) {
      await page.getByRole('button', { name: tabName, exact: true }).click();
      await page.waitForTimeout(150);
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze();
      const serious = results.violations.filter(
        (v) => v.impact === 'serious' || v.impact === 'critical'
      );
      if (serious.length > 0) {
        console.log(
          `[QA][AXE][${browserName}][${label}] ${JSON.stringify(
            serious.map((v) => ({
              id: v.id,
              impact: v.impact,
              help: v.help,
              nodes: v.nodes.slice(0, 3).map((n) => n.target.join(' ')),
            }))
          )}`
        );
        allViolations.push({
          screen: label,
          count: serious.length,
          ids: serious.map((s) => s.id),
        });
      }
    }

    expect(
      allViolations,
      `Serious/critical axe violations: ${JSON.stringify(allViolations)}`
    ).toEqual([]);
  });

  test('A7: responsive layout sweep (320, 480, 768, 1024, 1280, 1920) has zero page horizontal overflow', async ({
    page,
    browserName,
  }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Register Change', exact: true }).click();
    await page.getByRole('button', { name: /Fill P-204 → P-204B example/i }).click();
    await page.getByRole('button', { name: /^Register change$/ }).click();
    await page.getByRole('button', { name: /Run impact analysis/i }).click();
    await expect(page.getByText(/Analysis complete:/i)).toBeVisible();
    await page.getByRole('button', { name: /Open Impact Explorer/i }).click();

    const widths = [320, 480, 768, 1024, 1280, 1920];
    const overflows: string[] = [];

    for (const w of widths) {
      await page.setViewportSize({ width: w, height: 800 });
      await page.waitForTimeout(100);
      for (const tab of [
        'Engineering Cockpit',
        'Register Change',
        'Impact Explorer',
        'Evidence Matrix',
        'Decision Room',
      ]) {
        await page.getByRole('button', { name: tab, exact: true }).click();
        await page.waitForTimeout(80);
        const info = await page.evaluate(() => ({
          scrollW: document.documentElement.scrollWidth,
          innerW: window.innerWidth,
        }));
        if (info.scrollW > info.innerW + 2) {
          overflows.push(`${tab}@${w}px: scrollWidth=${info.scrollW} > innerWidth=${info.innerW}`);
        }
      }
      if (w === 320 || w === 768 || w === 1280) {
        await page.getByRole('button', { name: 'Impact Explorer', exact: true }).click();
        await page.screenshot({
          path: `${SCREENSHOT_DIR}/${browserName}-A7-impact-${w}.png`,
          fullPage: true,
        });
      }
    }

    expect(overflows, `Horizontal overflows: ${overflows.join('; ')}`).toEqual([]);
  });

  test('A8/A9: dark Jira token palette contrast, reduced motion, and grayscale screenshot', async ({
    page,
    browserName,
  }) => {
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await page.goto('/');
    await page.addStyleTag({
      content: `
        :root {
          --ds-surface: #1d2125 !important;
          --ds-surface-raised: #22272b !important;
          --ds-surface-sunken: #161a1d !important;
          --ds-border: #38414a !important;
          --ds-border-bold: #596773 !important;
          --ds-text: #dee4ea !important;
          --ds-text-subtle: #9fadbc !important;
          --ds-background-brand-bold: #579dff !important;
          --ds-background-brand-bold-hovered: #85b8ff !important;
          --ds-border-focused: #85b8ff !important;
          --ds-text-inverse: #1d2125 !important;
        }
      `,
    });

    await page.getByRole('button', { name: 'Impact Explorer', exact: true }).click();
    await page.waitForTimeout(150);
    await page.screenshot({
      path: `${SCREENSHOT_DIR}/${browserName}-A8-dark-impact.png`,
      fullPage: true,
    });

    const darkResults = await new AxeBuilder({ page })
      .withTags(['wcag2aa'])
      .include('main')
      .analyze();
    const darkContrast = darkResults.violations.filter(
      (v) => v.id === 'color-contrast' || v.impact === 'critical'
    );
    if (darkContrast.length > 0) {
      console.log(
        `[QA][DARK-AXE][${browserName}] ${JSON.stringify(
          darkContrast.map((v) => ({
            id: v.id,
            nodes: v.nodes.slice(0, 5).map((n) => ({
              target: n.target.join(' '),
              summary: n.failureSummary,
            })),
          }))
        )}`
      );
    }

    await page.addStyleTag({ content: `html { filter: grayscale(100%); }` });
    await page.screenshot({
      path: `${SCREENSHOT_DIR}/${browserName}-A9-grayscale-impact.png`,
      fullPage: true,
    });

    expect(
      darkContrast,
      `Dark-theme contrast/critical issues: ${JSON.stringify(darkContrast.map((v) => v.id))}`
    ).toEqual([]);
  });

  test('A11: reload mid-flow preserves clean screen and F-08 LIVE vs DEMO isolation holds', async ({
    page,
  }) => {
    await page.goto('/#impact');
    await expect(page.getByRole('heading', { name: /Impact Explorer/i })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: /Impact Explorer/i })).toBeVisible();

    await page.getByRole('button', { name: 'Engineering Cockpit', exact: true }).click();
    await page.getByRole('button', { name: 'LIVE Jira Project' }).click();
    await expect(page.getByText(/No engineering changes registered/i)).toBeVisible();
  });
});
