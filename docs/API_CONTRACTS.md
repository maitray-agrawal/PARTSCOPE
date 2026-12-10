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

### 2.5 `recordRemediationDecision`
Persists explicit human approval or rejection on the server using the authenticated Forge caller (`context.accountId`).
- `decision: 'APPROVE'`: marks requested `approvedTaskIds` (or all non-rejected tasks if omitted) as `APPROVED`, sets `proposal.status = 'APPROVED'`, `approvedBy`, `approvedAt`.
- `decision: 'REJECT'`: marks proposal `REJECTED`, sets `rejectedBy`, `rejectedAt`, `rejectionReason`.

### 2.6 `createRemediation`
Server-side guarded Jira issue creation:
1. Reads `RemediationProposal` from storage. Never trusts a client-supplied `approved` flag.
2. Rejects with `APPROVAL_REQUIRED` if `proposal.status` is not `'APPROVED'` or `'PARTIALLY_CREATED'`, or if `approvedBy` is missing.
3. Filters requested `taskIds` (or all `APPROVED` tasks); rejects with `VALIDATION_ERROR` if any requested task ID does not exist or is not in `APPROVED`/`CREATED` state.
4. **Idempotency:** Tasks already in `CREATED` state with a `jiraIssueKey` are returned in `alreadyCreatedIssueKeys` without issuing a duplicate `POST /rest/api/3/issue` request.
5. **Failure handling:** Permission failures (`401`/`403`) map to `PERMISSION_DENIED`; other Jira HTTP/network failures map to `JIRA_API_ERROR`. Partial successes persist created keys immediately and mark failed tasks `FAILED` with `lastError` so retries create only remaining tasks.

## 3. Rovo Action Contracts (Read-Only)

Declared in [`manifest.yml`](../manifest.yml) under `modules.action` and linked to `modules.rovo:agent` (`partscope-change-analyst`):

| Action Key | `actionVerb` | Inputs | Behavior |
|---|---|---|---|
| `get-assessment-context` | `GET` | `changeId: string` (required) | Returns retrieved `Assessment` findings, counts, and guardrails |
| `get-evidence-details` | `GET` | `changeId: string` (required), `evidenceId?: string` | Returns retrieved `Evidence` items and gap statuses |
| `get-remediation-summary` | `GET` | `changeId: string` (required) | Returns persisted `RemediationProposal` status & Jira links |

## 4. Custom UI Bridge Helper for `feature/ui`

Anjali's UI code should call the typed helper in [`src/frontend/src/api/forgeClient.ts`](../src/frontend/src/api/forgeClient.ts) (or wrap `@forge/bridge` `invoke` directly against `RESOLVER_OPERATIONS`). In local browser preview outside Jira, Anjali may swap in a typed mock adapter matching `ApiResponse<T>` until integrated on `main`.
