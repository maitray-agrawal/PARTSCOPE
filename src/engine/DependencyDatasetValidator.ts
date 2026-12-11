import {
  DEPENDENCY_RELATION_TYPES,
  EVIDENCE_SOURCE_TYPES,
  EVIDENCE_STATUSES,
  IMPACT_NODE_TYPES,
  RELATIONSHIP_CLASSIFICATIONS,
} from '../shared/constants';
import type { DependencyDataset } from '../shared/types';

const MAX_IDENTIFIER_LENGTH = 128;

const NODE_TYPE_SET = new Set<string>(IMPACT_NODE_TYPES);
const RELATION_TYPE_SET = new Set<string>(DEPENDENCY_RELATION_TYPES);
const CLASSIFICATION_SET = new Set<string>(RELATIONSHIP_CLASSIFICATIONS);
const EVIDENCE_SOURCE_TYPE_SET = new Set<string>(EVIDENCE_SOURCE_TYPES);
const EVIDENCE_STATUS_SET = new Set<string>(EVIDENCE_STATUSES);

export interface DatasetValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  nodeCount: number;
  dependencyCount: number;
  evidenceCount: number;
  uniqueNodeCount: number;
  unresolvedEvidenceReferenceCount: number;
  duplicateIdentifierCount: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidIdentifier(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return (
    trimmed.length > 0 &&
    trimmed === value &&
    trimmed.length <= MAX_IDENTIFIER_LENGTH &&
    !/[\r\n\t]/.test(trimmed)
  );
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Runtime validator for incoming and stored DependencyDataset graphs.
 * Never mutates the input dataset and produces deterministic errors and warnings.
 */
export class DependencyDatasetValidator {
  public validate(dataset: unknown): DatasetValidationResult {
    const errors: string[] = [];
    const warnings: string[] = [];

    if (!isPlainObject(dataset)) {
      return {
        valid: false,
        errors: ['Dataset must be a non-null JSON object.'],
        warnings: [],
        nodeCount: 0,
        dependencyCount: 0,
        evidenceCount: 0,
        uniqueNodeCount: 0,
        unresolvedEvidenceReferenceCount: 0,
        duplicateIdentifierCount: 0,
      };
    }

    if (!isValidIdentifier(dataset.datasetId)) {
      errors.push('Dataset metadata field "datasetId" must be a valid non-empty identifier.');
    }

    if (!isNonEmptyString(dataset.version)) {
      errors.push('Dataset metadata field "version" must be a non-empty string.');
    }

    const rawNodes = Array.isArray(dataset.nodes) ? dataset.nodes : null;
    const rawDeps = Array.isArray(dataset.dependencies) ? dataset.dependencies : null;
    const rawEvidence = Array.isArray(dataset.evidence) ? dataset.evidence : null;

    if (!rawNodes) {
      errors.push('Dataset field "nodes" must be an array.');
    }
    if (!rawDeps) {
      errors.push('Dataset field "dependencies" must be an array.');
    }
    if (!rawEvidence) {
      errors.push('Dataset field "evidence" must be an array.');
    }

    const nodes = rawNodes ?? [];
    const dependencies = rawDeps ?? [];
    const evidence = rawEvidence ?? [];

    let duplicateIdentifierCount = 0;
    let unresolvedEvidenceReferenceCount = 0;

    // 1. Validate Nodes
    const nodeIds = new Set<string>();
    nodes.forEach((entry, index) => {
      if (!isPlainObject(entry)) {
        errors.push(`Node at index ${index} must be an object.`);
        return;
      }

      if (!isValidIdentifier(entry.id)) {
        errors.push(`Node at index ${index} has invalid or empty "id".`);
      } else if (nodeIds.has(entry.id)) {
        duplicateIdentifierCount += 1;
        errors.push(`Duplicate node id "${entry.id}" at index ${index}.`);
      } else {
        nodeIds.add(entry.id);
      }

      if (!isNonEmptyString(entry.code)) {
        errors.push(`Node "${String(entry.id ?? index)}" is missing required "code".`);
      }
      if (!isNonEmptyString(entry.name)) {
        errors.push(`Node "${String(entry.id ?? index)}" is missing required "name".`);
      }
      if (typeof entry.type !== 'string' || !NODE_TYPE_SET.has(entry.type)) {
        errors.push(
          `Node "${String(entry.id ?? index)}" has invalid type "${String(entry.type)}".`
        );
      }
    });

    if (rawNodes && nodes.length === 0) {
      warnings.push('Dataset contains 0 nodes; no component impact traversal can succeed.');
    }

    // 2. Validate Evidence Catalog
    const evidenceIds = new Set<string>();
    evidence.forEach((entry, index) => {
      if (!isPlainObject(entry)) {
        errors.push(`Evidence at index ${index} must be an object.`);
        return;
      }

      if (!isValidIdentifier(entry.id)) {
        errors.push(`Evidence at index ${index} has invalid or empty "id".`);
      } else if (evidenceIds.has(entry.id)) {
        duplicateIdentifierCount += 1;
        errors.push(`Duplicate evidence id "${entry.id}" at index ${index}.`);
      } else {
        evidenceIds.add(entry.id);
      }

      if (!isNonEmptyString(entry.title)) {
        errors.push(`Evidence "${String(entry.id ?? index)}" is missing required "title".`);
      }
      if (!isNonEmptyString(entry.sourceReference)) {
        errors.push(
          `Evidence "${String(entry.id ?? index)}" is missing required "sourceReference".`
        );
      }
      if (!isNonEmptyString(entry.revision)) {
        errors.push(
          `Evidence "${String(entry.id ?? index)}" is missing required "revision".`
        );
      }
      if (typeof entry.summary !== 'string') {
        errors.push(`Evidence "${String(entry.id ?? index)}" must have a string "summary".`);
      }
      if (entry.reviewDate !== null && (
        typeof entry.reviewDate !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(entry.reviewDate) ||
        !Number.isFinite(Date.parse(entry.reviewDate)) ||
        new Date(entry.reviewDate).toISOString().slice(0, 10) !== entry.reviewDate
      )) {
        errors.push(`Evidence "${String(entry.id ?? index)}" must have an ISO date or null "reviewDate".`);
      }
      if (
        typeof entry.sourceType !== 'string' ||
        !EVIDENCE_SOURCE_TYPE_SET.has(entry.sourceType)
      ) {
        errors.push(
          `Evidence "${String(entry.id ?? index)}" has invalid sourceType "${String(entry.sourceType)}".`
        );
      }
      if (typeof entry.status !== 'string' || !EVIDENCE_STATUS_SET.has(entry.status)) {
        errors.push(
          `Evidence "${String(entry.id ?? index)}" has invalid status "${String(entry.status)}".`
        );
      }
    });

    // 3. Validate Dependencies
    const depIds = new Set<string>();
    const adjacency = new Map<string, string[]>();

    dependencies.forEach((entry, index) => {
      if (!isPlainObject(entry)) {
        errors.push(`Dependency at index ${index} must be an object.`);
        return;
      }

      if (!isValidIdentifier(entry.id)) {
        errors.push(`Dependency at index ${index} has invalid or empty "id".`);
      } else if (depIds.has(entry.id)) {
        duplicateIdentifierCount += 1;
        errors.push(`Duplicate dependency id "${entry.id}" at index ${index}.`);
      } else {
        depIds.add(entry.id);
      }

      const sourceValid = isValidIdentifier(entry.sourceId);
      const targetValid = isValidIdentifier(entry.targetId);

      if (!sourceValid) {
        errors.push(
          `Dependency "${String(entry.id ?? index)}" has invalid or empty "sourceId".`
        );
      } else if (!nodeIds.has(entry.sourceId as string)) {
        errors.push(
          `Dependency "${String(entry.id ?? index)}" references missing sourceId "${entry.sourceId}".`
        );
      }

      if (!targetValid) {
        errors.push(
          `Dependency "${String(entry.id ?? index)}" has invalid or empty "targetId".`
        );
      } else if (!nodeIds.has(entry.targetId as string)) {
        errors.push(
          `Dependency "${String(entry.id ?? index)}" references missing targetId "${entry.targetId}".`
        );
      }

      if (
        typeof entry.relationType !== 'string' ||
        !RELATION_TYPE_SET.has(entry.relationType)
      ) {
        errors.push(
          `Dependency "${String(entry.id ?? index)}" has invalid relationType "${String(entry.relationType)}".`
        );
      }

      if (
        typeof entry.classification !== 'string' ||
        !CLASSIFICATION_SET.has(entry.classification)
      ) {
        errors.push(
          `Dependency "${String(entry.id ?? index)}" has invalid classification "${String(entry.classification)}".`
        );
      }

      if (!Array.isArray(entry.evidenceIds)) {
        errors.push(
          `Dependency "${String(entry.id ?? index)}" field "evidenceIds" must be an array.`
        );
      } else {
        for (const evId of entry.evidenceIds) {
          if (!isValidIdentifier(evId)) {
            errors.push(
              `Dependency "${String(entry.id ?? index)}" contains invalid evidenceId entry.`
            );
          } else if (!evidenceIds.has(evId)) {
            unresolvedEvidenceReferenceCount += 1;
            warnings.push(
              `Dependency "${String(entry.id ?? index)}" references unresolved evidenceId "${evId}"; EvidenceService will synthesize a MISSING record.`
            );
          }
        }
      }

      if (
        sourceValid &&
        targetValid &&
        nodeIds.has(entry.sourceId as string) &&
        nodeIds.has(entry.targetId as string)
      ) {
        const src = entry.sourceId as string;
        const tgt = entry.targetId as string;
        const list = adjacency.get(src);
        if (list) list.push(tgt);
        else adjacency.set(src, [tgt]);
      }
    });

    // 4. Non-fatal cycle diagnostics
    const cycleTraces = detectGraphCycles(adjacency);
    for (const trace of cycleTraces) {
      warnings.push(
        `Dependency graph contains cycle "${trace}"; ImpactEngine handles cycles safely via visited-path tracking.`
      );
    }

    return {
      valid: errors.length === 0,
      errors: [...errors].sort(),
      warnings: [...new Set(warnings)].sort(),
      nodeCount: nodes.length,
      dependencyCount: dependencies.length,
      evidenceCount: evidence.length,
      uniqueNodeCount: nodeIds.size,
      unresolvedEvidenceReferenceCount,
      duplicateIdentifierCount,
    };
  }

  public assertValid(dataset: unknown): asserts dataset is DependencyDataset {
    const result = this.validate(dataset);
    if (!result.valid) {
      throw new Error(result.errors.join(' '));
    }
  }
}

export interface FixtureAcceptanceReport {
  valid: boolean;
  datasetId: string | null;
  version: string | null;
  validation: DatasetValidationResult;
  nodeTypeCounts: Record<string, number>;
  classificationCounts: Record<string, number>;
  evidenceStatusCounts: Record<string, number>;
  cycleWarnings: string[];
  unresolvedEvidenceWarnings: string[];
}

/**
 * Non-mutating acceptance helper for validating externally supplied DependencyDataset
 * fixtures (such as feature/data deliveries) against canonical PARTSCOPE rules.
 */
export function validateExternalFixtureDataset(
  dataset: unknown
): FixtureAcceptanceReport {
  const validator = new DependencyDatasetValidator();
  const validation = validator.validate(dataset);

  const nodeTypeCounts: Record<string, number> = {};
  const classificationCounts: Record<string, number> = {};
  const evidenceStatusCounts: Record<string, number> = {};

  let datasetId: string | null = null;
  let version: string | null = null;

  if (isPlainObject(dataset)) {
    datasetId = typeof dataset.datasetId === 'string' ? dataset.datasetId : null;
    version = typeof dataset.version === 'string' ? dataset.version : null;

    if (Array.isArray(dataset.nodes)) {
      for (const node of dataset.nodes) {
        if (isPlainObject(node) && typeof node.type === 'string') {
          nodeTypeCounts[node.type] = (nodeTypeCounts[node.type] ?? 0) + 1;
        }
      }
    }

    if (Array.isArray(dataset.dependencies)) {
      for (const dep of dataset.dependencies) {
        if (isPlainObject(dep) && typeof dep.classification === 'string') {
          classificationCounts[dep.classification] =
            (classificationCounts[dep.classification] ?? 0) + 1;
        }
      }
    }

    if (Array.isArray(dataset.evidence)) {
      for (const ev of dataset.evidence) {
        if (isPlainObject(ev) && typeof ev.status === 'string') {
          evidenceStatusCounts[ev.status] =
            (evidenceStatusCounts[ev.status] ?? 0) + 1;
        }
      }
    }
  }

  return {
    valid: validation.valid,
    datasetId,
    version,
    validation,
    nodeTypeCounts,
    classificationCounts,
    evidenceStatusCounts,
    cycleWarnings: validation.warnings.filter((w) =>
      w.toLowerCase().includes('cycle')
    ),
    unresolvedEvidenceWarnings: validation.warnings.filter((w) =>
      w.toLowerCase().includes('unresolved evidenceid')
    ),
  };
}

/**
 * Iterative DFS cycle detector to avoid recursion stack exhaustion on deep graphs.
 */
function detectGraphCycles(adjacency: ReadonlyMap<string, string[]>): string[] {
  const state = new Map<string, 'VISITING' | 'VISITED'>();
  const cycles = new Set<string>();
  const sortedRoots = [...adjacency.keys()].sort();

  for (const root of sortedRoots) {
    if (state.has(root)) continue;

    const stack: Array<{ node: string; neighbors: string[]; index: number }> = [
      {
        node: root,
        neighbors: [...(adjacency.get(root) ?? [])].sort(),
        index: 0,
      },
    ];
    state.set(root, 'VISITING');

    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (top.index >= top.neighbors.length) {
        state.set(top.node, 'VISITED');
        stack.pop();
        continue;
      }

      const next = top.neighbors[top.index];
      top.index += 1;

      const nextState = state.get(next);
      if (nextState === 'VISITING') {
        const startIdx = stack.findIndex((frame) => frame.node === next);
        const trace = [
          ...stack.slice(startIdx).map((frame) => frame.node),
          next,
        ].join(' -> ');
        cycles.add(trace);
      } else if (!nextState) {
        state.set(next, 'VISITING');
        stack.push({
          node: next,
          neighbors: [...(adjacency.get(next) ?? [])].sort(),
          index: 0,
        });
      }
    }
  }

  return [...cycles].sort();
}
