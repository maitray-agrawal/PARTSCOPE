# PARTSCOPE — Automotive Engineering Change Intelligence

> **"One supplier change. Every engineering dependency. One evidence-backed decision."**  
> **Engineering Principle:** *AI interprets. Rules evaluate. Evidence explains. Engineers decide.*

PARTSCOPE is a native **Atlassian Forge** application for **Jira Cloud** and **Atlassian Rovo** that turns synthetic supplier Part Change Notifications (PCNs) into deterministic downstream dependency assessments, auditable evidence-gap reports, read-only AI explanations, and human-gated Jira remediation tasks.

---

## 1. Who This Is For & Problem Statement

**Target Persona:** Automotive component release engineers, hardware/systems engineers, quality & validation leads, and Engineering Change Notice (ECN/PCN) review boards operating inside **Jira Cloud**.

When a Tier-1/Tier-2 automotive supplier discontinues or revises a component—for example, replacing connector **`P-204`** with **`P-204B`** or updating a bracket tracked in an engineering Jira project—engineers normally reconcile impact manually across Jira ticket searches, issue link tabs, outdated test spreadsheets, and email chains. That manual workflow creates two severe operational risks:
1. Missed downstream impacts on components, vehicle variants, specifications, validation procedures, or quality investigations.
2. Implicitly treating uncertain, outdated, conflicting, or missing evidence as confirmed fact before human sign-off.

---

## 2. Solution Overview & Data Modes

PARTSCOPE runs inside Jira Cloud (`jira:globalPage` and `jira:projectPage`) using React 19 Custom UI, Node.js 22 Forge functions, `@forge/kvs`, Jira REST API v3, and a read-only `rovo:agent` (`partscope-change-analyst`). It separates two explicit operational modes cleanly:

1. **`LIVE Jira Project` Mode *(on `main`, pending `production` promotion)*:**
   - Lists accessible Jira projects and scans a chosen Jira project via cursor-paginated `POST /rest/api/3/search/jql` (`nextPageToken`, `500` issues default / up to `1,000` configurable) with HTTP `429` (`Retry-After`) backoff and **caller-isolated** TTL caching in `@forge/kvs` (`live-project:<KEY>:<sha256_caller_hash_16>`; bypassed automatically when `accountId` is absent).
   - Builds a project-isolated dependency graph across Jira **`issuelinks`** (`CONFIRMED` only for dependency-semantic link types such as `blocks`, `depends on`, `requires`, `replaces`, `supersedes`, `causes`; generic `relates to` / `duplicates` / `clones` / custom types use neutral `ASSOCIATED_WITH` + `POTENTIAL`; external/inaccessible links use `ASSOCIATED_WITH` + `UNKNOWN`), plus shared Jira **`components`**, **`labels`**, **`fixVersions`**, or configurable **part-number regex** mentions (`POTENTIAL`) up to configurable hop depth (`1–6`).
   - Re-verifies the caller's Jira project access (`GET /rest/api/3/project/{key}`) and issue-level visibility (`key in (...)` via `api.asUser()`) across persisted `LIVE` reads (`GET_CHANGE`, `LIST_CHANGES`, `GET_ASSESSMENT`, `GET_EVIDENCE`, and all three Rovo actions including root issues and embedded remediation summaries), failing closed with a uniform `NOT_FOUND` shape when trusted `accountId` is missing, root mapping is ambiguous, or access is denied.
   - Infers evidence statuses (`CURRENT`, `OUTDATED`, `MISSING`, `CONFLICTING`) heuristically from Jira ticket metadata (labeled as inferred from Jira metadata and needing human confirmation) with clickable Jira issue-key citations.
   - Surfaces ranked human review priorities (**Impact Summary**) and serves priority-bounded (`<= 250 KB`, top `40` items inside Forge's `5 MB` Rovo limit) LIVE findings, URLs, and starter alias lookups (`EC-P204-P204B` ↔ `EC-P-204-P-204B`) through the three read-only Rovo `GET` actions.

2. **`DEMO (Seeded Data)` Mode *(always clearly badged `DEMO`)*:**
   - Bundles the schema-validated synthetic dataset `partscope-p204-external-v1` (`12` nodes on `main`; `11` nodes in Production `v2.0.0`) so reviewers can immediately reproduce `P-204 → P-204B` (`8` findings, `4` evidence gaps including `EV-UNRESOLVED-701`) and `P-999 → P-999B` (`0`-impact check) without creating Jira tickets first.

**Non-negotiable engineering boundaries:**
- Does **not** automatically approve engineering substitutions or certify vehicle safety.
- Does **not** grant write, approve, reject, or Jira-creation powers to Rovo AI.
- Does **not** promote `POTENTIAL` or `UNKNOWN` paths to `CONFIRMED` without an explicit `CONFIRMED` dependency edge.
- Does **not** connect to external PLM/ERP databases (`KI-05` in [`docs/KNOWN_ISSUES.md`](docs/KNOWN_ISSUES.md)); LIVE mode reads Jira REST API v3 only within Forge scopes (`read:jira-work`, `storage:app`, `write:jira-work`).

---

## 3. Verified Capabilities

| Module / Screen | Key Capabilities |
|---|---|
| **Guided 4-Step Flow & Shell** | Top-level **`LIVE Jira Project`** vs **`DEMO (Seeded Data)`** switcher, clickable 4-step workflow bar (`1 Select project` → `2 Choose changed part` → `3 Review findings` → `4 Approve & create Jira tasks`), plain-language UX, and collapsible **`Diagnostics`** panel for technical catalog/adapter details. |
| **Engineering Cockpit** | Lists registered `LIVE` and `DEMO` changes with explicit mode/project badges, KPI rollups, assessment/gap summaries, and Jira issue keys. |
| **Register Change & Live Scanner** | Lists accessible Jira projects, scans selected projects with `maxDepth` (`1–6`) and configurable part-number regex, offers one-click scanned issue/component/part candidates, provides a confirmation-gated **`Create sample engineering data`** live sandbox seeder (`<= 12` labeled issues), and keeps `P-204 → P-204B` / `P-999 → P-999B` clearly badged under **`DEMO`**. |
| **Impact Explorer** | Displays deterministic **Impact Summary** + ranked **"Needs human review first"** queue, interactive SVG dependency graph + accessible list view distinguishing `CONFIRMED` (solid green), `POTENTIAL` (dashed amber), and `UNKNOWN` (dotted slate), plus clickable Jira issue citations. |
| **Evidence Matrix** | Lists every finding-to-evidence link, filters/sorts by `OUTDATED`, `MISSING`, `CONFLICTING`, `CURRENT`, renders clickable Jira issue links, and provides a read-only provenance drawer. |
| **Decision Room** | Integrates `rovo.isEnabled()` runtime checks + read-only Rovo preview, validated target Jira project key entry/pre-creation editing, modal-confirmed human `APPROVE`/`REJECT`, and separate modal-confirmed Jira issue creation (`POST /rest/api/3/issue`) with idempotency keys and correlation-label crash recovery. |
| **Rovo Change Analyst** | `partscope-change-analyst` grounded strictly by three `GET` actions (`get-assessment-context`, `get-evidence-details`, `get-remediation-summary`) serving both `LIVE` and `DEMO` assessments, answering canonical `P-204` / `EC-P204-P204B` starters read-only on cold start without workspace writes, and stripping reviewer `accountId` fields. |

---

## 4. Architecture

```mermaid
flowchart LR
    SC["Supplier Change\n(P-204 -> P-204B)"] --> DV["Dataset & Component\nValidation\n(DependencyDatasetValidator)"]
    DV --> DE["Deterministic Impact\nAnalysis\n(ImpactEngine)"]
    DE --> EE["Evidence Evaluation\n& Gap Detection\n(EvidenceService)"]
    EE --> UI["Impact Findings\nExplorer & Evidence Matrix\n(React Custom UI)"]
    UI --> HD["Human Decision\nApprove / Reject Gate\n(RemediationService)"]
    HD --> JR["Jira Remediation\nPOST /rest/api/3/issue\n(JiraIntegrationService)"]

    EE -. "Read-only KVS state" .-> RA["PARTSCOPE Change Analyst\n(Rovo Agent + 3 GET Actions)"]
    HD -. "Privacy-minimized\nsummary only" .-> RA
```

### Tech Stack

| Layer | Technology |
|---|---|
| Platform | Atlassian Forge (`nodejs22.x`), `manifest.yml` modules (`jira:projectPage`, `jira:globalPage`, `rovo:agent`, `action`, `function`) |
| Frontend | React 19, TypeScript 5.8, Vite 6, `@forge/bridge` (`src/frontend/dist`) |
| Backend & Engine | TypeScript Forge resolvers (`@forge/resolver`), deterministic BFS traversal engine (`MAX_TRAVERSAL_STATES = 100,000`), evidence evaluator |
| Persistence | `@forge/kvs` (`StorageAdapter` with atomic KVS transactions up to 25 ops / 4 MB, and pre-save assessment compaction `<= 180 KiB` safely within Forge's official `240 KiB` per-value limit) + `InMemoryStorageAdapter` for deterministic tests |
| Jira REST | `@forge/api` (`api.asUser().requestJira(...)`): `GET /rest/api/3/project/{key}`, `POST /rest/api/3/search/jql`, `POST /rest/api/3/issue` |
| Scopes | `storage:app`, `read:jira-work`, `write:jira-work` |

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for deep technical boundaries, sequence diagrams, storage layout, and trust invariants.

---

## 5. Primary Synthetic Demo (`P-204 → P-204B`)

> **Synthetic Data Disclosure:** Every component, harness, vehicle variant, specification, validation procedure, quality investigation, and evidence record in `data/fixtures/p204-change-dataset.json` is **100% synthetic demonstration data**.

- **Dataset:** `partscope-p204-external-v1` (`v1.0.0`, [`data/fixtures/p204-change-dataset.json`](data/fixtures/p204-change-dataset.json)): `12` nodes (including isolated `COMP-P-999` and `COMP-P-999B`), `9` dependencies, `7` catalog evidence records (`VALID`, `0` errors, `1` warning on `DEP-07` citing `EV-UNRESOLVED-701`).
- **Expected Assessment for `COMP-P-204 → COMP-P-204B`:**
  - **`9`** graph nodes (`COMP-P-204` root + **`8`** downstream findings), **`8`** traversed edges
  - Classifications: **`6 CONFIRMED`**, **`1 POTENTIAL`** (`VAR-FLEET-VAN` / `VAR-VAN-C2`), **`1 UNKNOWN`** (`QI-2026-07`)
  - Evidence provenance across findings: **`18`** finding-evidence links, **`4`** non-current evidence records (**`1 OUTDATED`** `EV-OLD-301`, **`2 MISSING`** `EV-MISSING-501` & synthesized `EV-UNRESOLVED-701`, **`1 CONFLICTING`** `EV-CONFLICT-401` conflicting with `EV-SPEC-201`)
  - **No-impact boundary case (`P-999 → P-999B`):** **`0`** downstream findings — verified consistently across [`data/fixtures/p204-change-dataset.json`](data/fixtures/p204-change-dataset.json) (production runtime fallback), `SYNTHETIC_SEED_DATASET`, and `MOCK_DEPENDENCY_DATASET` *(frozen `v2.0.0` baseline `57fc8cf2` omitted `COMP-P-999B` prior to release-candidate reconciliation)*.

---

## 6. Installation & Local Development Setup

### Prerequisites
- **Node.js:** `v24.22.1` for local development, test tooling, and GitHub Actions CI (the Forge runtime declared in [`manifest.yml`](manifest.yml) remains `nodejs22.x`)
- **npm:** v10+
- **Atlassian Forge CLI:** `@forge/cli` (`16.1.0+`, authenticated with `forge login` or `FORGE_EMAIL` / `FORGE_API_TOKEN`)

### Clone & Install
```powershell
git clone https://github.com/maitray-agrawal/PARTSCOPE.git
cd PARTSCOPE
npm ci
npm --prefix src/frontend ci
```

### Build, Typecheck, Lint & Test
```powershell
npm run typecheck
npm run typecheck:ui
npm run lint
npm test
npm run build
forge lint
```

### Development Deployment (Maintainer)
```powershell
forge deploy -e development
forge install -e development --site <your-dev-site>.atlassian.net --product jira
```

### Judge Installation (Production Release)
> Obtain the current **Sharing with anyone** signed Forge installation URL directly from the Atlassian Developer Console for app `ari:cloud:ecosystem::app/7b1ea5cb-2111-4071-9d7e-95794268dd2d`:
```text
https://developer.atlassian.com/console/install/7b1ea5cb-2111-4071-9d7e-95794268dd2d?signature=<GENERATED_AT_CONSOLE>&product=jira
```
*(Never commit live distribution query signatures or Atlassian API tokens into Git.)*

---

## 7. Quick-Start Guide (Release Candidate: `LIVE`, `DEMO`, and Rovo Cold Start)

### Rovo Cold Start (Works Before Running Any UI Analysis)
- Open **Ask Rovo → PARTSCOPE Change Analyst** on a Rovo-enabled Jira site and click any conversation starter (e.g., *"Summarize affected vehicle variants and specs for change EC-P204-P204B"* or *"What evidence gaps or conflicts exist for P-204?"*).
- With an empty workspace store, PARTSCOPE computes the deterministic `DEMO` assessment in memory (`mode: DEMO`, clearly labeled `[computed on request, not saved]`, zero storage writes, zero Jira calls).
- If Rovo is not enabled on a Jira site, open **Decision Room** and click **`Preview Rovo Context`** to inspect the exact read-only structured JSON context (`KI-04`).

### `LIVE Jira Project` Mode (Real Workspace Tickets & Issue Links)
1. Open Jira **Apps → PARTSCOPE** (`jira:globalPage`) or a project sidebar → **PARTSCOPE** (`jira:projectPage`). Keep **`LIVE Jira Project`** selected (technical catalog/storage status sits inside the collapsible **`Diagnostics`** panel).
2. Select an accessible project, click **`Scan Jira project`** (up to `500` issues default / `1,000` configurable, per-caller isolated cache), pick a detected part or Jira issue, and click **`Register change`** → **`Run impact analysis`**.
3. Inspect **Impact Summary** (**Needs human review first**), `CONFIRMED` / `POTENTIAL` / `UNKNOWN` dependency edges, and clickable `/browse/KEY` evidence citations.

#### Try It in a Live Sandbox (`Create sample engineering data`)
If your test Jira project is empty and you want to try `LIVE` scanning plus Rovo immediately, click **`Create sample engineering data`** next to `Scan Jira project`:
- PARTSCOPE opens a confirmation dialog listing all planned writes first (no hidden/automatic writes; capped strictly at `12` total issues).
- On confirmation, it idempotently creates up to `10` fictional `(sample data)` issues (`BRK-204` root + harnesses, vehicle variants, specs, `TBD.` missing verification test plan, and quality investigation) tagged with project label `partscope-sample-<project>` and issue links (skipping links cleanly if the site has no link types configured).
- Click **`Scan and analyze now`** in the seed result card to scan, register `PCN-SAMPLE-BRK204`, inspect the `9` downstream findings and `MISSING` evidence gap, and query Rovo against real Jira keys. You can delete all created issues at any time in Jira by filtering for the displayed `partscope-sample-<project>` label.

### `DEMO (Seeded Data)` & Human-Gated Remediation
1. Switch to **`DEMO (Seeded Data)`** to test **`Fill P-204 → P-204B example`** (`8` findings) or **`Fill P-999 → P-999B (no-impact) example`** (`0` findings) without creating Jira tickets first.
2. In **Decision Room**, enter an existing destination Jira project key on your site (e.g., `ENG`, `KAN`, or `TEST` — pre-creation validation runs via `GET /rest/api/3/project/{key}`), click **`Propose Remediation Tasks`**, approve tasks via the confirmation modal (**0** issues created yet), and separately confirm **`Create Jira Tasks`**.

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) and [`docs/KNOWN_ISSUES.md`](docs/KNOWN_ISSUES.md) for trust boundaries, storage limits, and active constraints.

---

## 8. Testing & Quality Snapshot

Release state and verification separation across **deployed Production `v2.0.0` (`57fc8cf2`)** and **integrated release candidate `main`**:

| Scope | Outcome | Details |
|---|---|---|
| **Release Candidate (`main`, Task 5)** | PASS (Local) | Automated/mocked suite on Node.js `24.22.1`: `typecheck`, `typecheck:ui`, `lint`, `npm test -- --coverage` (**38 files · 198 passed · 0 failed · 0 skipped** — mocked Jira HTTP / `InMemoryStorageAdapter` / jsdom; **84.85% Stmts · 81.82% Branch · 88.44% Funcs · 84.85% Lines**), and `npm run build` |
| **Forge Development** | **`v2.16.0` Deployed (`752b68b`)** | Deployed on `development` (`Runs on Atlassian` eligible; installed on `one-atlas-euxm.atlassian.net`; Task 5 changes are not yet deployed; two-user live runtime check pending) |
| **GitHub Actions CI (`main`)** | PASS (Run `50465364991`) | Prior verified `main` CI (`752b68b`): `Typecheck, Lint, Test & Build` succeeded (`completed/success`) |
| **Local Forge Manifest Validation** | PASS | `forge lint -e development` (`@forge/cli@16.1.0`) — `No issues found.` (Forge runtime in [`manifest.yml`](manifest.yml) is `nodejs22.x`; `manifest.yml` untouched since `c76e71e`) |
| **Forge Production (`2.0.0`)** | **`2.0.0` LIVE** | Signed release from protected baseline `57fc8cf2a6958b0ebcbe0af844935e16467e2119` (`11`-node `DEMO` workflow; untouched until explicit promotion). *Merging code to GitHub never auto-deploys to Forge.* |

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) and [`docs/KNOWN_ISSUES.md`](docs/KNOWN_ISSUES.md) for full architecture contracts and known limitations.

---

## 9. Screenshots

All captures show genuine Atlassian Jira Cloud & Forge sessions:

![PARTSCOPE Overview](docs/assets/screenshots/01-overview.jpg)

| Screen | Capture |
|---|---|
| **Engineering Cockpit** | [Engineering Cockpit](docs/assets/screenshots/02-engineering-cockpit.jpg) |
| **Impact Explorer (`P-204 → P-204B`)** | [Impact Explorer](docs/assets/screenshots/03-impact-explorer.jpg) |
| **Evidence Matrix (`18` links, `4` gaps)** | [Evidence Matrix](docs/assets/screenshots/04-evidence-matrix.jpg) |
| **Decision Room** | [Decision Room](docs/assets/screenshots/05-decision-room.jpg) |
| **Rovo Change Analyst** | [Rovo Change Analyst](docs/assets/screenshots/06-rovo-change-analyst.jpg) |

---

## 10. Known Limitations

- **Live Jira Scan Scope & Part-Number Matching (`F-10`):** Live Jira scanning caps paginated reads at `500` issues by default (`1,000` configurable max) and compacts persisted assessments above `180 KiB` (with an explicit warning) to stay safely below Forge KVS's official `240 KiB` per-value limit while preserving full `summaryCounts` and top risk-ranked items. `DEFAULT_PART_NUMBER_REGEX` currently matches uppercase ASCII hyphenated/alphanumeric part codes (`[A-Z0-9-]`); non-ASCII Unicode characters or slash/underscore delimiters in unlinked issue text require explicit Jira `issuelinks` or manual regex configuration (`F-10` deferred). Heuristic `POTENTIAL` links always require human engineering verification.
- **Rovo Payload Bounding & Cold-Start Scope:** Rovo actions are strictly bounded to `<= 250 KB` (top `40` risk-ranked items, reporting `truncated` and `totalAvailableCount`), safely below Forge's `5 MB` Rovo action payload ceiling. Canonical `DEMO` (`P-204 → P-204B`) queries work read-only on cold start without prior UI registration; scanning `LIVE` Jira projects must still be initiated inside PARTSCOPE first. *(Note: an earlier mocked 1,000-issue stress probe observed `3.77 MB` only because the test harness bypassed `JiraIntegrationService`'s default `500`-issue cap prior to introducing response bounding.)*
- **No Direct External PLM/ERP Connector (`KI-05`):** Live data comes from Jira Cloud REST API v3; offline BOMs/PLM feeds are not directly integrated in this release (`KI-07` in [`docs/KNOWN_ISSUES.md`](docs/KNOWN_ISSUES.md) covers concurrent Jira JQL indexing races on parallel task creation).
- **Deployed Production (`v2.0.0`) vs. Release Candidate (`main`):** Production `v2.0.0` (`57fc8cf2`) serves the `11`-node synthetic `DEMO` workflow (`P-204 → P-204B`) and still pre-fills `PART` in Decision Room; `LIVE Jira Project` mode, caller-scoped caching, fail-closed Rovo/resolver project + root + issue-level + remediation authorization, neutral `ASSOCIATED_WITH` generic link semantics, heuristic LIVE evidence labeling, cold-start Rovo `DEMO` queries, confirmation-gated live sample data seeding (`LiveSampleDataService.ts`), KVS compaction, `escapeJqlString`, ReDoS/URL/error/prompt hardening, a11y/responsive/dark-theme fixes, and the 4-step guided UI live on `main` (Development `v2.16.0` predates Task 5).

All additional limitations, deferred post-hackathon items, and deployment notes are documented transparently in [`docs/KNOWN_ISSUES.md`](docs/KNOWN_ISSUES.md).

---

## 11. Project Structure

```text
PARTSCOPE/
├── .github/
│   ├── workflows/ci.yml               # GitHub Actions CI (Node 24.22.1)
│   ├── ISSUE_TEMPLATE/bug_report.md   # Bug report issue template
│   └── pull_request_template.md       # PR verification checklist
├── CONTRIBUTING.md                    # Local setup & PR guidelines
├── SECURITY.md                        # Vulnerability disclosure & Forge security controls
├── data/fixtures/                     # External synthetic dataset + expected assessment JSON
├── docs/                              # Architecture, Known Issues & gallery screenshots
│   └── assets/screenshots/            # Curated 3:2 application gallery captures
├── manifest.yml                       # Forge modules, Rovo agent/actions, minimal scopes
├── src/
│   ├── index.ts                       # Forge resolver & Rovo action entry exports
│   ├── shared/                        # Canonical types, resolver/Rovo API contracts, constants
│   ├── engine/                        # ImpactEngine, EvidenceService, DependencyDatasetValidator
│   ├── backend/
│   │   ├── repositories/              # ForgeKvsAdapter, InMemoryStorageAdapter, domain repos
│   │   ├── resolvers/                 # Resolver dispatch & server accountId enforcement
│   │   ├── services/                  # Change, Component, Assessment, Remediation, Jira integration
│   │   └── fixtures/                  # Internal fallback seed (unit-test compatibility)
│   ├── rovo/                          # Read-only RovoIntegrationService & GET action handlers
│   └── frontend/                      # React + Vite Custom UI, Forge Bridge adapters, screens
└── tests/                             # Backend, contract, integration, fixture, performance & UI tests
```

---

## 12. Security & Governance

- **Human-Controlled Approval:** `recordRemediationDecision` records the authenticated Forge `context.accountId` in KVS; payloads spoofing `accountId`, `approved`, `approvedBy`, `status`, `tasks`, or `targetProjectKey` are rejected with `VALIDATION_ERROR`.
- **Two-Stage Jira Confirmation:** Approving tasks (`APPROVED`) creates **zero** Jira issues. Issue creation runs only via `createRemediation` after a second confirmation dialog and requires `proposal.approvedBy === callerAccountId`.
- **Rovo Read-Only Guarantee:** Rovo manifest actions declare `actionVerb: GET`, expose zero mutation tools, strip reviewer `accountId` strings, and enforce Forge's 5 MB payload guard.
- **Runs on Atlassian Eligibility:** Production `2.0.0` passed `forge eligibility -e production`.

---

## 13. Team

- **Maitray Agrawal** — Technical Lead (Forge architecture, backend services, impact/evidence engines, Rovo, Jira integration, release engineering)
- **Anjali Kumari** — Frontend & User Experience (`src/frontend/`, UI screens, accessible components, frontend tests)
- **Satwik Jaiswal** — Dataset Engineering & Data Integration (`data/fixtures/`, alternate-path & fixture validation suites)
