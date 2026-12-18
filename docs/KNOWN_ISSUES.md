# PARTSCOPE — Known Issues & Limitations Register

Status vocabulary used across all entries: `FIXED` · `PARTIALLY FIXED` · `OPEN` · `BLOCKED` · `NOT REPRODUCED` · `NOT TESTED`.

---

## Summary Table

| ID | Severity | Area | Summary | Status |
|---|---|---|---|---|
| `KI-01` | High | Decision Room / `v2.0.0` | Default `PART` key & missing pre-create correction in `v2.0.0` (fixed in `main @ a9c6375` & `dev v2.9.0`; open in frozen `v2.0.0`) | `PARTIALLY FIXED` |
| `KI-02` | Medium | Rovo Preview / `v2.0.0` | Stale `verifiedInSite: false` banner in `v2.0.0` (fixed in `main @ a9c6375` & `dev v2.9.0`; open in frozen `v2.0.0`) | `PARTIALLY FIXED` |
| `KI-03` | High | Clean-Tenant Verification | Fresh external Jira tenant judge install unverified in this workspace | `BLOCKED` |
| `KI-04` | Medium | Rovo Entitlement | Live Rovo agent sidebar requires tenant Rovo entitlement | `OPEN` |
| `KI-05` | Medium | Data Integration | Uses bundled synthetic fixtures; no live PLM/ERP/BOM connectors | `OPEN` |
| `KI-06` | Medium | Dataset Ingestion | No UI or resolver workflow for bulk external dataset upload | `OPEN` |
| `KI-07` | Medium | Concurrency / Jira Indexing | Concurrent `createRemediation` calls during JQL lag can race; post-JQL KVS re-check narrows staggered race only | `OPEN` |
| `KI-08` | Low | Fixture Consistency | Backend runtime (`12` nodes), legacy `SYNTHETIC_SEED_DATASET` (`11` nodes), and UI mock (`12` nodes) all align `P-204B` & `P-999B` | `PARTIALLY FIXED` |
| `KI-09` | Low | Test Coverage | `ForgeKvsAdapter.ts` has 0% unit coverage (exercised live in Forge dev only) | `OPEN` |
| `KI-10` | Low | Platform Versioning | `manifest.yml` uses `nodejs22.x`; `@forge/cli` `16.2.0` update available | `OPEN` |
| `KI-11` | Low | UI Hydration | Reloading Decision Room hydrates via Rovo summary without full task descriptions | `OPEN` |
| `KI-12` | High | Forge Deploy Screening | `forge deploy -e development` of `1bb0ccf` rejected by remote Rovo check (`Agent not allowed`) | `BLOCKED` |

---

## Detailed Register

### `KI-01` — Decision Room Default `PART` Project Key & Post-Proposal Correction
- **Severity:** High
- **Area:** `DecisionRoom.tsx`, `RemediationService.ts`, `JiraIntegrationService.ts`, `partscopeResolver.ts`
- **Description:** In deployed Production `2.0.0` (`57fc8cf2`), `DecisionRoom` initialized `targetProjectKey` to `'PART'`, did not check project existence via Jira REST before creating a proposal, and offered no UI to correct the project key once `Propose Remediation Tasks` ran.
- **Reproduction Steps:**
  1. Install Production `2.0.0` on a Jira site that has no project keyed `PART`.
  2. Register a change on the global page, analyze it, open Decision Room, and click `Propose Remediation Tasks` without editing `Target Jira project key *`.
- **Expected Behaviour:** Empty/site-project context prompting an explicit existing project key, pre-proposal verification via `GET /rest/api/3/project/{key}`, and editable project key before any Jira issue is created.
- **Actual Behaviour:**
  - In deployed **Production `2.0.0`**: defaults to `'PART'`, creates proposal with `targetProjectKey: 'PART'`, and fails at `Create Jira Tasks` without in-UI project correction.
  - On **`main @ a9c6375`** (historical PR `#4`: `965cfb2`) **and deployed Development `v2.9.0`** (`2026-12-18T08:35Z`): fixed cleanly (`''` default, `jira:projectPage` context lookup via `view.getContext()`, `verifyProject()` check on propose/update, `updateProposalProject` resolver + UI edit locked automatically once any issue is created). Live browser verification of these fixes on `v2.9.0` remains `NOT TESTED`.
- **Status:** `PARTIALLY FIXED` (fixed in `main` and present in **Development `v2.9.0`**; still present in **frozen Production `2.0.0`** at `57fc8cf2` and live browser checks on `v2.9.0` remain `NOT TESTED`).
- **Workaround (on `2.0.0`):** Manually replace `PART` with an existing Jira project key **before** clicking `Propose Remediation Tasks`.
- **Proposed Next Fix:** Execute the `v2.9.0` live browser acceptance checklist in [`JUDGE_ACCEPTANCE.md`](JUDGE_ACCEPTANCE.md) and, once the Rovo deployment block (`KI-12`) clears, promote cleanly if a Production upgrade is scheduled.
- **Test Status:** Automated unit + resolver + React interaction tests pass on `main` (`CI Run #47`) and branch `1bb0ccf`; live Jira REST `GET /rest/api/3/project/{key}` and `updateProposalProject` on `v2.9.0` are `NOT TESTED` in browser yet.

---

### `KI-02` — Stale Rovo `verifiedInSite: false` Placeholder Text
- **Severity:** Medium
- **Area:** `src/shared/api.ts`, `src/rovo/RovoIntegrationService.ts`, `src/backend/resolvers/partscopeResolver.ts`, `DecisionRoom.tsx`
- **Description:** Production `2.0.0` backend returns static `verifiedInSite: false` / `rovoVerifiedInSite: false`, causing the `Preview Rovo Context` banner to display `(workspace verifiedInSite: false)` even when live Rovo availability is checked dynamically by `rovo.isEnabled()`.
- **Reproduction Steps:** Click `Preview Rovo Context` in Decision Room on `v2.0.0`.
- **Expected Behaviour:** Separate manifest configuration (`rovoConfiguredInManifest: true`) cleanly from Jira runtime availability (`rovo.isEnabled()`), avoiding misleading static `verifiedInSite: false` copy.
- **Actual Behaviour:** Live Production `v2.0.0` prints `(workspace verifiedInSite: false)`; **`main @ a9c6375` (PR `#4` `965cfb2`) and deployed Development `v2.9.0`** remove the placeholder and state *"Rovo availability is checked by the Jira runtime"*.
- **Status:** `PARTIALLY FIXED` (fixed in `main` and present in **Development `v2.9.0`**; still present in **frozen Production `2.0.0`**; live `v2.9.0` browser preview check remains `NOT TESTED`).
- **Workaround:** Rely on the top `Rovo: Available` badge driven by `@forge/bridge` `rovo.isEnabled()`.
- **Proposed Next Fix:** Verify updated preview copy on `Development v2.9.0` and promote after unblocking `KI-12` if Production is upgraded.
- **Test Status:** Automated `RovoIntegration.test.ts`, `ResolverContract.test.ts`, and `interaction.test.tsx` pass; live `v2.9.0` browser inspection `NOT TESTED`.

---

### `KI-03` — Independent Clean-Tenant Judge Installation Remains Unverified
- **Severity:** High
- **Area:** Production `2.0.0` Distribution & Onboarding
- **Description:** Production `2.0.0` currently reports `0` external clean-site installations in this workspace because only the development Jira site (`one-atlas-euxm.atlassian.net`) was accessible to the engineering team.
- **Reproduction Steps:** Attempt Forge distribution install on a second Jira Cloud site with no prior PARTSCOPE KVS records.
- **Expected Behaviour:** Fresh install succeeds cleanly, loads `Dataset: 12 nodes (VALID)` (`11 nodes` in `v2.0.0`) from bundled dataset, runs P-204 → P-204B, creates Jira tasks in an existing project, and invokes Rovo if entitled.
- **Actual Behaviour:** Unable to verify autonomously here due to single-site environment constraint.
- **Status:** `BLOCKED`
- **Workaround:** Automated `InMemoryStorageAdapter` cold-start test verifies `p204-change-dataset.json` loads with empty storage (`tests/fixtures/externalWorkflow.test.ts`). Execute [`docs/JUDGE_ACCEPTANCE.md`](JUDGE_ACCEPTANCE.md) when a second Jira Cloud site is available.
- **Proposed Next Fix:** Run the 10-step clean-site acceptance script on a separate Jira Cloud sandbox site before final judge evaluation.
- **Test Status:** `BLOCKED` (external environment dependency).

---

### `KI-04` — Live Rovo Availability Depends on Target Tenant Entitlement
- **Severity:** Medium
- **Area:** Rovo Agent (`partscope-change-analyst`)
- **Description:** Even though `manifest.yml` declares `rovo:agent` and three `GET` actions, Jira sites without Rovo entitlement return `rovo.isEnabled() === false`, preventing the Rovo chat sidebar from opening.
- **Reproduction Steps:** Open PARTSCOPE Decision Room on a Jira Free/unentitled site and inspect the `Rovo` availability badge.
- **Expected Behaviour:** Graceful degradation where deterministic graph impact, Evidence Matrix, and `Preview Rovo Context` continue working cleanly without crashing.
- **Actual Behaviour:** UI displays `Rovo: Unavailable in current context` and surfaces `[ROVO_UNAVAILABLE]` if launched while keeping `Preview Rovo Context` usable.
- **Status:** `OPEN` (platform entitlement constraint; graceful degradation implemented).
- **Workaround:** Use `Preview Rovo Context` on non-Rovo sites to inspect the exact structured context JSON.
- **Proposed Next Fix:** Retain graceful fallback; add site admin entitlement check notes in judge onboarding docs.
- **Test Status:** Covered by `interaction.test.tsx` (`rovoChecker={async () => false}` and failing `rovoOpener`).

---

### `KI-05` — Synthetic Demonstration Dataset Only (No Live PLM/ERP Connectors)
- **Severity:** Medium
- **Area:** Data Layer (`data/fixtures/p204-change-dataset.json`)
- **Description:** PARTSCOPE operates on the synthetic `partscope-p204-external-v1` dataset rather than live Teamcenter, Windchill, SAP, or Jira Product Discovery connectors.
- **Reproduction Steps:** Inspect `src/index.ts` and `data/fixtures/p204-change-dataset.json`.
- **Expected Behaviour:** Clearly scoped hackathon MVP using realistic synthetic automotive components (`P-204`, `H-410`, `VAR-*`).
- **Actual Behaviour:** Deterministic impact engine runs over the bundled synthetic dataset or any valid schema-compliant `DependencyDataset` stored at `dataset:active` in KVS.
- **Status:** `OPEN` (intentional hackathon boundary).
- **Workaround:** Present explicitly as synthetic data in documentation and demos.
- **Proposed Next Fix:** Post-hackathon webhook/Forge remote connector writing validated graphs via `GraphRepository.saveActiveDataset()`.
- **Test Status:** Covered by `DependencyDatasetValidator.test.ts` and `p204Dataset.test.ts`.

---

### `KI-06` — No In-App Bulk External Dataset Upload UI
- **Severity:** Medium
- **Area:** Custom UI & Resolvers
- **Description:** While `GraphRepository.saveActiveDataset()` exists on the backend and validates schemas at runtime, no UI screen or resolver endpoint exposes JSON/CSV dataset import to end users.
- **Reproduction Steps:** Navigate all five PARTSCOPE tabs; look for dataset upload/import controls.
- **Expected Behaviour:** Post-MVP administrators can upload and validate updated BOM/dependency JSON datasets.
- **Actual Behaviour:** Active dataset loads from KVS `dataset:active` or falls back automatically to `data/fixtures/p204-change-dataset.json`.
- **Status:** `OPEN`
- **Workaround:** Update bundled fixture or write validated `dataset:active` via future admin resolver.
- **Proposed Next Fix:** Add an admin-only dataset import resolver guarded by Jira project/site admin permissions and `DependencyDatasetValidator`.
- **Test Status:** Repository save/validation paths tested in `Repositories.test.ts`.

---

### `KI-07` — Concurrent Double-Execution & Jira JQL Eventual Indexing Race
- **Severity:** Medium
- **Area:** `RemediationService.createRemediation()`, Jira Cloud Search, `@forge/kvs`
- **Description:** `@forge/kvs` lacks cross-key pessimistic compare-and-set locks spanning external HTTP requests, and Jira Cloud's `POST /rest/api/3/search/jql` is eventually consistent immediately after `POST /rest/api/3/issue`.
- **Reproduction Steps:** Trigger two overlapping `createRemediation` requests concurrently for the same `APPROVED` task before either completes `jiraClient.createIssue` or before Jira indexes the newly created label.
- **Expected Behaviour:** Ideal distributed lock prevents parallel execution of the same task.
- **Actual Behaviour:** Sequential retries reconcile cleanly via `partscope-task-<taskId>` labels, and on branch `1bb0ccf` (`RemediationService.ts`), a fresh `remediationRepo.findById()` re-check right after JQL search before `createIssue` catches staggered overlapping completions even during JQL lag. **However**, true simultaneous calls racing before either writes KVS or Jira indexes labels can still create duplicate issues (subsequently detected as `CONFLICT` once indexed). The re-check reduces staggered duplication; it does **not** guarantee strict exactly-once behavior across simultaneous invocations.
- **Status:** `OPEN` (residual distributed systems limitation without two-phase commit or `@forge/kvs` conditional writes).
- **Workaround:** UI disables the confirmation button while `creatingJira === true` and reuses cached `idempotencyKey` per task batch.
- **Proposed Next Fix:** Introduce Forge KVS entity-level lease/version token (`creationLockTimestamp`) around batch execution if Forge CAS/conditional writes become available.
- **Test Status:** Covered by `Concurrent race transparency test` and staggered pre-create KVS re-check test in `tests/backend/RemediationService.test.ts`.

---

### `KI-08` — Intentional Separation of UI Cycle-Demo Mock Fixture (`MOCK_DEPENDENCY_DATASET`) & Legacy Seed
- **Severity:** Low
- **Area:** `data/fixtures/p204-change-dataset.json`, `src/backend/fixtures/syntheticSeed.ts`, `src/frontend/src/services/mockFixtures.ts`
- **Description:** Backend defaults (`GraphRepository` + `src/index.ts` + workflow/Rovo/contract integration tests) are unified onto authoritative `data/fixtures/p204-change-dataset.json` (`12` nodes including `COMP-P-999B`, `8` findings `6C/1P/1U`, `EV-UNRESOLVED-701`). `SYNTHETIC_SEED_DATASET` (`11` nodes including `COMP-P-999B`, `7` findings) is preserved as a secondary unit-test fixture, and `MOCK_DEPENDENCY_DATASET` (`12` nodes including cycle node `COMP-C-205` + `COMP-P-999B`, `8` findings) is preserved for Vite standalone cycle demonstrations (`tests/frontend/mockService.test.ts`).
- **Reproduction Steps:** Compare standalone Vite mock dev mode (`COMP-C-205` cyclic finding) with live Forge runtime (`VAL-LATCH-10` instead of `COMP-C-205`).
- **Expected Behaviour:** Live Forge and backend integration suites share one canonical P-204 source of truth (`data/fixtures/p204-change-dataset.json`); secondary cycle/edge fixtures remain explicitly scoped.
- **Actual Behaviour:** Backend default, Forge runtime, and workflow tests are unified on `p204-change-dataset.json`, while `mockFixtures.ts` continues to exercise cycle warnings in Vite mock mode.
- **Status:** `PARTIALLY FIXED` (backend/runtime reconciliation completed; UI mock cycle fixture intentionally retained separately).
- **Workaround:** Run backend-backed Vitest suites (`tests/fixtures/`, `tests/integration/P204Workflow.test.ts`, `tests/frontend/interaction.test.tsx`) or live Forge for authoritative `partscope-p204-external-v1` counts.
- **Proposed Next Fix:** Optionally merge `VAL-LATCH-10` into standalone `mockFixtures.ts` post-hackathon while preserving a dedicated cycle demo node.
- **Test Status:** Verified independently (`p204ExpectedAssessment.test.ts`, `P204Workflow.test.ts`, `DeterministicEngineStress.test.ts`, `mockService.test.ts`).

---

### `KI-09` — Zero Unit-Test Coverage on `ForgeKvsAdapter.ts`
- **Severity:** Low
- **Area:** `src/backend/repositories/ForgeKvsAdapter.ts`
- **Description:** Vitest runs in Node/jsdom without `@forge/kvs` runtime bindings, leaving `ForgeKvsAdapter.ts` at `0%` line coverage in automated test reports (`StorageAdapter.validateTransactionOperations` and `InMemoryStorageAdapter` are unit-tested instead).
- **Reproduction Steps:** Run `npm test -- --coverage` and inspect `ForgeKvsAdapter.ts`.
- **Expected Behaviour:** Thin Forge SDK wrapper verified via unit mocks or live Forge environment.
- **Actual Behaviour:** Verified behaviorally in live Forge `development` deployments, not via mocked unit tests.
- **Status:** `OPEN`
- **Workaround:** Add a unit test mocking `@forge/kvs` `kvs.get`/`set`/`delete`/`query`/`transact` post-hackathon.
- **Proposed Next Fix:** Add thin mock-based unit tests for `ForgeKvsAdapter.ts` error mapping.
- **Test Status:** `NOT TESTED` in Vitest; exercised live on `development`.

---

### `KI-10` — Forge Runtime `nodejs22.x` & `@forge/cli@16.1.0` Version Pin
- **Severity:** Low
- **Area:** `manifest.yml`, CLI tooling
- **Description:** `manifest.yml` uses `nodejs22.x` (working cleanly in Forge production) and the local CLI is `16.1.0` (Forge recommends upgrading to `16.2.0`; Forge documentation recommends evaluating `nodejs26.x`).
- **Reproduction Steps:** Run `forge lint` / `forge deploy list`.
- **Expected Behaviour:** Supported LTS runtime without deprecation surprises.
- **Actual Behaviour:** `forge lint` reports zero issues on `nodejs22.x`.
- **Status:** `OPEN`
- **Workaround:** Retain tested `nodejs22.x` during competition freeze.
- **Proposed Next Fix:** Upgrade runtime to `nodejs26.x` and `@forge/cli@16.2.0` after competition in a staged release.
- **Test Status:** `forge lint` passes cleanly (`0` issues).

---

### `KI-11` — Partial Task Metadata on Decision Room Cross-Tab Reload Hydration
- **Severity:** Low
- **Area:** `DecisionRoom.tsx`, `RovoIntegrationService.ts`
- **Description:** Switching away from Decision Room unmounts it; returning reloads an already-created proposal via `investigateWithRovo`, whose privacy-minimized `RovoRemediationSummary` intentionally omits full `description`, `priority`, `linkedFindingIds`, and `linkedEvidenceIds` (replacing description with `"Persisted remediation task retrieved from backend summary."`).
- **Reproduction Steps:** Propose tasks in Decision Room, switch to Impact Explorer, switch back to Decision Room.
- **Expected Behaviour:** Full persisted task fields remain visible if needed without weakening Rovo privacy minimization.
- **Actual Behaviour:** `targetProjectKey`, `approvalState`, `classification`, `title`, and `jiraIssueKey`/`jiraIssueUrl` are preserved cleanly in `main @ a9c6375` (`Development v2.9.0`), while verbose task fields use compact placeholder descriptions.
- **Status:** `OPEN`
- **Workaround:** All task descriptions remain preserved in KVS and are used cleanly when creating Jira issues on the server.
- **Proposed Next Fix:** Add a dedicated UI `getProposal` resolver endpoint returning full `RemediationProposal` separate from Rovo's minimized summary.
- **Test Status:** Hydration test passes in `tests/frontend/interaction.test.tsx`.

---

### `KI-12` — Remote Forge Rovo Validation Block on Branch `1bb0ccf` (`Agent not allowed`)
- **Severity:** High
- **Area:** `manifest.yml` (`rovo:agent` `partscope-change-analyst`) & Atlassian Forge deployment validator
- **Description:** Although `manifest.yml` is unchanged from `57fc8cf2` (`git diff 57fc8cf2..HEAD -- manifest.yml` is empty), passed `forge lint -e development`, and deployed `v2.9.0` at `2026-12-18T08:35:32.308Z`, subsequent `forge deploy -e development` attempts on branch `1bb0ccf` failed remotely with `MANIFEST_INVALID_RULE / Agent not allowed` for `"agents": ["partscope-change-analyst"]`.
- **Reproduction Steps:** Run `forge deploy -e development` on branch `quality/codegeist-winner-readiness` (`1bb0ccf`).
- **Expected Behaviour:** Unchanged valid manifest with read-only `GET` actions passes `Validating manifest`.
- **Actual Behaviour:** Rejected remotely (`requestId: 260cb95887d1472eac55e36dd6405a13` at `Validating manifest` and immediate `--verbose` retry `afeaa3e02ff54ba8addd469b3f498d4a` inside `appPreDeploymentCheck`). Live `development` stays on `v2.9.0`.
- **Status:** `BLOCKED` (remote Atlassian platform check; do not bypass with `--no-verify` or repeatedly rewrite prompts).
- **Workaround:** Escalate to Atlassian Developer Support referencing both Request IDs (`260cb95887d1472eac55e36dd6405a13`, `afeaa3e02ff54ba8addd469b3f498d4a`), app ID `ari:cloud:ecosystem::app/7b1ea5cb-2111-4071-9d7e-95794268dd2d`, and agent key `partscope-change-analyst`.
- **Test Status:** Local `forge lint -e development` returns `No issues found.`; deploy `BLOCKED` (`FAILED` at `2026-12-18T10:07:47.237Z`).
