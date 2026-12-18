# PARTSCOPE — Verified Results Report

> **Honesty Rule:** This document separates automated CI/local test results on merged `main` (`965cfb2ea1b716a83516b999ab658453de024438`), historical Jira development-site verification, and the deployed Forge Production `2.0.0` snapshot (`57fc8cf2a6958b0ebcbe0af844935e16467e2119`). No customer adoption, latency SLA, or simulated clean-site results are fabricated.

---

## A. Project Status

| Item | Verified Value |
|---|---|
| Repository | `https://github.com/maitray-agrawal/PARTSCOPE` |
| Current GitHub `main` Commit | `965cfb2ea1b716a83516b999ab658453de024438` (PR `#4 — Final hardening` merged `2026-12-17`, including `df6069b` and `c89ba78`) |
| GitHub Actions CI | `PARTSCOPE CI — Run #47 — SUCCESS` (on exact `main` commit `965cfb2`) |
| Deployed Production Baseline Commit | `57fc8cf2a6958b0ebcbe0af844935e16467e2119` (prior `main` baseline deployed as Production `2.0.0`) |
| Production Forge App Version | **`2.0.0`** (deployed `2026-12-17T07:05:15.479Z`; status `Success`; **has not received the PR `#4` hardening changes**) |
| Production Eligibility (`forge eligibility -e production`) | **Eligible** for the *Runs on Atlassian* program (`v2.0.0`) |
| Development & Staging Deployments | Active (`2` major versions deployed prior to PR `#4`; development site `one-atlas-euxm.atlassian.net` installation `7c060b98-a441-4594-bbc2-ab68b00f03b5`) |
| Clean-Tenant External Jira Verification | **`BLOCKED`** (no independent second Jira Cloud tenant available in this workspace) |
| Live Verification of PR `#4` Project Check & Update | **`NOT TESTED`** against a live/external Jira Cloud tenant (`forge deploy` has not been re-run after PR `#4`) |

---

## B. Dataset Validation Results (`partscope-p204-external-v1`)

Validated directly against [`data/fixtures/p204-change-dataset.json`](../data/fixtures/p204-change-dataset.json) by [`DependencyDatasetValidator`](../src/engine/DependencyDatasetValidator.ts):

| Metric | Result |
|---|---|
| Dataset ID & Version | `partscope-p204-external-v1` · `v1.0.0` |
| Nodes | **12** (`12` unique node IDs including isolated `COMP-P-999B`; `11` in frozen `v2.0.0`) |
| Dependencies | **9** |
| Catalog Evidence Records | **7** |
| Validation Status | **`VALID`** |
| Errors | **0** |
| Warnings | **1** (`DEP-07` references unresolved evidence ID `EV-UNRESOLVED-701`; `unresolvedEvidenceReferenceCount = 1`) |

---

## C. Impact Analysis Results (`P-204 → P-204B`)

Evaluated deterministically by [`ImpactEngine`](../src/engine/ImpactEngine.ts) from root `COMP-P-204` matching [`data/fixtures/p204-expected-assessment.json`](../data/fixtures/p204-expected-assessment.json):

| Metric | Verified Output |
|---|---|
| Assessment Nodes Rendered in Explorer | **9** (root `COMP-P-204` + **8** impacted findings; `COMP-P-204B` & `COMP-P-999` excluded) |
| Graph Edges | **8** |
| Total Downstream Findings | **8** |
| `CONFIRMED` Findings | **6** (`COMP-H-410`, `VAR-EV-SEDAN`, `VAR-HYBRID-SUV`, `SPEC-HV-012`, `VAL-THERM-09`, `VAL-LATCH-10`) |
| `POTENTIAL` Findings | **1** (`VAR-FLEET-VAN` / `VAR-VAN-C2`) |
| `UNKNOWN` Findings | **1** (`QI-2026-07`) |
| Alternate Paths Recorded (`+1 path`) | `SPEC-HV-012`, `VAL-THERM-09`, `VAL-LATCH-10` (secondary path via `COMP-P-204 → COMP-H-410 → SPEC-HV-012`) |
| Isolated No-Impact Case (`P-999 → P-999B`) | **0** downstream findings |

---

## D. Evidence Evaluation Results

Evaluated by [`EvidenceService`](../src/engine/EvidenceService.ts) on the `P-204 → P-204B` traversal:

| Metric | Verified Output |
|---|---|
| Finding-to-Evidence Links in Matrix | **18** rows (`1 + 1 + 3 + 1 + 2 + 2 + 4 + 4`) |
| Distinct Assessment Evidence Records | **8** (`7` catalog records + `1` synthesized unresolved record) |
| `CURRENT` | **4** (`EV-BOM-101`, `EV-BOM-102`, `EV-SPEC-201`, `EV-LATCH-601`) |
| `OUTDATED` | **1** (`EV-OLD-301` — `SYN-BOM-301`, rev `1`) |
| `MISSING` | **2** (`EV-MISSING-501` — `SYN-TEST-501`, and synthesized `EV-UNRESOLVED-701` — `sourceReference: "MISSING"`) |
| `CONFLICTING` | **1** (`EV-CONFLICT-401` — `SYN-PCN-401` conflicting with `EV-SPEC-201`) |
| Non-Current Evidence Gap Total | **4** (`1 OUTDATED · 2 MISSING · 1 CONFLICTING`) |

---

## E. Jira Remediation Results

- **Development Jira Tenant (`one-atlas-euxm.atlassian.net`):** Prior live acceptance testing on synthetic project `PSQA` confirmed human-gated approval followed by separate Jira creation producing traceable issues **`PSQA-1`**, **`PSQA-2`**, and **`PSQA-3`** (`0` failed), while rejecting proposal `PCN-QA-PSQA-C` produced **`0` Jira issues**.
- **Automated Service & UI Verification (`main @ 965cfb2`):**
  - Mocked `JiraIntegrationService` verifies pre-request validation, ADF `doc` v1 payloads, `401`/`403 → PERMISSION_DENIED`, `404 → NOT_FOUND` on `GET /rest/api/3/project/{key}`, `POST /rest/api/3/search/jql` correlation-label matching, and safe `deriveBrowseUrl` handling (`api.atlassian.com` gateway URLs map to `null`).
  - `RemediationService` tests prove pre-proposal project verification, atomic pre-creation target project updates (`updateProposalProjectKey`), approval reset when destination changes after prior approval, `CONFLICT` immutability once any issue is created, immediate per-task KVS persistence, partial-failure retry recovery, and duplicate-resistance under correlation labels.

---

## F. Rovo Investigation Results

- **Manifest & Handlers:** [`manifest.yml`](../manifest.yml) declares `rovo:agent` (`partscope-change-analyst`) bound to three `actionVerb: GET` functions (`rovoGetAssessment`, `rovoGetEvidence`, `rovoGetRemediation`).
- **Live Development Tenant Evidence:** Previously executed in Jira sidebar (`PCN-2026-204B-NEW`), invoking all three GET actions over `EC-P-204-P-204B` and summarizing findings cleanly.
- **Privacy & Accuracy Controls (`main @ 965cfb2`):**
  - `toRovoRemediationSummary` strips `approvedBy`, `rejectedBy`, `rejectedAt`, `rejectionReason`, and internal proposal objects.
  - Replaced misleading static `verifiedInSite: false` preview text with truthful runtime availability messaging (`rovoAvailabilityMode: 'JIRA_RUNTIME_BRIDGE'`).

---

## G. Automated Testing & Build Verification (`quality/codegeist-winner-readiness`)

| Command | Result | Details |
|---|---|---|
| `npm run typecheck` | **PASS** (exit `0`) | Backend, shared, engine, Rovo, and backend/fixture tests |
| `npm run typecheck:ui` | **PASS** (exit `0`) | React 19 UI + `src/shared` + UI tests |
| `npm run lint` | **PASS** (exit `0`) | ESLint over `src` and `tests` (UI lint excluded per `eslint.config.mjs`) |
| `npm test -- --coverage` | **PASS** (exit `0`) | **25 test files passed (25)** · **138 tests passed (138)** · **0 failed** · **0 skipped** |
| Coverage (`v8`) | **PASS** | **83.38% Stmts · 81.63% Branch · 86.27% Funcs · 83.38% Lines** |
| `npm run build` | **PASS** (exit `0`) | `tsc -p tsconfig.build.json` + Vite UI production build (`3.74s`, `dist/index.html` + chunk assets) |
| `forge lint -e development` | **PASS** (exit `0`) | `@forge/cli@16.1.0` — `No issues found.` |

*(Note: [`ForgeKvsAdapter.ts`](../src/backend/repositories/ForgeKvsAdapter.ts) shows `0%` Vitest coverage because `@forge/kvs` is provided by the Forge runtime; transaction constraint checks in `StorageAdapter.ts` and repository atomicity in `InMemoryStorageAdapter.ts` are covered by automated tests.)*

### Deterministic Traversal Benchmark (Measured in `ImpactEngineBenchmark.test.ts`)

| Scenario | Nodes | Edges | Path States | Findings | Limit Reached | Elapsed (ms) |
|---|---:|---:|---:|---:|---|---:|
| `100-node sparse tree` | 100 | 98 | 99 | 98 | `false` | 41.48 |
| `1,000-node sparse tree` | 1,000 | 998 | 999 | 998 | `false` | 32.73 |
| `Diamond branching (4 layers)` | 9 | 14 | 31 | 8 | `false` | 0.97 |
| `Dense multi-path DAG (10 layers)` | 21 | 38 | 2,047 | 20 | `false` | 38.96 |
| `Cyclic branching graph` | 7 | 12 | 21 | 6 | `false` | 0.65 |
| `Path-explosion graph (17 layers)` | 36 | 66 | 100,000 | 32 | `true` (fail-closed) | 1042.04 |

---

## H. Reliability & Security Summary

- Server-side `context.accountId` identity attribution verified across `registerChange`, `recordRemediationDecision`, `createRemediation`, and `updateProposalProject`.
- Tampered client payloads supplying `accountId`, `approvedBy`, `approved`, `status`, `tasks`, or `targetProjectKey` rejected with `VALIDATION_ERROR`.
- `ImpactEngine` fails closed (`TRAVERSAL_LIMIT_EXCEEDED`) when hitting `100,000` states without writing partial assessments.
- `StorageAdapter.validateTransactionOperations` enforces Forge KVS limits (25 ops, 4 MB payload, 500-char unique keys).
- Secret scan across source files, manifests, and documentation confirmed zero API tokens or credentials committed in the repository.

---

## I. External Environment Verification Matrix

| Verification Tier | Status | Notes |
|---|---|---|
| Automated unit, contract, benchmark & React UI tests | **VERIFIED** | 25 files, 138 tests passed (`quality/codegeist-winner-readiness` over unified `p204-change-dataset.json`) using `InMemoryStorageAdapter` and mocked Jira REST / Forge Bridge stubs |
| Local build & Forge manifest validation | **VERIFIED** | `npm run build` + `forge lint` passed cleanly (`manifest.yml` runtime `nodejs22.x`; CI/local checks on Node `24.22.1`) |
| Development Jira site (`one-atlas-euxm.atlassian.net`) | **VERIFIED ON PRIOR DEPLOY** | Verified full P-204 workflow, `PSQA-1..3`, rejected proposal `PCN-QA-PSQA-C`, and live Rovo 3-action invocation prior to PR `#4`; newly merged project verification (`verifyProject`) & pre-creation update remain `NOT TESTED` live |
| Production `2.0.0` deployment & Eligibility | **INTACT / ELIGIBLE** | Production `2.0.0` (`57fc8cf2`) remains untouched (`forge eligibility -e production`: Eligible) and has not received PR `#4` hardening changes |
| Independent clean-site judge installation (`v2.0.0` & upgrade) | **BLOCKED** | Requires a second external Jira Cloud tenant with site-admin permissions not available in this workspace |

---

## J. Results Summary

**Demonstrated:** The deterministic graph engine, evidence-completeness analyzer, read-only privacy-minimized Rovo layer, two-step human-gated Jira remediation pipeline, and merged Decision Room project-key validation/correction fixes (`main @ 965cfb2`, PR `#4`) compile cleanly, pass all 133 automated tests, pass GitHub Actions `PARTSCOPE CI — Run #47`, and pass `forge lint`.

**Unverified in live runtime:** (1) Clean-tenant manual judge installation on an independent Jira Cloud site (`BLOCKED`), and (2) live Forge execution of the merged PR `#4` project-key verification (`GET /rest/api/3/project/{key}`), `updateProposalProject`, and updated Rovo preview copy against a live/external Jira tenant (`NOT TESTED` until deployed).
