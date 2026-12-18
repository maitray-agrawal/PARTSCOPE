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

## 2. Test Suite Inventory (`25` Files · `138` Tests)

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

## 3. Reproducing the Primary Synthetic Scenario (`P-204 → P-204B`)

1. Ensure active dataset is `data/fixtures/p204-change-dataset.json` (`partscope-p204-external-v1`, `v1.0.0`) — automatically bundled in Forge production (`src/index.ts`) and tested directly in `tests/fixtures/` + `tests/frontend/interaction.test.tsx`.
2. Register `oldComponentId: "P-204"`, `proposedComponentId: "P-204B"`, supplier `"Kestrel Connect Systems"`, reference `"PCN-2026-204B-NEW"`.
3. Run `analyzeChange` → expect **`8`** findings (**`6 CONFIRMED`**, **`1 POTENTIAL`**, **`1 UNKNOWN`**), **`18`** finding-evidence rows, and **`4`** non-current gap records (`EV-OLD-301` `OUTDATED`, `EV-MISSING-501` & `EV-UNRESOLVED-701` `MISSING`, `EV-CONFLICT-401` `CONFLICTING`).
4. Verify no-impact control `P-999 → P-999B` returns **`0`** downstream findings.
5. In Decision Room, verify:
   - `Preview Rovo Context` reads backend context without modifying state or misreporting site Rovo verification.
   - `Propose Remediation Tasks` requires a valid destination Jira project key (`GET /rest/api/3/project/{key}` in Forge mode).
   - Approving tasks leaves **`0`** Jira issues created until `Confirm Jira Issue Creation` runs.
   - Rejecting a proposal creates **`0`** Jira issues.

---

## 4. Test Boundaries

- Vitest suites use `InMemoryStorageAdapter` and deterministic mocked `JiraClient` / HTTP stubs; they prove domain logic, contracts, and UI flows, **not** live Jira tenant behavior.
- Live Jira/Rovo behavior requires interactive execution inside an Atlassian Cloud tenant (previously exercised on `one-atlas-euxm.atlassian.net`; independent clean-site acceptance procedure documented in [`JUDGE_ACCEPTANCE.md`](JUDGE_ACCEPTANCE.md)).
