import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ErrorBoundary } from '../../src/frontend/src/App';
import { ConfirmDialog } from '../../src/frontend/src/components/ConfirmDialog';
import { EvidenceChip } from '../../src/frontend/src/components/EvidenceChip';
import { FindingRow } from '../../src/frontend/src/components/FindingRow';
import { StateBlock } from '../../src/frontend/src/components/StateBlock';
import { StatusBadge } from '../../src/frontend/src/components/StatusBadge';
import {
  computeCockpitMetrics,
  deriveSummaryCounts,
  describeApiError,
} from '../../src/frontend/src/utils/assessmentSelectors';
import type { Assessment, EngineeringChange, ImpactFinding } from '../../src/shared/types';

const frontendRequire = createRequire(
  path.resolve(process.cwd(), 'src/frontend/package.json')
);
const React = frontendRequire('react') as {
  createElement: (
    component: unknown,
    props?: Record<string, unknown> | null,
    ...children: unknown[]
  ) => unknown;
};
const ReactDOMServer = frontendRequire('react-dom/server') as {
  renderToStaticMarkup: (element: unknown) => string;
};

function render(component: unknown, props: Record<string, unknown>): string {
  return ReactDOMServer.renderToStaticMarkup(
    React.createElement(component, props)
  );
}

describe('PARTSCOPE reusable UI components', () => {
  it('renders StatusBadge with icon + text label for all relationship and workflow states', () => {
    const confirmedHtml = render(StatusBadge, { status: 'CONFIRMED' });
    expect(confirmedHtml).toContain('CONFIRMED');
    expect(confirmedHtml).toContain('ps-badge--confirmed');
    expect(confirmedHtml).toContain('aria-hidden="true"');

    const demoConfirmedHtml = render(StatusBadge, { status: 'CONFIRMED', mode: 'DEMO' });
    expect(demoConfirmedHtml).toContain('CONFIRMED');
    expect(demoConfirmedHtml).toContain('Confirmed by explicit source record');

    const liveConfirmedHtml = render(StatusBadge, { status: 'CONFIRMED', mode: 'LIVE' });
    expect(liveConfirmedHtml).toContain('Confirmed in Jira (explicit dependency link)');
    expect(liveConfirmedHtml).toContain(
      'A recorded Jira dependency relationship; it still needs engineering review.'
    );

    const potentialHtml = render(StatusBadge, { status: 'POTENTIAL' });
    expect(potentialHtml).toContain('POTENTIAL');
    expect(potentialHtml).toContain('ps-badge--potential');

    const unknownHtml = render(StatusBadge, { status: 'UNKNOWN' });
    expect(unknownHtml).toContain('UNKNOWN');
    expect(unknownHtml).toContain('ps-badge--unknown');

    const rejectedHtml = render(StatusBadge, { status: 'REJECTED' });
    expect(rejectedHtml).toContain('REJECTED');
    expect(rejectedHtml).toContain('ps-badge--danger');
  });

  it('renders EvidenceChip with icon + text for CURRENT, OUTDATED, MISSING, and CONFLICTING', () => {
    const currentHtml = render(EvidenceChip, {
      status: 'CURRENT',
      sourceReference: 'PLM-EBOM-4410',
    });
    expect(currentHtml).toContain('CURRENT');
    expect(currentHtml).toContain('PLM-EBOM-4410');
    expect(currentHtml).toContain('ps-evidence-chip--current');

    const outdatedHtml = render(EvidenceChip, { status: 'OUTDATED' });
    expect(outdatedHtml).toContain('OUTDATED');
    expect(outdatedHtml).toContain('ps-evidence-chip--outdated');

    const missingHtml = render(EvidenceChip, { status: 'MISSING' });
    expect(missingHtml).toContain('MISSING');
    expect(missingHtml).toContain('ps-evidence-chip--missing');

    const conflictingHtml = render(EvidenceChip, { status: 'CONFLICTING' });
    expect(conflictingHtml).toContain('CONFLICTING');
    expect(conflictingHtml).toContain('ps-evidence-chip--conflicting');
  });

  it('renders FindingRow with code, hop depth, path, classification, and evidence status', () => {
    const sampleFinding: ImpactFinding = {
      id: 'FND-1',
      nodeId: 'SPEC-HV-012',
      node: {
        id: 'SPEC-HV-012',
        code: 'SPEC-HV-012',
        name: 'High-Vibration Ingress Protection Spec IP68',
        type: 'SPECIFICATION',
        revision: 'Rev 4.2',
        ownerTeam: 'Standards & Compliance',
      },
      depth: 1,
      relationshipPath: ['COMP-P-204', 'SPEC-HV-012'],
      edgeIds: ['DEP-05'],
      edgeClassifications: ['CONFIRMED'],
      alternatePathCount: 1,
      classification: 'CONFIRMED',
      evidenceIds: ['EV-SPEC-201', 'EV-CONFLICT-401'],
      evidenceStatusSummary: 'CONFLICTING',
      rationale: 'Ingress and thermal envelope governed by SPEC-HV-012.',
    };

    const html = render(FindingRow, { finding: sampleFinding });
    expect(html).toContain('SPEC-HV-012');
    expect(html).toContain('Hop 1 (Direct)');
    expect(html).toContain('Alternate paths: +1');
    expect(html).toContain('COMP-P-204 -&gt; SPEC-HV-012');
    expect(html).toContain('CONFIRMED');
    expect(html).toContain('CONFLICTING');
  });

  it('renders StateBlock loading, empty, and error states including PERMISSION_DENIED and ROVO_UNAVAILABLE', () => {
    const loadingHtml = render(StateBlock, { kind: 'loading' });
    expect(loadingHtml).toContain('aria-busy="true"');
    expect(loadingHtml).toContain('Loading PARTSCOPE data');

    const emptyHtml = render(StateBlock, {
      kind: 'empty',
      title: 'No downstream impact',
      message: 'Zero dependent entities found.',
    });
    expect(emptyHtml).toContain('No downstream impact');
    expect(emptyHtml).toContain('ps-state-block--empty');

    const permissionErrorHtml = render(StateBlock, {
      kind: 'error',
      error: {
        code: 'PERMISSION_DENIED',
        message: 'Caller lacks approval authority.',
      },
    });
    expect(permissionErrorHtml).toContain('role="alert"');
    expect(permissionErrorHtml).toContain('[PERMISSION_DENIED]');
    expect(permissionErrorHtml).toContain('Permission required');

    const rovoErrorHtml = render(StateBlock, {
      kind: 'error',
      error: {
        code: 'ROVO_UNAVAILABLE',
        message: 'Rovo is disabled on this workspace.',
      },
    });
    expect(rovoErrorHtml).toContain('[ROVO_UNAVAILABLE]');
    expect(rovoErrorHtml).toContain('Rovo unavailable');
  });

  it('renders ConfirmDialog when open and omits markup when closed', () => {
    const closedHtml = render(ConfirmDialog, {
      open: false,
      title: 'Confirm Jira Creation',
      description: 'Proceed with approved tasks.',
      confirmLabel: 'Create Jira issues',
      onConfirm: () => {},
      onCancel: () => {},
    });
    expect(closedHtml).toBe('');

    const openHtml = render(ConfirmDialog, {
      open: true,
      title: 'Confirm Jira Creation',
      description: 'Proceed with 2 approved tasks.',
      confirmLabel: 'Create Jira issues',
      onConfirm: () => {},
      onCancel: () => {},
    });
    expect(openHtml).toContain('role="dialog"');
    expect(openHtml).toContain('aria-modal="true"');
    expect(openHtml).toContain('decision support');
    expect(openHtml).toContain('Create Jira issues');
  });

  it('guards stale v2.0.0 assessment records missing newer fields, adds PERMISSION_DENIED guidance, and provides ErrorBoundary fallback', () => {
    const legacyChange = {
      id: 'EC-LEGACY-1',
      changeReference: 'PCN-OLD-1',
      supplier: 'Legacy Supplier',
      oldComponentId: 'P-1',
      proposedComponentId: 'P-2',
      summary: 'Legacy change without mode or rootIssueKey',
      status: 'ANALYZED',
      createdAt: '2026-12-01T00:00:00.000Z',
    } as unknown as EngineeringChange;
    const legacyAssessment = {
      id: 'ASM-LEGACY-1',
      changeId: 'EC-LEGACY-1',
      rootComponentId: 'P-1',
      analyzedAt: '2026-12-01T00:00:00.000Z',
      findings: undefined,
      evidence: undefined,
      createdJiraIssueKeys: undefined,
      approvalStatus: 'PENDING',
      warnings: undefined,
    } as unknown as Assessment;

    const counts = deriveSummaryCounts(legacyAssessment);
    expect(counts.totalFindings).toBe(0);
    const metrics = computeCockpitMetrics([legacyChange], {
      'EC-LEGACY-1': legacyAssessment,
    });
    expect(metrics.createdRemediationCount).toBe(0);
    expect(metrics.analyzedChanges).toBe(1);

    const perm = describeApiError({
      code: 'PERMISSION_DENIED',
      message: 'Forbidden.',
    });
    expect(perm.message).toContain('Browse Projects');
    expect(perm.message).toContain('Create Issues');
    expect(perm.message).toContain('DEMO (Seeded Data)');

    const boundaryState = ErrorBoundary.getDerivedStateFromError(
      new Error('Corrupt record')
    );
    expect(boundaryState).toEqual({
      hasError: true,
      message: 'Corrupt record',
    });
  });
});
