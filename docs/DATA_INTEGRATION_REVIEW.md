# PARTSCOPE — Satwik Dataset & Backend Integration Review

## 1. Branch & Commit Provenance

- **`main` Baseline SHA:** `091ed0ddc29d900be0fa6289df10aabe32cfbb6d`
- **Satwik Original Branch (`origin/feature/data`) SHA:** `cf0de0c6ef1c74cd44ef11904832bc4412710f5e` (preserved unmodified, 12 commits ahead of `main`, 0 behind)
- **Clean Integration Branch:** `integration/data-clean` (branched from `cf0de0c6ef1c74cd44ef11904832bc4412710f5e`, UI prototype cleanup checkpoint `9d9691a`, followed by backend hardening & quality gate commits on `integration/data-clean`)
- **Anjali UI Branch (`origin/feature/ui`) SHA:** `e189faf34b530ac5f5b26c471d0ac852c8fe9be6` (untouched)

## 2. Scope Segregation & Excluded Frontend Paths

To preserve Anjali's production UI ownership (`feature/ui`), Satwik's early UI prototype files were explicitly restored or removed from `integration/data-clean` without altering `origin/feature/data`:

- Restored to `origin/main`:
  - `src/frontend/src/App.tsx`
  - `src/frontend/src/api/forgeClient.ts`
  - `tsconfig.json`
- Removed prototype-only files from `integration/data-clean`:
  - `src/frontend/src/app.css`
  - `tests/frontend/workspace.test.ts`

## 3. Dataset Acceptance Review (`data/fixtures/p204-change-dataset.json`)

- **Dataset ID & Version:** `partscope-p204-external-v1` (`1.0.0`)
- **Counts Verified Directly:**
  - `11` nodes (`COMP-P-204`, `COMP-P-204B`, `COMP-H-410`, `VAR-EV-SEDAN`, `VAR-HYBRID-SUV`, `VAR-FLEET-VAN`, `SPEC-HV-012`, `VAL-THERM-09`, `VAL-LATCH-10`, `QI-2026-07`, `COMP-P-999`)
  - `9` dependencies (`DEP-01`..`DEP-09`, including alternate specification paths `DEP-05` + `DEP-08` and validation procedure `DEP-09` -> `VAL-LATCH-10`)
  - `7` catalogued evidence items (`EV-BOM-101`, `EV-BOM-102`, `EV-SPEC-201`, `EV-OLD-301`, `EV-CONFLICT-401`, `EV-MISSING-501`, `EV-LATCH-601`), plus `DEP-07`'s uncatalogued `EV-UNRESOLVED-701` synthesized by `EvidenceService` as explicit `MISSING` (`sourceReference: 'MISSING'`)
- **Engineering & Privacy Checks:** All supplier references and source references (`SYN-*`) are fictional; `P-204B` is marked proposed-only requiring engineering validation; `COMP-P-999` remains isolated; `QI-2026-07` retains `UNKNOWN` classification.
- **Fixture Validation Output (`npx vitest run tests/fixtures`):** `6` files passed, `29` tests passed.

## 4. `ImpactEngine` Algorithm Review & Error Hardening

- **Algorithm Change (`src/engine/ImpactEngine.ts`):** Satwik replaced `bestExpandedRank` node expansion pruning with bounded BFS simple-path enumeration (`MAX_TRAVERSAL_STATES = 100_000`) so shared downstream nodes (`SPEC-HV-012`, `VAL-THERM-09`, `VAL-LATCH-10`) accumulate exact `alternatePathCount` and multi-path evidence IDs deterministically while preserving `CONFIRMED > POTENTIAL > UNKNOWN` uncertainty rules and cycle protection (`current.pathNodeIds.includes(edge.targetId)`).
- **Complexity Analysis:** Worst-case simple-path enumeration grows exponentially on dense DAGs (`O(2^L)` for `L`-layer diamonds). The `100,000`-state cap prevents runaway memory/CPU consumption under serverless Forge execution limits and rejects silently truncated partial assessments.
- **Typed Error Hardening (`src/engine/ImpactEngine.ts`, `src/backend/errors.ts`, `src/backend/services/AssessmentService.ts`, `src/shared/api.ts`):** Replaced generic `Error` on cap breach with `ImpactTraversalLimitError`, mapped to documented `ApiErrorCode` `'TRAVERSAL_LIMIT_EXCEEDED'` (`details.assessmentIncomplete: true`). When triggered in `AssessmentService.analyzeChange`, no partial assessment is persisted and the change remains in `DRAFT`.

## 5. Evidence Validation & Fallback Dataset Activation

- **Evidence Validation (`src/engine/DependencyDatasetValidator.ts`):** Retains Satwik's non-mutating checks requiring string `evidence.summary` and strict ISO `YYYY-MM-DD` calendar date (or `null`) for `evidence.reviewDate`, while keeping unresolved dependency evidence references as non-fatal warnings.
- **Fallback Dataset Activation (`src/index.ts`, `src/backend/resolvers/partscopeResolver.ts`, `src/backend/repositories/GraphRepository.ts`):** `createPartscopeContainer(storage, jiraClient, fallbackDataset?)` supplies `data/fixtures/p204-change-dataset.json` as runtime fallback only when KVS key `dataset:active` is absent. Existing valid KVS datasets retain precedence and are never overwritten during deployment.
- **Build & Packaging (`tsconfig.build.json`):** `rootDir: "."` compiles backend TypeScript and copies `data/fixtures/p204-change-dataset.json` cleanly into `dist/backend/data/fixtures/p204-change-dataset.json` alongside Forge Webpack bundling.

## 6. Performance Harness Results (`tests/performance/ImpactEngineBenchmark.test.ts`)

| Scenario | Nodes | Edges | Traversal States | Findings | Alternate Paths | Limit Reached | Runtime (ms) |
|---|---:|---:|---:|---:|---:|---|---:|
| 100-node sparse tree | 100 | 98 | 99 | 98 | 0 | false | 30.69 |
| 1,000-node sparse tree | 1000 | 998 | 999 | 998 | 0 | false | 15.02 |
| Diamond branching (4 layers) | 9 | 14 | 31 | 8 | 22 | false | 0.57 |
| Dense multi-path DAG (10 layers) | 21 | 38 | 2047 | 20 | 2026 | false | 22.15 |
| Cyclic branching graph | 7 | 12 | 21 | 6 | 14 | false | 0.71 |
| Path-explosion graph (17 layers) | 36 | 66 | 100000 | 32 partial | 0 | true | 810.54 |

## 7. CI & Regression Results

- **CI Pipeline (`.github/workflows/ci.yml`):** Added pinned static `npx --yes @forge/cli@16.1.0 lint` step without requiring Atlassian authentication secrets.
- **Validation Suite (`integration/data-clean`):**
  - `npm ci` and `npm --prefix src/frontend ci`: exit `0`
  - `npm run typecheck`: exit `0`
  - `npm run typecheck:ui`: exit `0`
  - `npm run lint`: exit `0`
  - `npm test`: `19` files passed, `93` tests passed (`0` failures, `0` skipped)
  - `npx vitest run tests/fixtures`: `6` files passed, `29` tests passed
  - `npx vitest run tests/integration`: `1` file passed, `8` tests passed
  - `npm run build`: exit `0` (`dist/backend/` + Vite Custom UI production bundle)
  - `forge lint`: `No issues found.` (exit `0`)

## 8. Remaining Limitations

- Exponential simple-path enumeration still hits `TRAVERSAL_LIMIT_EXCEEDED` on ultra-dense bipartite/diamond subgraphs with more than `100,000` reachable simple paths from the root component.
- Vitest coverage instrumentation (`@vitest/coverage-v8`) is configured in `vitest.config.ts` but not installed in `package-lock.json`; deferred to avoid unrequested dependency changes in this integration PR.
- Existing deployed Forge KVS installations storing an older `dataset:active` record retain stored data rather than switching automatically unless cleared/updated explicitly.
