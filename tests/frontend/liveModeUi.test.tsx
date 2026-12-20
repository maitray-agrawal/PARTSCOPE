// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import {
  createPartscopeContainer,
  createPartscopeHandlers,
} from '../../src/backend/resolvers/partscopeResolver';
import type { JiraClient } from '../../src/backend/services/JiraIntegrationService';
import type { JiraIssueRecord } from '../../src/engine/LiveJiraGraphBuilder';
import App, { ErrorBoundary } from '../../src/frontend/src/App';
import { DecisionRoom } from '../../src/frontend/src/screens/DecisionRoom';
import type { PartscopeService } from '../../src/frontend/src/services';
import { RESOLVER_OPERATIONS } from '../../src/shared/constants';
import { PartscopeError } from '../../src/backend/errors';

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', window.location.pathname);
});

function createLiveBackendHarness(options?: { failScanWith?: 'PERMISSION_DENIED' | 'EMPTY' }) {
  const storage = new InMemoryStorageAdapter();
  const ctx = { accountId: 'acct-live-reviewer' };

  let issueSeq = 9001;
  const sampleIssuesByProject = new Map<string, JiraIssueRecord[]>();

  const jiraClient: JiraClient = {
    createIssue: async (input) => {
      const num = issueSeq++;
      const key = `${input.projectKey}-${num}`;
      const id = String(num);
      const url = `https://one-atlas-euxm.atlassian.net/browse/${key}`;
      if (input.labels?.some((l) => l.startsWith('partscope-sample-'))) {
        const list = sampleIssuesByProject.get(input.projectKey) ?? [];
        list.push({
          id,
          key,
          summary: input.summary,
          descriptionText: input.description,
          issueType: input.issueType,
          status: 'To Do',
          statusCategory: 'todo',
          components: [],
          labels: input.labels ?? [],
          fixVersions: [],
          updated: '2026-12-18T12:00:00.000Z',
          url,
          links: [],
        });
        sampleIssuesByProject.set(input.projectKey, list);
      }
      return { id, key, url };
    },
    findIssuesByLabel: async (projectKey, label) => {
      const list = sampleIssuesByProject.get(projectKey) ?? [];
      return list
        .filter((i) => i.labels.includes(label))
        .map((i) => ({
          id: i.id,
          key: i.key,
          summary: i.summary,
          projectKey,
          labels: i.labels,
          url: i.url,
        }));
    },
    listIssueLinkTypes: async () => [
      { id: '10000', name: 'Relates', inward: 'relates to', outward: 'relates to' },
    ],
    createIssueLink: async (input) => {
      for (const list of sampleIssuesByProject.values()) {
        const out = list.find((i) => i.key === input.outwardIssueKey);
        const inn = list.find((i) => i.key === input.inwardIssueKey);
        if (out && inn) {
          out.links.push({
            typeName: input.typeName,
            direction: 'outward',
            linkLabel: 'relates to',
            targetKey: inn.key,
          });
          inn.links.push({
            typeName: input.typeName,
            direction: 'inward',
            linkLabel: 'relates to',
            targetKey: out.key,
          });
        }
      }
    },
    listProjects: async () => [
      { id: '1', key: 'PSQA', name: 'PARTSCOPE QA Sandbox' },
      { id: '2', key: 'EMPTY', name: 'Zero Issue Sandbox' },
    ],
    verifyProject: async (key) => ({
      id: key === 'EMPTY' ? '2' : '1',
      key,
      name: key === 'EMPTY' ? 'Zero Issue Sandbox' : 'PARTSCOPE QA Sandbox',
    }),
    fetchProjectIssuesPaginated: async (projectKey) => {
      const seeded = sampleIssuesByProject.get(projectKey);
      if (seeded && seeded.length > 0) {
        return {
          issues: seeded,
          truncated: false,
          warnings: [],
          pagesFetched: 1,
        };
      }
      if (options?.failScanWith === 'PERMISSION_DENIED') {
        throw new PartscopeError(
          'PERMISSION_DENIED',
          `Jira rejected access to ${projectKey}.`
        );
      }
      if (options?.failScanWith === 'EMPTY' || projectKey === 'EMPTY') {
        return {
          issues: [],
          truncated: false,
          warnings: [],
          pagesFetched: 1,
        };
      }
      return {
        issues: [
          {
            id: '101',
            key: 'PSQA-10',
            summary: 'Replace regulator BRK-204',
            descriptionText: 'Primary engineering change ticket for BRK-204.',
            issueType: 'Task',
            status: 'In Progress',
            statusCategory: 'indeterminate',
            components: ['Braking'],
            labels: ['safety'],
            fixVersions: ['2027.1'],
            updated: '2026-12-16T10:00:00.000Z',
            url: 'https://one-atlas-euxm.atlassian.net/browse/PSQA-10',
            links: [
              {
                typeName: 'Blocks',
                direction: 'outward',
                linkLabel: 'blocks',
                targetKey: 'PSQA-11',
              },
            ],
          },
          {
            id: '102',
            key: 'PSQA-11',
            summary: 'Validation Bench DVP for Sedan',
            descriptionText: 'Thermal and vibration bench validation procedure.',
            issueType: 'Validation Task',
            status: 'Done',
            statusCategory: 'done',
            components: ['Braking'],
            labels: ['validation'],
            fixVersions: ['2027.1'],
            updated: '2026-11-01T10:00:00.000Z',
            url: 'https://one-atlas-euxm.atlassian.net/browse/PSQA-11',
            links: [],
          },
        ],
        truncated: false,
        warnings: [],
        pagesFetched: 1,
      };
    },
  };

  const container = createPartscopeContainer(storage, jiraClient);
  const handlers = createPartscopeHandlers(container);

  const service: PartscopeService = {
    getHealth: () => handlers[RESOLVER_OPERATIONS.GET_HEALTH](),
    listProjects: () =>
      handlers[RESOLVER_OPERATIONS.LIST_PROJECTS]({ payload: {}, context: ctx }),
    scanLiveProject: (payload) =>
      handlers[RESOLVER_OPERATIONS.SCAN_LIVE_PROJECT]({ payload, context: ctx }),
    seedLiveSampleData: (payload) =>
      handlers[RESOLVER_OPERATIONS.SEED_LIVE_SAMPLE_DATA]({ payload, context: ctx }),
    registerLiveChange: (payload) =>
      handlers[RESOLVER_OPERATIONS.REGISTER_LIVE_CHANGE]({ payload, context: ctx }),
    listChanges: () => handlers[RESOLVER_OPERATIONS.LIST_CHANGES](),
    registerChange: (payload) =>
      handlers[RESOLVER_OPERATIONS.REGISTER_CHANGE]({ payload, context: ctx }),
    getChange: (payload) => handlers[RESOLVER_OPERATIONS.GET_CHANGE]({ payload }),
    analyzeChange: (payload) =>
      handlers[RESOLVER_OPERATIONS.ANALYZE_CHANGE]({ payload }),
    getAssessment: (payload) =>
      handlers[RESOLVER_OPERATIONS.GET_ASSESSMENT]({ payload }),
    getEvidence: (payload) =>
      handlers[RESOLVER_OPERATIONS.GET_EVIDENCE]({ payload }),
    proposeRemediation: (payload) =>
      handlers[RESOLVER_OPERATIONS.PROPOSE_REMEDIATION]({ payload, context: ctx }),
    updateProposalProject: (payload) =>
      handlers[RESOLVER_OPERATIONS.UPDATE_PROPOSAL_PROJECT]({ payload, context: ctx }),
    recordRemediationDecision: (payload) =>
      handlers[RESOLVER_OPERATIONS.RECORD_REMEDIATION_DECISION]({ payload, context: ctx }),
    createRemediation: (payload) =>
      handlers[RESOLVER_OPERATIONS.CREATE_REMEDIATION]({ payload, context: ctx }),
    investigateWithRovo: (payload) =>
      handlers[RESOLVER_OPERATIONS.INVESTIGATE_WITH_ROVO]({ payload }),
  };

  return { service };
}

describe('[ui-interaction] Guided LIVE Jira workflow, Impact Summary, and Clickable Citations', () => {
  it('supports LIVE Jira scanning, candidate selection, Impact Summary ranked queue, and clickable Jira links', async () => {
    const user = userEvent.setup();
    const { service } = createLiveBackendHarness();

    render(
      <App
        service={service}
        serviceMode="mock"
        initialDataMode="LIVE"
        initialScreen="register"
      />
    );

    await waitFor(() => {
      expect(screen.getByLabelText(/Accessible Jira projects/i)).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Scan Jira project/i }));

    await waitFor(() => {
      expect(screen.getByText(/Scanned PSQA/i)).toBeInTheDocument();
    });

    // Pick extracted part candidate BRK-204
    const brkBtn = screen.getByRole('button', { name: /BRK-204/i });
    await user.click(brkBtn);

    await user.type(screen.getByLabelText(/Supplier \*/i), 'Apex Brakes');
    await user.type(screen.getByLabelText(/Proposed part \*/i), 'BRK-204B');
    await user.click(screen.getByRole('button', { name: /^Register change$/ }));

    await waitFor(() => {
      expect(screen.getByText(/Registered ECN-BRK-204/i)).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Run impact analysis/i }));

    await waitFor(() => {
      expect(screen.getByText(/Analysis complete:/i)).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Open Impact Explorer/i }));

    // Impact Summary and Needs Human Review First queue visible
    await waitFor(() => {
      expect(
        screen.getByRole('region', { name: /Impact summary and review priority/i })
      ).toBeInTheDocument();
    });
    expect(screen.getByText(/Needs human review first/i)).toBeInTheDocument();

    // Clickable Jira citation link rendered in finding sidebar
    const jiraLink = screen.getAllByRole('link', { name: /Open Jira citation/i })[0];
    expect(jiraLink).toHaveAttribute(
      'href',
      expect.stringMatching(/^https:\/\/one-atlas-euxm\.atlassian\.net\/browse\//)
    );

    // Navigate to Evidence Matrix and confirm clickable Jira browse link appears there too
    await user.click(screen.getByRole('button', { name: 'Evidence Matrix' }));
    await waitFor(() => {
      expect(
        screen.getAllByRole('link', { name: /Open Jira issue/i }).length
      ).toBeGreaterThanOrEqual(1);
    });
  });

  it('renders permission-denied and empty 0-issue states clearly in LIVE Jira scan', async () => {
    const user = userEvent.setup();
    const { service: deniedService } = createLiveBackendHarness({
      failScanWith: 'PERMISSION_DENIED',
    });

    render(
      <App
        service={deniedService}
        serviceMode="mock"
        initialDataMode="LIVE"
        initialScreen="register"
      />
    );

    await waitFor(() => {
      expect(screen.getByLabelText(/Accessible Jira projects/i)).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /Scan Jira project/i }));

    await waitFor(() => {
      expect(screen.getByText('[PERMISSION_DENIED]')).toBeInTheDocument();
    });

    cleanup();

    const { service: emptyService } = createLiveBackendHarness({
      failScanWith: 'EMPTY',
    });
    render(
      <App
        service={emptyService}
        serviceMode="mock"
        initialDataMode="LIVE"
        initialScreen="register"
      />
    );

    await waitFor(() => {
      expect(screen.getByLabelText(/Accessible Jira projects/i)).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /Scan Jira project/i }));

    await waitFor(() => {
      expect(screen.getByText(/No issues found in PSQA/i)).toBeInTheDocument();
    });
  });

  it('F-06/F-07/F-08/F-12: scopes scans per project, shows truncation & all warnings, isolates LIVE vs DEMO Cockpit KPIs, and tracks Step 1 accurately', async () => {
    const user = userEvent.setup();
    const { service } = createLiveBackendHarness();

    // Inject truncation + multiple warnings for PSQA scan
    const baseScan = service.scanLiveProject.bind(service);
    service.scanLiveProject = async (payload) => {
      const res = await baseScan(payload);
      if (res.ok && res.data && payload.projectKey === 'PSQA') {
        return {
          ok: true,
          data: {
            ...res.data,
            truncated: true,
            warnings: [
              'Skipped malformed link on PSQA-99.',
              'Project scan reached the configured 500-issue cap.',
            ],
          },
        };
      }
      return res;
    };

    // Seed a DEMO change so we can verify LIVE Cockpit hides DEMO findings/KPIs
    const demoReg = await service.registerChange({
      changeReference: 'PCN-DEMO-ISOLATED',
      supplier: 'Kestrel Demo',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-204B',
      summary: 'Seeded demo change for Cockpit isolation check',
    });
    await service.analyzeChange({ changeId: demoReg.data!.change.id });

    render(
      <App
        service={service}
        serviceMode="mock"
        initialDataMode="LIVE"
        initialScreen="cockpit"
      />
    );

    // Step 1 must NOT show complete before a project scan completes
    const step1Btn = screen.getByRole('button', { name: /1 Select project/i });
    expect(step1Btn).toHaveAttribute('data-complete', 'false');

    // LIVE Cockpit hides DEMO rows & shows 0 active LIVE changes + count note
    await waitFor(() => {
      expect(
        screen.getByText(/1 change\(s\) exist in DEMO \(Seeded Data\) mode/i)
      ).toBeInTheDocument();
    });
    expect(screen.queryByText('PCN-DEMO-ISOLATED')).not.toBeInTheDocument();

    // Toggle to DEMO mode shows the DEMO change
    await user.click(screen.getByRole('button', { name: 'DEMO (Seeded Data)' }));
    await waitFor(() => {
      expect(screen.getByText('PCN-DEMO-ISOLATED')).toBeInTheDocument();
    });

    // Switch back to LIVE and go to Register Change -> Step 1 & Step 2
    await user.click(screen.getByRole('button', { name: 'LIVE Jira Project' }));
    await user.click(screen.getByRole('button', { name: 'Register Change' }));

    await waitFor(() => {
      expect(screen.getByLabelText(/Accessible Jira projects/i)).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /Scan Jira project/i }));

    // Truncation banner AND both warnings[0] and warnings[1] must be rendered
    await waitFor(() => {
      expect(screen.getByText(/Partial Jira scan:/i)).toBeInTheDocument();
      expect(screen.getByText(/Skipped malformed link on PSQA-99/i)).toBeInTheDocument();
      expect(
        screen.getByText(/Project scan reached the configured 500-issue cap/i)
      ).toBeInTheDocument();
    });

    // Step 1 now complete after real scan!
    expect(
      screen.getByRole('button', { name: /1 Select project/i })
    ).toHaveAttribute('data-complete', 'true');

    // Pick BRK-204 candidate, then switch project to EMPTY -> clears stale scan & oldComponentId
    await user.click(screen.getByRole('button', { name: /BRK-204/i }));
    const oldPartInput = screen.getByLabelText(/Old part or Jira issue \*/i) as HTMLInputElement;
    expect(oldPartInput.value).toBe('PART-BRK-204');

    await user.selectOptions(screen.getByLabelText(/Accessible Jira projects/i), 'EMPTY');
    expect(oldPartInput.value).toBe('');
    expect(screen.queryByText(/Scanned PSQA/i)).not.toBeInTheDocument();
  });

  it('Task-2d UI: allows pre-creation target project update and locks project key after Jira creation on a LIVE change', async () => {
    const user = userEvent.setup();
    const { service } = createLiveBackendHarness();

    render(
      <App
        service={service}
        serviceMode="mock"
        initialDataMode="LIVE"
        initialScreen="register"
      />
    );

    await waitFor(() => {
      expect(screen.getByLabelText(/Accessible Jira projects/i)).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /Scan Jira project/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /BRK-204/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /BRK-204/i }));
    await user.type(screen.getByLabelText(/Supplier \*/i), 'Apex Live Lock');
    await user.type(screen.getByLabelText(/Proposed part \*/i), 'BRK-204B-LOCK');
    await user.click(screen.getByRole('button', { name: /^Register change$/ }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Run impact analysis/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /Run impact analysis/i }));
    await waitFor(() => {
      expect(screen.getByText(/Analysis complete:/i)).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Decision Room' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Propose Remediation Tasks/i })).toBeInTheDocument();
    });
    // Live change from PSQA should prefill or accept PSQA before proposal
    const targetInput = screen.getByLabelText(/Target Jira project key/i) as HTMLInputElement;
    if (!targetInput.value) {
      await user.type(targetInput, 'PSQA');
    }
    await user.click(screen.getByRole('button', { name: /Propose Remediation Tasks/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Update Project Key' })).toBeInTheDocument();
    });

    // Update target Jira project key from PSQA to EMPTY pre-creation
    const editProjectInput = screen.getByLabelText(/Change target Jira project key/i);
    await user.clear(editProjectInput);
    await user.type(editProjectInput, 'EMPTY');
    await user.click(screen.getByRole('button', { name: 'Update Project Key' }));

    await waitFor(() => {
      expect(screen.getAllByText('EMPTY').length).toBeGreaterThanOrEqual(1);
    });

    // Human-gated approve -> confirm Jira task creation
    await user.click(screen.getByRole('button', { name: 'Approve All Tasks' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Confirm Approval' })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: 'Confirm Approval' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^Create Jira Tasks/i })).toBeEnabled();
    });
    await user.click(screen.getByRole('button', { name: /^Create Jira Tasks/i }));
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Confirm Jira Issue Creation' })
      ).toBeInTheDocument();
    });
    await user.click(
      screen.getByRole('button', { name: 'Confirm Jira Issue Creation' })
    );

    await waitFor(() => {
      expect(screen.getAllByText(/EMPTY-9001/i).length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText(/Locked after Jira issue creation/i)).toBeInTheDocument();
    });

    // Post-creation lock must prevent editing the target project key
    expect(
      screen.queryByRole('button', { name: 'Update Project Key' })
    ).not.toBeInTheDocument();
  });

  it('requires confirmation dialog before seeding LIVE sample issues, then runs Scan and analyze now', async () => {
    const user = userEvent.setup();
    const { service } = createLiveBackendHarness({ failScanWith: 'EMPTY' });

    render(
      <App
        service={service}
        serviceMode="mock"
        initialDataMode="LIVE"
        initialScreen="register"
      />
    );

    await waitFor(() => {
      expect(screen.getByLabelText(/Accessible Jira projects/i)).toBeInTheDocument();
    });

    await user.selectOptions(screen.getByLabelText(/Accessible Jira projects/i), 'EMPTY');
    await user.click(
      screen.getByRole('button', { name: /Create sample engineering data/i })
    );

    // Confirmation dialog must list planned sample issues before writing anything
    await waitFor(() => {
      expect(
        screen.getByText(/Create sample engineering data in EMPTY\?/i)
      ).toBeInTheDocument();
    });
    expect(screen.getByText(/10 sample issues/i)).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Create up to 10 sample issues/i })
    );

    await waitFor(() => {
      expect(screen.getByTestId('live-sample-seed-result')).toBeInTheDocument();
      expect(screen.getByText(/10 sample issues created/i)).toBeInTheDocument();
      expect(screen.getByText(/EMPTY-9001/i)).toBeInTheDocument();
    });

    await user.click(
      screen.getByRole('button', { name: /Scan and analyze now/i })
    );

    await waitFor(() => {
      expect(screen.getByText(/Analysis complete:/i)).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Open Impact Explorer/i }));
    await waitFor(() => {
      expect(
        screen.getByRole('region', { name: /Impact summary and review priority/i })
      ).toBeInTheDocument();
    });
  });

  it('disables sample confirmation and trigger buttons on double-click / while in-flight', async () => {
    const user = userEvent.setup();
    const { service } = createLiveBackendHarness({ failScanWith: 'EMPTY' });

    let callCount = 0;
    const seedGate: {
      resolve?: (value: Awaited<ReturnType<NonNullable<typeof service.seedLiveSampleData>>>) => void;
    } = {};
    const origSeed = service.seedLiveSampleData!;
    service.seedLiveSampleData = async (req) => {
      callCount += 1;
      const actual = await origSeed(req);
      return new Promise((resolve) => {
        seedGate.resolve = () => resolve(actual);
      });
    };

    render(
      <App
        service={service}
        serviceMode="mock"
        initialDataMode="LIVE"
        initialScreen="register"
      />
    );

    await waitFor(() => {
      expect(screen.getByLabelText(/Accessible Jira projects/i)).toBeInTheDocument();
    });

    await user.click(
      screen.getByRole('button', { name: /Create sample engineering data/i })
    );
    const confirmBtn = await screen.findByRole('button', {
      name: /Create up to 10 sample issues/i,
    });
    await user.click(confirmBtn);

    // Confirm button becomes disabled & reads Submitting… while in flight
    await waitFor(() => {
      const submittingBtn = screen.getByRole('button', { name: /Submitting…/i });
      expect(submittingBtn).toBeDisabled();
    });
    expect(callCount).toBe(1);

    seedGate.resolve?.(await origSeed({ projectKey: 'PSQA' }));
    await waitFor(() => {
      expect(screen.getByTestId('live-sample-seed-result')).toBeInTheDocument();
    });
  });

  it('Phase 2.4: first-run screen offers clear DEMO & LIVE options, handles 0 accessible projects and 403 permission-denied cleanly with zero PART prefill', async () => {
    const user = userEvent.setup();
    const { service } = createLiveBackendHarness();

    // Override listProjects -> [] and seedLiveSampleData -> PERMISSION_DENIED (no Create Issues permission)
    const freshSiteService: PartscopeService = {
      ...service,
      listProjects: async () => ({
        ok: true,
        data: { projects: [], hostProjectKey: null },
      }),
      seedLiveSampleData: async () => ({
        ok: false,
        error: {
          code: 'PERMISSION_DENIED',
          message:
            'Jira rejected issue creation with HTTP 403. Verify Create Issues permission and write:jira-work scope.',
        },
      }),
    };

    render(
      <App
        service={freshSiteService}
        serviceMode="mock"
        initialDataMode="LIVE"
        initialScreen="cockpit"
      />
    );

    // Unmistakable two-option first screen on empty workspace
    await waitFor(() => {
      expect(
        screen.getByRole('region', { name: /First-run getting started options/i })
      ).toBeInTheDocument();
    });
    expect(
      screen.getByRole('button', { name: /Try built-in DEMO P-204 example/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Scan or seed a Jira project/i })
    ).toBeInTheDocument();

    // Enter LIVE workflow on a site with zero accessible projects -> friendly message, no blank screen, no PART prefill
    await user.click(
      screen.getByRole('button', { name: /Scan or seed a Jira project/i })
    );
    await waitFor(() => {
      expect(
        screen.getByText(/No accessible Jira projects found for your account/i)
      ).toBeInTheDocument();
    });
    const projectKeyInput = screen.getByLabelText(/Jira project key \*/i) as HTMLInputElement;
    expect(projectKeyInput.value).toBe('');

    // Attempting sample seeding without Create Issues permission surfaces friendly error
    await user.type(projectKeyInput, 'NOPRIV');
    await user.click(
      screen.getByRole('button', { name: /Create sample engineering data/i })
    );
    await user.click(
      await screen.findByRole('button', { name: /Create up to 10 sample issues/i })
    );
    await waitFor(() => {
      expect(screen.getByText(/Verify Create Issues permission/i)).toBeInTheDocument();
    });

    // Clicking Try built-in DEMO P-204 example switches cleanly to DEMO mode
    await user.click(
      screen.getByRole('button', { name: /Try built-in DEMO P-204 example/i })
    );
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /Fill P-204 → P-204B example/i })
      ).toBeInTheDocument();
    });
  });

  it('shows friendly Retry error on first-load failure, recovers via ErrorBoundary, and guides users when Rovo is disabled', async () => {
    const user = userEvent.setup();
    let listCalls = 0;
    const flakyHarness = createLiveBackendHarness();
    const flakyService: PartscopeService = {
      ...flakyHarness.service,
      getHealth: async () => ({
        ok: false,
        error: { code: 'INTERNAL_ERROR', message: 'Backend temporarily unavailable.' },
      }),
      listChanges: async () => {
        listCalls += 1;
        if (listCalls === 1) {
          return {
            ok: false,
            error: {
              code: 'INTERNAL_ERROR',
              message: 'Request timed out waiting for the Jira backend.',
            },
          };
        }
        return flakyHarness.service.listChanges();
      },
    };

    render(<App service={flakyService} serviceMode="forge" initialDataMode="LIVE" />);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        /Request timed out waiting for the Jira backend/i
      );
    });
    await user.click(screen.getByRole('button', { name: /^Retry$/i }));
    await waitFor(() => {
      expect(listCalls).toBe(2);
      expect(screen.getByText(/No engineering changes registered/i)).toBeInTheDocument();
    });

    cleanup();

    // ErrorBoundary catches unexpected render crash without blank screen
    const origError = console.error;
    console.error = () => {};
    try {
      const Boom = () => {
        throw new Error('Unexpected UI crash');
      };
      render(
        <ErrorBoundary>
          <Boom />
        </ErrorBoundary>
      );
      expect(screen.getByRole('alert')).toHaveTextContent(/Something went wrong/i);
      expect(screen.getByRole('button', { name: /^Retry$/i })).toBeInTheDocument();
    } finally {
      console.error = origError;
    }

    cleanup();

    // DecisionRoom guides user to Preview Rovo Context when rovo.isEnabled() throws
    render(
      <DecisionRoom
        service={flakyHarness.service}
        change={{
          id: 'EC-ROVO-OFF',
          changeReference: 'PCN-ROVO-OFF',
          supplier: 'Acme',
          oldComponentId: 'P-204',
          proposedComponentId: 'P-204B',
          summary: 'Test change',
          status: 'ANALYZED',
          mode: 'DEMO',
          createdAt: '2026-12-19T00:00:00.000Z',
          updatedAt: '2026-12-19T00:00:00.000Z',
        }}
        assessment={{
          id: 'ASM-ROVO-OFF',
          changeId: 'EC-ROVO-OFF',
          rootComponentId: 'P-204',
          mode: 'DEMO',
          analyzedAt: '2026-12-19T00:00:00.000Z',
          findings: [],
          evidence: [],
          summaryCounts: {
            totalFindings: 0,
            byNodeType: {
              COMPONENT: 0,
              VEHICLE_VARIANT: 0,
              SPECIFICATION: 0,
              VALIDATION_PROCEDURE: 0,
              QUALITY_INVESTIGATION: 0,
            },
            byClassification: { CONFIRMED: 0, POTENTIAL: 0, UNKNOWN: 0 },
            byEvidenceStatus: { CURRENT: 0, OUTDATED: 0, MISSING: 0, CONFLICTING: 0 },
            evidenceGapCount: 0,
          },
          approvalStatus: 'PENDING',
          createdJiraIssueKeys: [],
          warnings: [],
        }}
        rovoChecker={async () => {
          throw new Error('Rovo unavailable');
        }}
      />
    );
    await waitFor(() => {
      expect(screen.getByText(/Rovo: Unavailable in current context/i)).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent(
        /Click Preview Rovo Context above/i
      );
    });
  });
});
