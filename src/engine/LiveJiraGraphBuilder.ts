import { DEFAULT_PART_NUMBER_REGEX } from '../shared/constants';
import type { LivePartCandidate } from '../shared/api';
import type {
  Dependency,
  DependencyDataset,
  DependencyRelationType,
  Evidence,
  EvidenceSourceType,
  EvidenceStatus,
  ImpactNode,
  ImpactNodeType,
} from '../shared/types';

export interface JiraIssueLinkRecord {
  id?: string;
  typeName: string;
  direction: 'outward' | 'inward';
  linkLabel: string;
  targetKey: string;
  targetSummary?: string;
  targetStatus?: string;
  targetStatusCategory?: string;
  targetUrl?: string | null;
}

export interface JiraIssueRecord {
  id: string;
  key: string;
  summary: string;
  descriptionText: string;
  issueType: string;
  status: string;
  statusCategory: string;
  priority?: string;
  components: string[];
  labels: string[];
  fixVersions: string[];
  updated: string | null;
  url: string | null;
  links: JiraIssueLinkRecord[];
}

export interface BuildLiveProjectInput {
  projectKey: string;
  projectName: string;
  issues: readonly JiraIssueRecord[];
  partNumberPattern?: string;
  nowIso?: string;
}

export interface LiveProjectGraphBundle {
  dataset: DependencyDataset;
  candidates: LivePartCandidate[];
  issuesByKey: Record<string, JiraIssueRecord>;
  issueKeyToNodeId: Record<string, string>;
  nodeIdToPartTokens: Record<string, string[]>;
  warnings: string[];
}

const STALE_EVIDENCE_THRESHOLD_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_ID_LEN = 120;
const MAX_REGEX_PATTERN_LEN = 160;

export class InvalidPartNumberRegexError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidPartNumberRegexError';
  }
}

const MAX_SCAN_TEXT_LEN = 20_000;
const MAX_MATCHES_PER_ISSUE = 50;
const MAX_REGEX_ALTERNATIONS = 12;

function hasUnsafeRegexConstructs(pattern: string): string | null {
  if (/\\[1-9]/.test(pattern)) {
    return 'Part number regex backreferences are not permitted.';
  }
  if (/\(\?(?:=|!|<=|<!)/.test(pattern)) {
    return 'Part number regex lookaround assertions are not permitted.';
  }
  if ((pattern.match(/\|/g) ?? []).length > MAX_REGEX_ALTERNATIONS) {
    return `Part number regex exceeds maximum of ${MAX_REGEX_ALTERNATIONS} alternations.`;
  }
  if (/(?:[+*]|\{\d+(?:,\d*)?\})(?:[+*]|\{\d+(?:,\d*)?\})/.test(pattern)) {
    return 'Part number regex contains chained quantifiers.';
  }

  // Track group stack to detect nested quantifiers or alternation inside quantified groups.
  const stack: Array<{ hasQuantifier: boolean; hasAlternation: boolean }> = [];
  let inCharClass = false;
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '[') {
      inCharClass = true;
      continue;
    }
    if (ch === ']' && inCharClass) {
      inCharClass = false;
      continue;
    }
    if (inCharClass) continue;

    if (ch === '(') {
      stack.push({ hasQuantifier: false, hasAlternation: false });
      continue;
    }
    if (ch === '|') {
      if (stack.length > 0) {
        stack[stack.length - 1].hasAlternation = true;
      }
      continue;
    }
    if (ch === '+' || ch === '*' || ch === '{') {
      if (stack.length > 0) {
        stack[stack.length - 1].hasQuantifier = true;
      }
      continue;
    }
    if (ch === ')') {
      const closed = stack.pop();
      const next = pattern[i + 1];
      const quantified = next === '+' || next === '*' || next === '{';
      if (closed && quantified && (closed.hasQuantifier || closed.hasAlternation)) {
        return 'Part number regex contains unsafe nested quantifiers or quantified alternation.';
      }
      if (closed && stack.length > 0 && (closed.hasQuantifier || quantified)) {
        stack[stack.length - 1].hasQuantifier = true;
      }
    }
  }
  return null;
}

export function compilePartNumberRegex(pattern?: string): RegExp {
  const effective =
    typeof pattern === 'string' && pattern.trim().length > 0
      ? pattern.trim()
      : DEFAULT_PART_NUMBER_REGEX;

  if (effective.length > MAX_REGEX_PATTERN_LEN) {
    throw new InvalidPartNumberRegexError(
      `Part number regex pattern exceeds maximum length of ${MAX_REGEX_PATTERN_LEN} characters.`
    );
  }

  const unsafeReason = hasUnsafeRegexConstructs(effective);
  if (unsafeReason) {
    throw new InvalidPartNumberRegexError(unsafeReason);
  }

  try {
    return new RegExp(effective, 'gi');
  } catch (err) {
    throw new InvalidPartNumberRegexError(
      `Invalid part number regular expression: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

function sanitizeIdentifier(raw: string, prefix: string): string {
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const base = cleaned ? `${prefix}${cleaned}` : `${prefix}ITEM`;
  return base.slice(0, MAX_ID_LEN);
}

class UniqueIdAllocator {
  private readonly used = new Set<string>();

  public allocate(raw: string, prefix: string): string {
    const base = sanitizeIdentifier(raw, prefix);
    if (!this.used.has(base)) {
      this.used.add(base);
      return base;
    }
    let counter = 2;
    while (counter < 10_000) {
      const suffix = `-${counter}`;
      const candidate = `${base.slice(0, MAX_ID_LEN - suffix.length)}${suffix}`;
      if (!this.used.has(candidate)) {
        this.used.add(candidate);
        return candidate;
      }
      counter += 1;
    }
    const fallback = `${prefix}${Date.now()}`.slice(0, MAX_ID_LEN);
    this.used.add(fallback);
    return fallback;
  }
}

function toIsoDateOnly(isoOrNull: string | null): string | null {
  if (!isoOrNull) return null;
  const parsed = Date.parse(isoOrNull);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString().slice(0, 10);
}

function classifyIssueNodeType(issue: JiraIssueRecord): ImpactNodeType {
  const haystack = [
    issue.issueType,
    issue.summary,
    ...issue.labels,
    ...issue.components,
  ]
    .join(' ')
    .toLowerCase();

  if (
    issue.issueType.toLowerCase().includes('bug') ||
    /\b(bug|defect|incident|quality|investigation|capa|recall|ncr|failure)\b/.test(
      haystack
    )
  ) {
    return 'QUALITY_INVESTIGATION';
  }

  if (
    /\b(validation|verify|verification|test|dvp|qa|audit|compliance|qualification)\b/.test(
      haystack
    )
  ) {
    return 'VALIDATION_PROCEDURE';
  }

  if (
    /\b(spec|specification|drawing|cad|standard|datasheet|tolerance|bom|guideline)\b/.test(
      haystack
    )
  ) {
    return 'SPECIFICATION';
  }

  if (
    /\b(vehicle|variant|platform|model|trim|program|chassis|powertrain)\b/.test(
      haystack
    )
  ) {
    return 'VEHICLE_VARIANT';
  }

  return 'COMPONENT';
}

export interface JiraLinkSemanticClassification {
  isDependencySemantic: boolean;
  classification: 'CONFIRMED' | 'POTENTIAL';
  reverseImpactDirection: boolean;
  relationTypeOverride?: DependencyRelationType;
  reason: string;
}

/**
 * Classifies Jira issue links into true dependency-semantic edges vs generic associations.
 * Generic links (`relates to`, `duplicates`, `clones`, unknown custom types) become POTENTIAL.
 */
export function classifyJiraLinkSemantics(
  link: Pick<JiraIssueLinkRecord, 'typeName' | 'linkLabel' | 'direction'>
): JiraLinkSemanticClassification {
  const typeLower = (link.typeName ?? '').trim().toLowerCase();
  const labelLower = (link.linkLabel ?? '').trim().toLowerCase();
  const combined = `${typeLower} ${labelLower}`.trim();
  const label = link.linkLabel || link.typeName || 'link';

  const isGeneric =
    /\b(relat(?:e|es|ed|ing)?|duplicat(?:e|es|ed|ing)?|clon(?:e|es|ed|ing)?)\b/.test(
      combined
    );

  if (!isGeneric) {
    if (/\b(replace(?:s|d)?|supersed(?:e|es|ed)?)\b/.test(combined)) {
      const reverse =
        /\b(is replaced by|replaced by|is superseded by|superseded by)\b/.test(
          labelLower
        ) || (link.direction === 'inward' && !/\b(replaces|supersedes)\b/.test(labelLower));
      return {
        isDependencySemantic: true,
        classification: 'CONFIRMED',
        reverseImpactDirection: reverse,
        relationTypeOverride: 'REPLACED_BY',
        reason: `dependency-semantic Jira link "${label}" (${link.typeName}, ${link.direction})`,
      };
    }

    if (/\b(block(?:s|ed)?|caus(?:e|es|ed)?)\b/.test(combined)) {
      const reverse =
        /\b(is blocked by|blocked by|is caused by|caused by)\b/.test(labelLower) ||
        (link.direction === 'inward' && !/\b(blocks|causes)\b/.test(labelLower));
      return {
        isDependencySemantic: true,
        classification: 'CONFIRMED',
        reverseImpactDirection: reverse,
        reason: `dependency-semantic Jira link "${label}" (${link.typeName}, ${link.direction})`,
      };
    }

    if (/\b(depend(?:s|ed|ency)?|requir(?:e|es|ed)?)\b/.test(combined)) {
      // If A "depends on" / "requires" B, changing B impacts A (reverse edge B -> A).
      // If A "is depended on by" / "is required by" B (inward), changing A impacts B (A -> B).
      const isInwardRequiredBy =
        /\b(is required by|required by|is depended on by|depended on by)\b/.test(
          labelLower
        ) ||
        (link.direction === 'inward' &&
          !/\b(depends on|requires)\b/.test(labelLower));
      return {
        isDependencySemantic: true,
        classification: 'CONFIRMED',
        reverseImpactDirection: !isInwardRequiredBy,
        reason: `dependency-semantic Jira link "${label}" (${link.typeName}, ${link.direction})`,
      };
    }
  }

  return {
    isDependencySemantic: false,
    classification: 'POTENTIAL',
    reverseImpactDirection: false,
    reason: `associated in Jira, dependency not established ("${label}", ${link.typeName || 'custom'}, ${link.direction})`,
  };
}

function mapRelationTypeForNodes(
  targetType: ImpactNodeType,
  linkLabel?: string
): DependencyRelationType {
  const label = (linkLabel ?? '').toLowerCase();
  if (label.includes('replace') || label.includes('supersed')) {
    return 'REPLACED_BY';
  }
  switch (targetType) {
    case 'QUALITY_INVESTIGATION':
      return 'INVESTIGATED_IN';
    case 'VALIDATION_PROCEDURE':
      return 'VALIDATED_BY';
    case 'SPECIFICATION':
      return 'GOVERNED_BY';
    case 'VEHICLE_VARIANT':
      return 'USED_IN';
    default:
      return 'DEPENDS_ON';
  }
}

function mapEvidenceSourceType(nodeType: ImpactNodeType): EvidenceSourceType {
  switch (nodeType) {
    case 'QUALITY_INVESTIGATION':
      return 'QUALITY_RECORD';
    case 'VALIDATION_PROCEDURE':
      return 'TEST_REPORT';
    case 'SPECIFICATION':
      return 'ENGINEERING_SPEC';
    case 'VEHICLE_VARIANT':
      return 'BOM_RECORD';
    default:
      return 'CHANGE_RECORD';
  }
}

export function extractPartTokens(
  text: string,
  regex: RegExp,
  excludedJiraKeys: ReadonlySet<string>
): string[] {
  if (!text) return [];
  const boundedText =
    text.length > MAX_SCAN_TEXT_LEN ? text.slice(0, MAX_SCAN_TEXT_LEN) : text;
  const matcher = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : `${regex.flags}g`);
  const found = new Set<string>();
  let match: RegExpExecArray | null;
  let guard = 0;

  while (
    (match = matcher.exec(boundedText)) !== null &&
    guard < 200 &&
    found.size < MAX_MATCHES_PER_ISSUE
  ) {
    guard += 1;
    const token = match[0]?.trim().toUpperCase();
    if (!token || token.length < 3 || token.length > 48) {
      if (match[0] === '') matcher.lastIndex += 1;
      continue;
    }
    if (!excludedJiraKeys.has(token)) {
      found.add(token);
    }
  }

  return [...found].sort();
}

interface IssueDispositionSignal {
  hasDone: boolean;
  hasConflictOrBlocked: boolean;
  evIds: string[];
}

function detectDispositionSignals(
  issues: readonly JiraIssueRecord[],
  tokensByIssueKey: ReadonlyMap<string, string[]>
): {
  conflictingKeys: Map<string, string[]>;
} {
  const bucketByTag = new Map<string, IssueDispositionSignal>();

  const touch = (tag: string, key: string, issue: JiraIssueRecord) => {
    const existing = bucketByTag.get(tag) ?? {
      hasDone: false,
      hasConflictOrBlocked: false,
      evIds: [],
    };
    const statusLower = issue.status.toLowerCase();
    const catLower = issue.statusCategory.toLowerCase();
    const labelsLower = issue.labels.map((l) => l.toLowerCase());

    if (
      catLower === 'done' ||
      /\b(done|approved|passed|released|closed|verified)\b/.test(statusLower)
    ) {
      existing.hasDone = true;
    }
    if (
      /\b(block|reject|declin|fail|hold|conflict|reopen)\b/.test(statusLower) ||
      labelsLower.some((l) => /conflict|dispute|blocked|failed|hold/.test(l)) ||
      (classifyIssueNodeType(issue) === 'QUALITY_INVESTIGATION' && catLower !== 'done')
    ) {
      existing.hasConflictOrBlocked = true;
    }
    existing.evIds.push(`EV-JIRA-${key}`);
    bucketByTag.set(tag, existing);
  };

  for (const issue of issues) {
    for (const comp of issue.components) {
      touch(`comp:${comp.toLowerCase()}`, issue.key, issue);
    }
    for (const token of tokensByIssueKey.get(issue.key) ?? []) {
      touch(`part:${token.toLowerCase()}`, issue.key, issue);
    }
  }

  const conflictingKeys = new Map<string, Set<string>>();

  for (const signal of bucketByTag.values()) {
    if (signal.hasDone && signal.hasConflictOrBlocked && signal.evIds.length > 1) {
      for (const evId of signal.evIds) {
        const key = evId.replace(/^EV-JIRA-/, '');
        const others = conflictingKeys.get(key) ?? new Set<string>();
        for (const otherEv of signal.evIds) {
          if (otherEv !== evId) {
            others.add(otherEv);
          }
        }
        conflictingKeys.set(key, others);
      }
    }
  }

  const result = new Map<string, string[]>();
  for (const [k, set] of conflictingKeys.entries()) {
    result.set(k, [...set].sort());
  }
  return { conflictingKeys: result };
}

function buildIssueEvidenceRecord(params: {
  issue: JiraIssueRecord;
  nodeType: ImpactNodeType;
  conflictWithEvIds: readonly string[];
  nowMs: number;
  rootUpdatedMs?: number;
}): Evidence {
  const { issue, nodeType, conflictWithEvIds, nowMs, rootUpdatedMs } = params;
  const reasons: string[] = [];
  let status: EvidenceStatus = 'CURRENT';

  const statusLower = issue.status.toLowerCase();
  const labelsLower = issue.labels.map((l) => l.toLowerCase());
  const hasExplicitConflictTag =
    conflictWithEvIds.length > 0 ||
    labelsLower.some((l) => /conflict|disputed|contradict/.test(l)) ||
    /\b(conflict|rejected|blocked)\b/.test(statusLower);

  const missingDescription = issue.descriptionText.trim().length < 15;
  const missingVerificationLink =
    issue.links.length === 0 &&
    (nodeType === 'SPECIFICATION' ||
      nodeType === 'VALIDATION_PROCEDURE' ||
      nodeType === 'COMPONENT');

  const updatedMs = issue.updated ? Date.parse(issue.updated) : NaN;
  const isOlderThanRoot =
    Number.isFinite(updatedMs) &&
    rootUpdatedMs !== undefined &&
    updatedMs < rootUpdatedMs;
  const isOlderThanThreshold =
    Number.isFinite(updatedMs) &&
    nowMs - updatedMs > STALE_EVIDENCE_THRESHOLD_MS;
  const hasOutdatedLabel = labelsLower.some((l) =>
    /outdated|stale|obsolete|superseded/.test(l)
  );

  if (hasExplicitConflictTag) {
    status = 'CONFLICTING';
    reasons.push(
      conflictWithEvIds.length > 0
        ? `Marked as conflicting in Jira relative to ${conflictWithEvIds.join(', ')} (inferred from Jira metadata).`
        : `Marked as conflicting in Jira (${issue.status}) — inferred from Jira metadata.`
    );
  } else if (missingDescription || missingVerificationLink) {
    status = 'MISSING';
    if (missingDescription) {
      reasons.push('Jira description is empty or lacks verifiable engineering detail.');
    }
    if (missingVerificationLink) {
      reasons.push('No verification linked in Jira.');
    }
  } else if (isOlderThanRoot || isOlderThanThreshold || hasOutdatedLabel) {
    status = 'OUTDATED';
    if (isOlderThanRoot) {
      reasons.push('Not updated since the change was registered.');
    }
    if (isOlderThanThreshold) {
      reasons.push('Not updated in over 90 days (inferred from Jira metadata).');
    }
    if (hasOutdatedLabel) {
      reasons.push('Tagged as outdated or superseded in Jira.');
    }
  } else {
    reasons.push(
      `Jira ticket ${issue.key} (${issue.status}) has description and link context — inferred from Jira metadata (heuristic), needs human confirmation.`
    );
  }

  const reviewDate = toIsoDateOnly(issue.updated);
  const revision = reviewDate ?? (issue.status || 'OPEN');

  return {
    id: `EV-JIRA-${issue.key}`.slice(0, 128),
    title: `${issue.key}: ${issue.summary}`.slice(0, 180),
    sourceReference: `${issue.key} (${issue.status})`,
    sourceType: mapEvidenceSourceType(nodeType),
    revision,
    status,
    reviewDate,
    summary: reasons.join(' '),
    ...(conflictWithEvIds.length > 0 ? { conflictingWithIds: [...conflictWithEvIds] } : {}),
    ...(issue.url ? { url: issue.url } : {}),
  };
}

/**
 * Deterministically transforms live Jira project issues into a validated
 * DependencyDataset, candidate picker items, and clickable Jira evidence citations.
 */
export function buildLiveProjectGraph(
  input: BuildLiveProjectInput
): LiveProjectGraphBundle {
  const regex = compilePartNumberRegex(input.partNumberPattern);
  const nowMs = input.nowIso ? Date.parse(input.nowIso) : Date.now();
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();

  const warnings: string[] = [];
  const issueKeySet = new Set<string>(
    input.issues.map((issue) => issue.key.toUpperCase())
  );
  const issuesByKey: Record<string, JiraIssueRecord> = {};
  const issueKeyToNodeId: Record<string, string> = {};
  const nodeIdToPartTokens: Record<string, string[]> = {};
  const tokensByIssueKey = new Map<string, string[]>();

  const nodeIdAlloc = new UniqueIdAllocator();
  const depIdAlloc = new UniqueIdAllocator();
  const nodes: ImpactNode[] = [];
  const dependencies: Dependency[] = [];
  const evidenceMap = new Map<string, Evidence>();

  const partTokenIssueMap = new Map<string, JiraIssueRecord[]>();
  const componentIssueMap = new Map<string, JiraIssueRecord[]>();

  for (const issue of input.issues) {
    const keyUpper = issue.key.toUpperCase();
    issuesByKey[keyUpper] = issue;
    const combinedText = `${issue.summary} ${issue.descriptionText} ${issue.labels.join(' ')}`;
    const tokens = extractPartTokens(combinedText, regex, issueKeySet);
    tokensByIssueKey.set(keyUpper, tokens);

    for (const token of tokens) {
      const list = partTokenIssueMap.get(token) ?? [];
      list.push(issue);
      partTokenIssueMap.set(token, list);
    }

    for (const comp of issue.components) {
      const list = componentIssueMap.get(comp) ?? [];
      list.push(issue);
      componentIssueMap.set(comp, list);
    }
  }

  const { conflictingKeys } = detectDispositionSignals(
    input.issues,
    tokensByIssueKey
  );

  // 1. Issue Nodes + Issue Evidence
  for (const issue of input.issues) {
    const keyUpper = issue.key.toUpperCase();
    const nodeType = classifyIssueNodeType(issue);
    const nodeId = nodeIdAlloc.allocate(keyUpper, 'JIRA-');
    issueKeyToNodeId[keyUpper] = nodeId;
    nodeIdToPartTokens[nodeId] = tokensByIssueKey.get(keyUpper) ?? [];

    nodes.push({
      id: nodeId,
      code: keyUpper,
      name: issue.summary || keyUpper,
      type: nodeType,
      revision: issue.status,
      ...(issue.descriptionText
        ? { description: issue.descriptionText.slice(0, 280) }
        : {}),
      ownerTeam: issue.components[0] ?? `Project ${input.projectKey}`,
      metadata: {
        source: 'JIRA_ISSUE',
        jiraKey: keyUpper,
        status: issue.status,
        issueType: issue.issueType,
        updatedAt: issue.updated ?? '',
        ...(issue.url ? { url: issue.url } : {}),
      },
    });

    const ev = buildIssueEvidenceRecord({
      issue,
      nodeType,
      conflictWithEvIds: conflictingKeys.get(keyUpper) ?? [],
      nowMs: safeNowMs,
    });
    evidenceMap.set(ev.id, ev);
  }

  // 2. Extracted Part-Token Nodes (COMPONENT)
  const partTokenNodeIds = new Map<string, string>();
  for (const token of [...partTokenIssueMap.keys()].sort()) {
    const nodeId = nodeIdAlloc.allocate(token, 'PART-');
    partTokenNodeIds.set(token, nodeId);
    const mentioningIssues = partTokenIssueMap.get(token) ?? [];
    const sourceIssueKeys = [...new Set(mentioningIssues.map((i) => i.key.toUpperCase()))].sort();
    nodes.push({
      id: nodeId,
      code: token,
      name: `Part ${token} (extracted from ${mentioningIssues.length} Jira issue${
        mentioningIssues.length === 1 ? '' : 's'
      })`,
      type: 'COMPONENT',
      ownerTeam: `Project ${input.projectKey}`,
      metadata: {
        source: 'PART_TOKEN',
        mentionCount: mentioningIssues.length,
        ...(sourceIssueKeys.length > 0 && sourceIssueKeys.length <= 50
          ? { sourceIssueKeys: sourceIssueKeys.join(',') }
          : {}),
      },
    });

    for (const issue of mentioningIssues) {
      const targetNodeId = issueKeyToNodeId[issue.key.toUpperCase()];
      const evId = `EV-JIRA-${issue.key.toUpperCase()}`.slice(0, 128);
      if (targetNodeId) {
        dependencies.push({
          id: depIdAlloc.allocate(`${token}-${issue.key}`, 'DEP-PART-'),
          sourceId: nodeId,
          targetId: targetNodeId,
          relationType: 'USED_IN',
          classification: 'POTENTIAL',
          evidenceIds: [evId],
          rationale: `Part reference ${token} matched in ${issue.key} via part-number regex.`,
        });
      }
    }
  }

  // 3. Jira Component Nodes (COMPONENT)
  const jiraComponentNodeIds = new Map<string, string>();
  for (const compName of [...componentIssueMap.keys()].sort()) {
    const nodeId = nodeIdAlloc.allocate(compName, 'JCOMP-');
    jiraComponentNodeIds.set(compName, nodeId);
    const taggedIssues = componentIssueMap.get(compName) ?? [];
    const sourceIssueKeys = [...new Set(taggedIssues.map((i) => i.key.toUpperCase()))].sort();
    nodes.push({
      id: nodeId,
      code: compName,
      name: `Jira Component: ${compName}`,
      type: 'COMPONENT',
      ownerTeam: compName,
      metadata: {
        source: 'JIRA_COMPONENT',
        issueCount: taggedIssues.length,
        ...(sourceIssueKeys.length > 0 && sourceIssueKeys.length <= 50
          ? { sourceIssueKeys: sourceIssueKeys.join(',') }
          : {}),
      },
    });

    for (const issue of taggedIssues) {
      const targetNodeId = issueKeyToNodeId[issue.key.toUpperCase()];
      const evId = `EV-JIRA-${issue.key.toUpperCase()}`.slice(0, 128);
      if (targetNodeId) {
        dependencies.push({
          id: depIdAlloc.allocate(`${compName}-${issue.key}`, 'DEP-COMP-'),
          sourceId: nodeId,
          targetId: targetNodeId,
          relationType: 'USED_IN',
          classification: 'POTENTIAL',
          evidenceIds: [evId],
          rationale: `Issue ${issue.key} is tagged with Jira component "${compName}".`,
        });
      }
    }
  }

  // 4. Explicit Jira IssueLinks -> CONFIRMED (dependency-semantic), POTENTIAL (generic), or UNKNOWN (external/unscanned/inaccessible)
  const unresolvedNodeIds = new Map<string, string>();
  const emittedLinkPairs = new Set<string>();

  for (const issue of input.issues) {
    const srcKey = issue.key.toUpperCase();
    const srcNodeId = issueKeyToNodeId[srcKey];
    if (!srcNodeId) continue;

    for (const link of issue.links) {
      const tgtKey = link.targetKey.trim().toUpperCase();
      if (!tgtKey || tgtKey === srcKey) continue;

      const semantics = classifyJiraLinkSemantics(link);
      const knownTargetNodeId = issueKeyToNodeId[tgtKey];
      if (knownTargetNodeId) {
        const edgeSourceKey = semantics.reverseImpactDirection ? tgtKey : srcKey;
        const edgeTargetKey = semantics.reverseImpactDirection ? srcKey : tgtKey;
        const edgeSourceId = semantics.reverseImpactDirection
          ? knownTargetNodeId
          : srcNodeId;
        const edgeTargetId = semantics.reverseImpactDirection
          ? srcNodeId
          : knownTargetNodeId;

        const pairKey = `${edgeSourceKey}->${edgeTargetKey}:${semantics.classification}`;
        if (emittedLinkPairs.has(pairKey)) continue;
        emittedLinkPairs.add(pairKey);

        const targetIssue = issuesByKey[edgeTargetKey];
        const targetNodeType = targetIssue
          ? classifyIssueNodeType(targetIssue)
          : 'COMPONENT';
        const targetEvId = `EV-JIRA-${edgeTargetKey}`.slice(0, 128);
        const linkLabel = link.linkLabel || link.typeName || 'link';

        dependencies.push({
          id: depIdAlloc.allocate(`${edgeSourceKey}-${edgeTargetKey}`, 'DEP-LINK-'),
          sourceId: edgeSourceId,
          targetId: edgeTargetId,
          relationType: semantics.isDependencySemantic
            ? semantics.relationTypeOverride ??
              mapRelationTypeForNodes(targetNodeType, linkLabel)
            : 'ASSOCIATED_WITH',
          classification: semantics.classification,
          evidenceIds: [targetEvId],
          rationale: semantics.isDependencySemantic
            ? `Explicit ${semantics.reason}: ${srcKey} -> ${tgtKey} (impact direction: ${edgeSourceKey} -> ${edgeTargetKey}).`
            : `Jira link "${linkLabel}" (${link.typeName || 'custom'}, ${link.direction}) between ${srcKey} and ${tgtKey}: associated in Jira, dependency not established.`,
        });
      } else {
        const pairKey = `${srcKey}->${tgtKey}:UNKNOWN`;
        if (emittedLinkPairs.has(pairKey)) continue;
        emittedLinkPairs.add(pairKey);

        let unresolvedNodeId = unresolvedNodeIds.get(tgtKey);
        if (!unresolvedNodeId) {
          unresolvedNodeId = nodeIdAlloc.allocate(tgtKey, 'UNRES-');
          unresolvedNodeIds.set(tgtKey, unresolvedNodeId);
          nodes.push({
            id: unresolvedNodeId,
            code: tgtKey,
            name: link.targetSummary
              ? `${tgtKey}: ${link.targetSummary}`
              : `External or unscanned Jira issue ${tgtKey}`,
            type: 'COMPONENT',
            revision: link.targetStatus ?? 'UNKNOWN',
            metadata: {
              source: 'UNRESOLVED_JIRA_LINK',
              jiraKey: tgtKey,
              ...(link.targetUrl ? { url: link.targetUrl } : {}),
            },
          });

          const missingEvId = `EV-UNRES-${tgtKey}`.slice(0, 128);
          if (!evidenceMap.has(missingEvId)) {
            evidenceMap.set(missingEvId, {
              id: missingEvId,
              title: `Unverified external link target ${tgtKey}`,
              sourceReference: `${tgtKey} (External / Unscanned)`,
              sourceType: 'CHANGE_RECORD',
              revision: link.targetStatus ?? 'UNSCANNED',
              status: 'MISSING',
              reviewDate: null,
              summary: `Linked Jira issue ${tgtKey} could not be verified within project ${input.projectKey} (external project, restricted access, or beyond scan limit).`,
              ...(link.targetUrl ? { url: link.targetUrl } : {}),
            });
          }
        }

        const missingEvId = `EV-UNRES-${tgtKey}`.slice(0, 128);
        dependencies.push({
          id: depIdAlloc.allocate(`${srcKey}-${tgtKey}`, 'DEP-UNRES-'),
          sourceId: srcNodeId,
          targetId: unresolvedNodeId,
          relationType: 'ASSOCIATED_WITH',
          classification: 'UNKNOWN',
          evidenceIds: [missingEvId],
          rationale: `Linked target ${tgtKey} (${link.linkLabel || link.typeName}, ${link.direction}) is in another project, inaccessible, or outside scanned project scope.`,
        });
      }
    }
  }

  if (input.issues.length === 0) {
    warnings.push(
      `Jira project "${input.projectKey}" returned 0 issues.`
    );
  } else if (dependencies.length === 0) {
    warnings.push(
      `Scanned ${input.issues.length} Jira issue(s) in "${input.projectKey}", but no explicit issue links, shared components, or part-number references were detected.`
    );
  }

  const candidates: LivePartCandidate[] = [];

  for (const token of [...partTokenIssueMap.keys()].sort()) {
    const issues = partTokenIssueMap.get(token) ?? [];
    candidates.push({
      id: partTokenNodeIds.get(token) ?? token,
      code: token,
      name: `Part ${token}`,
      sourceKind: 'PART_TOKEN',
      issueKey: issues[0]?.key,
      issueUrl: issues[0]?.url ?? null,
      linkedIssueCount: issues.length,
      updatedAt: issues[0]?.updated ?? undefined,
    });
  }

  for (const compName of [...componentIssueMap.keys()].sort()) {
    const issues = componentIssueMap.get(compName) ?? [];
    candidates.push({
      id: jiraComponentNodeIds.get(compName) ?? compName,
      code: compName,
      name: `Jira Component: ${compName}`,
      sourceKind: 'JIRA_COMPONENT',
      linkedIssueCount: issues.length,
    });
  }

  for (const issue of input.issues) {
    const keyUpper = issue.key.toUpperCase();
    candidates.push({
      id: issueKeyToNodeId[keyUpper] ?? keyUpper,
      code: keyUpper,
      name: issue.summary || keyUpper,
      sourceKind: 'JIRA_ISSUE',
      issueKey: keyUpper,
      issueUrl: issue.url,
      linkedIssueCount: issue.links.length,
      updatedAt: issue.updated ?? undefined,
    });
  }

  return {
    dataset: {
      datasetId: `live-jira-${input.projectKey}`.toLowerCase(),
      version: `live-${new Date(safeNowMs).toISOString()}`,
      nodes,
      dependencies,
      evidence: [...evidenceMap.values()].sort((a, b) => a.id.localeCompare(b.id)),
    },
    candidates,
    issuesByKey,
    issueKeyToNodeId,
    nodeIdToPartTokens,
    warnings,
  };
}

/**
 * Produces a root-focused DependencyDataset for deterministic ImpactEngine evaluation:
 * - Preserves all explicit CONFIRMED/UNKNOWN issue links.
 * - Adds sparse POTENTIAL edges from the chosen root entity to project issues sharing
 *   Jira components, labels, fixVersions, or extracted part-number tokens without
 *   creating exponential O(N^2) cliques across large projects.
 * - Re-evaluates evidence staleness relative to the root issue's updated timestamp.
 */
export function buildFocusedLiveDataset(
  bundle: LiveProjectGraphBundle,
  rootNodeId: string,
  nowIso?: string
): DependencyDataset {
  const base = bundle.dataset;
  const rootIssueEntry = Object.entries(bundle.issueKeyToNodeId).find(
    ([, nId]) => nId === rootNodeId
  );
  const rootIssueKey = rootIssueEntry?.[0];
  const rootIssue = rootIssueKey ? bundle.issuesByKey[rootIssueKey] : undefined;

  const nowMs = nowIso ? Date.parse(nowIso) : Date.now();
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const rootUpdatedMs =
    rootIssue?.updated && Number.isFinite(Date.parse(rootIssue.updated))
      ? Date.parse(rootIssue.updated)
      : undefined;

  const tokensByIssueKey = new Map<string, string[]>();
  for (const [key, issue] of Object.entries(bundle.issuesByKey)) {
    const nodeId = bundle.issueKeyToNodeId[key];
    tokensByIssueKey.set(key, nodeId ? bundle.nodeIdToPartTokens[nodeId] ?? [] : []);
    void issue;
  }
  const { conflictingKeys } = detectDispositionSignals(
    Object.values(bundle.issuesByKey),
    tokensByIssueKey
  );

  // Recompute evidence with rootUpdatedMs so downstream tickets updated before the root ECN
  // are accurately flagged as OUTDATED.
  const refreshedEvidence = base.evidence.map((ev) => {
    if (!ev.id.startsWith('EV-JIRA-')) return ev;
    const key = ev.id.replace(/^EV-JIRA-/, '');
    const issue = bundle.issuesByKey[key];
    if (!issue || key === rootIssueKey) return ev;
    const nodeType = classifyIssueNodeType(issue);
    return buildIssueEvidenceRecord({
      issue,
      nodeType,
      conflictWithEvIds: conflictingKeys.get(key) ?? [],
      nowMs: safeNowMs,
      rootUpdatedMs,
    });
  });

  if (!rootIssue) {
    return {
      ...base,
      evidence: refreshedEvidence,
    };
  }

  const rootComps = new Set(rootIssue.components.map((c) => c.toLowerCase()));
  const rootLabels = new Set(rootIssue.labels.map((l) => l.toLowerCase()));
  const rootFixVersions = new Set(rootIssue.fixVersions.map((v) => v.toLowerCase()));
  const rootTokens = new Set(
    (bundle.nodeIdToPartTokens[rootNodeId] ?? []).map((t) => t.toUpperCase())
  );

  const existingTargetsFromRoot = new Set(
    base.dependencies
      .filter((d) => d.sourceId === rootNodeId)
      .map((d) => d.targetId)
  );

  const depIds = new Set(base.dependencies.map((d) => d.id));
  const extraDeps: Dependency[] = [];
  let seq = 1;

  for (const [candidateKey, candidateIssue] of Object.entries(bundle.issuesByKey)) {
    if (candidateKey === rootIssueKey) continue;
    const targetNodeId = bundle.issueKeyToNodeId[candidateKey];
    if (!targetNodeId || existingTargetsFromRoot.has(targetNodeId)) continue;

    const sharedComp = candidateIssue.components.find((c) =>
      rootComps.has(c.toLowerCase())
    );
    const sharedLabel = candidateIssue.labels.find((l) =>
      rootLabels.has(l.toLowerCase())
    );
    const sharedFix = candidateIssue.fixVersions.find((v) =>
      rootFixVersions.has(v.toLowerCase())
    );
    const candidateTokens = bundle.nodeIdToPartTokens[targetNodeId] ?? [];
    const sharedToken = candidateTokens.find((t) =>
      rootTokens.has(t.toUpperCase())
    );

    const matchReasons: string[] = [];
    if (sharedComp) matchReasons.push(`shared Jira component "${sharedComp}"`);
    if (sharedLabel) matchReasons.push(`shared label "${sharedLabel}"`);
    if (sharedFix) matchReasons.push(`shared fixVersion "${sharedFix}"`);
    if (sharedToken) matchReasons.push(`matching part code "${sharedToken}"`);

    if (matchReasons.length === 0) continue;

    let depId = `DEP-SHARED-${rootIssueKey}-${candidateKey}`.slice(0, 120);
    while (depIds.has(depId)) {
      depId = `DEP-SHARED-${rootIssueKey}-${candidateKey}-${seq++}`.slice(0, 120);
    }
    depIds.add(depId);

    const targetType = classifyIssueNodeType(candidateIssue);
    const evId = `EV-JIRA-${candidateKey}`.slice(0, 128);

    extraDeps.push({
      id: depId,
      sourceId: rootNodeId,
      targetId: targetNodeId,
      relationType:
        targetType === 'COMPONENT'
          ? 'ASSOCIATED_WITH'
          : mapRelationTypeForNodes(targetType),
      classification: 'POTENTIAL',
      evidenceIds: [evId],
      rationale: `Potential dependency from ${rootIssueKey} to ${candidateKey} via ${matchReasons.join(', ')}.`,
    });
  }

  return {
    ...base,
    dependencies: [...base.dependencies, ...extraDeps],
    evidence: refreshedEvidence,
  };
}
