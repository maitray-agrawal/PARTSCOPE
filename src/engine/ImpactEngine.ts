import {
  CLASSIFICATION_PATH_WEAKNESS_RANK,
  EVIDENCE_SEVERITY_RANK,
} from '../shared/constants';
import type {
  Dependency,
  DependencyDataset,
  Evidence,
  EvidenceStatus,
  ImpactFinding,
  ImpactNode,
  RelationshipClassification,
} from '../shared/types';

export interface ImpactTraversalResult {
  rootNode: ImpactNode;
  findings: ImpactFinding[];
  warnings: string[];
  cyclesDetected: string[];
}

export interface ImpactTraversalMetrics {
  nodeCount: number;
  edgeCount: number;
  traversalStates: number;
  findingCount: number;
  totalAlternatePathCount: number;
  limitReached: boolean;
}

export class ImpactTraversalLimitError extends Error {
  public readonly maxStates: number;
  public readonly observedStates: number;
  public readonly rootComponentId: string;
  public readonly partialFindingsCount: number;

  constructor(params: {
    maxStates: number;
    observedStates: number;
    rootComponentId: string;
    partialFindingsCount: number;
  }) {
    super(
      `Impact traversal exceeded the limit of ${params.maxStates} path states; assessment is incomplete.`
    );
    this.name = 'ImpactTraversalLimitError';
    this.maxStates = params.maxStates;
    this.observedStates = params.observedStates;
    this.rootComponentId = params.rootComponentId;
    this.partialFindingsCount = params.partialFindingsCount;
  }
}

interface TraversalState {
  nodeId: string;
  depth: number;
  pathNodeIds: string[];
  pathEdgeIds: string[];
  pathEdgeClassifications: RelationshipClassification[];
  pathEvidenceIds: string[];
  classification: RelationshipClassification;
}

interface AccumulatedNodeRecord {
  node: ImpactNode;
  bestDepth: number;
  bestRank: number;
  bestClassification: RelationshipClassification;
  bestPathNodeIds: string[];
  bestEdgeIds: string[];
  bestEdgeClassifications: RelationshipClassification[];
  evidenceIds: Set<string>;
  alternatePathCount: number;
  pathEdgeSummaries: string[];
}

// Exact simple-path enumeration can grow exponentially on dense graphs. Fail
// explicitly instead of returning a silently incomplete impact assessment.
export const MAX_TRAVERSAL_STATES = 100_000;

function combinePathClassification(
  current: RelationshipClassification,
  edge: RelationshipClassification
): RelationshipClassification {
  const currentRank = CLASSIFICATION_PATH_WEAKNESS_RANK[current];
  const edgeRank = CLASSIFICATION_PATH_WEAKNESS_RANK[edge];
  return edgeRank > currentRank ? edge : current;
}

function buildAdjacencyList(
  dependencies: readonly Dependency[]
): Map<string, Dependency[]> {
  const adjacency = new Map<string, Dependency[]>();
  const sortedDeps = [...dependencies].sort((a, b) => a.id.localeCompare(b.id));

  for (const dep of sortedDeps) {
    const existing = adjacency.get(dep.sourceId);
    if (existing) {
      existing.push(dep);
    } else {
      adjacency.set(dep.sourceId, [dep]);
    }
  }

  return adjacency;
}

export interface ImpactTraversalOptions {
  maxDepth?: number;
  deadlineMs?: number;
  nowFn?: () => number;
}

/**
 * Deterministic adjacency-list impact traversal engine.
 *
 * Guarantees:
 * - Direct and multi-hop traversal via deterministic BFS.
 * - Cycle detection via active-path tracking and a bounded number of path states.
 * - Deduplicated findings per target node while preserving alternatePathCount and evidence IDs.
 * - Strict uncertainty semantics: never upgrades POTENTIAL or UNKNOWN unless an explicit CONFIRMED path exists.
 */
export class ImpactEngine {
  public traverse(
    dataset: DependencyDataset,
    rootComponentIdOrCode: string,
    options?: ImpactTraversalOptions
  ): ImpactTraversalResult {
    return this.traverseWithMetrics(dataset, rootComponentIdOrCode, options).result;
  }

  public traverseWithMetrics(
    dataset: DependencyDataset,
    rootComponentIdOrCode: string,
    options?: ImpactTraversalOptions
  ): {
    result: ImpactTraversalResult;
    metrics: ImpactTraversalMetrics;
  } {
    const nodeById = new Map<string, ImpactNode>();
    const nodeByCode = new Map<string, ImpactNode>();

    for (const node of dataset.nodes) {
      nodeById.set(node.id, node);
      nodeByCode.set(node.code.toUpperCase(), node);
    }

    const rootNode =
      nodeById.get(rootComponentIdOrCode) ??
      nodeByCode.get(rootComponentIdOrCode.toUpperCase());

    if (!rootNode) {
      throw new Error(
        `Root component "${rootComponentIdOrCode}" was not found in the active dataset.`
      );
    }

    const effectiveMaxDepth =
      options?.maxDepth !== undefined && Number.isFinite(options.maxDepth)
        ? Math.max(1, Math.floor(options.maxDepth))
        : undefined;

    const adjacency = buildAdjacencyList(dataset.dependencies);
    const warnings = new Set<string>();
    const cyclesDetected: string[] = [];
    const findingsMap = new Map<string, AccumulatedNodeRecord>();

    const queue: TraversalState[] = [
      {
        nodeId: rootNode.id,
        depth: 0,
        pathNodeIds: [rootNode.id],
        pathEdgeIds: [],
        pathEdgeClassifications: [],
        pathEvidenceIds: [],
        classification: 'CONFIRMED',
      },
    ];

    const deadlineMs = options?.deadlineMs;
    const nowFn = options?.nowFn ?? (() => Date.now());
    let timeBudgetStopped = false;

    let queueIndex = 0;
    while (queueIndex < queue.length) {
      if (deadlineMs !== undefined && nowFn() >= deadlineMs) {
        timeBudgetStopped = true;
        warnings.add(
          `Dependency analysis stopped early to stay within Forge's 25s time budget; returning ${findingsMap.size} partial finding(s).`
        );
        break;
      }
      const current = queue[queueIndex++];
      const outgoing = adjacency.get(current.nodeId) ?? [];

      for (const edge of outgoing) {
        if (current.pathNodeIds.includes(edge.targetId)) {
          const cycleTrace = [...current.pathNodeIds, edge.targetId].join(' -> ');
          cyclesDetected.push(cycleTrace);
          warnings.add(`Cycle detected and prevented: ${cycleTrace}`);
          continue;
        }

        const targetNode = nodeById.get(edge.targetId);
        if (!targetNode) {
          warnings.add(
            `Dangling dependency "${edge.id}" references missing target node "${edge.targetId}".`
          );
          continue;
        }

        const nextClassification = combinePathClassification(
          current.classification,
          edge.classification
        );
        const nextRank = CLASSIFICATION_PATH_WEAKNESS_RANK[nextClassification];
        const nextDepth = current.depth + 1;
        const nextPathNodeIds = [...current.pathNodeIds, targetNode.id];
        const nextEdgeIds = [...current.pathEdgeIds, edge.id];
        const nextEdgeClassifications = [
          ...current.pathEdgeClassifications,
          edge.classification,
        ];
        const nextEvidenceIds = [
          ...current.pathEvidenceIds,
          ...edge.evidenceIds,
        ];

        const existing = findingsMap.get(targetNode.id);
        const pathSummary = `${edge.relationType} (${edge.classification})`;

        if (!existing) {
          findingsMap.set(targetNode.id, {
            node: targetNode,
            bestDepth: nextDepth,
            bestRank: nextRank,
            bestClassification: nextClassification,
            bestPathNodeIds: nextPathNodeIds,
            bestEdgeIds: nextEdgeIds,
            bestEdgeClassifications: nextEdgeClassifications,
            evidenceIds: new Set(nextEvidenceIds),
            alternatePathCount: 0,
            pathEdgeSummaries: [pathSummary],
          });
        } else {
          existing.alternatePathCount += 1;
          for (const evId of nextEvidenceIds) {
            existing.evidenceIds.add(evId);
          }
          existing.pathEdgeSummaries.push(pathSummary);

          // Prefer stronger classification; break ties by shorter depth, then lexicographical path.
          const isBetterRank = nextRank < existing.bestRank;
          const isSameRankShorter =
            nextRank === existing.bestRank && nextDepth < existing.bestDepth;
          const isTieBreakLex =
            nextRank === existing.bestRank &&
            nextDepth === existing.bestDepth &&
            nextPathNodeIds.join('>').localeCompare(existing.bestPathNodeIds.join('>')) < 0;

          if (isBetterRank || isSameRankShorter || isTieBreakLex) {
            existing.bestDepth = nextDepth;
            existing.bestRank = nextRank;
            existing.bestClassification = nextClassification;
            existing.bestPathNodeIds = nextPathNodeIds;
            existing.bestEdgeIds = nextEdgeIds;
            existing.bestEdgeClassifications = nextEdgeClassifications;
          }
        }

        if (effectiveMaxDepth !== undefined && nextDepth >= effectiveMaxDepth) {
          if ((adjacency.get(targetNode.id)?.length ?? 0) > 0) {
            warnings.add(
              `Traversal bounded at configured max depth ${effectiveMaxDepth}.`
            );
          }
          continue;
        }

        if (queue.length >= MAX_TRAVERSAL_STATES) {
          throw new ImpactTraversalLimitError({
            maxStates: MAX_TRAVERSAL_STATES,
            observedStates: queue.length,
            rootComponentId: rootNode.id,
            partialFindingsCount: findingsMap.size,
          });
        }
        queue.push({
          nodeId: targetNode.id,
          depth: nextDepth,
          pathNodeIds: nextPathNodeIds,
          pathEdgeIds: nextEdgeIds,
          pathEdgeClassifications: nextEdgeClassifications,
          pathEvidenceIds: nextEvidenceIds,
          classification: nextClassification,
        });
      }
    }

    const sortedRecords = [...findingsMap.values()].sort((a, b) => {
      if (a.bestDepth !== b.bestDepth) return a.bestDepth - b.bestDepth;
      if (a.bestRank !== b.bestRank) return a.bestRank - b.bestRank;
      return a.node.id.localeCompare(b.node.id);
    });

    if (sortedRecords.length === 0) {
      warnings.add(
        `No downstream dependencies found for component "${rootNode.code}".`
      );
    }

    const findings: ImpactFinding[] = sortedRecords.map((rec) => {
      const evidenceIds = [...rec.evidenceIds].sort();
      const rationaleParts = [
        `Reached at depth ${rec.bestDepth} via ${rec.bestPathNodeIds.join(' -> ')}`,
        `classification=${rec.bestClassification}`,
      ];
      if (rec.alternatePathCount > 0) {
        rationaleParts.push(`${rec.alternatePathCount} alternate path(s) merged`);
      }
      if (rec.bestClassification === 'POTENTIAL') {
        warnings.add(
          `Potential relationship for ${rec.node.code} (${rec.node.name}) requires human engineering validation.`
        );
      } else if (rec.bestClassification === 'UNKNOWN') {
        warnings.add(
          `Unknown relationship for ${rec.node.code} (${rec.node.name}) due to insufficient dependency evidence.`
        );
      }

      return {
        id: `FIND-${rootNode.code}-${rec.node.id}`,
        nodeId: rec.node.id,
        node: rec.node,
        depth: rec.bestDepth,
        relationshipPath: rec.bestPathNodeIds,
        edgeIds: rec.bestEdgeIds,
        edgeClassifications: rec.bestEdgeClassifications,
        alternatePathCount: rec.alternatePathCount,
        classification: rec.bestClassification,
        evidenceIds,
        evidenceStatusSummary: summarizeEvidencePlaceholder(evidenceIds),
        rationale: rationaleParts.join('; '),
      };
    });

    const totalAlternatePathCount = findings.reduce(
      (sum, f) => sum + f.alternatePathCount,
      0
    );

    return {
      result: {
        rootNode,
        findings,
        warnings: [...warnings].sort(),
        cyclesDetected: [...cyclesDetected].sort(),
      },
      metrics: {
        nodeCount: dataset.nodes.length,
        edgeCount: dataset.dependencies.length,
        traversalStates: queue.length,
        findingCount: findings.length,
        totalAlternatePathCount,
        limitReached: timeBudgetStopped,
      },
    };
  }
}

function summarizeEvidencePlaceholder(evidenceIds: string[]): EvidenceStatus {
  return evidenceIds.length === 0 ? 'MISSING' : 'CURRENT';
}

export function resolveWorstEvidenceStatus(
  statuses: readonly EvidenceStatus[]
): EvidenceStatus {
  if (statuses.length === 0) return 'MISSING';
  let worst: EvidenceStatus = 'CURRENT';
  for (const status of statuses) {
    if (EVIDENCE_SEVERITY_RANK[status] > EVIDENCE_SEVERITY_RANK[worst]) {
      worst = status;
    }
  }
  return worst;
}

export function indexEvidenceById(
  evidenceList: readonly Evidence[]
): Map<string, Evidence> {
  const map = new Map<string, Evidence>();
  for (const ev of evidenceList) {
    map.set(ev.id, ev);
  }
  return map;
}
