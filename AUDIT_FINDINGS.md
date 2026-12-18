# PARTSCOPE — Independent Technical & Security Audit Findings (Part A)

**Repository:** `D:\PARTSCOPE`  
**Branch / Head Inspected:** `quality/codegeist-winner-readiness` @ `c5ed176` (base `c76e71e`, `main @ a9c6375`)  
**Method:** Direct inspection of source files, static grep checks, bundle/git measurements, and empirical execution of the compiled Rovo action handlers (`rovo_audit_probe.cjs` against `dist/backend`) without relying on prior self-reports.  
**Manifest Immutability Verified:** `git diff c76e71e -- manifest.yml` produced zero output (`manifest.yml` is byte-identical to `c76e71e`).

---

## Executive Summary of Audit Areas (`A1`–`A7`)

| Area | Status Summary | Top Findings |
|---|---|---|
| **A1. Claims vs Reality** | **FAIL (Misaligned Prod vs Branch Docs & Video Timing)** | Judge Guide & Devpost blend Production `v2.0.0` (DEMO-only) with `v2.10.0` (`LIVE` mode); `manifest.yml` starter `EC-P204-P204B` mismatches backend ID `EC-P-204-P-204B`; Live Video Script puts Rovo at `3:45` instead of first 60s (`F-01`, `F-05`, `F-14`). |
| **A2. Security & Data Safety** | **FAIL (P0 Multi-User KVS Cache Leak + Minor Gaps)** | App-scoped `@forge/kvs` key `live-project:<KEY>` lacks caller scoping and skips permission verification on cache hit (`F-03`); `EngineeringCockpit` leaks DEMO counts into LIVE view (`F-08`); JQL escaping and retry helpers are incomplete (`F-09`); zero `dangerouslySetInnerHTML`/`innerHTML`/`eval` XSS sinks; Jira writes strictly human-gated with LIVE post-creation lock intact. |
| **A3. Genuine Implementation** | **FAIL (KVS Limit Risk & UI Project-Switch/Truncation Bugs)** | `AssessmentRepository` lacks `240 KiB` KVS value size bounding for 500-issue LIVE assessments (`F-04`); UI drops `warnings[1+]` hiding 500-issue truncation notice (`F-06`); switching projects mid-session keeps stale scan & part ID (`F-07`); ASCII-only part regex & slugging drop Unicode/punctuated part numbers (`F-10`); `syntheticSeed.ts` omits `P-999B` (`F-11`). |
| **A4. Rovo Agent Behavior** | **FAIL (P0 Starters, Payload Bound, Citations & Mode Parity)** | Observed via direct execution: starters (`EC-P204-P204B`, `P-204`) return `NOT_FOUND` with dev jargon (`Run analyzeChange first`); `get-remediation-summary` silently returns `{ ok: true, remediationSummary: null }` with no analysis; 1,000-issue response hits `3,769,326` bytes and throws `INTERNAL_ERROR` > 5 MB; `get-evidence-details`/`get-remediation-summary` omit `mode` (`LIVE`/`DEMO`); findings omit direct URL citations and UI-consistent `impactSummary` (`F-01`, `F-02`). |
| **A5. UX Completeness** | **PARTIAL PASS (P1 Stepper, Jargon & Stale Error)** | Loading/empty/error/permission-denied/success states exist across all screens; `KI-02` (`verifiedInSite`) & `'PART'` UI defaults are absent on this branch; keyboard focus trap works in `ConfirmDialog`. However Step 1 turns green before scan (`F-12`), Cockpit mixes LIVE/DEMO totals (`F-08`), and Decision Room retains dev wording (`F-12`). |
| **A6. Test Quality** | **PARTIAL PASS (Untested Critical Paths)** | Core backend/integration/frontend suites test real logic; `tests/frontend/mockService.test.ts` re-tests an internal mock BFS rather than real `ImpactEngine`. Six critical LIVE/Rovo/security/scale paths remain untested (`F-13`). |
| **A7. Build & Release Hygiene** | **PASS** | `manifest.yml` unchanged since `c76e71e`; zero committed secrets/tokens/signatures inside `D:\PARTSCOPE` (signed install URL resides only outside repo in `D:\PARTSCOPE-Submission-Assets\`); zero external domains (`api.asUser().requestJira()` only); frontend asset bundle totals `478,738` bytes (`src/frontend/dist/assets`). |

---

## Detailed Findings (Prioritized `P0` → `P1` → `P2`)

### P0 Findings

#### `F-01` [P0 / A4, A1] — Rovo Manifest Starters (`EC-P204-P204B`, `P-204`) Fail With `NOT_FOUND`, Show Developer Jargon, and `get-remediation-summary` Silently Succeeds With No Analysis
- **Locations:**
  - `manifest.yml:45-47,66` (frozen starter references `EC-P204-P204B` and `P-204`)
  - `src/backend/services/ChangeService.ts:199` (`baseId = EC-${sanitizeIdPart(oldComponentId)}-${sanitizeIdPart(proposedComponentId)}` → produces `EC-P-204-P-204B`)
  - `src/backend/services/AssessmentService.ts:191-202` (`No impact assessment exists yet for engineering change "...". Run analyzeChange first.`)
  - `src/rovo/RovoIntegrationService.ts:130-175`
- **Observed Evidence:**
  - Registering the P-204 DEMO preset creates ID `EC-P-204-P-204B`, whereas the static `manifest.yml` starter asks about `EC-P204-P204B` and `"P-204"`.
  - Direct execution in `rovo_audit_probe.cjs` (Scenario 1, empty store) returned:
    - `get-assessment-context` → `{"ok":false,"error":{"code":"NOT_FOUND","message":"No impact assessment exists yet for engineering change \"EC-P204-P204B\". Run analyzeChange first."}}` (leaks internal method name `analyzeChange` and fails to guide the user to scan a project or run analysis first).
    - `get-remediation-summary` → `{"ok":true,"data":{"changeId":"EC-P204-P204B","remediationSummary":null,"guardrails":[...]}}` (returns `ok: true` with zero indication that no analysis exists yet or what `mode` applies).
- **Fix Proposal (No Manifest Change):**
  - Add a read-only `ChangeLookup` resolution path used by `RovoIntegrationService` (`resolveTargetChangeId`) that accepts: (1) exact `changeId`, (2) normalized dash/case alias (`EC-P204-P204B` ↔ `EC-P-204-P-204B`), and (3) unambiguous `changeReference` / `oldComponentId` / Jira issue key match (failing clearly if ambiguous).
  - When no matching analyzed change exists across all 3 Rovo actions (including `get-remediation-summary`), return a clean, user-readable `"No analysis yet — scan a Jira project or run a DEMO analysis in PARTSCOPE first."` message (keeping `NOT_FOUND` status semantics on missing specific assessments where required by contract, plus clear guidance and available analyzed change IDs).

---

#### `F-02` [P0 / A4] — Rovo Action Payloads Unbounded (`3.77 MB` Observed), Crash at `5 MB`, Lack Direct Citations on Findings, Omit `mode` on Evidence/Remediation Actions, and Omit `impactSummary` Ranking
- **Locations:**
  - `src/rovo/rovoActions.ts:102-111` (`enforceRovoPayloadSize` throws `INTERNAL_ERROR` instead of graceful bounding)
  - `src/rovo/RovoIntegrationService.ts:20-60,139-250`
  - `src/shared/api.ts:142-240`
- **Observed Evidence (from `rovo_audit_probe.cjs` Scenarios 3, 4, 6):**
  - Scenario 6 (1,000-issue mocked scan) returned **`3,769,326` bytes (`~3.77 MB`)** in `get-assessment-context` because `allFindings`, category lists (`affectedVehicleVariants`, `affectedComponents`, etc.), `dependencyPaths`, `evidenceSources`, and `evidenceGaps` duplicate unbounded lists; exceeding 5 MB raises `INTERNAL_ERROR`.
  - `RovoFindingView` (`get-assessment-context` `allFindings[0]`) omits `url` / direct Jira URL (`{"findingId":...,"code":"PSQA-11",...,"evidenceReferences":["EV-JIRA-PSQA-11:PSQA-11 (In Progress) (MISSING)"]}`) — only `evidenceSources` carried `url`, and references show awkward nested parentheses.
  - `get-evidence-details` and `get-remediation-summary` return **no `mode` (`LIVE` | `DEMO`)**, **no `projectKey`**, and **no `summary`**.
  - `RovoContextInvestigation` does not include `impactSummary` / `needsHumanReviewFirst` priority ranking (`buildImpactSummaryReport`), so Rovo output order (`depth`) differs from Cockpit/`ImpactExplorer`'s ranked review queue.
- **Fix Proposal:**
  - Bound Rovo finding, dependency-path, and evidence lists deterministically (ranked first by `buildImpactSummaryReport` priority so highest-risk `CONFLICTING`/`MISSING`/`UNKNOWN` items are never dropped) to a safe maximum (e.g., max `50` findings / `50` evidence / `50` paths and iterative byte-size enforcement `< 350 KB`), setting explicit `truncated: boolean`, `totalAvailableCount`, and `truncationNotice` cleanly instead of throwing `5 MB INTERNAL_ERROR`.
  - Add `mode` (`'LIVE' | 'DEMO'`), optional `projectKey`, and `summary` to ALL three Rovo action responses (`get-assessment-context`, `get-evidence-details`, `get-remediation-summary`), include `impactSummary` (`needsHumanReviewFirst`) in `get-assessment-context`, and add direct `citationUrl` / clean source references on `RovoFindingView`.

---

#### `F-03` [P0 / A2] — App-Scoped KVS Cache (`live-project:<KEY>`) Shares Jira Issue Data Across Users and Skips Caller Access Verification on Cache Hit
- **Locations:**
  - `src/backend/services/LiveProjectService.ts:103-105,138-174,223-245`
  - `src/backend/resolvers/partscopeResolver.ts:127-160`
- **Observed Evidence:**
  - `@forge/kvs` storage is app-wide (shared across all users on the Jira site), whereas Jira REST calls run as `api.asUser()` with user-specific project permissions and Issue Security Levels.
  - `getCacheKey(projectKey)` writes `live-project:${projectKey}` without scoping by `callerAccountId`.
  - When `forceRefresh` is false (`LiveProjectService.ts:147-173`), `scanProject` returns `cached.bundle` (which contains issue `summary`, truncated `descriptionText`, `components`, `labels`) **without calling `verifyProject(projectKey)` or authenticating caller permissions**, enabling cross-user data leakage of restricted Jira issues or projects another user lacks permission to browse.
- **Fix Proposal:**
  - Extract caller `accountId` in `partscopeResolver.ts` (`listProjects`, `scanLiveProject`, `registerLiveChange`, `analyzeChange`) and scope `LiveProjectService` cache keys by a deterministic non-PII hash of `callerAccountId` (`live-project:${projectKey}:${callerHash}`, bypassing cache if no authenticated `callerAccountId` is present).
  - Even with caller scoping, invoke `verifyProject` or keep cached entries short-lived and omit raw `descriptionText` from KVS-stored node metadata (retain only derived part tokens, issue keys, statuses, timestamps, URLs, and evidence gap summaries).
  - Explicitly document in security notes that persisted `EngineeringChange` and `Assessment` summaries are shared in app KVS for collaborative board review while live issue caches remain caller-scoped.

---

#### `F-04` [P0 / A3] — `AssessmentRepository` Has No Size Guard Against Forge KVS `240 KiB` Per-Key Limit for Large (500-Issue) Live Assessments
- **Locations:**
  - `src/backend/repositories/AssessmentRepository.ts:9-11`
  - `src/backend/services/AssessmentService.ts:116-165`
  - `src/engine/LiveJiraGraphBuilder.ts:440-467` (`description: issue.descriptionText.slice(0, 280)` stored on every `ImpactNode` and duplicated inside every `ImpactFinding`)
- **Observed Evidence:**
  - While `LiveProjectService.ts:236-245` enforces `SAFE_KVS_VALUE_MAX_BYTES = 200 * 1024` on `live-project:<KEY>`, `AssessmentRepository.save()` writes `assessment:${changeId}` directly via `storage.set()` with zero byte-size check or compaction.
  - On 500–1,000 issues (`rovo_audit_probe.cjs` Scenario 6 produced `3.77 MB` across assessment projections), a single `Assessment` exceeds Atlassian Forge KVS's ~240 KiB per-value ceiling and will fail with `STORAGE_ERROR` in production Jira even though `InMemoryStorageAdapter` tests pass.
- **Fix Proposal:**
  - Omit verbose `node.description` copies from persisted `ImpactFinding` entries in `LIVE` mode (keeping issue keys, summaries truncated safely e.g. 120 chars, statuses, and clickable URLs) AND add a pre-save KVS byte-budget compaction step in `AssessmentService` / `AssessmentRepository` (if serialized `Assessment` > `200 KB`, compact secondary fields cleanly or cap stored findings at the highest-priority entries with an explicit warning preserved in `assessment.warnings`) + add a mocked test asserting serialized byte size `< 200 KB` for 500 issues.

---

#### `F-05` [P0 / A1, Part B] — Submission Docs (`Judge Guide`, `Devpost`, `README`, `Live Video Script`) Misalign Production `v2.0.0` vs Branch `v2.10.0` and Miss Early Rovo Placement
- **Locations:**
  - `D:\PARTSCOPE-Submission-Assets\PARTSCOPE-Judge-Onboarding-Guide.md:11-78`
  - `D:\PARTSCOPE-Submission-Assets\PARTSCOPE-Devpost-Submission-Draft.md:27-60`
  - `D:\PARTSCOPE-Submission-Assets\PARTSCOPE-Live-Video-Script.md:45-62`
  - `README.md:94` (stale reference to `branch 1bb0ccf + standalone UI mock mode`)
- **Observed Evidence:**
  - Judge Guide combines the Production `v2.0.0` signed link with instructions for the upgraded `LIVE Jira Project` / `DEMO` toggle and `Impact Summary`, which do not exist on `v2.0.0` unless promoted.
  - Devpost & Judge Guide lack a crisp standalone **"What is Real (Jira REST API v3) vs. DEMO (Seeded Synthetic Data)"** matrix aligned strictly to verified behavior.
  - `PARTSCOPE-Live-Video-Script.md` schedules Rovo Agent at `03:45–04:08` rather than inside the **first 60 seconds**.
- **Fix Proposal:**
  - Update Judge Guide and Devpost draft to match exact UI labels, include an explicit **"What is Real vs. DEMO"** section and honest limitations, and clearly note what applies to `v2.0.0` vs the upgraded release candidate until production promotion.
  - Rewrite `PARTSCOPE-Live-Video-Script.md` (`<= 4:30`) so the **Rovo Change Analyst agent appears within the first 60 seconds** (live project question + issue keys + missing-evidence follow-up → human-approved task creation, explicitly stating read-only & human-approval invariants on screen and in narration).

---

### P1 Findings

#### `F-06` [P1 / A3, A5] — UI Drops `warnings[1+]` on Live Scans, Hiding 500-Issue Truncation Warnings When Other Warnings Exist
- **Locations:** `src/frontend/src/screens/ChangeRegistrationForm.tsx:716-728`
- **Observed Evidence:** Line `725` renders only `{effectiveScan.warnings[0]}`. When both malformed subfield warnings or KVS cache warnings and the `500`-issue truncation warning occur together (`LiveProjectService.ts:219-221`), the truncation warning is silently hidden from the user. Partial/truncated flags only show inline ` (capped)` instead of a clear explanation banner.
- **Fix Proposal:** Render a dedicated alert/banner whenever `effectiveScan.truncated` is true explaining that only the first `N` issues were scanned, and render all distinct `effectiveScan.warnings` cleanly.

---

#### `F-07` [P1 / A2, A3] — Switching Jira Projects Mid-Session Leaves Stale Scan Summary & Candidate Part IDs From Prior Project
- **Locations:** `src/frontend/src/screens/ChangeRegistrationForm.tsx:280-299,570-614`, `src/frontend/src/App.tsx:222-266`
- **Observed Evidence:** After scanning `PSQA` and selecting `JIRA-PSQA-10`, changing `#live-project-select` or `#reg-project-key` to `EMPTY` leaves `effectiveScan` showing `"Scanned PSQA..."` and `values.oldComponentId` set to `"JIRA-PSQA-10"`. Submitting registers against `EMPTY` and fails with `NOT_FOUND`.
- **Fix Proposal:** Store scanned results keyed by normalized `projectKey` (or only show `effectiveScan` when `effectiveScan.project.key === normalizedProjectKey`), and clear stale `oldComponentId` / `scanError` when `projectKey` changes in `LIVE` mode.

---

#### `F-08` [P1 / A3, A5] — `EngineeringCockpit` Mixes `LIVE` and `DEMO` Changes & Metrics Regardless of Selected Data Mode
- **Locations:** `src/frontend/src/App.tsx:492-509`, `src/frontend/src/screens/EngineeringCockpit.tsx:44-160`
- **Observed Evidence:** `App.tsx` passes all `changes` and `assessmentsByChangeId` directly into `EngineeringCockpit`, and `computeCockpitMetrics` sums both `LIVE` and `DEMO` changes together. Running the `DEMO` walkthrough (`8` findings) causes `LIVE Jira Project` mode to show `8` findings and `4` gaps even when zero live Jira projects have been scanned.
- **Fix Proposal:** Scope `EngineeringCockpit` rows and KPIs cleanly by active `dataMode` (`(c.mode ?? 'DEMO') === dataMode`), displaying an explicit count banner if changes exist in the inactive mode so switching modes isolates `LIVE` and `DEMO` cleanly.

---

#### `F-09` [P1 / A2, A3] — Missing Centralized JQL Escaping Helper and `verifyProject` / `findIssuesByLabel` / `createIssue` Bypass `429` Backoff
- **Locations:** `src/backend/services/JiraIntegrationService.ts:369,456-461,608,814`
- **Observed Evidence:**
  - Lines `456` and `814` interpolate strings directly inside double-quoted JQL literals without a dedicated `escapeJqlString` helper (currently guarded only by regex allowlists; any future expansion to component/label filters would be fragile).
  - `requestWithRetry` is used only by `listProjects` and `fetchProjectIssuesPaginated`. `verifyProject`, `findIssuesByLabel`, and `createIssue` do not retry on HTTP `429` / `502` / `503` / `504`. (Note: idempotent GET/JQL reads can safely retry all transient `429`/`5xx`, while `createIssue` should retry `429` Rate-Limit rejections safely since Jira rejected the request before creating an issue—without retrying ambiguous `5xx` timeouts that might duplicate an issue!).
- **Fix Proposal:** Add shared `escapeJqlString(value)` in `JiraIntegrationService`, route `verifyProject` and `findIssuesByLabel` through `requestWithRetry`, and add safe `429`-only retry on `createIssue` (never retrying `5xx` on POST create to preserve zero-duplicate guarantee).

---

#### `F-10` [P1 / A3] — ASCII-Only Part-Number Regex & `sanitizeIdPart` Collapse Non-English or Punctuated Part Codes
- **Locations:** `src/shared/constants.ts:79-80`, `src/engine/LiveJiraGraphBuilder.ts:99-107,224-246`, `src/backend/services/ChangeService.ts:11-17`
- **Observed Evidence:**
  - `DEFAULT_PART_NUMBER_REGEX` uses `\b` and ASCII `[A-Z0-9]` only, failing on Unicode part codes (e.g. `Ü-204`, `BÄ-410`), slash/dot/underscore delimiters (`PN/204`, `P_204`), and `\b` adjacent to non-ASCII letters.
  - `ChangeService.sanitizeIdPart` strips all non-`[A-Z0-9-]` chars, collapsing distinct non-ASCII part names (e.g. two Japanese/umlaut part names) to empty `EC-LIVE-PROJ-`.
- **Fix Proposal:** Update `DEFAULT_PART_NUMBER_REGEX` to support Unicode letters/digits (`\p{L}`, `\p{N}`) and common industrial separators (`-`, `_`, `/`, `.`) safely without nested quantifiers, update `extractPartTokens` boundary logic cleanly, and encode non-ASCII characters deterministically (e.g. short hex suffix) in `sanitizeIdPart` so odd/non-English part numbers never collide.

---

#### `F-11` [P1 / A3] — Legacy `SYNTHETIC_SEED_DATASET` Omits `P-999B` and `RemediationService:334` Still Cites `PART`
- **Locations:** `src/backend/fixtures/syntheticSeed.ts:87-95`, `src/backend/services/RemediationService.ts:334`
- **Observed Evidence:**
  - `SYNTHETIC_SEED_DATASET` contains `COMP-P-999` (`P-999`) but omits `COMP-P-999B` (`P-999B`), causing `P-999 -> P-999B` to return `NOT_FOUND` whenever callers instantiate `createPartscopeContainer` with default `syntheticSeed` (distinct from `data/fixtures/p204-change-dataset.json` which added `COMP-P-999B`).
  - `RemediationService.ts:334` validation error text still cites `(e.g. ENG, PART)` whereas `updateProposalProjectKey` (`421`) cites `(e.g. ENG, KAN)`.
- **Fix Proposal:** Update `RemediationService.ts:334` example to `(e.g. ENG, KAN)` (`KI-01` cleanup). Check any tests asserting exact node count on `SYNTHETIC_SEED_DATASET` before adding `COMP-P-999B` or clearly document `p204-change-dataset.json` as canonical runtime seed.

---

#### `F-12` [P1 / A5] — Stepper Step 1 Shows Complete Before Scanning, `actionError` Persists Across Navigation, and Developer Text Leaks in Decision Room
- **Locations:** `src/frontend/src/App.tsx:457-478,510-530`, `src/frontend/src/screens/DecisionRoom.tsx:853-876`
- **Observed Evidence:**
  - `App.tsx:457` computes `projectSelected` using `Boolean(... || hostProjectKey || ...)` which marks Step 1 (`Select project`) green (`data-complete="true"`) on load before any project scan has actually run in `LIVE` mode.
  - `actionError` from Cockpit analysis is not cleared when switching tabs (`navigate()`).
  - `DecisionRoom.tsx:853-876` surfaces developer phrasing (`rovo.isEnabled()`, `Manifest configuration is static`, uppercase `ROVO AGENT CONFIGURED · READ-ONLY ACTIONS`) in the main panel.
- **Fix Proposal:** Set `projectSelected = dataMode === 'DEMO' || Boolean(scanResult) || Boolean(activeChange?.mode === 'LIVE')`; clear `actionError` on `navigate()`; replace developer phrases in Decision Room with clean product copy (keeping `Rovo: Available` badge and read-only guardrails).

---

### P2 Findings

#### `F-13` [P2 / A6] — Over-Mocked Frontend Helper Tests & Untested Critical Paths
- **Locations:** `tests/frontend/mockService.test.ts:26-140`, `tests/backend/LiveJiraMode.test.ts`, `tests/backend/RovoIntegration.test.ts`
- **Observed Evidence:**
  - `tests/frontend/mockService.test.ts` validates an in-file mock graph walker (`mockService.ts`) rather than exercising `ImpactEngine` or `LiveJiraGraphBuilder` (though real backend-backed tests do exist separately in `tests/frontend/interaction.test.tsx` and `liveModeUi.test.tsx`).
  - Untested paths identified:
    1. Multi-user KVS cache isolation (`callerAccountId` scoping & `PERMISSION_DENIED` on cached live scans).
    2. Multiple distinct analyses within one Jira project (`EC-LIVE-PROJ-X` + `EC-LIVE-PROJ-X-<ts>`).
    3. Unicode / slash / underscore part numbers in `LiveJiraGraphBuilder`.
    4. Rovo `> 5 MB` bounded truncation, `EC-P204-P204B` starter alias resolution, and graceful empty-store messaging across all 3 actions.
    5. Persisted `Assessment` JSON serialized byte budget `< 200 KB` on `500`-issue `LIVE` scan.
    6. `DecisionRoom` project-key update + post-creation lock verified specifically with a `LIVE`-mode change.
- **Fix Proposal:** Add automated unit/integration tests for each of the 6 scenarios cleanly during Part B.

---

#### `F-14` [P2 / A1, A7] — Minor Documentation Sync & Repository Asset Hygiene
- **Locations:** `README.md:94`, `RELEASE_REPORT.md`
- **Observed Evidence:** `README.md:94` still mentions `branch 1bb0ccf + standalone UI mock mode`; `RELEASE_REPORT.md` needs post-Part-B refresh with exact mocked vs live vs not-tested outcomes. `A7` hygiene passed (`manifest.yml` untouched since `c76e71e`; zero secrets in Git; no external egress; frontend assets `478,738` bytes).
- **Fix Proposal:** Sync `README.md` and `RELEASE_REPORT.md` after Part B fixes and final verification gates pass.
