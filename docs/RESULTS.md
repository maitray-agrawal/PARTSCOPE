# PARTSCOPE — Verified Results Report

> **Honesty Rule:** This document separates automated/mocked unit and integration tests (`main @ a9c6375`: `133` tests across `24` files; winner-readiness branch `1bb0ccf`: `138` tests across `25` files), live Forge `development v2.9.0` (`main @ a9c6375`, `11` nodes), and frozen Forge `production v2.0.0` (`57fc8cf2`, `11` nodes). No customer adoption, latency SLA, live browser pass on `v2.9.0`, or clean-site results are fabricated.

---

## A. Release-State Matrix

| Track | Source Commit | Dataset & Key Features | Deployment / Verification Status |
|---|---|---|---|
| **A. Production `v2.0.0`** | `57fc8cf2a6958b0ebcbe0af844935e16467e2119` | `11` nodes (no `COMP-P-999B`), defaults to `PART`, stale `verifiedInSite: false` copy | **LIVE / PROTECTED** (`2026-12-17T07:05:15.479Z`, `forge eligibility`: Eligible; clean-site external judge install **`BLOCKED`**) |
| **B. Development `v2.9.0`** | `a9c63753f04dd93aaf9c64dd34a7096ed6168bfc` (includes PR `#4` `965cfb2` & PR `#5`) | `11` nodes (no `COMP-P-999B`) + PR `#4` Jira project check, `updateProposalProject`, `JIRA_RUNTIME_BRIDGE` Rovo preview | **DEPLOYED** (`2026-12-18T08:35:32.308Z`, `Up-to-date` on `one-atlas-euxm.atlassian.net`); **`24` files / `133` tests PASS (`CI Run #47`)**; live browser check **`NOT TESTED`** on `v2.9.0` |
| **C. Winner-Readiness Branch `1bb0ccf`** | `1bb0ccf5838e85c16c6aa9330a65d1817d8b8608` (`quality/codegeist-winner-readiness`) | **`12` nodes** (adds `COMP-P-999B`), `GraphRepository` unified fallback, inline evidence cards, staggered pre-create KVS check, stress suite | **`25` files / `138` tests PASS**; **DEV DEPLOY `BLOCKED`** by remote Forge Rovo screening (`Agent not allowed`, Request IDs `260cb95887d1472eac55e36dd6405a13` & `afeaa3e02ff54ba8addd469b3f498d4a`) |

| Environment / Artifact Item | Observed Value |
|---|---|
| Repository | `https://github.com/maitray-agrawal/PARTSCOPE` |
| Current GitHub `main` | `a9c63753f04dd93aaf9c64dd34a7096ed6168bfc` (historical PR `#4` merge commit: `965cfb2ea1b716a83516b999ab658453de024438`, `CI Run #47 — SUCCESS`) |
| Staging Deployment | `2026-12-17T07:02:32.246Z` (Major v2 from `57fc8cf2`, `Active`, untouched) |
| Development Installation (`one-atlas-euxm.atlassian.net`) | Installation ID `7c060b98-a441-4594-bbc2-ab68b00f03b5` · Version `2` (`v2.9.0`) · Status `Up-to-date` |
| Clean-Tenant External Jira Verification | **`BLOCKED`** (requires a second authorized Jira Cloud site) |
| Live Verification of `v2.9.0` (`PR #4` Project Check & Update) | **`NOT TESTED`** in live Jira browser (`v2.9.0` is deployed; live browser run pending) |
| Demo Video & YouTube Status | `PARTSCOPE-Codegeist-2026-Demo-FINAL.mp4` prepared externally (`04:43`, `1080p`); **NOT UPLOADED** to YouTube yet |

---

## B. Dataset Validation Results (`partscope-p204-external-v1`)

Validated directly against [`data/fixtures/p204-change-dataset.json`](../data/fixtures/p204-change-dataset.json) by [`DependencyDatasetValidator`](../src/engine/DependencyDatasetValidator.ts):

| Metric | Result |
|---|---|
| Dataset ID & Version | `partscope-p204-external-v1` · `v1.0.0` |
| Nodes | **12** on branch `1bb0ccf` (`11` core nodes + `COMP-P-999B`); **11** on deployed `v2.9.0` and `v2.0.0` |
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
| Isolated No-Impact Case (`P-999 → P-999B`) | **0** downstream findings *(verified on branch `1bb0ccf` + UI mock; `COMP-P-999B` absent in `v2.0.0` / `v2.9.0`)* |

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
- **Automated Service & UI Verification (`main @ 965cfb2 / a9c6375` & branch `1bb0ccf`):**
  - Mocked `JiraIntegrationService` verifies pre-request validation, ADF `doc` v1 payloads, `401`/`403 → PERMISSION_DENIED`, `404 → NOT_FOUND` on `GET /rest/api/3/project/{key}`, `POST /rest/api/3/search/jql` correlation-label matching, and safe `deriveBrowseUrl` handling (`api.atlassian.com` gateway URLs map to `null`).
  - `RemediationService` tests prove pre-proposal project verification, atomic pre-creation target project updates (`updateProposalProjectKey`), approval reset when destination changes after prior approval, `CONFLICT` immutability once any issue is created, immediate per-task KVS persistence, partial-failure retry recovery, and duplicate-resistance under correlation labels.

---

## F. Rovo Investigation Results

- **Manifest & Handlers:** [`manifest.yml`](../manifest.yml) declares `rovo:agent` (`partscope-change-analyst`) bound to three `actionVerb: GET` functions (`rovoGetAssessment`, `rovoGetEvidence`, `rovoGetRemediation`).
- **Live Development Tenant Evidence:** Previously executed in Jira sidebar (`PCN-2026-204B-NEW`), invoking all three GET actions over `EC-P-204-P-204B` and summarizing findings cleanly.
- **Privacy & Accuracy Controls (`main @ a9c6375`, deployed in `dev v2.9.0`):**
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
| Automated unit, contract, benchmark & React UI tests | **PASS** *(mocked/InMemory)* | `main @ a9c6375` (`CI Run #47`): **24 files, 133 tests**; branch `1bb0ccf`: **25 files, 138 tests** using `InMemoryStorageAdapter` and mocked Jira REST / Forge Bridge stubs |
| Local build & Forge lint | **PASS** | `npm run build` + `forge lint -e development` passed cleanly (`manifest.yml` runtime `nodejs22.x`; CI/local checks on Node `24.22.1`) |
| Development Jira site (`one-atlas-euxm.atlassian.net` — `v2.9.0`) | **DEPLOYED** / **`NOT TESTED` LIVE** *(on `v2.9.0`)* | Deployed **`v2.9.0`** (`2026-12-18T08:35Z` from `main @ a9c6375`); prior pre-PR #4 deploy verified `PSQA-1..3`, rejected `PCN-QA-PSQA-C`, and live Rovo 3 actions; live browser verification of `v2.9.0` hardening fixes remains **`NOT TESTED`**; `1bb0ccf` redeploy **`BLOCKED`** (`Agent not allowed`) |
| Production `2.0.0` deployment & Eligibility | **INTACT / ELIGIBLE** | Production `2.0.0` (`57fc8cf2`, `11` nodes) remains untouched (`forge eligibility -e production`: Eligible) and does not contain PR `#4` or `1bb0ccf` changes |
| Independent clean-site judge installation (`v2.0.0`) | **`BLOCKED`** | Requires a second external Jira Cloud tenant with site-admin permissions not available in this workspace |

---

## J. Results Summary

**Demonstrated (Automated / Local):** On `main @ a9c6375` (`24` files / `133` tests via `CI Run #47`) and winner-readiness branch `1bb0ccf` (`25` files / `138` tests, `83.38%` stmts, `81.63%` branch), the deterministic engine, evidence evaluator, privacy-minimized Rovo actions, project-key validation/correction flow, staggered KVS pre-create re-check, and 12-node `P-204`/`P-999B` reconciliation pass all automated checks and `forge lint -e development`.

**Deployed vs. Blocked / Unverified Live:** `development v2.9.0` (`main @ a9c6375`, `11` nodes) is live on `one-atlas-euxm.atlassian.net` (browser check **`NOT TESTED`** on `v2.9.0`); Production `v2.0.0` (`57fc8cf2`, `11` nodes) stays untouched; redeploying branch `1bb0ccf` to `development` is **`BLOCKED`** by remote Rovo validation (`Agent not allowed`, Request IDs `260cb95887d1472eac55e36dd6405a13` and `afeaa3e02ff54ba8addd469b3f498d4a`); clean-site external installation is **`BLOCKED`**; and the demo video is **`NOT UPLOADED`** to YouTube yet.
