# PARTSCOPE — Clean-Site Judge Acceptance Guide

Use this checklist to verify PARTSCOPE on an independent Jira Cloud site without pre-existing developer storage or private credentials.

---

## Important Behavior Notes Before You Begin

- **Production `2.0.0` vs. Merged `main` (`965cfb2`):**
  - Deployed **Production `2.0.0`** (built from baseline `57fc8cf2`) defaults the Decision Room project input visually to **`PART`**. If your Jira site does not contain a project keyed `PART`, **replace `PART` with an existing disposable project key from your site before clicking `Propose Remediation Tasks`**.
  - Merged hardening changes on **`main` (`965cfb2`, PR `#4`)**—once deployed in a future release—remove the `'PART'` default, verify target projects via Jira REST (`GET /rest/api/3/project/{key}`), and allow updating the project key before any Jira issue is created.
- **Disposable Project Only:** Target a sandbox or disposable Scrum/Kanban Jira project (for example `ENG`, `KAN`, or `TEST`). Never test Jira issue creation in an active production engineering project.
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
- Confirm the header displays **`MODE: FORGE`** and **`Dataset: 12 nodes (VALID)`** (or **`11 nodes (VALID)`** on Production `v2.0.0`, where [`data/fixtures/p204-change-dataset.json`](../data/fixtures/p204-change-dataset.json) initializes automatically when KVS `dataset:active` is empty). Note: Production `v2.0.0` does not yet include `COMP-P-999B`, so evaluate `P-204 → P-204B` directly on `v2.0.0`.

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
- On hardened builds (`965cfb2+`), an invalid/non-existent project key fails before creating a proposal, and an existing uncreated proposal's destination project key can be updated before Jira creation.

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
