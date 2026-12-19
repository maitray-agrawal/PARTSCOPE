import type {
  SeedLiveSampleDataRequest,
  SeedLiveSampleDataResponse,
} from '../../shared/api';
import {
  LIVE_SAMPLE_ISSUE_BLUEPRINTS,
  LIVE_SAMPLE_MAX_ISSUES,
  SAFE_OPERATION_TIME_BUDGET_MS,
  type LiveSampleBlueprint,
} from '../../shared/constants';
import { PartscopeError } from '../errors';
import type { StorageAdapter } from '../repositories/StorageAdapter';
import {
  formatJiraLabel,
  type JiraClient,
  type JiraIssueLinkTypeSummary,
  type JiraProjectIssueTypeSummary,
} from './JiraIntegrationService';

const PROJECT_KEY_REGEX = /^[A-Z][A-Z0-9_]{0,19}$/;
const SEED_MARKER_KEY_PREFIX = 'live-sample-seed:';
const IN_FLIGHT_LOCK_WINDOW_MS = 30_000;

interface StoredLiveSampleSeedMarker {
  projectKey: string;
  correlationLabel: string;
  status: 'IN_PROGRESS' | 'COMPLETED' | 'PARTIAL';
  startedAt: string;
  updatedAt: string;
  itemsBySuffix: Record<string, string>;
  rootIssueKey: string | null;
}

function isUsableStandardIssueType(t: JiraProjectIssueTypeSummary): boolean {
  const lower = t.name.trim().toLowerCase();
  return (
    !t.subtask &&
    t.hierarchyLevel !== 1 &&
    t.hierarchyLevel !== -1 &&
    lower !== 'epic' &&
    !/^sub[- ]?task/.test(lower)
  );
}

function pickBlueprintIssueType(
  preferred: LiveSampleBlueprint['issueType'],
  usableTypes: readonly JiraProjectIssueTypeSummary[]
): JiraProjectIssueTypeSummary | null {
  if (usableTypes.length === 0) return null;
  const exact = usableTypes.find(
    (t) => t.name.trim().toLowerCase() === preferred.toLowerCase()
  );
  if (exact) return exact;

  const fallbackOrder = ['task', 'story', 'issue', 'work item', 'bug'];
  for (const name of fallbackOrder) {
    const match = usableTypes.find((t) => t.name.trim().toLowerCase() === name);
    if (match) return match;
  }
  return usableTypes[0];
}

function pickPreferredLinkType(
  types: readonly JiraIssueLinkTypeSummary[]
): JiraIssueLinkTypeSummary | null {
  if (types.length === 0) return null;
  const preferences = [
    'blocks',
    'depends',
    'requires',
    'replaces',
    'supersedes',
    'causes',
    'relates',
  ];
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
 * Uses a caller-independent per-project KVS marker checked before JQL so
 * immediate repeat runs never duplicate issues during Jira JQL indexing lag.
 * Rovo actions never call this service.
 */
export class LiveSampleDataService {
  private readonly activeProjects = new Set<string>();

  constructor(
    private readonly jiraClient: JiraClient,
    private readonly storage?: StorageAdapter,
    private readonly blueprints: readonly LiveSampleBlueprint[] = LIVE_SAMPLE_ISSUE_BLUEPRINTS,
    private readonly options?: {
      nowFn?: () => number;
      timeBudgetMs?: number;
    }
  ) {}

  private nowMs(): number {
    return this.options?.nowFn ? this.options.nowFn() : Date.now();
  }

  public async seedSampleProjectData(
    request: SeedLiveSampleDataRequest,
    callerAccountId?: string
  ): Promise<SeedLiveSampleDataResponse> {
    const timeBudgetMs = this.options?.timeBudgetMs ?? SAFE_OPERATION_TIME_BUDGET_MS;
    const deadlineMs = this.nowMs() + timeBudgetMs;
    if (!callerAccountId || !callerAccountId.trim()) {
      throw new PartscopeError(
        'PERMISSION_DENIED',
        'Jira user context is required to create sample issues.'
      );
    }

    const projectKey =
      typeof request?.projectKey === 'string'
        ? request.projectKey.trim().toUpperCase()
        : '';
    if (!PROJECT_KEY_REGEX.test(projectKey)) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        `Invalid Jira projectKey "${projectKey}". Expected 1-20 uppercase alphanumeric or underscore characters starting with A-Z.`
      );
    }

    if (this.blueprints.length > LIVE_SAMPLE_MAX_ISSUES) {
      throw new PartscopeError(
        'VALIDATION_ERROR',
        `Sample blueprint set exceeds strict cap of ${LIVE_SAMPLE_MAX_ISSUES} issues.`
      );
    }

    if (this.activeProjects.has(projectKey)) {
      throw new PartscopeError(
        'CONFLICT',
        `Sample engineering data creation is already in progress for ${projectKey}.`
      );
    }

    this.activeProjects.add(projectKey);
    const markerKey = `${SEED_MARKER_KEY_PREFIX}${projectKey}`;

    try {
      const project = this.jiraClient.verifyProject
        ? await this.jiraClient.verifyProject(projectKey)
        : { id: projectKey, key: projectKey, name: projectKey };

      const correlationLabel = formatJiraLabel(`partscope-sample-${project.key}`);

      // 1. Check caller-independent KVS marker BEFORE JQL (protects against Jira JQL lag).
      let existingMarker: StoredLiveSampleSeedMarker | undefined;
      if (this.storage) {
        existingMarker = await this.storage.get<StoredLiveSampleSeedMarker>(markerKey);
        if (
          existingMarker?.status === 'IN_PROGRESS' &&
          this.nowMs() - Date.parse(existingMarker.updatedAt) < IN_FLIGHT_LOCK_WINDOW_MS
        ) {
          throw new PartscopeError(
            'CONFLICT',
            `Sample engineering data creation is already in progress for ${project.key}. Wait a few seconds and refresh.`
          );
        }
      }

      const keyBySuffix = new Map<string, string>();
      const reusedSet = new Set<string>();
      const warnings: string[] = [];

      if (existingMarker?.itemsBySuffix) {
        for (const bp of this.blueprints) {
          const markedKey = existingMarker.itemsBySuffix[bp.itemSuffix];
          if (typeof markedKey === 'string' && markedKey.trim()) {
            keyBySuffix.set(bp.itemSuffix, markedKey.trim());
            reusedSet.add(markedKey.trim());
          }
        }
      }

      // 2. Also query Jira correlation label to pick up any issues created directly or from prior runs.
      const existingMatches = await this.jiraClient.findIssuesByLabel(
        project.key,
        correlationLabel,
        25
      );
      for (const match of existingMatches) {
        reusedSet.add(match.key);
        for (const bp of this.blueprints) {
          const itemLabel = formatJiraLabel(`${correlationLabel}-${bp.itemSuffix}`);
          if (match.labels.includes(itemLabel) && !keyBySuffix.has(bp.itemSuffix)) {
            keyBySuffix.set(bp.itemSuffix, match.key);
          }
        }
      }

      const reusedIssueKeys = [...reusedSet];

      if (
        keyBySuffix.size === this.blueprints.length ||
        existingMatches.length >= this.blueprints.length
      ) {
        const rootKey = keyBySuffix.get('01') ?? reusedIssueKeys[0] ?? null;
        if (this.storage && keyBySuffix.size > 0) {
          await this.storage.set(markerKey, {
            projectKey: project.key,
            correlationLabel,
            status: 'COMPLETED',
            startedAt: existingMarker?.startedAt ?? new Date(this.nowMs()).toISOString(),
            updatedAt: new Date(this.nowMs()).toISOString(),
            itemsBySuffix: Object.fromEntries(keyBySuffix.entries()),
            rootIssueKey: rootKey,
          } satisfies StoredLiveSampleSeedMarker);
        }
        warnings.push(
          `Sample engineering issues with label "${correlationLabel}" already exist in ${project.key}; skipped duplicate creation.`
        );
        return {
          project,
          correlationLabel,
          alreadyExisted: true,
          createdIssueKeys: [],
          reusedIssueKeys,
          rootIssueKey: rootKey,
          linksCreatedCount: 0,
          linksSkippedCount: 0,
          linkTypeUsed: null,
          warnings,
        };
      }

      // 3. Discover valid standard issue types for this project BEFORE writing anything.
      let rawProjectIssueTypes = project.issueTypes;
      if (
        (!rawProjectIssueTypes || rawProjectIssueTypes.length === 0) &&
        this.jiraClient.listProjectIssueTypes
      ) {
        const discovered = await this.jiraClient.listProjectIssueTypes(project.key);
        if (discovered.length > 0) {
          rawProjectIssueTypes = discovered;
        }
      }

      const hasExplicitIssueTypeCatalog = rawProjectIssueTypes !== undefined;
      const usableTypes = (rawProjectIssueTypes ?? []).filter(isUsableStandardIssueType);
      if (hasExplicitIssueTypeCatalog && usableTypes.length === 0) {
        throw new PartscopeError(
          'VALIDATION_ERROR',
          `Jira project "${project.key}" has no usable standard (non-subtask) issue types for creating sample engineering data.`
        );
      }

      // 4. Persist KVS marker IN_PROGRESS BEFORE the first issue POST.
      const startedAtIso =
        existingMarker?.startedAt ?? new Date(this.nowMs()).toISOString();
      const saveMarker = async (
        status: StoredLiveSampleSeedMarker['status']
      ): Promise<void> => {
        if (!this.storage) return;
        const itemsObj = Object.fromEntries(keyBySuffix.entries());
        await this.storage.set(markerKey, {
          projectKey: project.key,
          correlationLabel,
          status,
          startedAt: startedAtIso,
          updatedAt: new Date(this.nowMs()).toISOString(),
          itemsBySuffix: itemsObj,
          rootIssueKey: keyBySuffix.get('01') ?? reusedIssueKeys[0] ?? null,
        } satisfies StoredLiveSampleSeedMarker);
      };

      await saveMarker('IN_PROGRESS');

      const createdIssueKeys: string[] = [];
      let partialFailureError: string | undefined;
      const adaptedTypeWarnings = new Set<string>();

      for (const bp of this.blueprints) {
        if (keyBySuffix.has(bp.itemSuffix)) {
          continue;
        }
        if (this.nowMs() >= deadlineMs) {
          const budgetWarning =
            `Stopped creating sample data early to stay within Forge's 25s execution time budget (${createdIssueKeys.length} issue(s) created so far; re-run to resume remaining items).`;
          warnings.push(budgetWarning);
          partialFailureError = budgetWarning;
          break;
        }
        if (createdIssueKeys.length + reusedIssueKeys.length >= LIVE_SAMPLE_MAX_ISSUES) {
          warnings.push(
            `Reached strict ${LIVE_SAMPLE_MAX_ISSUES}-issue sample cap; omitted remaining sample blueprints.`
          );
          break;
        }

        const matchedType = hasExplicitIssueTypeCatalog
          ? pickBlueprintIssueType(bp.issueType, usableTypes)
          : null;
        if (matchedType && matchedType.name.toLowerCase() !== bp.issueType.toLowerCase()) {
          adaptedTypeWarnings.add(
            `Used project issue type "${matchedType.name}" where "${bp.issueType}" is unavailable in ${project.key}.`
          );
        }

        const itemLabel = formatJiraLabel(`${correlationLabel}-${bp.itemSuffix}`);
        try {
          const created = await this.jiraClient.createIssue({
            projectKey: project.key,
            summary: bp.summary,
            description: bp.description,
            issueType: matchedType ? matchedType.name : bp.issueType,
            ...(matchedType ? { issueTypeId: matchedType.id } : {}),
            labels: [correlationLabel, itemLabel],
          });
          createdIssueKeys.push(created.key);
          keyBySuffix.set(bp.itemSuffix, created.key);
          await saveMarker('IN_PROGRESS');
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (createdIssueKeys.length === 0 && reusedIssueKeys.length === 0) {
            if (this.storage) {
              await this.storage.delete(markerKey);
            }
            throw err;
          }
          partialFailureError = `Created ${createdIssueKeys.length} issue(s) (${createdIssueKeys.join(
            ', '
          )}) before failing on "${bp.role}": ${msg}`;
          warnings.push(partialFailureError);
          break;
        }
      }

      warnings.push(...adaptedTypeWarnings);

      const plannedLinks: Array<{ sourceKey: string; targetKey: string }> = [];
      for (const bp of this.blueprints) {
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
            if (this.nowMs() >= deadlineMs) {
              const remaining = plannedLinks.length - linksCreatedCount - linksSkippedCount;
              linksSkippedCount += Math.max(0, remaining);
              warnings.push(
                `Stopped creating issue links early to stay within Forge's 25s time budget (${linksCreatedCount} created, ${linksSkippedCount} skipped; all created sample issues are preserved).`
              );
              break;
            }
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

      const finalStatus: StoredLiveSampleSeedMarker['status'] = partialFailureError
        ? 'PARTIAL'
        : keyBySuffix.size >= this.blueprints.length
        ? 'COMPLETED'
        : 'PARTIAL';
      await saveMarker(finalStatus);

      return {
        project,
        correlationLabel,
        alreadyExisted: false,
        createdIssueKeys,
        reusedIssueKeys,
        rootIssueKey:
          keyBySuffix.get('01') ?? createdIssueKeys[0] ?? reusedIssueKeys[0] ?? null,
        linksCreatedCount,
        linksSkippedCount,
        linkTypeUsed,
        warnings: [...new Set(warnings)],
        ...(partialFailureError ? { partialFailureError } : {}),
      };
    } finally {
      this.activeProjects.delete(projectKey);
    }
  }
}
