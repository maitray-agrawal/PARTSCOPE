# PARTSCOPE — Phase 10 Execution Report
## Jira Side-Effect Reconciliation & Crash-Recovery Hardening

## 1. Original Failure Window & Stage 1 Failure-Mode Analysis

Prior to Phase 10, `RemediationService.createRemediation` skipped tasks only when local Forge KVS already held `approvalState === 'CREATED'` and `jiraIssueKey`. Because Jira Cloud issue creation (`POST /rest/api/3/issue`) and Forge KVS transactions (`kvs.transact()`) do not share a distributed transaction:

- **Scenario A (Jira HTTP 400):** Definitively unsuccessful remotely. Jira returns HTTP `400`; `JiraIntegrationService` throws `PartscopeError('JIRA_API_ERROR')`, task transitions to `FAILED`, and retry can safely re-attempt creation.
- **Scenario B (Jira HTTP 403 / 401):** Definitively unsuccessful remotely. Mapped to `PartscopeError('PERMISSION_DENIED')`; task becomes `FAILED` without remote side effect.
- **Scenario C (Jira HTTP 201 followed by KVS persistence failure):** **Ambiguous locally prior to Phase 10.** Previously, `createIssue` and `remediationRepo.save` shared one `try/catch` block, so a KVS outage turned a committed Jira issue into a `FAILED` local task without `jiraIssueKey`, causing blind retries to create duplicates. Now `persistPostJiraState` is separated from `createIssue`, preserves `STORAGE_ERROR` with the committed `jiraIssueKey` in error details, and retry reconciles from Jira.
- **Scenario D (Network timeout during `createIssue`):** **Ambiguous external outcome.** Jira may have committed the issue before the HTTP connection timed out or dropped. Reconciliation searches by `partscope-task-<taskId>` before retrying `createIssue`.
- **Scenario E (Two concurrent Forge invocations for the same task):** Both invocations execute independently across serverless workers. `@forge/kvs@2.1.4` `StorageAdapter` exposes `get`, `set`, `delete`, `queryPrefix`, and unconditional `transact`; `TransactionBuilder.set` accepts `SetOptions` (`ttl`) rather than `keyPolicy: 'FAIL_IF_EXISTS'`, and `TransactionBuilder.check` requires registered KVS Custom Entities (`manifest.yml`). Rather than inventing an unsafe lock from `get` + `set`, PARTSCOPE keeps its current MVP `StorageAdapter` boundary and fails safely with `CONFLICT` whenever duplicate indexed issues are detected.
- **Scenario F (Jira search returns 0 matches):** Proceeds to `createIssue` using server-verified approval and deterministic labels (`partscope`, `partscope-change-...`, `partscope-prop-...`, `partscope-task-...`).
- **Scenario G (Jira search returns 1 match):** Recovers `key` and browse URL (`CREATED`), persists immediately via `remediationRepo.save`, and skips `createIssue` (returned in `alreadyCreatedIssueKeys`).
- **Scenario H (Jira search returns >1 matches):** Never selects an issue arbitrarily and never creates another issue; marks task `FAILED` with explicit `CONFLICT` listing duplicate keys and preserves previously created/recovered tasks.
- **Scenario I (Jira search fails — 401/403/5xx/network/malformed):** Fails closed before `createIssue` (`PERMISSION_DENIED` or `JIRA_API_ERROR`); preserves prior proposal and task state cleanly for retry.

## 2. Jira Search & Reconciliation Design

- **Endpoint & Permissions:** `JiraIntegrationService.findIssuesByLabel(projectKey, label)` calls Jira Cloud enhanced JQL endpoint `POST /rest/api/3/search/jql` (`@forge/api` `route`) with `maxResults: 10` and `fields: ['summary', 'labels', 'project']`, reusing existing manifest scope `read:jira-work` (no extra OAuth scopes added).
- **JQL Safety & Verification:** `projectKey` must match `/^[A-Z][A-Z0-9_]{0,19}$/` and `label` must match `/^[a-z0-9][a-z0-9_-]{0,254}$/` before constructing `project = "<projectKey>" AND labels = "<label>"`. Every returned issue entry is structurally validated (`id`, `key`, `fields.labels`, `fields.project.key`) and filtered for exact project + exact correlation label equality (`partscope-task-<taskId>`).
- **Duplicate-Resistant Retry Reconciliation Scope:** PARTSCOPE provides **duplicate-resistant retry reconciliation** rather than mathematically guaranteed exactly-once execution. If Jira JQL search indexing lags immediately after an aborted/timed-out HTTP `201`, or if two concurrent invocations both pass `findIssuesByLabel` while index counts are still `0`, a duplicate issue can still be created in Jira; subsequent indexed checks fail closed with `CONFLICT` instead of compounding duplicates.

## 3. Verification, Regression & Deployment Results

- **Baseline Before Phase 10:** Commit `596ff2cded84d04126e3e281a83f926ecec7f0c8` (12 test files, 57 passing tests).
- **New Automated Tests (Mocked/Fake Jira + Fault-Injected Storage, Not Live Jira Calls):**
  - `tests/backend/JiraIntegrationService.test.ts` (4 tests): added `findIssuesByLabel` validation, `/rest/api/3/search/jql` contract verification, project/label filtering, `401`/`403` `PERMISSION_DENIED`, `500`/network/malformed `JIRA_API_ERROR`.
  - `tests/backend/RemediationService.test.ts` (10 tests): added lookup failure (`403` and `503`) fail-closed behavior, single-match recovery without `createIssue`, multi-match `CONFLICT`, deliberate KVS write failure (`STORAGE_ERROR`) recovery, and timeout-after-create recovery.
  - `tests/integration/P204Workflow.test.ts` (8 tests): added `Test 8` verifying cross-container KVS crash recovery on `SCN-E2E-P204-RECOVERY` without duplicate Jira creation.
- **Full Regression Suite (`VERIFIED`):**
  - `npm ci` and `npm --prefix src/frontend ci`: exit `0`
  - `npm run typecheck`: exit `0`
  - `npm run typecheck:ui`: exit `0`
  - `npm run lint`: exit `0`
  - `npm test`: `12` test files passed, `61` tests passed (`0` failures, `0` skipped)
  - `npm run build`: backend `tsc -p tsconfig.build.json` + Vite Custom UI production bundle exit `0`
  - `forge lint`: `No issues found.`
- **Forge Development Deployment (`VERIFIED`):**
  - `forge deploy -e development --non-interactive`: deployed Partscope version `2.6.0` (`RUNS_ON_ATLASSIAN` eligible).
  - `forge install list`: `7c060b98-a441-4594-bbc2-ab68b00f03b5` on `one-atlas-euxm.atlassian.net: Jira` (`development`, Version `2`, `Up-to-date`).
- **Live Interactive Jira / Rovo Verification (`NOT TESTED`):** Automated tests used deterministic fake `JiraClient` implementations; no real Jira issues were created and live Rovo verification remains pending interactive site testing.

## 4. Modified Files & Branch Isolation

- `src/backend/services/JiraIntegrationService.ts`
- `src/backend/services/RemediationService.ts`
- `tests/backend/ComponentIntegrity.test.ts`
- `tests/backend/JiraIntegrationService.test.ts`
- `tests/backend/RemediationService.test.ts`
- `tests/backend/ResolverContract.test.ts`
- `tests/backend/ResolverWorkflow.test.ts`
- `tests/backend/RovoIntegration.test.ts`
- `tests/integration/P204Workflow.test.ts`
- `docs/INTEGRATION_ACCEPTANCE.md`
- `docs/PHASE10_EXECUTION_REPORT.md`

Confirmed `src/frontend/**`, `data/fixtures/**`, `docs/dataset/**`, `feature/ui`, and `feature/data` were not modified.
