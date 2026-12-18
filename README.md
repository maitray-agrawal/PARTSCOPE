# PARTSCOPE — Automotive Engineering Change Intelligence

> **"One supplier change. Every engineering dependency. One evidence-backed decision."**  
> **Engineering Principle:** *AI interprets. Rules evaluate. Evidence explains. Engineers decide.*

PARTSCOPE is a native **Atlassian Forge** application for **Jira Cloud** and **Atlassian Rovo** that turns synthetic supplier Part Change Notifications (PCNs) into deterministic downstream dependency assessments, auditable evidence-gap reports, read-only AI explanations, and human-gated Jira remediation tasks.

---

## 1. Problem Statement

When an automotive Tier-1/Tier-2 supplier discontinues or substitutes a component—for example, replacing connector **`P-204`** with **`P-204B`**—the operational impact extends well beyond procurement. Downstream wiring harness assemblies, vehicle variants, environmental specifications, thermal/latch validation procedures, and open quality investigations may all be affected.

Tracking dependencies manually across disconnected spreadsheets, static PDFs, and ad-hoc tickets creates two severe engineering risks:
1. Missed downstream impacts on specs, test plans, or vehicle platforms.
2. Implicitly treating uncertain, outdated, or missing evidence as confirmed fact before cross-functional review.

---

## 2. Solution Overview & Boundaries

PARTSCOPE executes inside Jira Cloud (`jira:globalPage` and `jira:projectPage`) using Forge Custom UI, Node.js 22 Forge functions, `@forge/kvs`, Jira REST API v3, and a read-only `rovo:agent`.

**What PARTSCOPE does:**
- Validates incoming component changes against the active schema-checked dependency dataset (`DependencyDatasetValidator` + `ComponentService`).
- Computes deterministic multi-hop downstream reachability, alternate path counts, and cycle warnings (`ImpactEngine`).
- Evaluates evidence completeness (`CURRENT`, `OUTDATED`, `MISSING`, `CONFLICTING`) without silencing unresolved references (`EvidenceService`).
- Exposes privacy-minimized, strictly read-only context to **PARTSCOPE Change Analyst** (`rovo:agent` + 3 `GET` actions).
- Separates **remediation proposal generation**, **explicit human approval**, and **confirmed Jira issue creation**.

**What PARTSCOPE explicitly does NOT do:**
- Does **not** automatically approve engineering substitutions or certify vehicle safety.
- Does **not** grant write, approve, reject, or Jira-creation powers to Rovo AI.
- Does **not** connect to live PLM/ERP systems (bundled dataset is 100% synthetic).
- Does **not** promote `POTENTIAL` or `UNKNOWN` links into `CONFIRMED` findings without an explicit `CONFIRMED` graph path.

---

## 3. Verified Capabilities

| Module / Screen | Key Capabilities |
|---|---|
| **Engineering Cockpit** | Displays live runtime mode (`MODE: FORGE`), active dataset diagnostics (`Dataset: 11 nodes (VALID)` on deployed `v2.0.0` / `v2.9.0`; `12 nodes (VALID)` on branch `1bb0ccf`), registered changes, KPI rollups, and analysis triggers. |
| **Register Change** | Validates supplier reference, component substitution (`oldComponentId` ≠ `proposedComponentId`, both type `COMPONENT`), and optional Jira project key; provides `P-204 → P-204B` and `P-999 → P-999B` synthetic examples. |
| **Impact Explorer** | Renders interactive SVG dependency graph + keyboard-accessible list view grouped by node type, preserving visual distinction across `CONFIRMED` (solid green), `POTENTIAL` (dashed amber), and `UNKNOWN` (dotted slate) with hop depth, path traces, and alternate-path counters (`+1 path`). |
| **Evidence Matrix** | Lists every finding-to-evidence provenance link (`18` links in the P-204 demo), filters/sorts by gap status (`OUTDATED`, `MISSING`, `CONFLICTING`), and opens a read-only inspection drawer (e.g. unresolved reference `EV-UNRESOLVED-701`). |
| **Decision Room** | Integrates `rovo.isEnabled()` runtime availability + read-only context preview, target Jira project key entry/pre-creation update (validated against Jira REST v3), modal-confirmed human `APPROVE`/`REJECT`, and separate modal-confirmed Jira creation (`POST /rest/api/3/issue`) with idempotency keys and correlation-label crash recovery. |
| **Rovo Change Analyst** | `partscope-change-analyst` grounded strictly by three `GET` actions (`get-assessment-context`, `get-evidence-details`, `get-remediation-summary`) with reviewer `accountId` fields stripped. |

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
| Persistence | `@forge/kvs` (`StorageAdapter` with atomic KVS transactions up to 25 ops / 4 MB) + `InMemoryStorageAdapter` for deterministic tests |
| Jira REST | `@forge/api` (`api.asUser().requestJira(...)`): `GET /rest/api/3/project/{key}`, `POST /rest/api/3/search/jql`, `POST /rest/api/3/issue` |
| Scopes | `storage:app`, `read:jira-work`, `write:jira-work` |

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for deep technical boundaries, sequence diagrams, storage layout, and trust invariants.

---

## 5. Primary Synthetic Demo (`P-204 → P-204B`)

> **Synthetic Data Disclosure:** Every component, harness, vehicle variant, specification, validation procedure, quality investigation, and evidence record in `data/fixtures/p204-change-dataset.json` is **100% synthetic demonstration data**.

- **Dataset:** `partscope-p204-external-v1` (`v1.0.0`): `11` nodes on deployed Production `v2.0.0` and Development `v2.9.0` (`12` nodes including isolated `COMP-P-999B` on unreleased branch `1bb0ccf`), `9` dependencies, `7` catalog evidence records (`VALID`, `0` errors, `1` warning on `DEP-07` citing `EV-UNRESOLVED-701`).
- **Expected Assessment for `COMP-P-204 → COMP-P-204B`:**
  - **`9`** graph nodes (`COMP-P-204` root + **`8`** downstream findings), **`8`** traversed edges
  - Classifications: **`6 CONFIRMED`**, **`1 POTENTIAL`** (`VAR-FLEET-VAN` / `VAR-VAN-C2`), **`1 UNKNOWN`** (`QI-2026-07`)
  - Evidence provenance across findings: **`18`** finding-evidence links, **`4`** non-current evidence records (**`1 OUTDATED`** `EV-OLD-301`, **`2 MISSING`** `EV-MISSING-501` & synthesized `EV-UNRESOLVED-701`, **`1 CONFLICTING`** `EV-CONFLICT-401` conflicting with `EV-SPEC-201`)
  - No-impact boundary case (`P-999 → P-999B`): **`0`** downstream findings *(available on branch `1bb0ccf` + standalone UI mock mode; `COMP-P-999B` is absent in deployed `v2.0.0` and `v2.9.0`, so judges on `v2.0.0`/`v2.9.0` should test `P-204 → P-204B` only)*.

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

## 7. Judge Quick-Start Instructions

1. **Works immediately without pre-configured Jira projects:**
   - Open Jira **Apps → PARTSCOPE** (`jira:globalPage`). Confirm **`MODE: FORGE`** and **`Dataset: 11 nodes (VALID)`** on deployed Production `v2.0.0` and Development `v2.9.0` *(unreleased branch `1bb0ccf` displays `12 nodes (VALID)`)*.
   - Click **Register change** → **Fill P-204 → P-204B example** → **Register change** → **Run impact analysis**.
   - Explore **Impact Explorer** (`8` findings, `6 CONFIRMED / 1 POTENTIAL / 1 UNKNOWN`) and **Evidence Matrix** (`18` links, `4` non-current gaps including `EV-UNRESOLVED-701`).
   - Open **Decision Room** and click **Preview Rovo Context** (or **Investigate with Rovo** if Atlassian Rovo is enabled on your site).
2. **Requires an existing destination Jira project (`Browse Projects` + `Create Issues`):**
   - Before proposing remediation in **Decision Room**, enter a **valid project key from your own Jira site** (for example `ENG`, `KAN`, or `TEST`) into **Target Jira project key \*** (validated against Jira and editable before creation in `v2.9.0` / `main @ a9c6375`; note: deployed Production `v2.0.0` defaults visually to `PART`, so overwrite `PART` with your site's real key when testing `v2.0.0`).
   - Click **Propose Remediation Tasks** → review tasks (`PENDING_APPROVAL`) → **Approve All Tasks** / **Approve Selected** → **Create Jira Tasks**.

See [`docs/JUDGE_ACCEPTANCE.md`](docs/JUDGE_ACCEPTANCE.md) for the full 11-step clean-site acceptance procedure.

---

## 8. Testing & Quality Snapshot

Release state and verification separation across **deployed `v2.0.0` (`57fc8cf2`)**, **deployed `v2.9.0` (`main @ a9c6375`)**, and **branch `quality/codegeist-winner-readiness` (`1bb0ccf`)**:

| Scope | Outcome | Details |
|---|---|---|
| **GitHub `main` (`a9c6375` / PR `#4` `965cfb2` + PR `#5`)** | PASS (CI Run `#47`) | Baseline automated/mocked suite on Node.js `24.22.1`: `typecheck`, `typecheck:ui`, `lint`, `npm test -- --coverage` (**24 files · 133 passed · 0 failed · 0 skipped**), and `npm run build` |
| **Branch (`quality/codegeist-winner-readiness` @ `1bb0ccf`)** | PASS (Local) | Automated/mocked suite on Node.js `24.22.1`: `typecheck`, `typecheck:ui`, `lint`, `npm test -- --coverage` (**25 files · 138 passed · 0 failed · 0 skipped**; **83.38% Stmts · 81.63% Branch · 86.27% Funcs · 83.38% Lines**), and `npm run build` |
| **Forge Development (`v2.9.0`)** | **DEPLOYED** | Deployed from `main @ a9c6375` (`11` nodes + PR `#4` hardening). *Live `1bb0ccf` redeploy currently `BLOCKED` by remote Forge Rovo validation (`MANIFEST_INVALID_RULE / Agent not allowed`, Request IDs `260cb95887d1472eac55e36dd6405a13` & `afeaa3e02ff54ba8addd469b3f498d4a`).* |
| **Local Forge Manifest Validation** | PASS | `forge lint -e development` (`@forge/cli@16.1.0`) — `No issues found.` (Forge runtime in [`manifest.yml`](manifest.yml) is `nodejs22.x`) |
| **Forge Production (`2.0.0`)** | **`2.0.0` LIVE** | Deployed from protected baseline `57fc8cf2a6958b0ebcbe0af844935e16467e2119` (`forge eligibility -e production`: **Eligible**; untouched). *Merging code to GitHub never auto-deploys to Forge.* |

See [`docs/RESULTS.md`](docs/RESULTS.md), [`docs/TESTING.md`](docs/TESTING.md), and [`docs/JUDGE_ACCEPTANCE.md`](docs/JUDGE_ACCEPTANCE.md) for full breakdowns and clean-site acceptance instructions.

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

All active limitations, deferred post-hackathon items, and deployment notes are documented transparently in [`docs/KNOWN_ISSUES.md`](docs/KNOWN_ISSUES.md).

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
├── docs/                              # Architecture, Results, Known Issues, Testing, Contracts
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
