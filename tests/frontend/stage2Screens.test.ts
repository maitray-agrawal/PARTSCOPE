import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import App from '../../src/frontend/src/App';
import {
  ChangeRegistrationForm,
  submitChangeRegistration,
  validateChangeRegistration,
} from '../../src/frontend/src/screens/ChangeRegistrationForm';
import { EngineeringCockpit } from '../../src/frontend/src/screens/EngineeringCockpit';
import {
  createMockService,
  type PartscopeService,
} from '../../src/frontend/src/services';
import type { RegisterChangeRequest } from '../../src/shared/api';
import type { Assessment, EngineeringChange } from '../../src/shared/types';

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

function makeSampleChange(id: string, ref: string): EngineeringChange {
  return {
    id,
    changeReference: ref,
    supplier: 'Synthetic Auto Parts Co',
    oldComponentId: 'COMP-A',
    proposedComponentId: 'COMP-B',
    summary: 'Synthetic component substitution',
    status: 'REMEDIATION_CREATED',
    createdAt: '2026-12-12T00:00:00.000Z',
    updatedAt: '2026-12-12T00:00:00.000Z',
  };
}

function makeSampleAssessment(
  changeId: string,
  issueKeys: string[]
): Assessment {
  return {
    id: `ASM-${changeId}`,
    changeId,
    rootComponentId: 'COMP-A',
    analyzedAt: '2026-12-12T00:00:00.000Z',
    findings: [
      {
        id: 'F-1',
        nodeId: 'VAR-1',
        node: {
          id: 'VAR-1',
          code: 'VAR-01',
          name: 'Synthetic Variant 1',
          type: 'VEHICLE_VARIANT',
        },
        depth: 1,
        relationshipPath: ['COMP-A', 'VAR-1'],
        edgeIds: ['E-1'],
        edgeClassifications: ['POTENTIAL'],
        alternatePathCount: 0,
        classification: 'POTENTIAL',
        evidenceIds: ['EV-1'],
        evidenceStatusSummary: 'OUTDATED',
        rationale: 'Potential carry-over usage.',
      },
      {
        id: 'F-2',
        nodeId: 'SPEC-1',
        node: {
          id: 'SPEC-1',
          code: 'SPEC-01',
          name: 'Synthetic Spec 1',
          type: 'SPECIFICATION',
        },
        depth: 1,
        relationshipPath: ['COMP-A', 'SPEC-1'],
        edgeIds: ['E-2'],
        edgeClassifications: ['CONFIRMED'],
        alternatePathCount: 0,
        classification: 'CONFIRMED',
        evidenceIds: ['EV-2'],
        evidenceStatusSummary: 'MISSING',
        rationale: 'Missing spec report.',
      },
    ],
    evidence: [
      {
        id: 'EV-1',
        title: 'Carry-over BOM',
        sourceReference: 'DOC-1',
        sourceType: 'BOM_RECORD',
        revision: 'Rev 1',
        status: 'OUTDATED',
        reviewDate: '2025-01-01',
        summary: 'Superseded draft.',
      },
      {
        id: 'EV-2',
        title: 'Thermal Test',
        sourceReference: 'LAB-2',
        sourceType: 'TEST_REPORT',
        revision: 'Rev 1',
        status: 'MISSING',
        reviewDate: null,
        summary: 'Not uploaded.',
      },
    ],
    summaryCounts: {
      totalFindings: 2,
      byNodeType: {
        COMPONENT: 0,
        VEHICLE_VARIANT: 1,
        SPECIFICATION: 1,
        VALIDATION_PROCEDURE: 0,
        QUALITY_INVESTIGATION: 0,
      },
      byClassification: { CONFIRMED: 1, POTENTIAL: 1, UNKNOWN: 0 },
      byEvidenceStatus: { CURRENT: 0, OUTDATED: 1, MISSING: 1, CONFLICTING: 0 },
      evidenceGapCount: 2,
    },
    approvalStatus: 'REMEDIATION_CREATED',
    createdJiraIssueKeys: issueKeys,
    warnings: [],
  };
}

describe('Stage 2 App shell, Engineering Cockpit, and Change Registration', () => {
  it('renders App shell with skip-to-content link, guided 4-step workflow bar, mode toggle, and collapsible Diagnostics', () => {
    const svc = createMockService({ delayMs: 0 });
    const html = render(App, { service: svc, serviceMode: 'mock' });
    expect(html).toContain('Skip to main content');
    expect(html).toContain('href="#main-content"');
    expect(html).toContain('LIVE Jira Project');
    expect(html).toContain('DEMO (Seeded Data)');
    expect(html).toContain('Select project');
    expect(html).toContain('Choose changed part');
    expect(html).toContain('Review findings');
    expect(html).toContain('Approve &amp; create Jira tasks');
    expect(html).toContain('Diagnostics');
    expect(html).toContain('Engineering Cockpit');
    expect(html).toContain('Register Change');
    expect(html).toContain('Decision support only');
  });

  it('derives Engineering Cockpit counts and Jira remediation keys from provided data', () => {
    const c1 = makeSampleChange('EC-1', 'PCN-101');
    const c2 = makeSampleChange('EC-2', 'PCN-102');
    const a1 = makeSampleAssessment('EC-1', ['PS-401']);
    const a2 = makeSampleAssessment('EC-2', ['PS-402', 'PS-403']);

    const html = render(EngineeringCockpit, {
      changes: [c1, c2],
      assessmentsByChangeId: { 'EC-1': a1, 'EC-2': a2 },
      selectedChangeId: 'EC-1',
      loading: false,
      error: null,
      onRegisterChange: () => {},
      onSelectChange: () => {},
      onRunAnalysis: () => {},
      onOpenImpact: () => {},
      onRetry: () => {},
    });

    // 2 changes, 4 total findings, 4 evidence gaps, 3 Jira keys
    expect(html).toContain('>2<');
    expect(html).toContain('>4<');
    expect(html).toContain('>3<');
    expect(html).toContain('PS-401, PS-402, PS-403');
    expect(html).toContain('Register change');
  });

  it('renders Engineering Cockpit loading, empty, API error, and permission error states', () => {
    const baseProps = {
      changes: [],
      assessmentsByChangeId: {},
      selectedChangeId: null,
      onRegisterChange: () => {},
      onSelectChange: () => {},
      onRunAnalysis: () => {},
      onOpenImpact: () => {},
      onRetry: () => {},
    };

    const loadingHtml = render(EngineeringCockpit, {
      ...baseProps,
      loading: true,
      error: null,
    });
    expect(loadingHtml).toContain('aria-busy="true"');

    const emptyHtml = render(EngineeringCockpit, {
      ...baseProps,
      loading: false,
      error: null,
    });
    expect(emptyHtml).toContain('No engineering changes registered');

    const apiErrorHtml = render(EngineeringCockpit, {
      ...baseProps,
      loading: false,
      error: { code: 'STORAGE_ERROR', message: 'Backend storage unavailable.' },
    });
    expect(apiErrorHtml).toContain('[STORAGE_ERROR]');
    expect(apiErrorHtml).toContain('Backend storage unavailable.');

    const permErrorHtml = render(EngineeringCockpit, {
      ...baseProps,
      loading: false,
      error: {
        code: 'PERMISSION_DENIED',
        message: 'Caller lacks read access.',
      },
    });
    expect(permErrorHtml).toContain('[PERMISSION_DENIED]');
    expect(permErrorHtml).toContain('Caller lacks read access.');
  });

  it('validates Change Registration required fields and differing old/proposed parts', () => {
    const emptyCheck = validateChangeRegistration({
      supplier: '   ',
      changeReference: '',
      oldComponentId: '',
      proposedComponentId: '',
      summary: '',
    });
    expect(emptyCheck.valid).toBe(false);
    expect(Object.keys(emptyCheck.errors)).toHaveLength(5);

    const samePartCheck = validateChangeRegistration({
      supplier: 'Kestrel Connect Systems',
      changeReference: 'PCN-204',
      oldComponentId: ' p-204 ',
      proposedComponentId: 'P-204',
      summary: 'Same part must fail',
    });
    expect(samePartCheck.valid).toBe(false);
    expect(samePartCheck.errors.proposedComponentId).toContain('must differ');

    const formWithErrorsHtml = render(ChangeRegistrationForm, {
      service: createMockService({ delayMs: 0 }),
      initialErrors: samePartCheck.errors,
    });
    expect(formWithErrorsHtml).toContain('aria-invalid="true"');
    expect(formWithErrorsHtml).toContain('reg-proposed-part-error');
    expect(formWithErrorsHtml).toContain('must differ');
  });

  it('calls registerChange with only the entered trimmed values and surfaces backend VALIDATION_ERROR', async () => {
    const registerSpy = vi.fn<
      (payload: RegisterChangeRequest) => ReturnType<PartscopeService['registerChange']>
    >(async (payload) => ({
      ok: true,
      data: {
        change: {
          id: 'EC-SPY-1',
          changeReference: payload.changeReference,
          supplier: payload.supplier,
          oldComponentId: payload.oldComponentId,
          proposedComponentId: payload.proposedComponentId,
          summary: payload.summary,
          status: 'DRAFT',
          createdAt: '2026-12-13T00:00:00.000Z',
          updatedAt: '2026-12-13T00:00:00.000Z',
        },
      },
    }));

    const baseService = createMockService({ delayMs: 0 });
    const spyService: PartscopeService = {
      ...baseService,
      registerChange: registerSpy,
    };

    // Invalid input does not call registerChange
    const invalidResult = await submitChangeRegistration(spyService, {
      supplier: '',
      changeReference: 'PCN-1',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-204',
      summary: 'Invalid',
    });
    expect(invalidResult.kind).toBe('invalid');
    expect(registerSpy).not.toHaveBeenCalled();

    // Valid input passes strictly the 5 entered fields
    const validResult = await submitChangeRegistration(spyService, {
      supplier: ' Kestrel Connect Systems ',
      changeReference: ' PCN-2026-888 ',
      oldComponentId: ' P-999 ',
      proposedComponentId: ' P-999B ',
      summary: ' Isolated bracket check ',
    });
    expect(validResult.kind).toBe('ok');
    expect(registerSpy).toHaveBeenCalledTimes(1);
    expect(registerSpy).toHaveBeenCalledWith({
      supplier: 'Kestrel Connect Systems',
      changeReference: 'PCN-2026-888',
      oldComponentId: 'P-999',
      proposedComponentId: 'P-999B',
      summary: 'Isolated bracket check',
    });

    // Service VALIDATION_ERROR (e.g., non-COMPONENT node) is returned cleanly
    const mockSvc = createMockService({ delayMs: 0 });
    const backendValidation = await submitChangeRegistration(mockSvc, {
      supplier: 'Kestrel Connect Systems',
      changeReference: 'PCN-2026-VAL-ERR',
      oldComponentId: 'SPEC-HV-012',
      proposedComponentId: 'P-204B',
      summary: 'Non-component old part check',
    });
    expect(backendValidation.kind).toBe('error');
    if (backendValidation.kind === 'error') {
      expect(backendValidation.error.code).toBe('VALIDATION_ERROR');
    }

    // Service CONFLICT (duplicate reference) is returned cleanly
    const backendConflict = await submitChangeRegistration(mockSvc, {
      supplier: 'Kestrel Connect Systems',
      changeReference: 'PCN-2026-P204B',
      oldComponentId: 'P-204',
      proposedComponentId: 'P-204B',
      summary: 'Duplicate reference check',
    });
    expect(backendConflict.kind).toBe('error');
    if (backendConflict.kind === 'error') {
      expect(backendConflict.error.code).toBe('CONFLICT');
    }
  });
});
