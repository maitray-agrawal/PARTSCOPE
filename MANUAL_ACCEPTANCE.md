# PARTSCOPE — Manual Live Acceptance Checklist (`MANUAL_ACCEPTANCE.md`)

Use this checklist before deciding **`PROMOTE` (`production` upgrade from `main`)** vs. **`HOLD` (`v2.0.0` + `final/HOLD`)**.

- **Target Development Deployment:** `development` version **`2.13.0`** (deployed `2026-12-18T18:32:23.681Z`, `Runs on Atlassian` eligible)
- **Primary Test Tenant:** `https://one-atlas-euxm.atlassian.net` (existing QA project: `PSQA`)
- **Clean Separate Tenant (Recommended Before Promotion):** Any separate authorized Rovo-enabled Jira Cloud site (or clean empty project e.g. `SANDBOX` / `KAN`)
- **Status Key:** Mark `[x] PASS` or `[x] FAIL` for every check. Do **not** infer live Rovo/Jira behavior without observing it.

---

## Stop & Report Failure Signs (Do NOT Promote If Any Occur)

- Rovo returns internal stack traces, `NOT_FOUND` on canonical `EC-P204-P204B` / `P-204` starters, writes to KVS/Jira on read-only actions, or omits `mode` / `summary`.
- Browser DevTools Console shows uncaught exceptions or Network shows HTTP `500` on resolver calls.
- **`Create sample engineering data`** writes to Jira *before* modal confirmation, creates > `12` issues, or duplicates all `10` issues when run twice.
- **`Decision Room`** pre-fills a nonexistent `PART` project key or creates Jira issues before the second confirmation modal (**`Create Jira Tasks`**).
- `forge logs -e development -n 40` shows unhandled exceptions, token/credential leaks, or `240 KiB` KVS quota write errors.

---

## Part A — Existing Development Site (`one-atlas-euxm.atlassian.net`, `PSQA`, `v2.13.0`)

### Check 1 — Cold-Start Rovo Starters (Run FIRST, Before Opening PARTSCOPE UI)
- **Steps:**
  1. Open **Ask Rovo → PARTSCOPE Change Analyst** on `one-atlas-euxm.atlassian.net` in a clean/fresh Rovo conversation (or before re-registering anything).
  2. Click Starter 1: `"Summarize affected vehicle variants and specs for change EC-P204-P204B."`
  3. Click Starter 2: `"What evidence gaps or conflicts exist for P-204?"`
  4. Click Starter 3: `"Which remediation actions need human approval first for P-204?"`
- **Expected Result:**
  - Starter 1 & 2 answer immediately with real **`DEMO`** data (`8` downstream findings, `3` vehicle variants, `4` non-current evidence records including `EV-UNRESOLVED-701`), clearly marked `DEMO` / computed on request and not saved, and Starter 3 explains read-only/human-approval boundary cleanly (no `ok: true` with blank `null` confusion).
  - **Zero** Jira issues are created.
- **Outcome:** `[ ] PASS` / `[ ] FAIL` — *Notes / Conversation link:*

### Check 2 — App Load, Console & DEMO Flow Consistency
- **Steps:**
  1. Open Chrome DevTools (Console + Network tabs), then navigate to **Apps → PARTSCOPE** (`jira:globalPage`) and a project sidebar → **PARTSCOPE** (`jira:projectPage`).
  2. Switch to **`DEMO (Seeded Data)`**, run **`Fill P-204 → P-204B example`** (`8` findings, `4` gaps), then **`Fill P-999 → P-999B (no-impact) example`** (`0` findings).
  3. Open **Ask Rovo → PARTSCOPE Change Analyst** and ask about `EC-P204-P204B` and `P-999`.
- **Expected Result:**
  - Zero uncaught browser console errors and zero HTTP `500` responses.
  - Both `DEMO` presets analyze cleanly (`8` findings vs `0` findings); Rovo matches UI counts.
- **Outcome:** `[ ] PASS` / `[ ] FAIL` — *Notes:*

### Check 3 — Live Jira Scan (`PSQA`) & Clickable Citations (`F-06` / `F-07`)
- **Steps:**
  1. Switch to **`LIVE Jira Project`**.
  2. Select `PSQA` and click **`Scan Jira project`**.
  3. Select a detected candidate part/issue, register the change, and click **`Run impact analysis`**.
  4. Switch `#live-project-select` to another accessible project without refreshing.
- **Expected Result:**
  - `PSQA` issues/links load cleanly (any truncation/scan warnings rendered clearly); **Impact Summary** (**Needs human review first**), `CONFIRMED` / `POTENTIAL` / `UNKNOWN` distinctions, and clickable `/browse/PSQA-...` URLs appear in **Impact Explorer** and **Evidence Matrix**.
  - Switching projects immediately clears the stale `PSQA` scan card and selected `oldComponentId`.
- **Outcome:** `[ ] PASS` / `[ ] FAIL` — *Notes:*

### Check 4 — Cockpit Isolation (`F-08`)
- **Steps:** Open **Engineering Cockpit** while in **`LIVE Jira Project`** mode, then switch the header toggle to **`DEMO (Seeded Data)`**.
- **Expected Result:** `LIVE` mode displays only `LIVE` changes/KPIs; `DEMO` mode displays only `DEMO` changes/KPIs.
- **Outcome:** `[ ] PASS` / `[ ] FAIL` — *Notes:*

---

## Part B — Clean Project / Separate Demo Site Verification (Includes Sample Seeder & Write Gates)

> On `one-atlas-euxm.atlassian.net`, use an empty disposable project key (or on a clean separate Rovo-enabled test tenant after installing the target build, use e.g. `KAN` / `SANDBOX`).

### Check 5 — Confirmation-Gated LIVE Sample-Data Seeder + Idempotency (Task 3)
- **Steps:**
  1. In **`LIVE Jira Project`** mode, pick an empty/disposable project key (e.g. `KAN`).
  2. Click **`Create sample engineering data`**.
  3. Verify the confirmation dialog opens listing all `10` planned `(sample data)` issues (`<= 12` cap). Click **`Cancel`** first — confirm **0** issues exist in Jira.
  4. Click **`Create sample engineering data`** again and click **`Create up to 10 sample issues`**.
  5. Note the displayed `correlationLabel` (`partscope-sample-<proj>`) and created keys (up to `10` issues, `<= 12` links or graceful warning if link types missing).
  6. Click **`Create sample engineering data`** → confirm a **second time** to test idempotency.
- **Expected Result:**
  - First confirmation creates up to `10` issues labeled `partscope-sample-<proj>` (none before confirmation).
  - Second confirmation reports **`Already present (reused)`** and creates **`0`** duplicate issues.
- **Outcome:** `[ ] PASS` / `[ ] FAIL` — *Created keys & label:*

### Check 6 — `Scan and analyze now` + Rovo LIVE Query + Missing-Evidence Follow-Up
- **Steps:**
  1. Inside the sample-seed card, click **`Scan and analyze now`**.
  2. Note the generated `LIVE` change ID (e.g. `EC-LIVE-...`), click **`Open Impact Explorer`**, and inspect **`Impact Summary`**, **`Evidence Matrix`** (`Gaps only` showing the `MISSING` `TBD.` connector retention test plan item), and clickable Jira URLs.
  3. Open **Ask Rovo → PARTSCOPE Change Analyst**, ask:
     - `"Analyze engineering change <LIVE changeId> including affected assemblies and vehicle variants."`
     - `"What evidence gaps or missing verifications were found for <LIVE changeId>?"`
  4. Test malformed/unknown follow-up in Rovo: `"Check change NOPE-999 please."`
- **Expected Result:**
  - Sample scan produces downstream findings (`9` when all link types present) and **`1+` `MISSING`** evidence gap.
  - Rovo reports `[LIVE Jira project <KEY>]`, cites the `MISSING` verification item and clickable Jira URLs.
  - `"NOPE-999"` returns polite read-only guidance listing valid example IDs (`EC-P204-P204B`, `P-204`, `EC-LIVE-...`), with zero raw stack traces.
- **Outcome:** `[ ] PASS` / `[ ] FAIL` — *Captured `changeId`:*

### Check 7 — Approval-Gated Jira Creation & Target Project Key Lock (`Decision Room`)
- **Steps:**
  1. Open **Decision Room** on your assessed change. Confirm Target Jira Project Key is **NOT** hardcoded to `PART` (must require/accept an explicit valid project key).
  2. Click **`Propose Remediation Tasks`**.
  3. Verify **`Update Project Key`** works *before* Jira issue creation (e.g., switch target key cleanly).
  4. Click **`Approve All Tasks`** (or select subset) → confirm human approval modal. Check Jira: **0** remediation issues created yet.
  5. Click **`Create Jira Tasks`** → confirm second modal (**`Confirm Jira Issue Creation`**).
- **Expected Result:**
  - Created Jira task key(s) render as clickable `/browse/<KEY>` links.
  - UI now displays **`Locked after Jira issue creation`** and **`Update Project Key`** is removed/locked.
- **Outcome:** `[ ] PASS` / `[ ] FAIL` — *Created key(s):*

### Check 8 — Permission-Denied Handling
- **Steps:** Either as a second user without browse/create access to a restricted Jira project, OR by entering a nonexistent project key (e.g. `NOACCESS`) and clicking **`Scan Jira project`** / **`Propose Remediation Tasks`**.
- **Expected Result:** Graceful user-readable error (`NOT_FOUND` or `PERMISSION_DENIED`), zero raw Forge internals leaked, app stays responsive.
- **Outcome:** `[ ] PASS` / `[ ] FAIL` — *Notes:*

### Check 9 — Forge Runtime Logs & Post-Test Cleanup
- **Steps:**
  1. In terminal (`D:\PARTSCOPE`), run:
     ```powershell
     forge logs -e development -n 40
     ```
  2. (Optional cleanup on disposable sandbox): Filter Jira issues by `labels = "partscope-sample-<proj>"` and bulk-delete test issues if desired.
- **Expected Result:** Zero unhandled `ERROR` traces, zero KVS `240 KiB` quota exceeded errors, zero leaked tokens or user PII.
- **Outcome:** `[ ] PASS` / `[ ] FAIL` — *Log excerpt:*

---

## Evidence Collection Summary (Fill Before Final Submission Choice)

- [ ] Browser DevTools screenshot / confirmation of 0 Console errors & 0 HTTP 500s
- [ ] Screenshot of Cold-Start Rovo response (`EC-P204-P204B` + `P-204`)
- [ ] Screenshot of `Create sample engineering data` modal + `Scan and analyze now` result
- [ ] Screenshot of Rovo answering against `LIVE` `EC-LIVE-...` changeId with `MISSING` gap
- [ ] Screenshot of `Decision Room` approval modal + locked created Jira issue key
- [ ] Output saved from `forge logs -e development -n 40`
- [ ] GitHub Actions status checked on **`https://github.com/maitray-agrawal/PARTSCOPE/actions`** for latest `main` commit
