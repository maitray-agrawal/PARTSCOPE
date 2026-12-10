# PARTSCOPE — Canonical Domain Model

**Source of truth:** [`src/shared/types.ts`](../src/shared/types.ts) and [`src/shared/constants.ts`](../src/shared/constants.ts).

All three workstreams (`main`, `feature/ui`, `feature/data`) must use these exact field names, types, and enum string literals.

## 1. Enumerations

### 1.1 `RelationshipClassification`
- `CONFIRMED`: Direct or chained relationship supported entirely by confirmed source records.
- `POTENTIAL`: Attribute or engineering rule suggests a relationship, but source confirmation is incomplete. Must be flagged for human validation; never automatically upgraded to `CONFIRMED`.
- `UNKNOWN`: Evidence is insufficient to determine the relationship. Must remain visible as a gap.

### 1.2 `EvidenceStatus`
- `CURRENT`: Source record exists, is up to date, and supports the dependency.
- `OUTDATED`: Source record exists at a superseded revision or past review horizon.
- `MISSING`: Expected supporting source record is absent.
- `CONFLICTING`: Two or more source records disagree on specification, compatibility, or dependency.

Severity precedence for summarizing multiple evidence records on a finding: `CONFLICTING > MISSING > OUTDATED > CURRENT`.

### 1.3 `EngineeringChangeStatus`
- `DRAFT`: Registered and validated, not yet analyzed.
- `ANALYZED`: Deterministic impact analysis completed and persisted.
- `IN_REVIEW`: Remediation proposal generated or under engineering review.
- `REMEDIATION_CREATED`: Approved Jira remediation issues have been created.

### 1.4 `ImpactNodeType`
- `COMPONENT`
- `VEHICLE_VARIANT`
- `SPECIFICATION`
- `VALIDATION_PROCEDURE`
- `QUALITY_INVESTIGATION`

### 1.5 `DependencyRelationType`
- `USED_IN`
- `GOVERNED_BY`
- `VALIDATED_BY`
- `INVESTIGATED_IN`
- `REPLACED_BY`
- `DEPENDS_ON`

## 2. Core Entities

### 2.1 `EngineeringChange`
| Field | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Unique change ID (e.g. `EC-P204-P204B` or generated UUID/slug) |
| `changeReference` | `string` | Yes | Supplier notice / PCN reference |
| `supplier` | `string` | Yes | Supplier organization name |
| `oldComponentId` | `string` | Yes | Discontinued component code/ID (e.g. `P-204`) |
| `proposedComponentId` | `string` | Yes | Proposed replacement component code/ID (e.g. `P-204B`) |
| `summary` | `string` | Yes | Human-readable change description |
| `status` | `EngineeringChangeStatus` | Yes | Workflow state |
| `projectKey` | `string` | No | Optional default Jira project key |
| `createdBy` | `string` | No | Caller Atlassian `accountId` |
| `createdAt` | `string` | Yes | ISO 8601 timestamp |
| `updatedAt` | `string` | Yes | ISO 8601 timestamp |

### 2.2 `ImpactNode`
| Field | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Unique node ID (e.g. `COMP-P-204`, `VAR-EV-SEDAN`) |
| `code` | `string` | Yes | Engineering/part/document code (e.g. `P-204`) |
| `name` | `string` | Yes | Display name |
| `type` | `ImpactNodeType` | Yes | Entity classification |
| `revision` | `string` | No | Current revision tag |
| `description` | `string` | No | Summary description |
| `ownerTeam` | `string` | No | Responsible engineering team |
| `metadata` | `Record<string, string \| number \| boolean>` | No | Extensible attributes |

### 2.3 `Dependency`
| Field | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Unique edge ID |
| `sourceId` | `string` | Yes | Directed source node ID |
| `targetId` | `string` | Yes | Directed target node ID |
| `relationType` | `DependencyRelationType` | Yes | Semantic edge type |
| `classification` | `RelationshipClassification` | Yes | `CONFIRMED`, `POTENTIAL`, or `UNKNOWN` |
| `evidenceIds` | `string[]` | Yes | Cited `Evidence.id` references |
| `rationale` | `string` | No | Explanation of the dependency |

### 2.4 `Evidence`
| Field | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Unique evidence ID |
| `title` | `string` | Yes | Evidence document/record title |
| `sourceReference` | `string` | Yes | External/internal document or ticket ref |
| `sourceType` | `EvidenceSourceType` | Yes | Document category |
| `revision` | `string` | Yes | Revision identifier or `N/A` |
| `status` | `EvidenceStatus` | Yes | `CURRENT`, `OUTDATED`, `MISSING`, or `CONFLICTING` |
| `reviewDate` | `string \| null` | Yes | ISO date of last review, or `null` |
| `summary` | `string` | Yes | Findings or gap explanation |
| `conflictingWithIds` | `string[]` | No | IDs of conflicting evidence records |
| `url` | `string` | No | Optional reference URL |

### 2.5 `ImpactFinding`
| Field | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Deterministic finding ID |
| `nodeId` | `string` | Yes | Affected `ImpactNode.id` |
| `node` | `ImpactNode` | Yes | Snapshot of affected node |
| `depth` | `number` | Yes | Shortest hop distance from root component (`1` = direct) |
| `relationshipPath` | `string[]` | Yes | Ordered node IDs from root to `nodeId` |
| `edgeIds` | `string[]` | Yes | Ordered dependency IDs along primary path |
| `alternatePathCount` | `number` | Yes | Count of additional distinct paths reaching `nodeId` |
| `classification` | `RelationshipClassification` | Yes | Effective relationship classification |
| `evidenceIds` | `string[]` | Yes | Unique evidence IDs accumulated across paths |
| `evidenceStatusSummary` | `EvidenceStatus` | Yes | Worst-case status across cited evidence |
| `rationale` | `string` | Yes | Deterministic path/evidence explanation |

### 2.6 `Assessment`
| Field | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Assessment ID |
| `changeId` | `string` | Yes | Parent `EngineeringChange.id` |
| `rootComponentId` | `string` | Yes | Resolved root `ImpactNode.id` |
| `analyzedAt` | `string` | Yes | ISO 8601 timestamp |
| `findings` | `ImpactFinding[]` | Yes | Unique deduplicated downstream findings |
| `evidence` | `Evidence[]` | Yes | Deduplicated evidence records cited in findings |
| `summaryCounts` | `AssessmentSummaryCounts` | Yes | Computed counts by type, classification, and evidence status |
| `approvalStatus` | `AssessmentApprovalStatus` | Yes | `PENDING`, `PROPOSED`, `APPROVED`, `REJECTED`, `REMEDIATION_CREATED` |
| `approvedBy` | `string` | No | Server-verified `accountId` |
| `approvedAt` | `string` | No | ISO 8601 timestamp |
| `createdJiraIssueKeys` | `string[]` | Yes | Persisted Jira issue keys |
| `warnings` | `string[]` | Yes | Explicit warnings (cycles, gaps, unconfirmed links) |

### 2.7 `RemediationProposal` & `RemediationTask`
- `RemediationProposal`: links `changeId` and `assessmentId` to generated `RemediationTask[]`, tracks `status` (`DRAFT`, `PENDING_APPROVAL`, `APPROVED`, `REJECTED`, `PARTIALLY_CREATED`, `CREATED`, `FAILED`), server-verified `approvedBy`/`approvedAt`, or `rejectedBy`/`rejectedAt`/`rejectionReason`.
- `RemediationTask`: candidate Jira issue (`title`, `description`, `issueType`, `priority`, `targetProjectKey`, `linkedFindingIds`, `linkedEvidenceIds`, `classification`, `approvalState`, `jiraIssueKey`, `jiraIssueUrl`, `lastError`).

## 3. Deterministic Graph Rules

1. **Adjacency List + BFS Traversal:** `ImpactEngine` builds a sorted adjacency list (`sourceId -> Dependency[]`) sorted deterministically by `dependency.id`.
2. **Cycle Prevention and Bounds:** Cycle detection tracks nodes on each active path so cycles terminate cleanly and emit an explicit warning. The engine explores distinct simple paths to preserve downstream provenance. To bound work, it fails explicitly after 100,000 path states rather than returning a partial assessment; large or highly connected datasets require review or a different traversal strategy.
3. **Deduplication:** Each downstream `nodeId` produces at most one `ImpactFinding`. When multiple paths reach the same `nodeId`, `alternatePathCount` increments, `evidenceIds` are merged uniquely, and the strongest confirmed classification is preserved only if an explicit all-`CONFIRMED` path exists; otherwise `POTENTIAL` > `UNKNOWN`.
4. **No Silent Promotion:** Along a single path, classification is the weakest edge (`UNKNOWN` > `POTENTIAL` > `CONFIRMED`). An LLM never overrides graph reachability or classification.
