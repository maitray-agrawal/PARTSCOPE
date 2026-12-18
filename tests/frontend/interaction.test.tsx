// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import externalP204Dataset from '../../data/fixtures/p204-change-dataset.json';
import { InMemoryStorageAdapter } from '../../src/backend/repositories/InMemoryStorageAdapter';
import {
  createPartscopeContainer,
  createPartscopeHandlers,
} from '../../src/backend/resolvers/partscopeResolver';
import type { JiraClient } from '../../src/backend/services/JiraIntegrationService';
import App from '../../src/frontend/src/App';
import { ConfirmDialog } from '../../src/frontend/src/components/ConfirmDialog';
import { ChangeRegistrationForm } from '../../src/frontend/src/screens/ChangeRegistrationForm';
import { DecisionRoom } from '../../src/frontend/src/screens/DecisionRoom';
import { EvidenceMatrix } from '../../src/frontend/src/screens/EvidenceMatrix';
import { ImpactExplorer } from '../../src/frontend/src/screens/ImpactExplorer';
import {
  createForgeService,
  createMockService,
  type PartscopeService,
} from '../../src/frontend/src/services';
import { RESOLVER_OPERATIONS } from '../../src/shared/constants';
import type { DependencyDataset } from '../../src/shared/types';

afterEach(() => {
  cleanup();
});

function createBackendBackedService(options?: {
  fallbackDataset?: DependencyDataset;
  failJiraTaskIndex?: number;
}) {
  const storage = new InMemoryStorageAdapter();
  let jiraCallCount = 0;
  const jiraClient: JiraClient = {
    createIssue: async (input) => {
      jiraCallCount += 1;
      if (
        options?.failJiraTaskIndex !== undefined &&
        jiraCallCount === options.failJiraTaskIndex
      ) {
        throw new Error('Simulated Jira API failure on second task');
      }
      const key = `${input.projectKey}-${100 + jiraCallCount}`;
      return {
        id: String(100 + jiraCallCount),
        key,
        url: `https://one-atlas-euxm.atlassian.net/browse/${key}`,
      };
    },
    findIssuesByLabel: async () => [],
  };

  const container = createPartscopeContainer(
    storage,
    jiraClient,
    options?.fallbackDataset
  );
  const handlers = createPartscopeHandlers(container);
  const ctx = { accountId: 'acct-test-reviewer' };

  const service: PartscopeService = {
    getHealth: () => handlers[RESOLVER_OPERATIONS.GET_HEALTH](),
    listProjects: () => handlers[RESOLVER_OPERATIONS.LIST_PROJECTS]({ payload: {}, context: ctx }),
    scanLiveProject: (payload) =>
      handlers[RESOLVER_OPERATIONS.SCAN_LIVE_PROJECT]({ payload, context: ctx }),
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
      handlers[RESOLVER_OPERATIONS.PROPOSE_REMEDIATION]({ payload }),
    updateProposalProject: (payload) =>
      handlers[RESOLVER_OPERATIONS.UPDATE_PROPOSAL_PROJECT]({
        payload,
        context: ctx,
      }),
    recordRemediationDecision: (payload) =>
      handlers[RESOLVER_OPERATIONS.RECORD_REMEDIATION_DECISION]({
        payload,
        context: ctx,
      }),
    createRemediation: (payload) =>
      handlers[RESOLVER_OPERATIONS.CREATE_REMEDIATION]({
        payload,
        context: ctx,
      }),
    investigateWithRovo: (payload) =>
      handlers[RESOLVER_OPERATIONS.INVESTIGATE_WITH_ROVO]({ payload }),
  };

  return {
    service,
    container,
    getJiraCallCount: () => jiraCallCount,
  };
}

describe('[ui-interaction] PARTSCOPE React Screens, Accessibility & Backend Contract', () => {
  it('Cockpit loads real data without refetch loops on rerender and Change Registration validates + registers', async () => {
    const user = userEvent.setup();
    const { service } = createBackendBackedService({
      fallbackDataset: externalP204Dataset as DependencyDataset,
    });
    const listSpy = vi.spyOn(service, 'listChanges');

    const { rerender } = render(
      <App service={service} serviceMode="mock" initialScreen="cockpit" />
    );

    await waitFor(() => {
      expect(screen.getByText(/12 nodes \(VALID\)/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/Diagnostics/i)).toBeInTheDocument();
    expect(screen.queryByText(/Mode: MOCK/i)).not.toBeInTheDocument();
    expect(screen.getByText(/No engineering changes registered/i)).toBeInTheDocument();

    // Rerendering App with same service does not re-trigger initial listChanges load
    rerender(<App service={service} serviceMode="mock" initialScreen="cockpit" />);
    expect(listSpy).toHaveBeenCalledTimes(1);

    // Navigate to Register Change and verify validation + registration + analysis
    await user.click(screen.getByRole('button', { name: 'Register Change' }));
    await user.click(
      screen.getByRole('button', { name: /^Register change$/ })
    );
    expect(screen.getByText('Supplier name is required.')).toBeInTheDocument();

    await user.type(screen.getByLabelText(/Supplier/i), 'Apex Connectors');
    await user.type(screen.getByLabelText(/Change reference/i), 'PCN-UI-1');
    await user.type(screen.getByLabelText(/Old part/i), 'P-204');
    await user.type(screen.getByLabelText(/Proposed part/i), 'P-204');
    await user.click(
      screen.getByRole('button', { name: /^Register change$/ })
    );
    expect(
      screen.getByText('Proposed part must differ from the old part.')
    ).toBeInTheDocument();

    await user.clear(screen.getByLabelText(/Proposed part/i));
    await user.type(screen.getByLabelText(/Proposed part/i), 'P-204B');
    await user.type(
      screen.getByLabelText(/Summary \*/i),
      'Discontinue P-204 and propose P-204B.'
    );
    await user.click(
      screen.getByRole('button', { name: /^Register change$/ })
    );

    await waitFor(() => {
      expect(screen.getByText(/Registered PCN-UI-1/i)).toBeInTheDocument();
    });
  });

  it('ChangeRegistrationForm prevents duplicate submit while request is in flight and handles API errors', async () => {
    const user = userEvent.setup();
    let resolveRegister!: (value: Awaited<ReturnType<PartscopeService['registerChange']>>) => void;
    const mockSvc = createMockService({ delayMs: 0 });
    const delayedSpy = vi
      .spyOn(mockSvc, 'registerChange')
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveRegister = resolve;
          })
      );

    render(<ChangeRegistrationForm service={mockSvc} />);
    await user.click(screen.getByRole('button', { name: /Fill P-204/i }));
    const submitBtn = screen.getByRole('button', {
      name: /^Register change$/,
    });

    await user.click(submitBtn);
    await user.click(submitBtn);
    expect(delayedSpy).toHaveBeenCalledTimes(1);

    resolveRegister({
      ok: false,
      error: { code: 'VALIDATION_ERROR', message: 'Rejected duplicate attempt' },
    });
    await waitFor(() => {
      expect(screen.getByText('[VALIDATION_ERROR]')).toBeInTheDocument();
    });
  });

  it('ImpactExplorer integrates real backend P-204 external dataset, preserves per-edge uncertainty, and renders TRAVERSAL_LIMIT_EXCEEDED', async () => {
    const user = userEvent.setup();
    const { service } = createBackendBackedService({
      fallbackDataset: externalP204Dataset as DependencyDataset,
    });

    const reg = await service.registerChange({
      changeReference: 'PCN-P204-REAL',
      supplier: 'Synthetic Automotive',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-204B',
      summary: 'Test P-204 impact explorer',
    });
    expect(reg.ok).toBe(true);
    const change = reg.data!.change;
    const analyzed = await service.analyzeChange({ changeId: change.id });
    expect(analyzed.ok).toBe(true);

    render(
      <ImpactExplorer
        service={service}
        change={analyzed.data!.change}
        initialViewMode="graph"
      />
    );

    await waitFor(() => {
      expect(
        screen.getByText(/Impact Explorer — PCN-P204-REAL/i)
      ).toBeInTheDocument();
    });

    // Edge tooltip for DEP-04 retains POTENTIAL rather than falsely promoting to CONFIRMED
    expect(
      screen.getByText('COMP-H-410 to VAR-FLEET-VAN (POTENTIAL)')
    ).toBeInTheDocument();
    expect(
      screen.getByText('COMP-P-204 to QI-2026-07 (UNKNOWN)')
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText('Selected finding supporting evidence')
    ).toBeInTheDocument();
    expect(screen.getByText(/Ref: SYN-BOM-101/i)).toBeInTheDocument();

    // Toggle to accessible list view and verify alternate path count on SPEC-HV-012
    await user.click(screen.getByRole('button', { name: 'Accessible list view' }));
    expect(screen.getByText('Affected Vehicle Variants')).toBeInTheDocument();
    expect(screen.getAllByText(/Alternate paths: \+1/i).length).toBeGreaterThanOrEqual(
      1
    );

    // Verify TRAVERSAL_LIMIT_EXCEEDED renders incomplete assessment alert cleanly
    render(
      <ImpactExplorer
        service={service}
        change={analyzed.data!.change}
        initialError={{
          code: 'TRAVERSAL_LIMIT_EXCEEDED',
          message:
            'Impact traversal exceeded the limit of 100000 path states; assessment is incomplete.',
          details: { assessmentIncomplete: true },
        }}
      />
    );
    expect(
      screen.getByText(/Assessment incomplete \(graph complexity limit\)/i)
    ).toBeInTheDocument();
  });

  it('EvidenceMatrix filters, searches, toggles gaps-only, and inspects records via getEvidence', async () => {
    const user = userEvent.setup();
    const { service } = createBackendBackedService({
      fallbackDataset: externalP204Dataset as DependencyDataset,
    });
    const evSpy = vi.spyOn(service, 'getEvidence');

    const reg = await service.registerChange({
      changeReference: 'PCN-EV-1',
      supplier: 'Synthetic Auto',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-204B',
      summary: 'Evidence matrix test',
    });
    const change = reg.data!.change;
    await service.analyzeChange({ changeId: change.id });

    render(<EvidenceMatrix service={service} change={change} />);

    await waitFor(() => {
      expect(
        screen.getByText(/Evidence Matrix — PCN-EV-1/i)
      ).toBeInTheDocument();
    });

    await user.selectOptions(
      screen.getByLabelText('Evidence state'),
      'CONFLICTING'
    );
    expect(screen.getAllByText('SYN-PCN-401').length).toBeGreaterThanOrEqual(1);

    await user.click(screen.getByRole('checkbox'));
    await user.selectOptions(screen.getByLabelText('Evidence state'), 'ALL');
    await user.type(
      screen.getByLabelText('Search finding or source ID'),
      'EV-OLD-301'
    );

    const inspectButtons = screen.getAllByRole('button', {
      name: /Inspect/i,
    });
    await user.click(inspectButtons[0]);

    await waitFor(() => {
      expect(evSpy).toHaveBeenCalledWith({
        changeId: change.id,
        evidenceIds: ['EV-OLD-301'],
      });
    });
  });

  it('DecisionRoom enforces human-gated approval, omit-all contract, explicit Jira creation, idempotent retry, and Rovo launch', async () => {
    const user = userEvent.setup();
    const { service, getJiraCallCount } = createBackendBackedService({
      fallbackDataset: externalP204Dataset as DependencyDataset,
      failJiraTaskIndex: 2,
    });

    const reg = await service.registerChange({
      changeReference: 'PCN-DECISION-1',
      supplier: 'Synthetic Auto',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-204B',
      summary: 'Decision room workflow test',
      projectKey: 'PART',
    });
    const change = reg.data!.change;
    const asmRes = await service.analyzeChange({ changeId: change.id });
    const assessment = asmRes.data!.assessment;

    const rovoChecker = vi.fn(async () => true);
    const rovoOpener = vi
      .fn<((prompt: string) => Promise<boolean>)>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    const proposeSpy = vi.spyOn(service, 'proposeRemediation');
    const decisionSpy = vi.spyOn(service, 'recordRemediationDecision');
    const createSpy = vi.spyOn(service, 'createRemediation');

    render(
      <DecisionRoom
        service={service}
        change={change}
        assessment={assessment}
        rovoChecker={rovoChecker}
        rovoOpener={rovoOpener}
      />
    );

    // 1. Rovo availability & error handling when open() fails
    await waitFor(() => {
      expect(screen.getByText('Rovo: Available')).toBeInTheDocument();
      expect(
        screen.getByText('ROVO AGENT CONFIGURED · READ-ONLY ACTIONS')
      ).toBeInTheDocument();
    });
    expect(screen.queryByText(/Verified in site: NO/i)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Investigate with Rovo' }));
    await waitFor(() => {
      expect(screen.getByText('[ROVO_UNAVAILABLE]')).toBeInTheDocument();
    });

    // Launching Rovo succeeds without altering proposal or calling Jira
    await user.click(screen.getByRole('button', { name: 'Investigate with Rovo' }));
    await waitFor(() => {
      expect(
        screen.getByText(/Opened Rovo chat with PARTSCOPE Change Analyst/i)
      ).toBeInTheDocument();
    });
    expect(rovoOpener.mock.calls[1][0]).toContain(change.id);
    expect(getJiraCallCount()).toBe(0);

    // 2. Propose remediation (no Jira creation!)
    await user.click(
      screen.getByRole('button', { name: 'Propose Remediation Tasks' })
    );
    await waitFor(() => {
      expect(proposeSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/Proposal ID/i)).toBeInTheDocument();
    });
    expect(getJiraCallCount()).toBe(0);

    // 3. Deselecting all disables Approve Selected (never sends approvedTaskIds: [])
    await user.click(screen.getByRole('button', { name: 'Deselect all' }));
    expect(
      screen.getByRole('button', { name: 'Approve Selected (0)' })
    ).toBeDisabled();

    // 4. Approve All omits approvedTaskIds in payload and does NOT create Jira issues yet
    await user.click(screen.getByRole('button', { name: 'Approve All Tasks' }));
    const approveDialog = screen.getByRole('dialog');
    await user.click(
      within(approveDialog).getByRole('button', { name: 'Confirm Approval' })
    );

    await waitFor(() => {
      expect(decisionSpy).toHaveBeenCalledTimes(1);
    });
    expect(decisionSpy.mock.calls[0][0].approvedTaskIds).toBeUndefined();
    expect(getJiraCallCount()).toBe(0);

    // 5. Explicit Create Jira Tasks opens confirmation dialog; partial failure preserves first issue & allows idempotent retry
    await user.click(screen.getByRole('button', { name: /Create Jira Tasks/i }));
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Confirm Jira Issue Creation',
      })
    );

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(screen.getAllByText(/PART-101/).length).toBeGreaterThanOrEqual(1);
    });
    expect(
      screen.queryByText(/Persisted remediation task retrieved from backend summary/i)
    ).not.toBeInTheDocument();

    const firstIdempotencyKey = createSpy.mock.calls[0][0].idempotencyKey;
    expect(typeof firstIdempotencyKey).toBe('string');

    // Retry reuses the same idempotencyKey without changing key on retry
    await user.click(
      screen.getByRole('button', { name: /Retry Jira Task Creation/i })
    );
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Confirm Jira Issue Creation',
      })
    );

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledTimes(2);
    });
    expect(createSpy.mock.calls[1][0].idempotencyKey).toBe(firstIdempotencyKey);
  });

  it('ConfirmDialog manages focus trap, Escape handling, and focus restoration, and forgeService reports bridge failures', async () => {
    const user = userEvent.setup();
    const { useState } = await import('react');
    const onCancel = vi.fn();

    function DialogHarness() {
      const [open, setOpen] = useState(false);
      return (
        <div>
          <button type="button" onClick={() => setOpen(true)}>
            Trigger Button
          </button>
          <ConfirmDialog
            open={open}
            title="Confirm Action"
            description="Verify keyboard focus trap"
            confirmLabel="Proceed"
            onCancel={() => {
              onCancel();
              setOpen(false);
            }}
            onConfirm={() => setOpen(false)}
          />
        </div>
      );
    }

    render(<DialogHarness />);
    const triggerBtn = screen.getByRole('button', { name: 'Trigger Button' });
    triggerBtn.focus();
    await user.click(triggerBtn);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(dialog.contains(document.activeElement)).toBe(true);

    await user.keyboard('{Escape}');
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(triggerBtn);

    const forgeSvc = createForgeService();
    const healthRes = await forgeSvc.getHealth();
    expect(healthRes.ok).toBe(false);
    expect(healthRes.error?.code).toBe('INTERNAL_ERROR');
  });

  it('DecisionRoom supports selective subset approval and rejection without Jira creation', async () => {
    const user = userEvent.setup();
    const { service, getJiraCallCount } = createBackendBackedService({
      fallbackDataset: externalP204Dataset as DependencyDataset,
    });

    const reg = await service.registerChange({
      changeReference: 'PCN-REJECT-1',
      supplier: 'Synthetic Auto',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-204B',
      summary: 'Subset approval and rejection test',
      projectKey: 'PART',
    });
    const change = reg.data!.change;
    const asmRes = await service.analyzeChange({ changeId: change.id });
    const decisionSpy = vi.spyOn(service, 'recordRemediationDecision');

    render(
      <DecisionRoom
        service={service}
        change={change}
        assessment={asmRes.data!.assessment}
        rovoChecker={async () => false}
      />
    );

    await waitFor(() => {
      expect(
        screen.getByText('Rovo: Unavailable in current context')
      ).toBeInTheDocument();
    });

    await user.click(
      screen.getByRole('button', { name: 'Propose Remediation Tasks' })
    );
    await waitFor(() => {
      expect(screen.getByText(/Proposal ID/i)).toBeInTheDocument();
    });

    // Reject proposal with reason -> Create Jira Tasks button never appears
    await user.click(screen.getByRole('button', { name: 'Reject Proposal' }));
    const rejectDialog = screen.getByRole('dialog');
    await user.type(
      within(rejectDialog).getByLabelText(/Rejection reason/i),
      'Need thermal qualification proof'
    );
    await user.click(
      within(rejectDialog).getByRole('button', { name: 'Confirm Rejection' })
    );

    await waitFor(() => {
      expect(decisionSpy).toHaveBeenCalledTimes(1);
      expect(
        screen.getByLabelText(/Proposal status: REJECTED/i)
      ).toBeInTheDocument();
    });
    expect(
      screen.queryByRole('button', { name: /Create Jira Tasks/i })
    ).not.toBeInTheDocument();
    expect(getJiraCallCount()).toBe(0);
  });

  it('DecisionRoom preserves change projectKey (PSQA) when hydrating approved proposal via Rovo summary', async () => {
    const user = userEvent.setup();
    const { service } = createBackendBackedService({
      fallbackDataset: externalP204Dataset as DependencyDataset,
    });

    const reg = await service.registerChange({
      changeReference: 'PCN-HYDRATE-PSQA',
      supplier: 'Synthetic Auto',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-204B',
      summary: 'Hydrated projectKey preservation check',
      projectKey: 'PSQA',
    });
    const change = reg.data!.change;
    await service.analyzeChange({ changeId: change.id });
    const prop = await service.proposeRemediation({
      changeId: change.id,
      targetProjectKey: 'PSQA',
    });
    await service.recordRemediationDecision({
      changeId: change.id,
      proposalId: prop.data!.proposal.id,
      decision: 'APPROVE',
    });

    const refreshedAsm = (await service.getAssessment({ changeId: change.id })).data!
      .assessment;

    render(
      <DecisionRoom
        service={service}
        change={change}
        assessment={refreshedAsm}
        rovoChecker={async () => true}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Create Jira Tasks/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /Create Jira Tasks/i }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/in project PSQA\./i)).toBeInTheDocument();
  });

  it('DecisionRoom requires explicit valid project key (no PART default), validates target before creation, allows pre-creation update, locks post-creation, and renders runtime Rovo preview copy', async () => {
    const user = userEvent.setup();
    const { service } = createBackendBackedService({
      fallbackDataset: externalP204Dataset as DependencyDataset,
    });

    // Register without projectKey (simulating global Jira page entry)
    const reg = await service.registerChange({
      changeReference: 'PCN-NO-DEFAULT-PART',
      supplier: 'Synthetic Auto',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-204B',
      summary: 'Verify no silent PART default',
    });
    const change = reg.data!.change;
    const asm = (await service.analyzeChange({ changeId: change.id })).data!.assessment;

    render(
      <DecisionRoom
        service={service}
        change={change}
        assessment={asm}
        rovoChecker={async () => true}
        hostProjectKeyResolver={async () => null}
      />
    );

    const projectInput = screen.getByLabelText(/Target Jira project key \*/i) as HTMLInputElement;
    expect(projectInput.value).toBe('');

    // Empty project key blocks proposal creation
    await user.click(
      screen.getByRole('button', { name: 'Propose Remediation Tasks' })
    );
    expect(
      screen.getByText(/Enter an existing Jira project key from your site/i)
    ).toBeInTheDocument();

    // Invalid project-key syntax blocks proposal creation
    await user.type(projectInput, '123-bad!');
    await user.click(
      screen.getByRole('button', { name: 'Propose Remediation Tasks' })
    );
    expect(
      screen.getByText(/Enter a valid uppercase Jira project key/i)
    ).toBeInTheDocument();

    // Runtime Rovo preview omits verifiedInSite: false placeholder and states runtime check accurately
    await user.click(screen.getByRole('button', { name: 'Preview Rovo Context' }));
    await waitFor(() => {
      expect(
        screen.getByText(/Rovo availability is checked by the Jira runtime/i)
      ).toBeInTheDocument();
    });
    expect(screen.queryByText(/verifiedInSite/i)).not.toBeInTheDocument();

    // Valid project permits proposal creation and displays project in Proposal Summary
    await user.clear(projectInput);
    await user.type(projectInput, 'KAN');
    await user.click(
      screen.getByRole('button', { name: 'Propose Remediation Tasks' })
    );
    await waitFor(() => {
      expect(screen.getByText('Target Jira Project')).toBeInTheDocument();
      expect(screen.getByText('KAN')).toBeInTheDocument();
    });

    // Update target project before any Jira issue creation
    const editProjectInput = screen.getByLabelText(/Change target Jira project key/i);
    await user.clear(editProjectInput);
    await user.type(editProjectInput, 'PSQA');
    await user.click(screen.getByRole('button', { name: 'Update Project Key' }));
    await waitFor(() => {
      expect(screen.getByText('PSQA')).toBeInTheDocument();
    });

    // Approve & create Jira issues -> target project becomes immutable
    await user.click(screen.getByRole('button', { name: 'Approve All Tasks' }));
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Confirm Approval',
      })
    );
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /Create Jira Tasks/i })
      ).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /Create Jira Tasks/i }));
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Confirm Jira Issue Creation',
      })
    );

    await waitFor(() => {
      expect(
        screen.getByText(/Locked after Jira issue creation/i)
      ).toBeInTheDocument();
    });
    expect(
      screen.queryByRole('button', { name: 'Update Project Key' })
    ).not.toBeInTheDocument();
  });

  it('DecisionRoom surfaces Jira project permission error without creating proposal', async () => {
    const user = userEvent.setup();
    const { service } = createBackendBackedService({
      fallbackDataset: externalP204Dataset as DependencyDataset,
    });
    vi.spyOn(service, 'proposeRemediation').mockResolvedValueOnce({
      ok: false,
      error: {
        code: 'PERMISSION_DENIED',
        message: 'Jira rejected access to project "NOACCESS" with HTTP 403.',
      },
    });

    const reg = await service.registerChange({
      changeReference: 'PCN-NO-ACCESS-1',
      supplier: 'Synthetic Auto',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-204B',
      summary: 'Verify permission error visibility before proposal creation',
    });
    const change = reg.data!.change;
    const asm = (await service.analyzeChange({ changeId: change.id })).data!.assessment;

    render(
      <DecisionRoom
        service={service}
        change={change}
        assessment={asm}
        rovoChecker={async () => false}
        hostProjectKeyResolver={async () => null}
      />
    );

    const projectInput = screen.getByLabelText(/Target Jira project key \*/i);
    await user.type(projectInput, 'NOACCESS');
    await user.click(
      screen.getByRole('button', { name: 'Propose Remediation Tasks' })
    );

    await waitFor(() => {
      expect(screen.getByText('[PERMISSION_DENIED]')).toBeInTheDocument();
      expect(screen.getByText(/HTTP 403/i)).toBeInTheDocument();
    });
    expect(screen.queryByText(/Proposal ID/i)).not.toBeInTheDocument();
  });

  it('registers and analyzes no-impact preset P-999 -> P-999B end-to-end against external P-204 dataset', async () => {
    const user = userEvent.setup();
    const { service } = createBackendBackedService({
      fallbackDataset: externalP204Dataset as DependencyDataset,
    });

    render(<App service={service} serviceMode="mock" initialScreen="register" />);

    await user.click(
      screen.getByRole('button', { name: /Fill P-999 → P-999B \(no-impact\) example/i })
    );
    await user.click(screen.getByRole('button', { name: /^Register change$/ }));

    await waitFor(() => {
      expect(screen.getByText(/Registered PCN-2026-999B-NEW/i)).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Run impact analysis' }));
    await waitFor(() => {
      expect(screen.getByText(/0 downstream finding\(s\)/i)).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Open Impact Explorer' }));
    await waitFor(() => {
      expect(screen.getByText('No downstream impact detected')).toBeInTheDocument();
    });
  });
});
