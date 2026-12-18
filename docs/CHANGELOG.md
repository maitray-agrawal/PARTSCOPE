# PARTSCOPE — Changelog

All notable releases and engineering hardening changes are recorded accurately below. Deployment states distinguish **deployed to Forge** from **local unreleased hardening work**.

---

## `Unreleased — branch: quality/codegeist-winner-readiness` (`1bb0ccf`, 2026-12-18)

> Built on `main @ a9c63753f04dd93aaf9c64dd34a7096ed6168bfc`. **Not deployed to Forge** — `forge deploy -e development` failed remotely (`MANIFEST_INVALID_RULE / Agent not allowed` on `partscope-change-analyst`, Request IDs `260cb95887d1472eac55e36dd6405a13` and `afeaa3e02ff54ba8addd469b3f498d4a`). Active live environments stay at **Development `v2.9.0`** (`main @ a9c6375`, `11` nodes) and **Production `v2.0.0`** (`57fc8cf2`, `11` nodes).

### Fixed & Reconciled (Branch Only — Not Yet Deployed)
- **Live `P-999 → P-999B` Preset & Unified Backend Dataset:** Added `COMP-P-999B` (`P-999B`) to `data/fixtures/p204-change-dataset.json` (`12` nodes total, zero change to `P-204 → P-204B` 8-finding/18-link/4-gap assessment) and switched `GraphRepository.ts` default fallback from legacy `syntheticSeed.ts` (`7` findings) to `data/fixtures/p204-change-dataset.json` (`8` findings).
- **Inline Supporting Evidence Provenance (`ImpactExplorer.tsx`):** Added read-only cited evidence cards inside Finding Details showing evidence ID, status (`CURRENT` / `OUTDATED` / `MISSING` / `CONFLICTING`), title, `sourceReference`, revision, and conflict references.
- **Staggered Pre-Create KVS Re-Check (`RemediationService.ts`):** Added a fresh `remediationRepo.findById()` re-check after JQL search before calling `createIssue`, reducing staggered duplication without guaranteeing strict exactly-once behavior under simultaneous concurrency.
- **Deterministic Engine Stress Suite:** Added `tests/backend/DeterministicEngineStress.test.ts` and E2E `P-999 → P-999B` interaction coverage, bringing branch validation to **`25` test files / `138` passing tests**.

---

## `[2.9.0 — Development]` (`main @ a9c6375`, 2026-12-18)

> Deployed to `development` (`2026-12-18T08:35:32.308Z`, `Up-to-date` on `one-atlas-euxm.atlassian.net`, `RUNS_ON_ATLASSIAN` eligible) from **`main @ a9c63753f04dd93aaf9c64dd34a7096ed6168bfc`** (`11` nodes + PR `#4` hardening + PR `#5` docs sync). **Production `v2.0.0` remains untouched at `57fc8cf2a6958b0ebcbe0af844935e16467e2119`.**

## `Merged to main — PR #4 (965cfb2) & PR #5 (a9c6375)` (2026-12-17)

> Hardening fixes merged into `main` via **PR `#4 — Final hardening`** (`965cfb2ea1b716a83516b999ab658453de024438`, `df6069b`, `c89ba78`, `PARTSCOPE CI — Run #47 — SUCCESS`) followed by **PR `#5`** (`a9c63753f04dd93aaf9c64dd34a7096ed6168bfc`). Deployed to `development` as **`v2.9.0`**; **Production Forge `2.0.0` remains on baseline commit `57fc8cf2a6958b0ebcbe0af844935e16467e2119` and has not been upgraded.**

### Merged Fixes & Improvements (Present in `dev v2.9.0`; Not in Production `2.0.0`)
- **Jira Project Key Validation:**
  - Removed hardcoded `'PART'` default fallback in `DecisionRoom.tsx`; defaults to `change.projectKey`, optional `jira:projectPage` context (`view.getContext()`), or empty string requiring explicit valid user entry.
  - Added `JiraIntegrationService.verifyProject(projectKey)` (`GET /rest/api/3/project/{key}` via `api.asUser().requestJira()`, covered by existing `read:jira-work` scope) and invoked it prior to `proposeRemediation` so non-existent/inaccessible projects fail clearly before saving a proposal.
  - Added optional `Target Jira project key` input on `ChangeRegistrationForm.tsx` and displayed `Target Jira Project` explicitly inside the Decision Room Proposal Summary grid.
- **Pre-Creation Project Correction:**
  - Added `updateProposalProject` (`RESOLVER_OPERATIONS.UPDATE_PROPOSAL_PROJECT`) end-to-end across shared contracts, `RemediationService.updateProposalProjectKey`, Forge/mock services, and `DecisionRoom.tsx`, permitting safe atomic destination correction before any Jira issue is created (resetting prior approval if previously approved/failed) and locking immutably once any issue reaches `CREATED`.
- **Rovo Runtime Status Clarification:**
  - Replaced misleading static `verifiedInSite: false` / `rovoVerifiedInSite: false` placeholders in `RovoIntegrationService.ts`, `partscopeResolver.ts`, `shared/api.ts`, `mockService.ts`, and `DecisionRoom.tsx` with `manifestConfigured: true` and `rovoAvailabilityMode: 'JIRA_RUNTIME_BRIDGE'`.
  - Updated Decision Room context preview copy to state *"Rovo availability is checked by the Jira runtime"* and clarify that previewing backend records does not prove workspace entitlement or live invocation.
- **Additional Tests:** Expanded suite from `129` to **`133`** passing tests across `24` files covering `verifyProject` HTTP status paths, pre-creation project updates & immutability, Rovo runtime copy, and Decision Room permission/validation blocking (`CI Run #47 — SUCCESS`).

### Documentation & Repository Sanitation
- Updated `README.md`, `docs/ARCHITECTURE.md`, `docs/DEVELOPMENT_SETUP.md`, `docs/ROVO_CONTEXT_CONTRACT.md`; added `docs/RESULTS.md`, `docs/KNOWN_ISSUES.md`, `docs/TESTING.md`, `docs/CHANGELOG.md`, `docs/FINAL_RELEASE_REPORT.md`, `SECURITY.md`, `CONTRIBUTING.md`, GitHub templates, and curated `docs/assets/screenshots/01..06*.jpg`.
- Removed obsolete internal phase reports, superseded audit logs, and untracked `prompts/` from Git history tracking.

---

## `[2.0.0 — Production / 2.8.0 — Dev]` (2026-12-17, `main @ 57fc8cf2a6958b0ebcbe0af844935e16467e2119`)

### Deployed & Verified
- Merged PR #1 (`integration/data-clean`: Satwik's external `partscope-p204-external-v1` dataset, validator, and expected-assessment suite) and PR #2 / PR #3 (`feature/ui`: Anjali & Maitray React Custom UI, accessibility, Decision Room hydration, gateway URL guard, and Rovo UI updates).
- Deployed Forge `development` (v2.8.0 / major v2), `staging` (v2), and `production` (`2.0.0`, Runs on Atlassian eligible).
- Verified live development QA flow on synthetic `PSQA` project (`PSQA-1`, `PSQA-2`, `PSQA-3` created; `PCN-QA-PSQA-C` rejected with `0` issues; all 3 read-only Rovo actions invoked in Jira sidebar).

---

## `[Phases 1–10 Foundation]` (2026-12-10 – 2026-12-16)

- Established Forge manifest (`jira:projectPage`, `jira:globalPage`, `rovo:agent`, 3 `GET` actions), `@forge/kvs` adapter & transaction guards, bounded `ImpactEngine`, `EvidenceService`, approval-gated `RemediationService` with JQL correlation-label crash recovery, privacy-minimized Rovo outputs, and GitHub Actions CI.
