# PARTSCOPE — API & Resolver Contracts

**Source of truth:** [`src/shared/api.ts`](../src/shared/api.ts) and [`src/shared/constants.ts`](../src/shared/constants.ts).

All Forge Custom UI calls use `@forge/bridge` `invoke(operationName, payload)` and receive an `ApiResponse<T>` envelope:

```ts
interface ApiResponse<T> {
  ok: boolean;
  data?: T;
  error?: {
    code:
      | 'VALIDATION_ERROR'
      | 'NOT_FOUND'
      | 'APPROVAL_REQUIRED'
      | 'PERMISSION_DENIED'
      | 'JIRA_API_ERROR'
      | 'STORAGE_ERROR'
      | 'CONFLICT'
      | 'ROVO_UNAVAILABLE'
      | 'INTERNAL_ERROR';
    message: string;
    details?: Record<string, unknown>;
  };
}
```

## 1. Core Resolver Operations

| Operation | Side Effect | Request Payload | Response `data` |
|---|---|---|---|
| `getHealth` | Read-only | `{}` | `AppHealthResponse` |
| `registerChange` | Writes `EngineeringChange` | `RegisterChangeRequest` | `{ change: EngineeringChange }` |
| `getChange` | Read-only | `{ changeId: string }` | `{ change: EngineeringChange }` |
| `listChanges` | Read-only | `{}` | `{ changes: EngineeringChange[] }` |
| `analyzeChange` | Runs `ImpactEngine`, writes `Assessment` | `{ changeId: string }` | `{ change: EngineeringChange, assessment: Assessment }` |
| `getAssessment` | Read-only | `{ changeId: string }` | `{ assessment: Assessment }` |
| `getEvidence` | Read-only | `{ changeId: string, evidenceIds?: string[] }` | `GetEvidenceResponse` |
| `proposeRemediation` | Writes `RemediationProposal` (no Jira calls) | `{ changeId: string, targetProjectKey: string }` | `{ proposal: RemediationProposal }` |
| `recordRemediationDecision` | Persists server-side approval/rejection | `RecordRemediationDecisionRequest` | `{ proposal: RemediationProposal }` |
| `createRemediation` | Verifies approval, creates Jira issues | `CreateRemediationRequest` | `CreateRemediationResponse` |
| `investigateWithRovo` | Read-only Rovo summary projection | `{ changeId: string }` | `RovoContextInvestigation` |

## 2. Detailed Contracts

### 2.1 `registerChange`
Validates non-empty `changeReference`, `supplier`, `oldComponentId`, `proposedComponentId`, `summary`, and rejects `oldComponentId === proposedComponentId`. Assigns deterministic or unique `id` and `status: 'DRAFT'`.

### 2.2 `analyzeChange`
1. Resolves `oldComponentId` via `ComponentService`.
2. Runs deterministic `ImpactEngine.analyze()` on the active dependency dataset.
3. Evaluates evidence completeness via `EvidenceService`.
4. Persists `Assessment` and updates `EngineeringChange.status = 'ANALYZED'`.
5. Returns deterministic findings and counts for a fixed dataset.

### 2.3 `getAssessment` and `getEvidence`
Strictly read-only. Returns `NOT_FOUND` if the change or assessment has not been analyzed yet. `getEvidence` optionally filters by `evidenceIds` and returns `gapSummary` counts (`current`, `outdated`, `missing`, `conflicting`).

### 2.4 `proposeRemediation`
Reads the persisted `Assessment` and deterministically constructs reviewable `RemediationTask` candidates grouped by affected records and evidence gaps (e.g., validation updates, specification reviews, evidence gap closure, conflict resolution). Never calls the Jira REST API. Sets `proposal.status = 'PENDING_APPROVAL'` and updates `EngineeringChange.status = 'IN_REVIEW'`.

- **Single-proposal MVP rule:** If a `RemediationProposal` already exists for `changeId` (in any state), `proposeRemediation` returns `CONFLICT` instead of overwriting existing tasks, approvals, or Jira references. Multiple proposal versions per change are deferred past MVP.

### 2.5 `recordRemediationDecision`
Persists explicit human approval or rejection on the server using the authenticated Forge caller (`req.context.accountId` — never from payload fields).
- `decision`: must be exactly `'APPROVE'` or `'REJECT'`. Any other value returns `VALIDATION_ERROR`.
- `approvedTaskIds` semantics:
  - Omitted (`undefined`): approves all tasks in the proposal (backward-compatible default).
  - Non-empty `string[]`: deduplicates and approves only the selected IDs; unselected tasks become `'REJECTED'`.
  - Explicitly empty array (`[]`): rejected with `VALIDATION_ERROR`.
  - Unknown or malformed IDs: rejected with `VALIDATION_ERROR`.
- `decision: 'REJECT'`: clears `approvedBy = null` and `approvedAt = null` (and clears approval metadata on `Assessment`), sets `rejectedBy`, `rejectedAt`, and `rejectionReason`, and marks uncreated tasks `'REJECTED'`.
- **State-transition guard:** Once issue creation begins (`PARTIALLY_CREATED`, `CREATED`, `FAILED`) or the proposal is `REJECTED`, `recordRemediationDecision` returns `CONFLICT`.

### 2.6 `createRemediation`
Server-side guarded Jira issue creation:
1. Reads `RemediationProposal` from storage. Rejects requests containing server-managed override fields (`approved`, `approvedBy`, `tasks`, `targetProjectKey`, `status`, `accountId`, etc.) with `VALIDATION_ERROR`.
2. Rejects with `APPROVAL_REQUIRED` if `proposal.status` is not `'APPROVED'`, `'PARTIALLY_CREATED'`, `'CREATED'`, or `'FAILED'`, or if `approvedBy` is missing.
3. Enforces caller identity: `req.context.accountId` must match `proposal.approvedBy` (`PERMISSION_DENIED` otherwise).
4. Filters requested `taskIds` (non-empty `string[]` if provided); rejects unknown IDs (`VALIDATION_ERROR`) or unapproved/rejected tasks (`APPROVAL_REQUIRED`).
5. **Incremental persistence & idempotency:** Each created Jira issue is persisted to KVS immediately after creation. Tasks already in `CREATED` state with a `jiraIssueKey` are returned in `alreadyCreatedIssueKeys` without issuing a duplicate `POST /rest/api/3/issue` request. Reusing an `idempotencyKey` with a different `taskIds` fingerprint returns `CONFLICT`.
6. **Recovery labels & failure handling:** Issues include `partscope`, `partscope-change-<changeId>`, `partscope-prop-<proposalId>`, and `partscope-task-<taskId>` labels. Permission failures (`401`/`403`) map to `PERMISSION_DENIED`; other Jira HTTP (`400`/`429`/`5xx`), network, or malformed-JSON failures map to `JIRA_API_ERROR` without false success.

## 3. Rovo Action Contracts (Read-Only)

Declared in [`manifest.yml`](../manifest.yml) under `modules.action` and linked to `modules.rovo:agent` (`partscope-change-analyst`):

| Action Key | `actionVerb` | Inputs | Behavior |
|---|---|---|---|
| `get-assessment-context` | `GET` | `changeId: string` (required) | Returns retrieved `Assessment` findings, counts, and guardrails |
| `get-evidence-details` | `GET` | `changeId: string` (required), `evidenceId?: string` | Returns retrieved `Evidence` items and gap statuses |
| `get-remediation-summary` | `GET` | `changeId: string` (required) | Returns persisted `RemediationProposal` status & Jira links |

## 4. Custom UI Bridge Helper for `feature/ui`

Anjali's UI code should call the typed helper in [`src/frontend/src/api/forgeClient.ts`](../src/frontend/src/api/forgeClient.ts) (or wrap `@forge/bridge` `invoke` directly against `RESOLVER_OPERATIONS`). In local browser preview outside Jira, Anjali may swap in a typed mock adapter matching `ApiResponse<T>` until integrated on `main`.
