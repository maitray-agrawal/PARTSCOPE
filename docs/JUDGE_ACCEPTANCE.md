# PARTSCOPE — Clean-Site Judge Acceptance Guide

Use this checklist to verify PARTSCOPE on an independent Jira Cloud site without pre-existing developer storage or private credentials.

---

## Important Behavior Notes Before You Begin

- **Release Track Differences (`v2.0.0` vs. `v2.9.0` Dev vs. Unreleased Branch `1bb0ccf`):**
  - **Deployed Production `2.0.0`** (`57fc8cf2`, `11` nodes): Defaults Decision Room visually to **`PART`** (replace **`PART`** with an existing disposable project key on your site before clicking `Propose Remediation Tasks`) and shows static `verifiedInSite: false` preview text. **Do NOT run `P-999 → P-999B` on `v2.0.0`** (`COMP-P-999B` is absent and returns `NOT_FOUND`).
  - **Deployed Development `v2.9.0`** (`main @ a9c6375`, `11` nodes): Includes PR `#4` hardening (no `'PART'` default, `GET /rest/api/3/project/{key}` check, pre-creation `Update Project Key`, and `JIRA_RUNTIME_BRIDGE` Rovo preview copy). **Do NOT run `P-999 → P-999B` on `v2.9.0`** (`COMP-P-999B` is absent) and do not look for branch-only inline `Supporting evidence records` cards.
  - **Unreleased Branch `1bb0ccf`** (`12` nodes): Adds `COMP-P-999B` (enabling `P-999 → P-999B`), unified `GraphRepository` default, inline `ImpactExplorer` evidence cards, and staggered pre-create KVS check (verified in automated tests; dev deployment **`BLOCKED`** by remote Rovo screening).
- **Disposable Project Only:** Target a sandbox or disposable Scrum/Kanban Jira project (for example `ENG`, `KAN`, or `TEST`; `PSQA` on `one-atlas-euxm.atlassian.net`). Never test Jira issue creation in an active production engineering project, and do not delete existing `PSQA-1..3` issues.
- **No Private Credentials Required:** All workflows use your logged-in Atlassian Jira Cloud user session (`api.asUser().requestJira()`). Never share or store API tokens.
- **Synthetic Data Disclosure:** Every component, harness, vehicle variant, specification, test procedure, quality case, and evidence record is 100% synthetic.
- **Rovo Availability:** `partscope-change-analyst` requires Atlassian Rovo entitlement on the Jira Cloud site. If Rovo is unavailable on the site, the deterministic engine, Evidence Matrix, `Preview Rovo Context`, and Jira remediation flow still operate normally.

---

## 11-Step Clean-Site Verification Checklist

### 1. Production Installation
- Obtain the judge Forge distribution link from the Devpost submission (`Sharing with anyone` enabled in the Atlassian Developer Console for app `ari:cloud:ecosystem::app/7b1ea5cb-2111-4071-9d7e-95794268dd2d`—signed installation URLs are intentionally omitted from GitHub).
- Select your target Jira Cloud site and authorize installation.

### 2. Required Scopes
Confirm the Forge installation requests only the three minimal scopes declared in [`manifest.yml`](../manifest.yml):
- `storage:app`
- `read:jira-work`
- `write:jira-work`

### 3. First Launch & Bundled Dataset
- Open Jira **Apps → PARTSCOPE** (`jira:globalPage`), or open a Jira Project sidebar and select **PARTSCOPE** (`jira:projectPage`).
- Confirm the header displays **`MODE: FORGE`** and **`Dataset: 11 nodes (VALID)`** on deployed Production `v2.0.0` and Development `v2.9.0` *(bundled [`data/fixtures/p204-change-dataset.json`](../data/fixtures/p204-change-dataset.json) initializes automatically when KVS `dataset:active` is empty; `12 nodes` applies only to unreleased branch `1bb0ccf`)*. Evaluate **`P-204 → P-204B`** on deployed builds.

### 4. Register `P-204 → P-204B` Change
- Navigate to **Register Change** and click **Fill P-204 → P-204B example** (or enter `oldComponentId: P-204`, `proposedComponentId: P-204B`, supplier `Kestrel Connect Systems`, reference `PCN-2026-204B-NEW`).
- Optionally enter your disposable destination Jira project key if supported by your deployed build.
- Click **Register change** → click **Run impact analysis**.

### 5. Impact Analysis Results
Open **Impact Explorer** and verify exact deterministic counts:
- **`9`** graph nodes rendered (`COMP-P-204` root + **`8`** downstream findings), **`8`** traversed edges
- **`6 CONFIRMED`** (`COMP-H-410`, `VAR-EV-SEDAN`, `VAR-HYBRID-SUV`, `SPEC-HV-012`, `VAL-THERM-09`, `VAL-LATCH-10`)
- **`1 POTENTIAL`** (`VAR-FLEET-VAN` / `VAR-VAN-C2`)
- **`1 UNKNOWN`** (`QI-2026-07`)
- Alternate path indicators (`+1 path`) preserved and distinct node badges shown in both Graph and List views.

### 6. Evidence Verification
Open **Evidence Matrix** and verify:
- **`18`** finding-to-evidence provenance links across findings
- **`4`** non-current gap records highlighted (`EV-OLD-301` `OUTDATED`, `EV-MISSING-501` `MISSING`, synthesized `EV-UNRESOLVED-701` `MISSING`, `EV-CONFLICT-401` `CONFLICTING`)
- Clicking `EV-UNRESOLVED-701` opens the read-only detail drawer preserving `sourceReference: "MISSING"` without suppressing the warning.

### 7. Target Project Selection
Open **Decision Room**:
- Verify or enter the **key of an existing disposable Jira project** on your site (replace `PART` on `v2.0.0`).
- On `v2.9.0` (`main @ a9c6375+`), verify an invalid/non-existent project key fails before saving a proposal, and verify an existing uncreated proposal's destination project key can be updated before Jira creation (resetting any prior pre-creation approval and locking immutably after creation).

### 8. Proposal & Human Approval
- Click **Propose Remediation Tasks** and confirm the proposal enters `PENDING_APPROVAL` with **`0`** Jira issues created.
- Select tasks (all or subset), click **Approve**, and confirm the explicit approval dialog.
- Verify the proposal transitions to `APPROVED` while **`0` Jira issues** exist until the second confirmation step runs.

### 9. Jira Issue Creation After Confirmation
- Click **Create Jira Tasks**, confirm the Jira creation dialog, and verify real Jira issues (`<KEY>-1`, etc.) are created in your disposable project with clickable issue links (`browse/<ISSUE_KEY>`).

### 10. Rejection With Zero Issue Creation
- Register a second synthetic change (or select an unapproved proposal), click **Propose Remediation Tasks**, reject it via **Reject**, and verify status becomes `REJECTED` with **`0` Jira issues created** and the create action blocked.

### 11. Rovo Invocation & Read-Only Boundary
- In **Decision Room**, click **Preview Rovo Context** to inspect the structured, privacy-minimized JSON summary (`approvedBy` / `rejectedBy` omitted).
- If Atlassian Rovo is enabled on your site (`Rovo: Available`), click **Investigate with Rovo** to open **PARTSCOPE Change Analyst** (`partscope-change-analyst`) and invoke its read-only `GET` actions (`get-assessment-context`, `get-evidence-details`, `get-remediation-summary`). Confirm it explains findings and citations without mutating proposals or creating Jira issues.

---

## Live `v2.9.0` Development Manual Acceptance Checklist (`one-atlas-euxm.atlassian.net`)

*(Run interactively inside an authenticated browser session; automated checks cannot perform this step. Do **not** test branch-only `P-999 → P-999B` or inline `Supporting evidence records` cards against `v2.9.0`.)*

- [ ] **Jira Global Page:** Open **Apps → PARTSCOPE**; verify no blank screen, `MODE: FORGE`, `Dataset: 11 nodes (VALID)`, clean console, and tab switching.
- [ ] **Jira Project Page:** Open a Jira project (e.g., `PSQA`) sidebar → **PARTSCOPE**; verify host project context pre-fills **Target Jira project key** cleanly without cross-project data leakage.
- [ ] **Assessment Workflow (`P-204 → P-204B`):** Verify `8` findings (`6 CONFIRMED`, `1 POTENTIAL`, `1 UNKNOWN`), `18` Evidence Matrix rows, and `EV-UNRESOLVED-701` (`MISSING`).
- [ ] **No `PART` Default:** Confirm Decision Room opens with no silent `'PART'` default (`empty` on global page or current project key on project page).
- [ ] **Jira Project Validation:** Enter an invalid project key (e.g., `ZZZZNOPE`) → click **Propose Remediation Tasks** → verify rejection (`NOT_FOUND`) before any proposal is saved.
- [ ] **Disposable Proposal & Project Correction:** Create a disposable proposal targeting `PSQA` (or a dedicated sandbox project), change target project key before creation, click **Update Project Key**, and confirm update succeeds (and resets any pre-creation approval).
- [ ] **Approval Reset & Immutability After Jira Creation:** Approve selected/all tasks (`0` issues created yet), confirm Jira creation (`1+` disposable issue created), and verify `Update Project Key` is now locked (`Locked after Jira issue creation`).
- [ ] **Rovo Agent & Read-Only Actions:** Click **Investigate with Rovo**; verify `partscope-change-analyst` invokes `get-assessment-context`, `get-evidence-details`, and `get-remediation-summary` in read-only mode without creating Jira issues.
