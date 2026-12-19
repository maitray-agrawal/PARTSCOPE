import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiError } from '../../../shared/api';
import type {
  Assessment,
  EngineeringChange,
  ImpactFinding,
  ImpactNodeType,
  RelationshipClassification,
} from '../../../shared/types';
import { EvidenceChip } from '../components/EvidenceChip';
import { FindingRow } from '../components/FindingRow';
import { ImpactSummaryCard } from '../components/ImpactSummaryCard';
import { StateBlock } from '../components/StateBlock';
import { StatusBadge } from '../components/StatusBadge';
import type { PartscopeService } from '../services';
import {
  buildDependencyGraphModel,
  deriveSummaryCounts,
  groupFindingsByType,
  isSafeJiraUrl,
  type GraphNodeView,
} from '../utils/assessmentSelectors';

const NODE_TYPE_GROUP_ORDER: Array<{
  type: ImpactNodeType;
  label: string;
}> = [
  { type: 'VEHICLE_VARIANT', label: 'Affected Vehicle Variants' },
  { type: 'COMPONENT', label: 'Affected Components & Assemblies' },
  { type: 'SPECIFICATION', label: 'Engineering Specifications' },
  { type: 'VALIDATION_PROCEDURE', label: 'Validation Procedures' },
  { type: 'QUALITY_INVESTIGATION', label: 'Quality Investigations' },
];

const GRAPH_NODE_STYLES: Record<
  RelationshipClassification,
  {
    fill: string;
    stroke: string;
    text: string;
    dashArray?: string;
    glyph: string;
  }
> = {
  CONFIRMED: {
    fill: '#dcfce7',
    stroke: '#15803d',
    text: '#14532d',
    glyph: '✓',
  },
  POTENTIAL: {
    fill: '#fef3c7',
    stroke: '#b45309',
    text: '#78350f',
    dashArray: '6 4',
    glyph: '◐',
  },
  UNKNOWN: {
    fill: '#e2e8f0',
    stroke: '#475569',
    text: '#1e293b',
    dashArray: '2 3',
    glyph: '?',
  },
};

export interface ImpactExplorerProps {
  service: PartscopeService;
  change: EngineeringChange | null;
  initialAssessment?: Assessment | null;
  initialLoading?: boolean;
  initialError?: ApiError | null;
  initialViewMode?: 'graph' | 'list';
  onAssessmentLoaded?: (changeId: string, assessment: Assessment) => void;
  onInspectEvidence?: (changeId: string, finding?: ImpactFinding) => void;
  onOpenDecisionRoom?: (changeId: string) => void;
}

/**
 * Impact Explorer screen: renders deterministic dependency graph (SVG) and an
 * equivalent keyboard/screen-reader-accessible list view grouped by node type.
 */
export function ImpactExplorer({
  service,
  change,
  initialAssessment,
  initialLoading,
  initialError = null,
  initialViewMode = 'graph',
  onAssessmentLoaded,
  onInspectEvidence,
  onOpenDecisionRoom,
}: ImpactExplorerProps) {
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
  const [viewMode, setViewMode] = useState<'graph' | 'list'>(initialViewMode);
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(
    initialAssessment?.findings[0]?.id ?? null
  );
  const [analyzing, setAnalyzing] = useState<boolean>(false);
  const mountedRef = useRef<boolean>(true);
  const requestSeqRef = useRef<number>(0);
  const lastReportedRef = useRef<Assessment | null>(initialAssessment ?? null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadAssessment = useCallback(async () => {
    if (!change) {
      setAssessment(null);
      setError(null);
      setLoading(false);
      return;
    }

    const requestSeq = ++requestSeqRef.current;
    const targetChangeId = change.id;
    setLoading(true);
    setError(null);

    try {
      const res = await service.getAssessment({ changeId: targetChangeId });
      if (!mountedRef.current || requestSeqRef.current !== requestSeq) return;

      if (!res.ok || !res.data) {
        setAssessment(null);
        setError(
          res.error ?? {
            code: 'INTERNAL_ERROR',
            message: 'Unable to retrieve impact assessment.',
          }
        );
        return;
      }

      const nextAssessment = res.data.assessment;
      setAssessment(nextAssessment);
      setSelectedFindingId((prev) =>
        prev && nextAssessment.findings.some((f) => f.id === prev)
          ? prev
          : (nextAssessment.findings[0]?.id ?? null)
      );
      if (lastReportedRef.current !== nextAssessment) {
        lastReportedRef.current = nextAssessment;
        onAssessmentLoaded?.(targetChangeId, nextAssessment);
      }
    } catch (err: unknown) {
      if (!mountedRef.current || requestSeqRef.current !== requestSeq) return;
      setAssessment(null);
      setError({
        code: 'INTERNAL_ERROR',
        message:
          err instanceof Error
            ? err.message
            : 'Unexpected error retrieving impact assessment.',
      });
    } finally {
      if (mountedRef.current && requestSeqRef.current === requestSeq) {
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
    void loadAssessment();
  }, [initialAssessment, initialError, initialLoading, loadAssessment]);

  const handleRunAnalysis = async () => {
    if (!change || analyzing) return;
    const requestSeq = ++requestSeqRef.current;
    const targetChangeId = change.id;
    setAnalyzing(true);
    setError(null);

    try {
      const res = await service.analyzeChange({ changeId: targetChangeId });
      if (!mountedRef.current || requestSeqRef.current !== requestSeq) return;

      if (!res.ok || !res.data) {
        setError(
          res.error ?? {
            code: 'INTERNAL_ERROR',
            message: 'Impact analysis failed.',
          }
        );
        return;
      }
      const nextAssessment = res.data.assessment;
      setAssessment(nextAssessment);
      setSelectedFindingId(nextAssessment.findings[0]?.id ?? null);
      lastReportedRef.current = nextAssessment;
      onAssessmentLoaded?.(targetChangeId, nextAssessment);
    } catch (err: unknown) {
      if (!mountedRef.current || requestSeqRef.current !== requestSeq) return;
      setError({
        code: 'INTERNAL_ERROR',
        message:
          err instanceof Error ? err.message : 'Unexpected error running analysis.',
      });
    } finally {
      if (mountedRef.current && requestSeqRef.current === requestSeq) {
        setAnalyzing(false);
      }
    }
  };

  if (!change) {
    return (
      <section aria-label="Impact Explorer">
        <StateBlock
          kind="empty"
          title="No engineering change selected"
          message="Select a registered engineering change in Engineering Cockpit to inspect downstream dependencies."
        />
      </section>
    );
  }

  if (loading) {
    return (
      <section aria-label="Impact Explorer">
        <StateBlock
          kind="loading"
          title="Loading Impact Explorer…"
          message={`Retrieving deterministic dependency graph for ${change.changeReference}.`}
        />
      </section>
    );
  }

  if (error) {
    if (error.code === 'NOT_FOUND') {
      return (
        <section aria-label="Impact Explorer">
          <StateBlock
            kind="empty"
            title="Assessment not yet run"
            message={`Change ${change.changeReference} (${change.oldComponentId} → ${change.proposedComponentId}) has not been analyzed yet.`}
            actionLabel={analyzing ? 'Analyzing…' : 'Run impact analysis'}
            onAction={() => void handleRunAnalysis()}
          />
        </section>
      );
    }

    return (
      <section aria-label="Impact Explorer">
        <StateBlock
          kind="error"
          error={error}
          actionLabel="Retry"
          onAction={() => void loadAssessment()}
        />
      </section>
    );
  }

  if (!assessment) {
    return (
      <section aria-label="Impact Explorer">
        <StateBlock
          kind="empty"
          title="No impact assessment available"
          message="Run deterministic impact analysis to populate findings."
          actionLabel="Run impact analysis"
          onAction={() => void handleRunAnalysis()}
        />
      </section>
    );
  }

  const counts = deriveSummaryCounts(assessment);
  const grouped = groupFindingsByType(assessment.findings);
  const graph = buildDependencyGraphModel(assessment);
  const selectedFinding =
    assessment.findings.find((f) => f.id === selectedFindingId) ?? null;

  const hasEvidenceGaps =
    counts.byEvidenceStatus.OUTDATED > 0 ||
    counts.byEvidenceStatus.MISSING > 0 ||
    counts.byEvidenceStatus.CONFLICTING > 0;
  const cycleWarnings = assessment.warnings.filter((w) =>
    w.toLowerCase().includes('cycle')
  );

  // Compute deterministic coordinates per depth column for SVG rendering
  const nodesByDepth = new Map<number, GraphNodeView[]>();
  for (const node of graph.nodes) {
    const col = nodesByDepth.get(node.depth) ?? [];
    col.push(node);
    nodesByDepth.set(node.depth, col);
  }

  const colWidth = 240;
  const rowHeight = 104;
  const nodeWidth = 196;
  const nodeHeight = 76;
  const maxRows = Math.max(
    1,
    ...Array.from(nodesByDepth.values()).map((col) => col.length)
  );
  const svgWidth = Math.max(640, (graph.maxDepth + 1) * colWidth + 40);
  const svgHeight = Math.max(220, maxRows * rowHeight + 48);

  const nodeCoords = new Map<string, { x: number; y: number }>();
  for (const [depth, colNodes] of nodesByDepth.entries()) {
    colNodes.forEach((node, index) => {
      nodeCoords.set(node.id, {
        x: 20 + depth * colWidth,
        y: 24 + index * rowHeight,
      });
    });
  }

  const handleGraphNodeSelect = (node: GraphNodeView) => {
    if (node.findingId) {
      setSelectedFindingId(node.findingId);
    }
  };

  return (
    <section aria-label="Impact Explorer">
      <div className="ps-section-header">
        <div>
          <h2 className="ps-section-header__title">
            Impact Explorer — {change.changeReference}
          </h2>
          <p className="ps-section-header__desc">
            <span className="ps-mono">{change.oldComponentId}</span> →{' '}
            <span className="ps-mono">{change.proposedComponentId}</span> ·{' '}
            {counts.totalFindings} downstream finding(s) ·{' '}
            {counts.evidenceGapCount} evidence gap(s)
          </p>
        </div>

        <div className="ps-row-actions">
          <div className="ps-view-toggle" role="group" aria-label="Impact view mode">
            <button
              type="button"
              className="ps-view-toggle__btn"
              aria-pressed={viewMode === 'graph'}
              onClick={() => setViewMode('graph')}
            >
              Graph view
            </button>
            <button
              type="button"
              className="ps-view-toggle__btn"
              aria-pressed={viewMode === 'list'}
              onClick={() => setViewMode('list')}
            >
              Accessible list view
            </button>
          </div>
          {onOpenDecisionRoom && (
            <button
              type="button"
              className="ps-btn ps-btn-primary"
              onClick={() => onOpenDecisionRoom(change.id)}
            >
              Decision Room
            </button>
          )}
        </div>
      </div>

      <div className="ps-kpi-grid" role="region" aria-label="Impact summary counts">
        <article className="ps-kpi-card">
          <span className="ps-kpi-card__label">Total Findings</span>
          <span className="ps-kpi-card__value">{counts.totalFindings}</span>
          <span className="ps-kpi-card__sub">
            {counts.byNodeType.VEHICLE_VARIANT} variants · {counts.byNodeType.COMPONENT} components
          </span>
        </article>
        <article className="ps-kpi-card">
          <span className="ps-kpi-card__label">Confirmed</span>
          <span className="ps-kpi-card__value">
            {counts.byClassification.CONFIRMED}
          </span>
          <span className="ps-kpi-card__sub">
            {assessment.mode === 'LIVE'
              ? 'Explicit Jira dependency link — still needs engineering review'
              : 'Explicit source record'}
          </span>
        </article>
        <article className="ps-kpi-card">
          <span className="ps-kpi-card__label">Potential / Unknown</span>
          <span className="ps-kpi-card__value">
            {counts.byClassification.POTENTIAL + counts.byClassification.UNKNOWN}
          </span>
          <span className="ps-kpi-card__sub">
            {counts.byClassification.POTENTIAL} potential · {counts.byClassification.UNKNOWN} unknown
          </span>
        </article>
        <article className="ps-kpi-card">
          <span className="ps-kpi-card__label">Specs &amp; Validation</span>
          <span className="ps-kpi-card__value">
            {counts.byNodeType.SPECIFICATION +
              counts.byNodeType.VALIDATION_PROCEDURE +
              counts.byNodeType.QUALITY_INVESTIGATION}
          </span>
          <span className="ps-kpi-card__sub">
            {counts.byNodeType.SPECIFICATION} specs ·{' '}
            {counts.byNodeType.VALIDATION_PROCEDURE} validation ·{' '}
            {counts.byNodeType.QUALITY_INVESTIGATION} quality
          </span>
        </article>
      </div>

      {hasEvidenceGaps && (
        <div className="ps-alert-banner ps-alert-banner--danger" role="status">
          <strong>
            Evidence gaps detected ({counts.evidenceGapCount} non-current record(s)):
          </strong>
          <span>
            {counts.byEvidenceStatus.OUTDATED} OUTDATED ·{' '}
            {counts.byEvidenceStatus.MISSING} MISSING ·{' '}
            {counts.byEvidenceStatus.CONFLICTING} CONFLICTING. Review Evidence Matrix before making remediation decisions.
          </span>
        </div>
      )}

      {cycleWarnings.length > 0 && (
        <div className="ps-alert-banner" role="note" aria-label="Cycle detection notice">
          <strong>Cycle detection notice:</strong>
          <ul className="ps-alert-banner__list">
            {cycleWarnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      )}

      {assessment.findings.length === 0 ? (
        <StateBlock
          kind="empty"
          title="No downstream impact detected"
          message={`Component ${change.oldComponentId} has 0 downstream vehicle variants, specifications, validation procedures, or quality investigations in the active dataset.`}
        />
      ) : (
        <>
          <div style={{ marginBottom: '14px' }}>
            <ImpactSummaryCard
              assessment={assessment}
              change={change}
              onSelectFinding={(fid) => setSelectedFindingId(fid)}
            />
          </div>
          <div className="ps-split-layout">
          <div>
            {viewMode === 'graph' && (
              <div className="ps-graph-wrap" role="region" aria-label="Dependency graph">
                <div className="ps-graph-legend">
                  <span>
                    <strong>✓ Solid border:</strong>{' '}
                    {assessment.mode === 'LIVE'
                      ? 'Confirmed in Jira (explicit dependency link)'
                      : 'CONFIRMED'}
                  </span>
                  <span>
                    <strong>◐ Dashed border:</strong> POTENTIAL
                  </span>
                  <span>
                    <strong>? Dotted border:</strong> UNKNOWN
                  </span>
                  <span>Use Tab + Enter/Space to inspect any node.</span>
                </div>

                <svg
                  width={svgWidth}
                  height={svgHeight}
                  viewBox={`0 0 ${svgWidth} ${svgHeight}`}
                  role="group"
                  aria-label={`Dependency graph for ${change.changeReference} with ${graph.nodes.length} nodes and ${graph.edges.length} edges`}
                >
                  <defs>
                    <marker
                      id="ps-arrow"
                      viewBox="0 0 10 10"
                      refX="9"
                      refY="5"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 0 L 10 5 L 0 10 z" fill="#475569" />
                    </marker>
                  </defs>

                  {graph.edges.map((edge) => {
                    const from = nodeCoords.get(edge.sourceId);
                    const to = nodeCoords.get(edge.targetId);
                    if (!from || !to) return null;
                    const x1 = from.x + nodeWidth;
                    const y1 = from.y + nodeHeight / 2;
                    const x2 = to.x;
                    const y2 = to.y + nodeHeight / 2;
                    const midX = (x1 + x2) / 2;
                    const style = GRAPH_NODE_STYLES[edge.classification];

                    return (
                      <path
                        key={edge.id}
                        d={`M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`}
                        fill="none"
                        stroke={style.stroke}
                        strokeWidth={2}
                        strokeDasharray={style.dashArray}
                        markerEnd="url(#ps-arrow)"
                      >
                        <title>
                          {`${edge.sourceId} to ${edge.targetId} (${edge.classification})`}
                        </title>
                      </path>
                    );
                  })}

                  {graph.nodes.map((node) => {
                    const pos = nodeCoords.get(node.id);
                    if (!pos) return null;
                    const style = GRAPH_NODE_STYLES[node.classification];
                    const isSelected =
                      node.findingId !== undefined &&
                      node.findingId === selectedFindingId;
                    const altPathSuffix =
                      node.alternatePathCount > 0
                        ? ` (+${node.alternatePathCount} path)`
                        : '';
                    const ariaLabel = `${style.glyph} ${node.code}, ${node.type}, ${node.classification} · ${node.evidenceStatus}${altPathSuffix}`;

                    return (
                      <g
                        key={node.id}
                        className="ps-graph-node"
                        transform={`translate(${pos.x}, ${pos.y})`}
                        role="button"
                        tabIndex={0}
                        aria-label={ariaLabel}
                        aria-pressed={isSelected}
                        onClick={() => handleGraphNodeSelect(node)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleGraphNodeSelect(node);
                          }
                        }}
                      >
                        <rect
                          width={nodeWidth}
                          height={nodeHeight}
                          rx={6}
                          fill={style.fill}
                          stroke={isSelected ? '#0c66e4' : style.stroke}
                          strokeWidth={isSelected ? 3 : 1.75}
                          strokeDasharray={style.dashArray}
                        />
                        <text
                          x={10}
                          y={20}
                          fontSize={12}
                          fontWeight={700}
                          fill={style.text}
                        >
                          {`${style.glyph} ${node.code} `}
                        </text>
                        <text x={10} y={38} fontSize={11} fill={style.text}>
                          {`${node.type} `}
                        </text>
                        <text x={10} y={56} fontSize={11} fontWeight={600} fill={style.text}>
                          {node.classification} · {node.evidenceStatus}
                          {node.alternatePathCount > 0
                            ? ` (+${node.alternatePathCount} path)`
                            : ''}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>
            )}

            {viewMode === 'list' && (
              <div role="region" aria-label="Accessible impact findings list">
                {NODE_TYPE_GROUP_ORDER.map(({ type, label }) => {
                  const groupFindings = grouped[type];
                  return (
                    <section key={type} className="ps-group-section">
                      <h3 className="ps-group-section__heading">
                        <span>{label}</span>
                        <span className="ps-badge ps-badge--neutral">
                          {groupFindings.length}
                        </span>
                      </h3>
                      {groupFindings.length === 0 ? (
                        <p className="ps-field__hint">
                          No findings in category {label}.
                        </p>
                      ) : (
                        groupFindings.map((finding) => (
                          <FindingRow
                            key={finding.id}
                            finding={finding}
                            selected={finding.id === selectedFindingId}
                            onSelect={(item) => setSelectedFindingId(item.id)}
                          />
                        ))
                      )}
                    </section>
                  );
                })}
              </div>
            )}
          </div>

          <aside className="ps-detail-panel" aria-label="Selected finding details">
            <h3 className="ps-section-header__title" style={{ fontSize: '15px' }}>
              Finding Details
            </h3>
            {selectedFinding ? (
              <>
                <div className="ps-finding-row__title">
                  <span className="ps-finding-row__code">
                    {selectedFinding.node.code}
                  </span>
                  <strong>{selectedFinding.node.name}</strong>
                </div>
                <div className="ps-row-actions">
                  <StatusBadge
                    status={selectedFinding.classification}
                    prefix="Classification"
                    mode={assessment.mode}
                  />
                  <EvidenceChip status={selectedFinding.evidenceStatusSummary} />
                </div>
                <dl className="ps-detail-panel__kv">
                  <dt>Node type</dt>
                  <dd>{selectedFinding.node.type}</dd>
                  <dt>Hop depth</dt>
                  <dd>{selectedFinding.depth}</dd>
                  <dt>Alternate paths</dt>
                  <dd>{selectedFinding.alternatePathCount}</dd>
                  <dt>Path</dt>
                  <dd className="ps-mono">
                    {selectedFinding.relationshipPath.join(' -> ')}
                  </dd>
                  <dt>Cited evidence</dt>
                  <dd className="ps-mono">
                    {selectedFinding.evidenceIds.length > 0
                      ? selectedFinding.evidenceIds.join(', ')
                      : 'NONE (MISSING)'}
                  </dd>
                </dl>
                {selectedFinding.evidenceIds.length > 0 && (
                  <div
                    aria-label="Selected finding supporting evidence"
                    style={{ marginBottom: '12px' }}
                  >
                    <div
                      className="ps-field__label"
                      style={{ marginBottom: '6px' }}
                    >
                      Supporting evidence records
                    </div>
                    <ul
                      style={{
                        listStyle: 'none',
                        padding: 0,
                        margin: 0,
                        display: 'grid',
                        gap: '8px',
                      }}
                    >
                      {selectedFinding.evidenceIds.map((evId) => {
                        const record = assessment.evidence.find(
                          (item) => item.id === evId
                        );
                        return (
                          <li
                            key={evId}
                            style={{
                              border: '1px solid #dfe1e6',
                              borderRadius: '4px',
                              padding: '8px',
                              fontSize: '12px',
                            }}
                          >
                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: '6px',
                                flexWrap: 'wrap',
                              }}
                            >
                              <span className="ps-mono">
                                <strong>{evId}</strong>
                              </span>
                              <EvidenceChip
                                status={record?.status ?? 'MISSING'}
                              />
                            </div>
                            <div>{record?.title ?? 'Unresolved evidence record'}</div>
                            <div className="ps-field__hint ps-mono">
                              Ref: {record?.sourceReference ?? 'MISSING'} · Rev:{' '}
                              {record?.revision ?? 'N/A'}
                            </div>
                            {record?.conflictingWithIds &&
                              record.conflictingWithIds.length > 0 && (
                                <div className="ps-field__hint ps-mono">
                                  Conflicts with:{' '}
                                  {record.conflictingWithIds.join(', ')}
                                </div>
                              )}
                            {isSafeJiraUrl(record?.url) && (
                              <div style={{ marginTop: '4px' }}>
                                <a
                                  href={record.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="ps-jira-link"
                                >
                                  Open Jira citation ({record.sourceReference.split(' ')[0]}) ↗
                                </a>
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
                <p className="ps-state-block__message">
                  {selectedFinding.rationale}
                </p>
                {onInspectEvidence && (
                  <button
                    type="button"
                    className="ps-btn ps-btn-primary"
                    onClick={() => onInspectEvidence(change.id, selectedFinding)}
                  >
                    Inspect in Evidence Matrix
                  </button>
                )}
              </>
            ) : (
              <p className="ps-field__hint">
                Select a node in the dependency graph or list view to inspect its path, classification, and evidence links.
              </p>
            )}
          </aside>
          </div>
        </>
      )}
    </section>
  );
}
