import { ROVO_GUARDRAILS } from '../shared/constants.js';
import type { RovoContextInvestigation } from '../shared/api.js';
import type { Assessment, RemediationProposal } from '../shared/types.js';
import { AssessmentService } from '../backend/services/AssessmentService.js';
import { RemediationService } from '../backend/services/RemediationService.js';

export interface RovoContextOptions {
  verifiedInSite?: boolean;
}

/**
 * Read-only Rovo contextual investigation service over persisted PARTSCOPE records.
 * Never alters graph reachability, upgrades uncertainty labels, invents evidence,
 * or authorizes Jira issue creation.
 */
export class RovoIntegrationService {
  constructor(
    private readonly assessmentService: AssessmentService,
    private readonly remediationService: RemediationService,
    private readonly options: RovoContextOptions = {}
  ) {}

  public async getAssessmentContext(
    changeId: string
  ): Promise<RovoContextInvestigation> {
    const assessment = await this.assessmentService.getAssessment(changeId);
    const verifiedInSite = Boolean(this.options.verifiedInSite);

    return this.buildInvestigation(assessment, verifiedInSite);
  }

  public async getEvidenceContext(changeId: string, evidenceId?: string) {
    const result = await this.assessmentService.getEvidence(
      changeId,
      evidenceId ? [evidenceId] : undefined
    );

    return {
      changeId: result.changeId,
      evidence: result.evidence,
      gapSummary: result.gapSummary,
      guardrails: [...ROVO_GUARDRAILS],
    };
  }

  public async getRemediationContext(changeId: string): Promise<{
    changeId: string;
    proposal: RemediationProposal | null;
    guardrails: string[];
  }> {
    const proposal = await this.remediationService.getLatestProposal(changeId);
    return {
      changeId,
      proposal: proposal ?? null,
      guardrails: [...ROVO_GUARDRAILS],
    };
  }

  private buildInvestigation(
    assessment: Assessment,
    verifiedInSite: boolean
  ): RovoContextInvestigation {
    const { byClassification } = assessment.summaryCounts;
    const evidenceGaps = assessment.evidence
      .filter((ev) => ev.status !== 'CURRENT')
      .map((ev) => ({
        evidenceId: ev.id,
        status: ev.status,
        sourceReference: ev.sourceReference,
        summary: ev.summary,
      }));

    const relevantProceduresAndSpecs = assessment.findings
      .filter(
        (f) =>
          f.node.type === 'SPECIFICATION' ||
          f.node.type === 'VALIDATION_PROCEDURE' ||
          f.node.type === 'QUALITY_INVESTIGATION'
      )
      .map((f) => ({
        nodeId: f.node.id,
        code: f.node.code,
        name: f.node.name,
        type: f.node.type,
        classification: f.classification,
        evidenceIds: f.evidenceIds,
      }));

    const summary = [
      `Change ${assessment.changeId}: ${assessment.summaryCounts.totalFindings} affected downstream record(s)`,
      `(${byClassification.CONFIRMED} CONFIRMED, ${byClassification.POTENTIAL} POTENTIAL, ${byClassification.UNKNOWN} UNKNOWN).`,
      `${evidenceGaps.length} evidence gap(s) detected requiring human review.`,
    ].join(' ');

    return {
      available: true,
      verifiedInSite,
      statusMessage: verifiedInSite
        ? 'Rovo agent verified in workspace.'
        : 'Rovo agent and read-only GET actions are configured in manifest.yml; workspace entitlement/runtime verification is pending live Jira site deployment.',
      changeId: assessment.changeId,
      summary,
      confirmedFindingsCount: byClassification.CONFIRMED,
      potentialFindingsCount: byClassification.POTENTIAL,
      unknownFindingsCount: byClassification.UNKNOWN,
      evidenceGaps,
      relevantProceduresAndSpecs,
      guardrails: [...ROVO_GUARDRAILS],
    };
  }
}
