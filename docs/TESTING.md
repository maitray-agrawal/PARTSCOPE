# PARTSCOPE — Testing & Reproduction Guide

## 1. Automated Verification Commands

```powershell
npm ci
npm --prefix src/frontend ci

npm run typecheck       # Backend, shared contracts, engine, rovo, and backend/fixture tests
npm run typecheck:ui    # React 19 UI, src/shared, and tests/frontend/*.tsx
npm run lint            # ESLint across backend/shared/engine/rovo/tests
npm test -- --coverage  # Full Vitest suite (node + jsdom) with V8 coverage thresholds
npm run build           # tsc -p tsconfig.build.json + Vite production UI build
forge lint              # Authenticated Forge manifest validation
```

---

## 2. Test Suite Inventory (`24` Files / `133` Tests on `main @ a9c6375`; `25` Files / `138` Tests on Branch `1bb0ccf`)

| Category | Files | Focus |
|---|---|---|
| **Engine & Validator** (`tests/backend/`) | `ImpactEngine.test.ts`, `EvidenceService.test.ts`, `DependencyDatasetValidator.test.ts`, `ComponentIntegrity.test.ts`, `DeterministicEngineStress.test.ts` | Bounded BFS, weakest-link rules, unresolved evidence synthesis, schema checks, ambiguity detection, 15 stress scenarios & independent change results |
| **Repositories, Jira & Remediation** (`tests/backend/`) | `Repositories.test.ts`, `JiraIntegrationService.test.ts`, `RemediationService.test.ts` | KVS transaction limits/rollback, ADF payloads, `GET /project/{key}`, `POST /search/jql` recovery, approval gates, pre-creation project updates, concurrency transparency |
| **Resolvers & Rovo** (`tests/backend/`) | `ResolverWorkflow.test.ts`, `ResolverContract.test.ts`, `RovoIntegration.test.ts` | Full resolver workflow, `accountId` anti-spoofing, UI-to-backend op parity, Rovo privacy minimization & `JIRA_RUNTIME_BRIDGE` status |
| **Integration & Contracts** | `tests/integration/P204Workflow.test.ts`, `tests/contract/FixtureIntegrationAcceptance.test.ts` | Multi-service workflow, crash recovery, external dataset activation |
| **External Synthetic Dataset** (`tests/fixtures/`) | `p204Dataset.test.ts`, `p204ExpectedAssessment.test.ts`, `p204AlternatePaths.test.ts`, `edgeCases.test.ts`, `evidenceCases.test.ts`, `externalWorkflow.test.ts` | `partscope-p204-external-v1` ground-truth verification (`9` nodes, `8` edges, `8` findings, `6C/1P/1U`, `18` links, `EV-UNRESOLVED-701`), diamond & path-limit bounds |
| **Performance Benchmark** (`tests/performance/`) | `ImpactEngineBenchmark.test.ts` | Deterministic latency & traversal-state scaling from 100 to 1,000 nodes + 100,000-state cap |
| **Frontend & Interaction** (`tests/frontend/`) | `components.test.ts`, `mockService.test.ts`, `stage2Screens.test.ts`, `stage3Screens.test.ts`, `interaction.test.tsx` | All 5 React screens, accessibility/keyboard focus trap, Decision Room project-key validation & update flow, Rovo preview & launch guards |

---

## 3. Reproducing by Release Track

> **Automated / Mocked vs. Live Browser Tests:** Vitest suites below execute deterministically offline with `InMemoryStorageAdapter` and mocked Jira REST / Forge Bridge stubs. Live Jira Cloud behavior requires manual browser verification in an authenticated Atlassian tenant.

### Track A — Production `v2.0.0` (`57fc8cf2`, `11` nodes)
1. Confirm header shows **`MODE: FORGE`** and **`Dataset: 11 nodes (VALID)`**.
2. Register **`P-204 → P-204B`** (`PCN-2026-204B-NEW`) → `analyzeChange` produces **`8`** findings (**`6 CONFIRMED`**, **`1 POTENTIAL`**, **`1 UNKNOWN`**), **`18`** finding-evidence rows, and **`4`** non-current gap records (`EV-OLD-301` `OUTDATED`, `EV-MISSING-501` & `EV-UNRESOLVED-701` `MISSING`, `EV-CONFLICT-401` `CONFLICTING`).
3. **Do NOT run `P-999 → P-999B`** on `v2.0.0` (`COMP-P-999B` is absent in `v2.0.0` and fails with `NOT_FOUND`).
4. In Decision Room, **replace the default `'PART'` string** with an existing disposable project key on your site before clicking **Propose Remediation Tasks**.

### Track B — Development `v2.9.0` (`main @ a9c6375`, `11` nodes + PR `#4` Hardening)
1. Confirm header shows **`MODE: FORGE`** and **`Dataset: 11 nodes (VALID)`**.
2. Register and analyze **`P-204 → P-204B`** (`8` findings, `6C / 1P / 1U`, `18` links, `4` gaps). **Do NOT run `P-999 → P-999B`** (`COMP-P-999B` is not in `v2.9.0`).
3. In Decision Room: verify no `'PART'` default appears, test invalid project rejection (`GET /rest/api/3/project/{key}`), enter a valid disposable project key, create a proposal, test `Update Project Key` before Jira creation, verify approval + separate confirmation creates Jira issues, and verify `Update Project Key` disappears afterward (plus `Reject Proposal` creates `0` issues). Live browser checks on `v2.9.0` are currently **`NOT TESTED`** (see [`JUDGE_ACCEPTANCE.md`](JUDGE_ACCEPTANCE.md)).

### Track C — Branch `quality/codegeist-winner-readiness` (`1bb0ccf`, `12` nodes, Not Deployed)
1. Bundled `data/fixtures/p204-change-dataset.json` contains **`12` nodes** including `COMP-P-999B` and is verified automatically in **`25` Vitest files / `138` tests** (`tests/fixtures/`, `tests/backend/DeterministicEngineStress.test.ts`, `tests/frontend/interaction.test.tsx`).
2. Both **`P-204 → P-204B`** (`8` findings) and **`P-999 → P-999B`** (`0` downstream findings), plus inline supporting evidence cards in `ImpactExplorer` and the staggered KVS pre-create re-check, run on branch `1bb0ccf` / local Vitest (`development` deploy of `1bb0ccf` is **`BLOCKED`** by remote Forge Rovo screening).

---

## 4. Test Boundaries

- Vitest suites use `InMemoryStorageAdapter` and deterministic mocked `JiraClient` / HTTP stubs; they prove domain logic, contracts, and UI flows, **not** live Jira tenant behavior.
- Independent clean-tenant Jira Cloud installation remains **`BLOCKED`** until a second authorized Jira site is available; live acceptance steps are documented in [`JUDGE_ACCEPTANCE.md`](JUDGE_ACCEPTANCE.md).
