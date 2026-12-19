import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiError } from '../../../shared/api';
import type {
  Assessment,
  EngineeringChange,
  Evidence,
  EvidenceStatus,
  RelationshipClassification,
} from '../../../shared/types';
import { EvidenceChip } from '../components/EvidenceChip';
import { StateBlock } from '../components/StateBlock';
import { StatusBadge } from '../components/StatusBadge';
import type { PartscopeService } from '../services';
import {
  buildEvidenceMatrixRows,
  deriveSummaryCounts,
  filterAndSortEvidenceRows,
  isSafeJiraUrl,
  type EvidenceMatrixFilter,
  type EvidenceMatrixRow,
  type EvidenceSortField,
} from '../utils/assessmentSelectors';

export interface EvidenceMatrixProps {
  service: PartscopeService;
  change: EngineeringChange | null;
  initialAssessment?: Assessment | null;
  initialLoading?: boolean;
  initialError?: ApiError | null;
  initialFilter?: Partial<EvidenceMatrixFilter>;
  onAssessmentLoaded?: (changeId: string, assessment: Assessment) => void;
  onBackToImpact?: () => void;
}

const DEFAULT_FILTER: EvidenceMatrixFilter = {
  status: 'ALL',
  classification: 'ALL',
  search: '',
  gapsOnly: false,
};

/**
 * Evidence Matrix screen: displays finding-to-evidence provenance, explicit
 * MISSING/OUTDATED/CONFLICTING gaps, filtering/sorting with live-region result
 * announcements, and read-only evidence detail inspection via getEvidence.
 */
export function EvidenceMatrix({
  service,
  change,
  initialAssessment,
  initialLoading,
  initialError = null,
  initialFilter,
  onAssessmentLoaded,
  onBackToImpact,
}: EvidenceMatrixProps) {
  const [assessment, setAssessment] = useState<Assessment | null>(
    initialAssessment ?? null
  );
  const [loading, setLoading] = useState<boolean>(
    initialLoading ??
      (Boolean(change) &&
        initialAssessment === undefined &&
        initialError === null)
  );
  const [error, setError] = useState<ApiError | null>(initialError);
  const [filter, setFilter] = useState<EvidenceMatrixFilter>({
    ...DEFAULT_FILTER,
    ...initialFilter,
  });
  const [sortField, setSortField] = useState<EvidenceSortField>('severity');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');

  const [inspectedRow, setInspectedRow] = useState<EvidenceMatrixRow | null>(
    null
  );
  const [inspectedDetail, setInspectedDetail] = useState<Evidence | null>(null);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [detailError, setDetailError] = useState<ApiError | null>(null);
  const mountedRef = useRef<boolean>(true);
  const matrixReqSeqRef = useRef<number>(0);
  const detailReqSeqRef = useRef<number>(0);
  const lastReportedRef = useRef<Assessment | null>(initialAssessment ?? null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadMatrixData = useCallback(async () => {
    if (!change) {
      setAssessment(null);
      setError(null);
      setLoading(false);
      return;
    }

    const requestSeq = ++matrixReqSeqRef.current;
    const targetChangeId = change.id;
    setLoading(true);
    setError(null);

    try {
      const [asmRes, evRes] = await Promise.all([
        service.getAssessment({ changeId: targetChangeId }),
        service.getEvidence({ changeId: targetChangeId }),
      ]);
      if (!mountedRef.current || matrixReqSeqRef.current !== requestSeq) return;

      if (!asmRes.ok || !asmRes.data) {
        setAssessment(null);
        setError(
          asmRes.error ?? {
            code: 'INTERNAL_ERROR',
            message: 'Unable to retrieve assessment for Evidence Matrix.',
          }
        );
        return;
      }

      if (!evRes.ok) {
        setAssessment(null);
        setError(
          evRes.error ?? {
            code: 'INTERNAL_ERROR',
            message: 'Unable to retrieve evidence records.',
          }
        );
        return;
      }

      const merged: Assessment = {
        ...asmRes.data.assessment,
        evidence: evRes.data?.evidence ?? asmRes.data.assessment.evidence,
      };
      setAssessment(merged);
      if (
        lastReportedRef.current?.id !== merged.id ||
        lastReportedRef.current?.analyzedAt !== merged.analyzedAt
      ) {
        lastReportedRef.current = merged;
        onAssessmentLoaded?.(targetChangeId, merged);
      }
    } catch (err: unknown) {
      if (!mountedRef.current || matrixReqSeqRef.current !== requestSeq) return;
      setAssessment(null);
      setError({
        code: 'INTERNAL_ERROR',
        message:
          err instanceof Error
            ? err.message
            : 'Unexpected error loading Evidence Matrix.',
      });
    } finally {
      if (mountedRef.current && matrixReqSeqRef.current === requestSeq) {
        setLoading(false);
      }
    }
  }, [change, onAssessmentLoaded, service]);

  useEffect(() => {
    if (
      initialAssessment !== undefined ||
      initialError !== null ||
      initialLoading !== undefined
    ) {
      if (initialAssessment !== undefined && initialAssessment !== null) {
        setAssessment(initialAssessment);
        lastReportedRef.current = initialAssessment;
      }
      return;
    }
    void loadMatrixData();
  }, [initialAssessment, initialError, initialLoading, loadMatrixData]);

  const handleSort = (field: EvidenceSortField) => {
    if (sortField === field) {
      setSortDirection((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDirection(field === 'severity' ? 'desc' : 'asc');
    }
  };

  const getAriaSort = (
    field: EvidenceSortField
  ): 'ascending' | 'descending' | 'none' => {
    if (sortField !== field) return 'none';
    return sortDirection === 'asc' ? 'ascending' : 'descending';
  };

  const handleInspectRow = async (row: EvidenceMatrixRow) => {
    setInspectedRow(row);
    setDetailError(null);
    setInspectedDetail(null);

    if (!change || row.evidenceId === 'UNLINKED') {
      return;
    }

    const requestSeq = ++detailReqSeqRef.current;
    setDetailLoading(true);

    try {
      const res = await service.getEvidence({
        changeId: change.id,
        evidenceIds: [row.evidenceId],
      });
      if (!mountedRef.current || detailReqSeqRef.current !== requestSeq) return;

      if (!res.ok || !res.data) {
        setDetailError(
          res.error ?? {
            code: 'INTERNAL_ERROR',
            message: 'Unable to retrieve evidence detail.',
          }
        );
        return;
      }

      setInspectedDetail(res.data.evidence[0] ?? null);
    } catch (err: unknown) {
      if (!mountedRef.current || detailReqSeqRef.current !== requestSeq) return;
      setDetailError({
        code: 'INTERNAL_ERROR',
        message:
          err instanceof Error
            ? err.message
            : 'Unexpected error retrieving evidence detail.',
      });
    } finally {
      if (mountedRef.current && detailReqSeqRef.current === requestSeq) {
        setDetailLoading(false);
      }
    }
  };

  if (!change) {
    return (
      <section aria-label="Evidence Matrix">
        <StateBlock
          kind="empty"
          title="No engineering change selected"
          message="Select a change in Engineering Cockpit to inspect its evidence matrix."
        />
      </section>
    );
  }

  if (loading) {
    return (
      <section aria-label="Evidence Matrix">
        <StateBlock
          kind="loading"
          title="Loading Evidence Matrix…"
          message={`Fetching cited evidence records and gap statuses for ${change.changeReference}.`}
        />
      </section>
    );
  }

  if (error) {
    return (
      <section aria-label="Evidence Matrix">
        <StateBlock
          kind="error"
          error={error}
          actionLabel="Retry"
          onAction={() => void loadMatrixData()}
        />
      </section>
    );
  }

  if (!assessment) {
    return (
      <section aria-label="Evidence Matrix">
        <StateBlock
          kind="empty"
          title="No evidence assessment available"
          message="Run impact analysis first to build the evidence matrix."
        />
      </section>
    );
  }

  const counts = deriveSummaryCounts(assessment);
  const allRows = buildEvidenceMatrixRows(assessment);
  const filteredRows = filterAndSortEvidenceRows(
    allRows,
    filter,
    sortField,
    sortDirection
  );
  const gapsInView = filteredRows.filter(
    (row) => row.evidenceStatus !== 'CURRENT'
  ).length;
  const hasGaps =
    counts.byEvidenceStatus.OUTDATED > 0 ||
    counts.byEvidenceStatus.MISSING > 0 ||
    counts.byEvidenceStatus.CONFLICTING > 0;

  return (
    <section aria-label="Evidence Matrix">
      <div className="ps-section-header">
        <div>
          <h2 className="ps-section-header__title">
            Evidence Matrix — {change.changeReference}
          </h2>
          <p className="ps-section-header__desc">
            Source provenance, revision status, and explicit evidence gaps across {allRows.length} finding-evidence link(s).
            {(assessment.mode ?? change.mode) === 'LIVE'
              ? ' LIVE evidence is inferred from Jira metadata (heuristic) and requires human confirmation.'
              : ''}
          </p>
        </div>
        {onBackToImpact && (
          <button type="button" className="ps-btn" onClick={onBackToImpact}>
            Back to Impact Explorer
          </button>
        )}
      </div>

      {hasGaps && (
        <div className="ps-alert-banner ps-alert-banner--danger" role="status">
          <strong>
            Evidence gaps require engineering attention ({counts.evidenceGapCount}):
          </strong>
          <span>
            {counts.byEvidenceStatus.OUTDATED} OUTDATED ·{' '}
            {counts.byEvidenceStatus.MISSING} MISSING ·{' '}
            {counts.byEvidenceStatus.CONFLICTING} CONFLICTING.
          </span>
        </div>
      )}

      {allRows.length === 0 ? (
        <StateBlock
          kind="empty"
          title="No downstream findings or evidence records"
          message={`Change ${change.changeReference} has no affected downstream dependencies requiring evidence review.`}
        />
      ) : (
        <>
          <div className="ps-filter-bar" role="region" aria-label="Evidence filters">
            <div className="ps-field">
              <label className="ps-field__label" htmlFor="ev-filter-status">
                Evidence state
              </label>
              <select
                id="ev-filter-status"
                className="ps-select"
                value={filter.status}
                onChange={(e) =>
                  setFilter((prev) => ({
                    ...prev,
                    status: e.target.value as EvidenceStatus | 'ALL',
                  }))
                }
              >
                <option value="ALL">All states</option>
                <option value="CURRENT">CURRENT</option>
                <option value="OUTDATED">OUTDATED</option>
                <option value="MISSING">MISSING</option>
                <option value="CONFLICTING">CONFLICTING</option>
              </select>
            </div>

            <div className="ps-field">
              <label className="ps-field__label" htmlFor="ev-filter-class">
                Classification
              </label>
              <select
                id="ev-filter-class"
                className="ps-select"
                value={filter.classification}
                onChange={(e) =>
                  setFilter((prev) => ({
                    ...prev,
                    classification: e.target.value as
                      | RelationshipClassification
                      | 'ALL',
                  }))
                }
              >
                <option value="ALL">All classifications</option>
                <option value="CONFIRMED">
                  {assessment.mode === 'LIVE'
                    ? 'Confirmed in Jira (explicit dependency link)'
                    : 'CONFIRMED'}
                </option>
                <option value="POTENTIAL">POTENTIAL</option>
                <option value="UNKNOWN">UNKNOWN</option>
              </select>
            </div>

            <div className="ps-field" style={{ flex: '1 1 200px' }}>
              <label className="ps-field__label" htmlFor="ev-filter-search">
                Search finding or source ID
              </label>
              <input
                id="ev-filter-search"
                type="search"
                className="ps-input"
                value={filter.search}
                onChange={(e) =>
                  setFilter((prev) => ({ ...prev, search: e.target.value }))
                }
                placeholder="Filter by code, source reference, or summary"
              />
            </div>

            <div className="ps-field">
              <label className="ps-field__label" htmlFor="ev-filter-gaps">
                <input
                  id="ev-filter-gaps"
                  type="checkbox"
                  checked={filter.gapsOnly}
                  onChange={(e) =>
                    setFilter((prev) => ({ ...prev, gapsOnly: e.target.checked }))
                  }
                />{' '}
                Gaps only
              </label>
            </div>
          </div>

          <p className="ps-field__hint" role="status" aria-live="polite">
            Showing {filteredRows.length} of {allRows.length} evidence link(s) ({gapsInView} gap(s) in view).
          </p>

          <div className="ps-split-layout" style={{ marginTop: '10px' }}>
            <div className="ps-table-wrap">
              <table className="ps-table">
                <thead>
                  <tr>
                    <th scope="col" aria-sort={getAriaSort('nodeCode')}>
                      <button
                        type="button"
                        className="ps-sort-btn"
                        onClick={() => handleSort('nodeCode')}
                      >
                        Finding {sortField === 'nodeCode' ? (sortDirection === 'asc' ? '▲' : '▼') : ''}
                      </button>
                    </th>
                    <th scope="col" aria-sort={getAriaSort('sourceReference')}>
                      <button
                        type="button"
                        className="ps-sort-btn"
                        onClick={() => handleSort('sourceReference')}
                      >
                        Source ID {sortField === 'sourceReference' ? (sortDirection === 'asc' ? '▲' : '▼') : ''}
                      </button>
                    </th>
                    <th scope="col" aria-sort={getAriaSort('revision')}>
                      <button
                        type="button"
                        className="ps-sort-btn"
                        onClick={() => handleSort('revision')}
                      >
                        Revision {sortField === 'revision' ? (sortDirection === 'asc' ? '▲' : '▼') : ''}
                      </button>
                    </th>
                    <th scope="col" aria-sort={getAriaSort('severity')}>
                      <button
                        type="button"
                        className="ps-sort-btn"
                        onClick={() => handleSort('severity')}
                      >
                        Evidence State {sortField === 'severity' ? (sortDirection === 'asc' ? '▲' : '▼') : ''}
                      </button>
                    </th>
                    <th scope="col" aria-sort={getAriaSort('classification')}>
                      <button
                        type="button"
                        className="ps-sort-btn"
                        onClick={() => handleSort('classification')}
                      >
                        Classification {sortField === 'classification' ? (sortDirection === 'asc' ? '▲' : '▼') : ''}
                      </button>
                    </th>
                    <th scope="col">Review Action</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.length === 0 ? (
                    <tr>
                      <td colSpan={6}>
                        No evidence rows match the current filter criteria.
                      </td>
                    </tr>
                  ) : (
                    filteredRows.map((row) => (
                      <tr
                        key={row.rowId}
                        data-active={
                          inspectedRow?.rowId === row.rowId ? 'true' : 'false'
                        }
                      >
                        <td>
                          <div className="ps-mono">
                            <strong>{row.nodeCode}</strong>
                          </div>
                          <div className="ps-field__hint">{row.nodeName}</div>
                        </td>
                        <td>
                          <div className="ps-mono">{row.sourceReference}</div>
                          <div className="ps-field__hint ps-mono">
                            {row.evidenceId}
                          </div>
                          {isSafeJiraUrl(row.url) && (
                            <a
                              href={row.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="ps-jira-link"
                            >
                              Open Jira issue ↗
                            </a>
                          )}
                        </td>
                        <td>
                          <div>{row.revision}</div>
                          <div className="ps-field__hint">
                            {row.reviewDate ? `Reviewed: ${row.reviewDate}` : 'Unreviewed'}
                          </div>
                        </td>
                        <td>
                          <EvidenceChip status={row.evidenceStatus} />
                        </td>
                        <td>
                          <StatusBadge
                            status={row.classification}
                            prefix="Classification"
                            mode={assessment.mode}
                          />
                        </td>
                        <td>
                          <button
                            type="button"
                            className="ps-btn"
                            onClick={() => void handleInspectRow(row)}
                          >
                            Inspect evidence
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <aside className="ps-detail-panel" aria-label="Evidence record details">
              <h3 className="ps-section-header__title" style={{ fontSize: '15px' }}>
                Evidence Inspection (Read-Only)
              </h3>
              {!inspectedRow && (
                <p className="ps-field__hint">
                  Select &quot;Inspect evidence&quot; on any row to view source provenance, revision history, and conflict details.
                </p>
              )}

              {inspectedRow && detailLoading && (
                <StateBlock
                  kind="loading"
                  title="Loading evidence detail…"
                  message={`Querying getEvidence for ${inspectedRow.evidenceId}.`}
                />
              )}

              {inspectedRow && !detailLoading && detailError && (
                <StateBlock kind="error" error={detailError} />
              )}

              {inspectedRow && !detailLoading && !detailError && (
                <>
                  <div className="ps-finding-row__title">
                    <span className="ps-finding-row__code">
                      {inspectedRow.nodeCode}
                    </span>
                    <strong>
                      {inspectedDetail?.title ?? inspectedRow.evidenceTitle}
                    </strong>
                  </div>
                  <div className="ps-row-actions">
                    <EvidenceChip
                      status={inspectedDetail?.status ?? inspectedRow.evidenceStatus}
                    />
                    <StatusBadge
                      status={inspectedRow.classification}
                      prefix="Classification"
                      mode={assessment.mode}
                    />
                  </div>
                  <dl className="ps-detail-panel__kv">
                    <dt>Evidence ID</dt>
                    <dd className="ps-mono">{inspectedRow.evidenceId}</dd>
                    <dt>Source Ref</dt>
                    <dd className="ps-mono">
                      {inspectedDetail?.sourceReference ?? inspectedRow.sourceReference}
                    </dd>
                    <dt>Revision</dt>
                    <dd>{inspectedDetail?.revision ?? inspectedRow.revision}</dd>
                    <dt>Review Date</dt>
                    <dd>
                      {(inspectedDetail?.reviewDate ?? inspectedRow.reviewDate) ||
                        'None recorded'}
                    </dd>
                    {(inspectedDetail?.conflictingWithIds ??
                      inspectedRow.conflictingWithIds).length > 0 && (
                      <>
                        <dt>Conflicts with</dt>
                        <dd className="ps-mono">
                          {(
                            inspectedDetail?.conflictingWithIds ??
                            inspectedRow.conflictingWithIds
                          ).join(', ')}
                        </dd>
                      </>
                    )}
                  </dl>
                  <p className="ps-state-block__message">
                    {inspectedDetail?.summary ?? inspectedRow.summary}
                  </p>
                  {isSafeJiraUrl(inspectedDetail?.url ?? inspectedRow.url) && (
                    <p style={{ margin: '4px 0' }}>
                      <a
                        href={(inspectedDetail?.url ?? inspectedRow.url) as string}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ps-jira-link"
                      >
                        Open referenced Jira issue ↗
                      </a>
                    </p>
                  )}
                  <p className="ps-dialog__boundary">
                    Read-only inspection: reviewing evidence records does not approve this change or certify safety.
                  </p>
                </>
              )}
            </aside>
          </div>
        </>
      )}
    </section>
  );
}
