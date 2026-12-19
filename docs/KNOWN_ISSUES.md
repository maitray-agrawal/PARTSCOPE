# PARTSCOPE — Known Issues & Limitations

Status key: `FIXED` · `FIXED ON main (OPEN IN PROD v2.0.0)` · `MITIGATED` · `OPEN` · `NOT TESTED` · `BLOCKED`.

| ID | Severity | Area | Summary | Status |
|---|---|---|---|---|
| `KI-01` | High | Decision Room | Default `PART` target project key & missing pre-create project edit (`v2.0.0`); replaced on `main` with validated explicit key + pre-create edit locked after Jira creation | `FIXED ON main (OPEN IN PROD v2.0.0)` |
| `KI-02` | Medium | Rovo Preview | Misleading static `verifiedInSite: false` banner in `v2.0.0`; replaced on `main` with runtime `rovo.isEnabled()` status copy | `FIXED ON main (OPEN IN PROD v2.0.0)` |
| `KI-03` | High | Live Verification | Independent clean-tenant judge install & two-user Jira issue-security runtime verification of latest `main` (`v2.16.0` + Task 5) not yet executed | `NOT TESTED` |
| `KI-04` | Medium | Rovo Entitlement | Rovo agent sidebar requires target Jira site Rovo entitlement; unentitled sites fall back cleanly to in-app `Preview Rovo Context` | `OPEN` |
| `KI-05` | Medium | Data Integration | `LIVE` mode reads live Jira Cloud REST API v3 only; no external PLM, ERP, or CAD connectors exist (`DEMO` uses bundled synthetic 12-node data) | `OPEN` |
| `KI-06` | Medium | Dataset Ingestion | No UI upload flow for custom JSON dependency datasets (`GraphRepository.saveActiveDataset` is backend/KVS only) | `OPEN` |
| `KI-07` | Medium | Concurrency / JQL | Parallel `createRemediation` calls during Jira JQL indexing lag can race; KVS transactions, `partscope-task-<id>` labels, and re-checks narrow the window | `MITIGATED` |
| `KI-08` | Low | Fixture Parity | `P-204 → P-204B` and `P-999 → P-999B` match across runtime JSON (`12` nodes), seed fixture (`11` nodes), and UI mock (`12` nodes); frozen `v2.0.0` omits `P-999B` | `FIXED` |
| `KI-09` | Low | Unit Coverage | `ForgeKvsAdapter.ts` (`@forge/kvs` wrapper) is not directly unit-mocked (exercised live in Forge; domain repos covered by `InMemoryStorageAdapter`) | `OPEN` |
| `KI-10` | Medium | Live Part Regex | Default `LIVE` part matcher (`F-10` deferred) targets ASCII `[A-Z0-9-]` codes; Unicode/slash-delimited codes in text need `issuelinks` or custom regex | `OPEN` |
| `KI-11` | Low | UI Hydration | Reloading Decision Room without the active `Assessment` hydrates task keys/states from Rovo summary rather than full task descriptions | `OPEN` |
| `KI-12` | High | Forge Deploy Check | Dev deploys through `v2.16.0` passed remote Rovo validation (`manifest.yml` unchanged); earlier `Agent not allowed` failure is unexplained & prod deploy is not yet attempted | `MITIGATED` |
| `KI-13` | Medium | Live Evidence | `LIVE` evidence statuses are inferred heuristically from Jira ticket metadata (links, update dates, labels, descriptions) and require human confirmation | `OPEN` |
| `KI-14` | Medium | Live Link Semantics | Generic/custom Jira issue links (`relates to`, `duplicates`, `clones`, unknown types) use neutral `ASSOCIATED_WITH` + `POTENTIAL` and cannot establish dependency | `OPEN` |

## Key Notes

- **Scope & Read/Write Boundaries (`KI-04`, `KI-05`):** Rovo actions are strictly read-only `GET` handlers over scanned/computed assessments. Jira writes occur only after explicit modal human confirmation in Decision Room (or `Create sample engineering data` on `main`).
- **Platform & Size Limits:** Live scans cap at `500` issues default (`1,000` max); persisted assessments above `180 KiB` priority-compact below Forge KVS's `240 KiB` per-value limit; Rovo payloads priority-bound at `<= 250 KB` inside Forge's `5 MB` Rovo action limit.
- **Frozen Production (`v2.0.0`) vs. `main` (`dev v2.16.0` + Task 5):** `v2.0.0` runs the `11`-node `DEMO` workflow (`KI-01` & `KI-02` still apply there); `LIVE Jira Project` mode, cold-start Rovo `DEMO`, KVS compaction, caller + root + issue-level + remediation authorization, neutral `ASSOCIATED_WITH` link semantics, heuristic evidence wording, and the confirmation-gated sample seeder live on `main` (Task 5 is not yet deployed to Development; Production untouched).
