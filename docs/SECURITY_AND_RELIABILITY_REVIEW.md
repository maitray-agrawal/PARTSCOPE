# PARTSCOPE — Security & Reliability Review

## 1. Proposal & Approval State Machine

```mermaid
stateDiagram-v2
    [*] --> PENDING_APPROVAL : proposeRemediation()
    PENDING_APPROVAL --> APPROVED : recordDecision(APPROVE)
    PENDING_APPROVAL --> REJECTED : recordDecision(REJECT)
    APPROVED --> APPROVED : recordDecision(APPROVE)
    APPROVED --> REJECTED : recordDecision(REJECT, clears approvedBy/At)
    APPROVED --> PARTIALLY_CREATED : createRemediation() partial Jira success
    APPROVED --> CREATED : createRemediation() all tasks created
    APPROVED --> FAILED : createRemediation() all tasks failed
    PARTIALLY_CREATED --> CREATED : createRemediation() retry succeeds
    FAILED --> PARTIALLY_CREATED : createRemediation() retry partial
    FAILED --> CREATED : createRemediation() retry succeeds
```

### State-Transition Invariants
1. **No implicit approval:** `recordDecision` accepts only `'APPROVE'` or `'REJECT'`. Any other value fails with `VALIDATION_ERROR`.
2. **Explicit `approvedTaskIds` semantics:**
   - `undefined`: approves all tasks in the proposal (backward compatibility).
   - Non-empty `string[]`: deduplicates and approves only selected IDs; unselected tasks become `REJECTED`.
   - Empty `[]`: rejected with `VALIDATION_ERROR`.
3. **Rejection clears prior approval:** `decision: 'REJECT'` clears `approvedBy = null`, `approvedAt = null` (and removes `approvedBy`/`approvedAt` from `Assessment`), sets `rejectedBy` and `rejectedAt`, marks uncreated tasks `REJECTED`, and blocks future `recordDecision` (`CONFLICT`) and `createRemediation` (`APPROVAL_REQUIRED`).
4. **Immutable decision after Jira creation starts:** Once `proposal.status` enters `PARTIALLY_CREATED`, `CREATED`, or `FAILED`, `recordDecision` returns `CONFLICT`.
5. **No silent proposal overwriting (MVP boundary):** `proposeRemediation` returns `CONFLICT` if a proposal already exists for `changeId`. Multiple proposal versions per change are intentionally deferred past MVP.
6. **Caller identity binding:** `accountId` is extracted solely from Forge resolver `req.context.accountId`. Payloads attempting to supply `accountId`, `approvedBy`, `rejectedBy`, `status`, `tasks`, `targetProjectKey`, or `jiraIssueKey` are rejected with `VALIDATION_ERROR`. Furthermore, `createRemediation` requires `proposal.approvedBy === callerAccountId` (`PERMISSION_DENIED` otherwise).

## 2. KVS Consistency & Transaction Model

`RemediationRepository` uses `StorageAdapter.transact()` backed by `@forge/kvs` `kvs.transact()` in production and atomic staged commit in `InMemoryStorageAdapter` for tests:
- `RemediationRepository.save()` atomically commits both `remediation:<proposalId>` and `remediation-by-change:<changeId>`.
- `RemediationRepository.saveWithIdempotency()` atomically commits the proposal, index, and `remediation-idempotency:<proposalId>:<key>`.
- Transaction guardrails enforce documented Atlassian KVS limits before execution: maximum **25 operations**, maximum **4 MB total payload**, maximum **500-character keys**, and **unique keys** per transaction. Failures map to `STORAGE_ERROR`.

## 3. Idempotency & Partial-Failure Recovery

- **Per-task incremental persistence:** During `createRemediation`, immediately after each individual `jiraClient.createIssue()` call succeeds (or fails), `RemediationService` persists the updated `RemediationProposal` via `RemediationRepository.save()`. Earlier successful Jira issue keys are never held solely in memory waiting for the full batch to finish.
- **Stable recovery labels:** Each created Jira issue receives sanitized labels: `partscope`, `partscope-change-<changeId>`, `partscope-prop-<proposalId>`, and `partscope-task-<taskId>`.
- **Idempotency key fingerprinting:** Reusing an `idempotencyKey` with a different `taskIds` set fails with `CONFLICT`. Reusing it with the same `taskIds` verifies consistency against persisted `jiraIssueKey`s and returns `alreadyCreatedIssueKeys` without calling Jira again.
- **Residual distributed-transaction limitation (honest boundary):** Jira Cloud REST API v3 and Forge KVS are separate systems with no distributed two-phase commit. If a process crashes or loses network connectivity *after* Jira creates an issue (`201 Created`) and *before* `remediationRepo.save()` completes, that task will not yet have `jiraIssueKey` stored in KVS. The recovery labels (`partscope-task-<taskId>`) allow operators or future reconciliation jobs to detect an already-created Jira issue if needed.

## 4. Jira Integration Hardening

`JiraIntegrationService` validates `projectKey` (`^[A-Z][A-Z0-9_]{0,19}$`), `issueType` (`Task | Bug | Story`), `summary` (`1..255` chars), and `description` (`1..30000` chars) prior to invoking `api.asUser().requestJira(route'/rest/api/3/issue')` with Atlassian Document Format (`doc` v1):
- `401` / `403` -> `PERMISSION_DENIED`
- `400` / `429` / `5xx` / network error / malformed JSON / missing `key` or `id` -> `JIRA_API_ERROR` (with sanitized response snippet <= 500 chars; never exposes auth headers or tokens)
- Invalid `data.self` URL -> degrades safely to `url: null` without discarding the created issue key.

## 5. Forge Runtime Compatibility Audit (Stage 8)

- **Installed packages:** `@forge/api@8.6.0`, `@forge/kvs@2.1.4`, `@forge/resolver@2.0.2`.
- **Node.js built-ins used:** `Buffer.byteLength` and global `URL` only; no native C++ addons or Node-version-specific experimental APIs in runtime code.
- **Manifest runtime:** Currently `nodejs22.x` (verified working in `development` v2.0.0 deployment and lint). Although Forge documentation currently recommends `nodejs26.x`, `nodejs22.x` is preserved during this hardening pass to avoid unnecessary runtime churn prior to integrating `feature/ui` and `feature/data`. Upgrading `manifest.yml` to `nodejs26.x` is recommended as a dedicated post-integration release test.

## 6. CI & Test Discovery

- GitHub Actions workflow [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) validates `main`, `feature/ui`, `feature/data`, and PRs targeting `main` on Node.js `24.22.1` (`npm ci`, UI `npm ci`, `typecheck`, `typecheck:ui`, `lint`, `test`, `build`) with `contents: read` permissions and zero deployment credentials.
- `vitest.config.ts` now discovers `tests/**/*.test.ts` so Satwik's upcoming `tests/fixtures/**/*.test.ts` suite executes automatically in CI.
