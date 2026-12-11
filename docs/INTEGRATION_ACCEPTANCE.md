# PARTSCOPE Integration Acceptance & Contract Verification

## 1. Component Resolution Precedence Contract

`ComponentService.resolveComponentFromDataset(dataset, componentIdOrCode)` resolves engineering component references deterministically without arbitrary first-match selection:

1. **Exact Node ID Priority:** Matches `node.id === trimmedQuery`. If found, validates `node.type === 'COMPONENT'` (otherwise throws `VALIDATION_ERROR`).
2. **Case-Insensitive ID/Code Scan:** If no exact ID match exists, collects all nodes matching `node.id.toUpperCase() === upper || node.code.toUpperCase() === upper`.
3. **Zero Matches:** Throws `NOT_FOUND`.
4. **Ambiguous Matches (`> 1` distinct nodes):** Throws `CONFLICT` with details listing `matchedNodeIds` and `matchedNodeCodes`.
5. **Type Enforcement:** Single matched node must have `type === 'COMPONENT'`; non-component nodes (`VEHICLE_VARIANT`, `SPECIFICATION`, `VALIDATION_PROCEDURE`, `QUALITY_INVESTIGATION`) throw `VALIDATION_ERROR`.
6. **Change Component Integrity (`resolveChangeComponents`):** Resolves both `oldComponentId` and `proposedComponentId` against the active validated dataset at both registration and analysis time, throwing `VALIDATION_ERROR` if they resolve to the same canonical node ID.

## 2. External Fixture Dataset Integration Contract (`feature/data`)

Satwik's upcoming synthetic fixture branch (`data/fixtures/**` or `src/backend/fixtures/p204ChangeDataset.ts`) must satisfy the canonical `DependencyDataset` schema validated by `DependencyDatasetValidator` and `validateExternalFixtureDataset(dataset)` in `src/engine/DependencyDatasetValidator.ts`.

### Required Rules

- **Non-Mutating Validation:** `validateExternalFixtureDataset` never mutates the input dataset object or arrays.
- **Dataset Metadata:** Valid non-empty `datasetId` identifier and non-empty `version` string; `nodes`, `dependencies`, and `evidence` arrays.
- **Canonical `ImpactNode.type` Values:** `COMPONENT`, `VEHICLE_VARIANT`, `SPECIFICATION`, `VALIDATION_PROCEDURE`, `QUALITY_INVESTIGATION`.
- **Canonical `Dependency.relationType` Values:** `USED_IN`, `GOVERNED_BY`, `VALIDATED_BY`, `INVESTIGATED_IN`, `REPLACED_BY`, `DEPENDS_ON`.
- **Canonical `Dependency.classification` Values:** `CONFIRMED`, `POTENTIAL`, `UNKNOWN`.
- **Canonical `Evidence.sourceType` Values:** `ENGINEERING_SPEC`, `TEST_REPORT`, `SUPPLIER_NOTICE`, `QUALITY_RECORD`, `BOM_RECORD`, `CHANGE_RECORD`.
- **Canonical `Evidence.status` Values:** `CURRENT`, `OUTDATED`, `MISSING`, `CONFLICTING`.
- **Unique Identifiers:** No duplicate `id` values within `nodes`, `dependencies`, or `evidence`.
- **Endpoint Integrity:** Every `Dependency.sourceId` and `Dependency.targetId` must reference an existing node in `nodes`.
- **Unresolved Evidence References:** Edges citing an `evidenceId` absent from `evidence` produce non-fatal warnings while `EvidenceService` synthesizes explicit `MISSING` records (`sourceReference: 'MISSING'`).
- **Cycle & Traversal Bound Diagnostics:** Cyclic dependency paths are emitted as non-fatal diagnostic warnings; `ImpactEngine` prevents infinite recursion via active-path tracking and fails explicitly with `ImpactTraversalLimitError` (mapped at the resolver/service boundary to `ApiErrorCode` `TRAVERSAL_LIMIT_EXCEEDED` with `assessmentIncomplete: true` and no partial assessment persistence) if traversal exceeds `100,000` simple-path states.
- **Fallback Dataset Injection:** `createPartscopeContainer(storage, jiraClient, fallbackDataset?)` injects an optional fallback `DependencyDataset`; any valid active dataset already persisted in Forge KVS retains precedence over fallback.

### Incoming `feature/data` PR Activation Expectations

1. Keep domain types imported from `src/shared/types.ts` and `src/shared/constants.ts`.
2. Verify every fixture export passes `validateExternalFixtureDataset(fixture).valid === true`.
3. Activate an expanded dataset explicitly through `GraphRepository` / startup wiring only after validating the PR without altering `ImpactEngine`, `EvidenceService`, or UI contracts.

## 3. End-to-End Acceptance Suite Coverage

The deterministic integration acceptance suite in `tests/integration/P204Workflow.test.ts` exercises real domain services (`ComponentService`, `ChangeService`, `ImpactEngine`, `EvidenceService`, `AssessmentService`, `RemediationService`, `RovoIntegrationService`) backed by `InMemoryStorageAdapter`, `SYNTHETIC_SEED_DATASET`, `DependencyDatasetValidator`, and a deterministic fake `JiraClient`:

- **Test 1:** Component validation, `SCN-E2E-P204-001` registration, `ANALYZED` transition, finding paths, classification counts (`5 CONFIRMED`, `1 POTENTIAL`, `1 UNKNOWN`), and evidence status counts (`3 CURRENT`, `1 OUTDATED`, `2 MISSING`, `1 CONFLICTING`).
- **Test 2:** Evidence integrity and explicit `MISSING` record synthesis (`EV-MISSING-QI-2026-07` with `sourceReference: 'MISSING'`).
- **Test 3:** Rovo context completeness (vehicle variants, components, specs/procedures, quality investigations, dependency paths, guardrails) with zero exposure of reviewer account IDs or raw `RemediationProposal` fields.
- **Test 4:** Proposal generation (`PENDING_APPROVAL`), blocking unapproved Jira creation (`APPROVAL_REQUIRED`), reviewer rejection, zero Jira invocations, and Rovo `approvalRequired: false`.
- **Test 5:** Selective task approval (`APPROVED` vs `REJECTED` subset), blocking alternate caller (`PERMISSION_DENIED`), Jira issue creation under approver identity, persisted Jira issue keys, and Rovo sanitized state.
- **Test 6:** Idempotent replay (zero duplicate Jira calls), immediate mid-batch persistence on partial Jira failure (`PARTIALLY_CREATED`), safe retry recovery of failed tasks, and `CONFLICT` on mismatched `idempotencyKey` task sets.
- **Test 7:** Full persistence verification across separate container instances sharing the same `StorageAdapter` and `RemediationRepository`.
- **Test 8:** Crash-recovery reconciliation after simulated Forge KVS write outage following Jira creation (`PART` issue key recovered by `partscope-task-<taskId>` without calling `createIssue` a second time).

## 6. Jira Side-Effect Reconciliation & Recovery Contract

`RemediationService.createRemediation` implements duplicate-resistant retry reconciliation across Jira Cloud and Forge KVS:

- **Correlation Label:** Every Jira issue created by PARTSCOPE includes `partscope`, `partscope-change-<changeId>`, `partscope-prop-<proposalId>`, and `partscope-task-<taskId>` (via `formatJiraLabel`).
- **Pre-Creation Search Endpoint:** `JiraIntegrationService.findIssuesByLabel(projectKey, label)` queries `POST /rest/api/3/search/jql` (`maxResults: 10`, fields `['summary', 'labels', 'project']`), validates inputs against JQL injection, verifies exact `project.key` + `labels` membership, maps `401`/`403` to `PERMISSION_DENIED`, and maps malformed/network failures to `JIRA_API_ERROR`.
- **Reconciliation Policy per Task:**
  - `0` matches: calls `createIssue` normally, then persists KVS state separately from Jira error handling (`STORAGE_ERROR` surfaces `jiraIssueKey` in details if KVS fails after HTTP `201`).
  - `1` match: recovers `key` and browse URL into `CREATED`, skips `createIssue`, persists immediately, and returns the key in `alreadyCreatedIssueKeys`.
  - `> 1` matches: fails closed with `CONFLICT` listing duplicate keys; never selects an arbitrary issue and preserves prior persisted task keys.
  - Search error: fails closed without calling `createIssue`.
- **Honest Limitations:** This provides duplicate-resistant at-least-once retry recovery rather than guaranteed distributed exactly-once semantics. Concurrent Forge invocations without custom-entity compare-and-set locks, or retries executed while Jira JQL indexing lags behind a newly committed `POST /rest/api/3/issue` timeout, remain exposed to rare duplicate-creation races (detected and blocked as `CONFLICT` once indexed).

## 4. Test Categorization & Execution Commands

- **Unit & Domain Service Tests (`tests/backend/`):** Isolated tests for `ImpactEngine`, `EvidenceService`, `DependencyDatasetValidator`, `Repositories`, `JiraIntegrationService`, `ComponentService`, `RemediationService`, and `RovoIntegrationService`.
- **Contract Tests (`tests/contract/`, `tests/backend/ResolverContract.test.ts`):** Tagged `[contract]` to verify frontend-backend operation alignment and external fixture validation contracts.
- **Integration Tests (`tests/integration/`, `tests/backend/ResolverWorkflow.test.ts`):** Tagged `[integration]` for complete end-to-end service and resolver workflow verification.

Run all tests cleanly in CI and locally:

```powershell
npm test
npx vitest run tests/integration
npx vitest run tests/contract
npx vitest run tests/backend
```

## 5. Verified Security Invariants

1. Zero reviewer account IDs (`approvedBy`, `rejectedBy`) serialized into Rovo outputs.
2. Zero raw `RemediationProposal` internal objects returned by Rovo read actions.
3. Server-side approval required before Jira issue creation (`APPROVAL_REQUIRED`).
4. Rovo agent actions declared read-only (`GET`) and cannot call Jira issue creation.
5. Caller `accountId` read exclusively from Forge `context.accountId`, rejecting payload spoofing.
6. Already-`CREATED` tasks skipped during retries; idempotency fingerprints enforced (`CONFLICT`).
7. Invalid or non-`COMPONENT` node references rejected at registration and analysis time.
8. Ambiguous component codes/case-insensitive IDs rejected with `CONFLICT`.
9. Storage/API failures surfaced explicitly via `PartscopeError` without false success.
10. Zero secrets, tokens, or credentials committed in the repository.
