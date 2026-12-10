import type {
  Evidence,
  EvidenceStatus,
  ImpactFinding,
} from '../shared/types.js';
import { indexEvidenceById, resolveWorstEvidenceStatus } from './ImpactEngine.js';

export interface EvidenceEvaluationResult {
  findings: ImpactFinding[];
  evidence: Evidence[];
  gapSummary: {
    current: number;
    outdated: number;
    missing: number;
    conflicting: number;
  };
  warnings: string[];
}

/**
 * Evaluates evidence completeness, currency, missing references, and conflicts
 * for deterministic ImpactEngine findings.
 */
export class EvidenceService {
  public evaluate(
    findings: readonly ImpactFinding[],
    evidenceCatalog: readonly Evidence[]
  ): EvidenceEvaluationResult {
    const catalogMap = indexEvidenceById(evidenceCatalog);
    const citedEvidenceMap = new Map<string, Evidence>();
    const warnings = new Set<string>();

    const enrichedFindings: ImpactFinding[] = findings.map((finding) => {
      const resolvedStatuses: EvidenceStatus[] = [];
      const effectiveEvidenceIds = [...finding.evidenceIds];

      if (effectiveEvidenceIds.length === 0) {
        const syntheticMissingId = `EV-MISSING-${finding.node.code}`;
        effectiveEvidenceIds.push(syntheticMissingId);
        if (!citedEvidenceMap.has(syntheticMissingId)) {
          citedEvidenceMap.set(syntheticMissingId, {
            id: syntheticMissingId,
            title: `Missing evidence for ${finding.node.code}`,
            sourceReference: 'MISSING',
            sourceType: 'CHANGE_RECORD',
            revision: 'N/A',
            status: 'MISSING',
            reviewDate: null,
            summary: `No supporting evidence record is linked for downstream entity ${finding.node.code} (${finding.node.name}).`,
          });
        }
        resolvedStatuses.push('MISSING');
        warnings.add(
          `Missing evidence for ${finding.node.code} (${finding.node.name}).`
        );
      } else {
        for (const evId of effectiveEvidenceIds) {
          const existing = catalogMap.get(evId);
          if (!existing) {
            const missingRecord: Evidence = {
              id: evId,
              title: `Unresolved evidence reference ${evId}`,
              sourceReference: 'MISSING',
              sourceType: 'CHANGE_RECORD',
              revision: 'N/A',
              status: 'MISSING',
              reviewDate: null,
              summary: `Evidence ID "${evId}" cited by dependency path for ${finding.node.code} was not found in the evidence catalog.`,
            };
            citedEvidenceMap.set(evId, missingRecord);
            resolvedStatuses.push('MISSING');
            warnings.add(
              `Missing evidence record "${evId}" referenced by ${finding.node.code}.`
            );
            continue;
          }

          citedEvidenceMap.set(existing.id, existing);
          resolvedStatuses.push(existing.status);

          if (existing.status === 'OUTDATED') {
            warnings.add(
              `Outdated evidence "${existing.id}" (${existing.sourceReference}, ${existing.revision}) affects ${finding.node.code}.`
            );
          } else if (existing.status === 'MISSING') {
            warnings.add(
              `Missing evidence "${existing.id}" (${existing.sourceReference}) affects ${finding.node.code}.`
            );
          } else if (existing.status === 'CONFLICTING') {
            warnings.add(
              `Conflicting evidence "${existing.id}" (${existing.sourceReference}) affects ${finding.node.code}.`
            );
          }
        }
      }

      const summaryStatus = resolveWorstEvidenceStatus(resolvedStatuses);
      return {
        ...finding,
        evidenceIds: effectiveEvidenceIds.sort(),
        evidenceStatusSummary: summaryStatus,
      };
    });

    const evidence = [...citedEvidenceMap.values()].sort((a, b) =>
      a.id.localeCompare(b.id)
    );

    const gapSummary = {
      current: 0,
      outdated: 0,
      missing: 0,
      conflicting: 0,
    };

    for (const ev of evidence) {
      if (ev.status === 'CURRENT') gapSummary.current += 1;
      else if (ev.status === 'OUTDATED') gapSummary.outdated += 1;
      else if (ev.status === 'MISSING') gapSummary.missing += 1;
      else if (ev.status === 'CONFLICTING') gapSummary.conflicting += 1;
    }

    return {
      findings: enrichedFindings,
      evidence,
      gapSummary,
      warnings: [...warnings].sort(),
    };
  }

  public summarizeGaps(evidenceList: readonly Evidence[]): {
    current: number;
    outdated: number;
    missing: number;
    conflicting: number;
  } {
    const summary = {
      current: 0,
      outdated: 0,
      missing: 0,
      conflicting: 0,
    };

    for (const ev of evidenceList) {
      if (ev.status === 'CURRENT') summary.current += 1;
      else if (ev.status === 'OUTDATED') summary.outdated += 1;
      else if (ev.status === 'MISSING') summary.missing += 1;
      else if (ev.status === 'CONFLICTING') summary.conflicting += 1;
    }

    return summary;
  }
}
