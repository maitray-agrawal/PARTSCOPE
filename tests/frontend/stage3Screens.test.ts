import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EvidenceMatrix } from '../../src/frontend/src/screens/EvidenceMatrix';
import { ImpactExplorer } from '../../src/frontend/src/screens/ImpactExplorer';
import { createMockService } from '../../src/frontend/src/services';
import {
  buildEvidenceMatrixRows,
  deriveSummaryCounts,
  filterAndSortEvidenceRows,
  groupFindingsByType,
} from '../../src/frontend/src/utils/assessmentSelectors';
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

async function loadSeededScenario(changeId: string): Promise<{
  change: EngineeringChange;
  assessment: Assessment;
}> {
  const svc = createMockService({ delayMs: 0 });
  const changeRes = await svc.getChange({ changeId });
  const asmRes = await svc.getAssessment({ changeId });
  if (!changeRes.ok || !changeRes.data || !asmRes.ok || !asmRes.data) {
    throw new Error(`Failed to load seeded scenario ${changeId}`);
  }
  return {
    change: changeRes.data.change,
    assessment: asmRes.data.assessment,
  };
}

describe('Stage 3 Impact Explorer and Evidence Matrix', () => {
  it('derives counts and all 5 node-type groupings from assessment data', async () => {
    const svc = createMockService({ delayMs: 0 });
    const { change, assessment } = await loadSeededScenario('EC-P204-P204B');
    const counts = deriveSummaryCounts(assessment);
    const grouped = groupFindingsByType(assessment.findings);

    expect(grouped.VEHICLE_VARIANT.length).toBe(counts.byNodeType.VEHICLE_VARIANT);
    expect(grouped.COMPONENT.length).toBe(counts.byNodeType.COMPONENT);
    expect(grouped.SPECIFICATION.length).toBe(counts.byNodeType.SPECIFICATION);
    expect(grouped.VALIDATION_PROCEDURE.length).toBe(
      counts.byNodeType.VALIDATION_PROCEDURE
    );
    expect(grouped.QUALITY_INVESTIGATION.length).toBe(
      counts.byNodeType.QUALITY_INVESTIGATION
    );

    const listHtml = render(ImpactExplorer, {
      service: svc,
      change,
      initialAssessment: assessment,
      initialViewMode: 'list',
    });

    expect(listHtml).toContain('Affected Vehicle Variants');
    expect(listHtml).toContain('Affected Components &amp; Assemblies');
    expect(listHtml).toContain('Engineering Specifications');
    expect(listHtml).toContain('Validation Procedures');
    expect(listHtml).toContain('Quality Investigations');
    expect(listHtml).toContain(`>${counts.totalFindings}<`);
  });

  it('renders focusable SVG graph nodes with aria-labels, cycle notice, gap banner, and distinct POTENTIAL/UNKNOWN styling', async () => {
    const svc = createMockService({ delayMs: 0 });
    const { change, assessment } = await loadSeededScenario('EC-P204-P204B');

    const graphHtml = render(ImpactExplorer, {
      service: svc,
      change,
      initialAssessment: assessment,
      initialViewMode: 'graph',
    });

    // Cycle notice and missing/outdated/conflicting evidence banner
    expect(graphHtml).toContain('Cycle detection notice');
    expect(graphHtml).toContain('Cycle detected on edge');
    expect(graphHtml).toContain('Evidence gaps detected');
    expect(graphHtml).toContain('OUTDATED');
    expect(graphHtml).toContain('MISSING');
    expect(graphHtml).toContain('CONFLICTING');

    // Graph container uses role="group" (not role="img") so interactive node buttons are not nested inside an image
    expect(graphHtml).toContain('role="group"');
    expect(graphHtml).not.toContain('role="img"');

    // Focusable graph nodes with aria-labels matching visible text (code, type, classification, evidence state)
    expect(graphHtml).toContain('tabindex="0"');
    expect(graphHtml).toContain(
      'aria-label="✓ H-410, COMPONENT, CONFIRMED · CURRENT"'
    );
    expect(graphHtml).toContain(
      'aria-label="◐ VAR-VAN-C2, VEHICLE_VARIANT, POTENTIAL · OUTDATED"'
    );
    expect(graphHtml).toContain(
      'aria-label="? QI-2026-07, QUALITY_INVESTIGATION, UNKNOWN · MISSING"'
    );

    // POTENTIAL and UNKNOWN preserve distinct dashed/dotted styling and labels
    expect(graphHtml).toContain('stroke-dasharray="6 4"');
    expect(graphHtml).toContain('stroke-dasharray="2 3"');

    // Check list view badges for POTENTIAL / UNKNOWN never use ps-badge--confirmed
    const listHtml = render(ImpactExplorer, {
      service: svc,
      change,
      initialAssessment: assessment,
      initialViewMode: 'list',
    });
    const potentialSection = listHtml.slice(listHtml.indexOf('VAR-VAN-C2'));
    expect(potentialSection).toContain('ps-badge--potential');
    expect(listHtml).toContain('ps-badge--unknown');
    expect(listHtml).toContain('Alternate paths: +1');
  });

  it('handles no-impact state (P-999 -> P-999B) cleanly in Impact Explorer and Evidence Matrix', async () => {
    const svc = createMockService({ delayMs: 0 });
    const { change, assessment } = await loadSeededScenario('EC-P999-P999B');

    const impactHtml = render(ImpactExplorer, {
      service: svc,
      change,
      initialAssessment: assessment,
    });
    expect(impactHtml).toContain('No downstream impact detected');
    expect(impactHtml).toContain('>0<');

    const matrixHtml = render(EvidenceMatrix, {
      service: svc,
      change,
      initialAssessment: assessment,
    });
    expect(matrixHtml).toContain('No downstream findings or evidence records');
  });

  it('filters and sorts Evidence Matrix across columns and exposes MISSING rows and live-region counts', async () => {
    const svc = createMockService({ delayMs: 0 });
    const { change, assessment } = await loadSeededScenario('EC-P204-P204B');
    const allRows = buildEvidenceMatrixRows(assessment);

    const missingRows = filterAndSortEvidenceRows(
      allRows,
      { status: 'MISSING', classification: 'ALL', search: '', gapsOnly: false },
      'nodeCode',
      'asc'
    );
    expect(missingRows.length).toBeGreaterThan(0);
    expect(missingRows.every((r) => r.evidenceStatus === 'MISSING')).toBe(true);

    const potentialRows = filterAndSortEvidenceRows(
      allRows,
      { status: 'ALL', classification: 'POTENTIAL', search: '', gapsOnly: true },
      'revision',
      'asc'
    );
    expect(potentialRows.length).toBeGreaterThan(0);
    expect(potentialRows.every((r) => r.classification === 'POTENTIAL')).toBe(
      true
    );

    const sortedBySource = filterAndSortEvidenceRows(
      allRows,
      { status: 'ALL', classification: 'ALL', search: '', gapsOnly: false },
      'sourceReference',
      'asc'
    );
    for (let i = 1; i < sortedBySource.length; i += 1) {
      expect(
        sortedBySource[i - 1].sourceReference.localeCompare(
          sortedBySource[i].sourceReference
        )
      ).toBeLessThanOrEqual(0);
    }

    const matrixHtml = render(EvidenceMatrix, {
      service: svc,
      change,
      initialAssessment: assessment,
      initialFilter: { status: 'MISSING' },
    });

    // All 6 columns + live-region count announcement + explicit MISSING row + read-only action
    expect(matrixHtml).toContain('Finding');
    expect(matrixHtml).toContain('Source ID');
    expect(matrixHtml).toContain('Revision');
    expect(matrixHtml).toContain('Evidence State');
    expect(matrixHtml).toContain('Classification');
    expect(matrixHtml).toContain('Review Action');
    expect(matrixHtml).toContain('aria-live="polite"');
    expect(matrixHtml).toContain(`Showing ${missingRows.length} of ${allRows.length} evidence link(s)`);
    expect(matrixHtml).toContain('Inspect evidence');
    expect(matrixHtml).toContain('Evidence Inspection (Read-Only)');
    expect(matrixHtml).not.toContain('Approve evidence');
  });

  it('renders loading, empty, API failure, and permission failure states for Impact Explorer and Evidence Matrix', async () => {
    const svc = createMockService({ delayMs: 0 });
    const { change } = await loadSeededScenario('EC-P204-P204B');

    const impactLoading = render(ImpactExplorer, {
      service: svc,
      change,
      initialLoading: true,
    });
    expect(impactLoading).toContain('aria-busy="true"');

    const impactEmpty = render(ImpactExplorer, {
      service: svc,
      change: null,
    });
    expect(impactEmpty).toContain('No engineering change selected');

    const impactPerm = render(ImpactExplorer, {
      service: svc,
      change,
      initialLoading: false,
      initialError: {
        code: 'PERMISSION_DENIED',
        message: 'Permission denied reading assessment.',
      },
    });
    expect(impactPerm).toContain('[PERMISSION_DENIED]');

    const matrixApiErr = render(EvidenceMatrix, {
      service: svc,
      change,
      initialLoading: false,
      initialError: {
        code: 'STORAGE_ERROR',
        message: 'Evidence storage read failed.',
      },
    });
    expect(matrixApiErr).toContain('[STORAGE_ERROR]');
    expect(matrixApiErr).toContain('Evidence storage read failed.');

    const matrixPerm = render(EvidenceMatrix, {
      service: svc,
      change,
      initialLoading: false,
      initialError: {
        code: 'PERMISSION_DENIED',
        message: 'Caller lacks evidence read permission.',
      },
    });
    expect(matrixPerm).toContain('[PERMISSION_DENIED]');
  });
});
