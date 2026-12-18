import type {
  SeedLiveSampleDataRequest,
  SeedLiveSampleDataResponse,
} from '../../shared/api';
import {
  LIVE_SAMPLE_ISSUE_BLUEPRINTS,
  LIVE_SAMPLE_MAX_ISSUES,
  type LiveSampleBlueprint,
} from '../../shared/constants';
import { PartscopeError } from '../errors';
import {
  formatJiraLabel,
  type JiraClient,
  type JiraIssueLinkTypeSummary,
} from './JiraIntegrationService';

const PROJECT_KEY_REGEX = /^[A-Z][A-Z0-9_]{0,19}$/;

function pickPreferredLinkType(
  types: readonly JiraIssueLinkTypeSummary[]
): JiraIssueLinkTypeSummary | null {
  if (types.length === 0) return null;
  const preferences = ['relates', 'blocks', 'depends'];
  for (const pref of preferences) {
    const match = types.find(
      (t) =>
        t.name.toLowerCase().includes(pref) ||
        t.outward.toLowerCase().includes(pref)
    );
    if (match) return match;
  }
  return types[0];
}

/**
 * Human-gated, idempotent sample-issue creator for LIVE Jira sandboxes.
 * Invoked ONLY from explicit UI resolver action after user modal confirmation;
 * Rovo actions never call this service.
 */
export class LiveSampleDataService {
  constructor(
    private readonly jiraClient: JiraClient,
    private readonly blueprints: readonly LiveSampleBlueprint[] = LIVE_SAMPLE_ISSUE_BLUEPRINTS
  ) {}

  public async seedSampleProjectData(
    request: SeedLiveSampleDataRequest,
    callerAccountId?: string
  ): Promise<SeedLiveSampleDataResponse> {
    const accountId =
      typeof callerAccountId === 'string' ? callerAccountId.trim() : '';
    if (!accountId) {
      throw new PartscopeError(
        'PERMISSION_DENIED',
        'Authenticated user context (accountId) is required before creating Jira sample issues.'
      );
    }

    const rawKey = typeof request?.projectKey === 'string' ? request.projectKey : '';
    const projectKey = rawKey.trim().toUpperCase();
    if (!PROJECT_KEY_REGEX.test(projectKey)) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        `Invalid Jira projectKey "${projectKey}". Expected 1-20 uppercase alphanumeric or underscore characters starting with A-Z.`
      );
    }

    const cappedBlueprints = this.blueprints.slice(0, LIVE_SAMPLE_MAX_ISSUES);
    if (this.blueprints.length > LIVE_SAMPLE_MAX_ISSUES) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        `Sample blueprint set exceeds strict cap of ${LIVE_SAMPLE_MAX_ISSUES} issues.`
      );
    }

    const project = this.jiraClient.verifyProject
      ? await this.jiraClient.verifyProject(projectKey)
      : { id: projectKey, key: projectKey, name: projectKey };

    const correlationLabel = formatJiraLabel(`partscope-sample-${project.key}`);
    const existingMatches = await this.jiraClient.findIssuesByLabel(
      project.key,
      correlationLabel,
      25
    );

    const keyBySuffix = new Map<string, string>();
    const reusedIssueKeys: string[] = [];
    for (const match of existingMatches) {
      reusedIssueKeys.push(match.key);
      for (const bp of cappedBlueprints) {
        const itemLabel = formatJiraLabel(`${correlationLabel}-${bp.itemSuffix}`);
        if (match.labels.includes(itemLabel) && !keyBySuffix.has(bp.itemSuffix)) {
          keyBySuffix.set(bp.itemSuffix, match.key);
        }
      }
    }

    const warnings: string[] = [];
    if (
      keyBySuffix.size === cappedBlueprints.length ||
      existingMatches.length >= cappedBlueprints.length
    ) {
      warnings.push(
        `Sample engineering issues with label "${correlationLabel}" already exist in ${project.key}; skipped duplicate creation.`
      );
      return {
        project,
        correlationLabel,
        alreadyExisted: true,
        createdIssueKeys: [],
        reusedIssueKeys,
        rootIssueKey: keyBySuffix.get('01') ?? reusedIssueKeys[0] ?? null,
        linksCreatedCount: 0,
        linksSkippedCount: 0,
        linkTypeUsed: null,
        warnings,
      };
    }

    const createdIssueKeys: string[] = [];
    let partialFailureError: string | undefined;

    for (const bp of cappedBlueprints) {
      if (keyBySuffix.has(bp.itemSuffix)) {
        continue;
      }
      if (
        createdIssueKeys.length + reusedIssueKeys.length >=
        LIVE_SAMPLE_MAX_ISSUES
      ) {
        warnings.push(
          `Reached strict ${LIVE_SAMPLE_MAX_ISSUES}-issue sample cap; omitted remaining sample blueprints.`
        );
        break;
      }

      const itemLabel = formatJiraLabel(`${correlationLabel}-${bp.itemSuffix}`);
      try {
        const created = await this.jiraClient.createIssue({
          projectKey: project.key,
          summary: bp.summary,
          description: bp.description,
          issueType: bp.issueType,
          labels: [correlationLabel, itemLabel],
        });
        createdIssueKeys.push(created.key);
        keyBySuffix.set(bp.itemSuffix, created.key);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (createdIssueKeys.length === 0 && reusedIssueKeys.length === 0) {
          throw err;
        }
        partialFailureError = `Created ${createdIssueKeys.length} issue(s) (${createdIssueKeys.join(
          ', '
        )}) before failing on "${bp.role}": ${msg}`;
        warnings.push(partialFailureError);
        break;
      }
    }

    const plannedLinks: Array<{ sourceKey: string; targetKey: string }> = [];
    for (const bp of cappedBlueprints) {
      const sourceKey = keyBySuffix.get(bp.itemSuffix);
      if (!sourceKey) continue;
      for (const targetSuffix of bp.linksToSuffixes) {
        const targetKey = keyBySuffix.get(targetSuffix);
        if (targetKey && targetKey !== sourceKey) {
          plannedLinks.push({ sourceKey, targetKey });
        }
      }
    }

    let linksCreatedCount = 0;
    let linksSkippedCount = 0;
    let linkTypeUsed: string | null = null;

    if (plannedLinks.length > 0 && !partialFailureError) {
      let availableTypes: JiraIssueLinkTypeSummary[] = [];
      if (this.jiraClient.listIssueLinkTypes) {
        try {
          availableTypes = await this.jiraClient.listIssueLinkTypes();
        } catch (err) {
          warnings.push(
            `Unable to query Jira issue link types (${
              err instanceof Error ? err.message : String(err)
            }); skipped creating issue links.`
          );
          availableTypes = [];
        }
      }

      const preferred = pickPreferredLinkType(availableTypes);
      if (!preferred || !this.jiraClient.createIssueLink) {
        linksSkippedCount = plannedLinks.length;
        warnings.push(
          'No suitable Jira issue link types are configured on this site; created sample issues without links.'
        );
      } else {
        linkTypeUsed = preferred.name;
        for (const edge of plannedLinks) {
          try {
            await this.jiraClient.createIssueLink({
              typeName: preferred.name,
              outwardIssueKey: edge.sourceKey,
              inwardIssueKey: edge.targetKey,
            });
            linksCreatedCount += 1;
          } catch (err) {
            linksSkippedCount += 1;
            warnings.push(
              `Skipped link ${edge.sourceKey} -> ${edge.targetKey}: ${
                err instanceof Error ? err.message : String(err)
              }`
            );
          }
        }
      }
    }

    return {
      project,
      correlationLabel,
      alreadyExisted: false,
      createdIssueKeys,
      reusedIssueKeys,
      rootIssueKey: keyBySuffix.get('01') ?? createdIssueKeys[0] ?? reusedIssueKeys[0] ?? null,
      linksCreatedCount,
      linksSkippedCount,
      linkTypeUsed,
      warnings: [...new Set(warnings)],
      ...(partialFailureError ? { partialFailureError } : {}),
    };
  }
}
