# PARTSCOPE — Release & Verification Report

- **Date:** December 18, 2026 (IST)
- **Branch:** `quality/codegeist-winner-readiness`
- **Base Commit Before Upgrade:** `c76e71e` (source base `1bb0ccf`, `main @ a9c6375`)
- **Forge App ID:** `ari:cloud:ecosystem::app/7b1ea5cb-2111-4071-9d7e-95794268dd2d`
- **Manifest Diff vs. Base (`c76e71e`):** `0` changes (`manifest.yml`, Rovo agent key/prompt/actions, scopes, and egress untouched)

---

## 1. Automated Verification Summary (Observed Runs)

All checks ran cleanly on the final code build before deploying `v2.12.0` to Forge `development`:

| Check / Command | Status | Observed Result & Scope |
|---|---|---|
| `git diff c76e71e -- manifest.yml` | **PASS** | Empty output (`manifest.yml` byte-identical to `c76e71e`) |
| `npm run typecheck` (`tsc --noEmit`) | **PASS** | `0` TypeScript errors (backend, engine, rovo, shared) |
| `npm run typecheck:ui` | **PASS** | `0` TypeScript errors (React 19 Custom UI + frontend tests) |
| `npm run lint` (`eslint src tests`) | **PASS** | `0` errors, `0` warnings |
| `npm test -- --coverage` (`vitest run --coverage`) | **PASS (mocked)** | **27/27 files · 152/152 tests passed · 0 failed · 0 skipped** (**83.66% Stmts · 81.54% Branch · 86.98% Funcs · 83.66% Lines**) |
| `npm run build` (`tsc -p tsconfig.build.json` + `vite build`) | **PASS** | Built backend + UI bundle (`268 modules transformed`, `0` errors) |
| `forge lint -e development` | **PASS** | `No issues found.` (`@forge/cli@16.1.0`) |
| `forge deploy -e development` | **PASS** | Deployed **`v2.12.0`** to `development` (`Runs on Atlassian` eligible; remote Rovo validator PASSED) |
| `forge deploy list -e production` | **PASS** | Production remains untouched on **`v2.0.0`** (`2026-12-17T07:05:15.479Z`) |

---

## 2. Official Atlassian Platform Limits & Verbatim Sources (Task 2)

| Limit | Official Atlassian Documentation URL | Verbatim Quoted Text | Implemented Code Guard |
|---|---|---|---|
| **Forge KVS Per-Value Size Limit** | `https://developer.atlassian.com/platform/forge/limits-kvs-ce/` | `Value size \| 240 KiB \| Maximum size of a single persisted value (in RAW)` | [`AssessmentService.ts`](src/backend/services/AssessmentService.ts): `FORGE_KVS_RAW_LIMIT_BYTES = 240 * 1024`, pre-save compaction cap `SAFE_ASSESSMENT_KVS_MAX_BYTES = 180 * 1024`; [`LiveProjectService.ts`](src/backend/services/LiveProjectService.ts): `SAFE_KVS_VALUE_MAX_BYTES = 200 * 1024` |
| **Forge Rovo Action Response Size Limit** | `https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-action/` | `5 MB due to a dependency size limit, which restricts the amount of data that can be processed or fetched. You need to manage data within this constraint by optimizing or segmenting larger datasets.` | [`rovoActions.ts`](src/rovo/rovoActions.ts): `ROVO_MAX_PAYLOAD_BYTES = 5 * 1024 * 1024`; [`RovoIntegrationService.ts`](src/rovo/RovoIntegrationService.ts): priority-bounded soft cap `ROVO_SAFE_RESPONSE_BYTES = 250 * 1024` (`ROVO_MAX_BOUND_ITEMS = 40`) |

---

## 3. Runtime Dataset Inventory & `P-999B` Consistency (Task 4)

| Dataset File | Node Count | Used By Production Code Paths? | Contains `P-204 → P-204B` & `P-999 → P-999B`? |
|---|---|---|---|
| [`data/fixtures/p204-change-dataset.json`](data/fixtures/p204-change-dataset.json) (`partscope-p204-external-v1`) | `12` | **YES — Primary Production Runtime Fallback.** Imported directly by [`src/index.ts`](src/index.ts) (`demoDataset`) and [`src/backend/repositories/GraphRepository.ts`](src/backend/repositories/GraphRepository.ts) | Yes (`8` findings / `0` findings) |
| [`src/backend/fixtures/syntheticSeed.ts`](src/backend/fixtures/syntheticSeed.ts) (`SYNTHETIC_SEED_DATASET`) | `11` *(was `10` before `COMP-P-999B` fix)* | **NO** — Unit/contract test fallback seed only (now synchronized cleanly) | Yes (`7` findings on legacy seed / `0` findings on `P-999B`) |
| [`src/frontend/src/services/mockFixtures.ts`](src/frontend/src/services/mockFixtures.ts) (`MOCK_DEPENDENCY_DATASET`) | `12` | **NO** — Standalone offline UI fallback (`mockService.ts`) only | Yes (`8` findings / `0` findings) |

Verified by [`tests/contract/FixtureIntegrationAcceptance.test.ts`](tests/contract/FixtureIntegrationAcceptance.test.ts): every preset in `DEMO_CHANGE_PRESETS` (`P-204 → P-204B` and `P-999 → P-999B`) resolves and runs cleanly across all four runtime/test dataset paths.

---

## 4. Audit Findings Record (`F-01`–`F-14`): Accurate Original Descriptions, Risk & Final Status (Task 1)

| ID & Original Audit Severity | Accurate Original Finding (`AUDIT_FINDINGS.md`) | Risk Rating | Current Resolution Status |
|---|---|---|---|
| **`F-01` [P0]** | Rovo starters (`EC-P204-P204B`, `P-204`) returned `NOT_FOUND` with internal `analyzeChange` jargon; `get-remediation-summary` silently returned `ok: true` with `null` | **High** | **FIXED (`a5fc551` + Task 3 cold-start)**: Alias resolver + clear guidance + **strictly read-only in-memory DEMO computation on cold start** (zero writes/Jira calls; LIVE keys keep `"scan first"` guidance) |
| **`F-02` [P0]** | Unbounded Rovo payloads (`3.77 MB` on mocked 1,000-issue scan bypassing 500 cap), crash at `5 MB`, missing finding URLs, missing `mode` on evidence/remediation actions, missing `impactSummary` | **High** | **FIXED (`5167515`)**: Priority-bounded `<= 250 KB`, citation URLs, `mode`/`projectKey`/`summary`, `needsHumanReviewFirst` |
| **`F-03` [P0]** | App-scoped KVS key `live-project:<KEY>` shared Jira data across users and skipped `verifyProject` on cache hit | **Critical** | **FIXED (`2415621`)**: Caller SHA-256 cache key (bypassed if no `accountId`) + `verifyProject` re-check across live scans, persisted reads, and mutations |
| **`F-04` [P0]** | `AssessmentRepository` lacked size guard against Forge KVS `240 KiB` per-key value limit on large (`500`-issue) live assessments | **High** | **FIXED (`1d49d7b`)**: Pre-save `<= 180 KiB` priority compaction preserving counts + warning (`500`-issue test PASS) |
| **`F-05` [P0]** | Submission docs (`Judge Guide`, `Devpost`, `README`, `Live Video Script`) blended `v2.0.0` vs branch `v2.10+`, mis-cited `KI-07` instead of `KI-05` for no external PLM/ERP connectors, and put Rovo late in the video | **High** | **FIXED (`de859ba`, Task 6 & Phase 1)**: Separate [`final/HOLD`](D:/PARTSCOPE-Submission-Assets/final/HOLD) and [`final/PROMOTE`](D:/PARTSCOPE-Submission-Assets/final/PROMOTE) packs (`README` + archived blended drafts); `KI-05` reconciled consistently across docs; Rovo cold-start + live project in first 60s |
| **`F-06` [P1]** | UI rendered only `warnings[0]`, silently hiding 500-issue truncation notices | **Medium** | **FIXED (`0734fa1`)**: Partial scan banner + full `warnings` list |
| **`F-07` [P1]** | Switching Jira projects mid-session kept stale scan summary & part candidates from previous project | **Medium** | **FIXED (`0734fa1`)**: Scans keyed per `projectKey`; project switches clear stale state |
| **`F-08` [P1]** | `EngineeringCockpit` mixed `LIVE` and `DEMO` changes & KPIs regardless of active mode | **Medium** | **FIXED (`0734fa1`)**: Mode-isolated rows & KPIs |
| **`F-09` [P1]** | Missing centralized `escapeJqlString` helper at JQL interpolations (`findIssuesByLabel`, `fetchProjectIssuesPaginated`), and `verifyProject` / `findIssuesByLabel` / `createIssue` bypassed `429` retry handling | **Medium-High** | **FIXED (Task 5)**: Added `escapeJqlString`, routed `verifyProject` & `findIssuesByLabel` through `IDEMPOTENT_READ` retry (`429`/`5xx`), and added **`429`-only** retry on `createIssue` (zero `5xx`/network POST retries to prevent duplicates; proven in `JiraIntegrationService.test.ts`) |
| **`F-10` [P1]** | ASCII-only `DEFAULT_PART_NUMBER_REGEX` (`[A-Z0-9-]`) and `ChangeService.sanitizeIdPart` fail on non-ASCII Unicode letters or `/` / `.` / `_` delimiters in unlinked issue text | **Medium** | **DEFERRED (Task 5)**: Intentionally left as-is to protect release stability before Dec 21 freeze; limitation documented explicitly in `README.md` Known Limitations (users rely on explicit Jira `issuelinks` or custom regex) |
| **`F-11` [P1]** | Legacy `SYNTHETIC_SEED_DATASET` (`syntheticSeed.ts`) omitted `P-999B` (while `p204-change-dataset.json` and `mockFixtures.ts` included it), and `RemediationService:334` still cited `PART` | **Medium** | **FIXED (`0734fa1` + Task 4)**: Replaced `PART` with `KAN`; added `COMP-P-999B` to `SYNTHETIC_SEED_DATASET`; unified presets via `DEMO_CHANGE_PRESETS` and verified across all datasets |
| **`F-12` [P1]** | Stepper Step 1 turned green before scanning; `actionError` persisted across tabs; Decision Room showed developer text | **Low-Medium** | **FIXED (`0734fa1`)**: Accurate Step 1 completion, `actionError` cleared on navigation, product copy cleaned |
| **`F-13` [P2]** | `mockService.test.ts` over-mocked and 6 critical paths untested: (1) multi-user KVS cache isolation, (2) multiple distinct analyses per project, (3) Unicode/punctuated part numbers in `LiveJiraGraphBuilder`, (4) Rovo >5 MB bounding + starter aliases + empty-store handling, (5) `Assessment` `< 240 KiB` KVS budget on 500 issues, (6) `DecisionRoom` project-key update + post-creation lock on a LIVE change | **Low-Medium** | **PARTIALLY ADDRESSED (4 of 6 added)**: Covered paths (1), (4), (5), and preset coverage; (3) deferred with `F-10`; (2) and (6) rely on underlying shared `ChangeService`/`DecisionRoom` unit tests without dedicated multi-analysis-per-project / LIVE-DecisionRoom cases |
| **`F-14` [P2]** | Documentation sync (`README.md` stale branch note, `RELEASE_REPORT.md` refresh) & `A7` repository hygiene | **Low** | **FIXED**: `README.md`, `RELEASE_REPORT.md`, and dual submission packs synchronized cleanly |

---

## 5. Per-Suite Vitest Results (Mocked / Offline Unit, Contract & Integration Tests)

Run command: `npm test -- --coverage` — **27/27 files · 152/152 tests passed · 0 failed · 0 skipped** (`83.66% Stmts · 81.54% Branch · 86.98% Funcs · 83.66% Lines`). All Jira REST, `@forge/kvs`, `@forge/bridge`, and DOM checks run against deterministic mocks / `InMemoryStorageAdapter` (`"mocked"`).

| Test File | Tests | Outcome | Scope |
|---|---:|---|---|
| `tests/backend/RovoIntegration.test.ts` | 8 | **PASS (mocked Jira/KVS)** | Cold-start DEMO for all 3 `manifest.yml` starters (zero KVS writes/Jira calls), `NOT_FOUND` on LIVE keys, alias ambiguity `CONFLICT`, `<= 250 KB` priority bounding, citations, `accountId` stripping |
| `tests/backend/LiveJiraMode.test.ts` | 6 | **PASS (mocked Jira/KVS)** | `F-03` caller-isolated cache & access re-check, `F-04` 500-issue `240 KiB` compaction, pagination, `401/403/404`, cycles, LIVE Rovo citations |
| `tests/backend/JiraIntegrationService.test.ts` | 6 | **PASS (mocked HTTP)** | `escapeJqlString`, `429`/`5xx` read backoff (`verifyProject`, `findIssuesByLabel`), `429`-only `createIssue` retry with zero duplicate POST retries on `5xx`/network failure |
| `tests/contract/FixtureIntegrationAcceptance.test.ts` | 4 | **PASS** | Validated fixtures + every UI `DEMO_CHANGE_PRESET` verified against `p204-change-dataset.json`, `SYNTHETIC_SEED_DATASET`, and `MOCK_DEPENDENCY_DATASET` |
| Remaining 23 suites (engine, remediation, resolver, workflow, benchmark, UI interaction/render) | 128 | **PASS (mocked where external)** | All 23 suites unchanged green (`0` skipped) |

---

## 6. Live-Site Acceptance Results & Exact Manual Smoke Script (`v2.12.0` vs. `v2.0.0`)

| Environment | Version | Status | Live Smoke Result & Evidence |
|---|---|---|---|
| **Forge `development`** (`one-atlas-euxm.atlassian.net`) | **`2.12.0`** | Deployed (`Runs on Atlassian` eligible, `Up-to-date`) | **NOT TESTED** — No automated browser session was used (`do not use browser subagent`). Execute the manual script below before promoting. |
| **Forge `production`** | **`2.0.0`** | **Untouched** (baseline `57fc8cf2`) | Previously verified live baseline (`DEMO` `P-204 → P-204B`). Remains active until explicit promotion decision. |

### Exact 7-Step Manual Verification Script (`one-atlas-euxm.atlassian.net`, Dev `v2.12.0`)
1. **Verify Cold-Start Rovo FIRST (before opening PARTSCOPE UI):** Open **Ask Rovo → PARTSCOPE Change Analyst** in Jira and click starter `"Summarize affected vehicle variants and specs for change EC-P204-P204B."` (and test starter 2 `"What evidence gaps or conflicts exist for P-204?"`). Expect real `8`-finding / `4`-gap answer marked `[DEMO seeded dataset] [computed on request, not saved]` — and ZERO Jira issues created.
2. **Verify App Load & Console:** Open **Apps → PARTSCOPE** (`jira:globalPage`), open Chrome DevTools Console + Network, and verify the `LIVE Jira Project` / `DEMO (Seeded Data)` toggle and 4-step bar render with zero uncaught errors or HTTP 500s.
3. **Verify `LIVE` Project Scan (`PSQA`):** In `LIVE Jira Project` mode, pick `PSQA`, click **`Scan Jira project`**, verify candidate chips + any warnings load cleanly, click a candidate, register, and click **`Run impact analysis`**. Confirm **Impact Summary** (`Needs human review first`), `CONFIRMED`/`POTENTIAL`/`UNKNOWN` distinctions, and clickable `/browse/PSQA-...` Jira links.
4. **Verify Project Switching (`F-07`):** Switch `#live-project-select` to another accessible project without refreshing — verify prior `PSQA` scan banner and selected component ID clear cleanly.
5. **Verify `DEMO` & Cockpit Isolation (`F-08` / `P-999B`):** Switch to **`DEMO (Seeded Data)`**, confirm **Engineering Cockpit** hides `PSQA` LIVE counts, test both **`Fill P-204 → P-204B example`** (`8` findings) and **`Fill P-999 → P-999B (no-impact) example`** (`0` findings).
6. **Verify `LIVE` Rovo & Human Gate (`Decision Room`):** Return to `PSQA` change → open **Decision Room** → verify target Jira project key accepts `PSQA` (no `PART` prefill) → click **`Preview Rovo Context`** → optionally ask **PARTSCOPE Change Analyst** about the `PSQA` change ID. Propose tasks and stop before **`Create Jira Tasks`** unless you intentionally want a test ticket in `PSQA`.
7. **Check Forge Runtime Logs:** Run `forge logs -e development -n 40` in terminal and verify zero uncaught `ERROR` stack traces or `STORAGE_ERROR` quota failures.

---

## 7. Promote-or-Hold Decision & Rollback Plan

- **Recommendation:** **Use `final/HOLD` ONLY if you decide not to run the 7-step manual live check or find a blocking issue; if all 7 manual steps PASS before the Dec 21 freeze, promote to `production` (`forge deploy -e production` from merged `main`), re-test the fresh production signed install URL once on a clean site, and submit using [`D:\PARTSCOPE-Submission-Assets\final\PROMOTE`](D:/PARTSCOPE-Submission-Assets/final/PROMOTE).**
- **Rollback Plan:** If promoting triggers any unexpected production error, keep `v2.0.0` submission package (`final/HOLD`) or roll `development` back to `main @ a9c6375` (`forge deploy -e development`).
