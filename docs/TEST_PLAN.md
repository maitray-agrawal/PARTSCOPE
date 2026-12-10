# PARTSCOPE — Test Plan

## 1. Automated Verification Commands

| Check | Command | Scope |
|---|---|---|
| Typecheck (Backend & Shared) | `npm run typecheck` | `src/index.ts`, `src/shared/`, `src/engine/`, `src/backend/`, `src/rovo/`, `tests/` |
| Typecheck (Custom UI) | `npm run typecheck:ui` | `src/frontend/` + `src/shared/` |
| Lint | `npm run lint` | ESLint across backend, engine, rovo, shared, and tests |
| Unit & Integration Tests | `npm test` | Vitest suite discovering `tests/**/*.test.ts` (`tests/backend/` + future `tests/fixtures/`) |
| Full Build | `npm run build` | Backend TS compile + Vite Custom UI bundle (`src/frontend/dist`) |
| Forge Manifest Validation | `npm run forge:lint` | `forge lint` against `manifest.yml` |

## 2. Backend & Engine Test Coverage (`tests/backend/`)

### 2.1 Graph Engine (`ImpactEngine.test.ts`)
- Direct depth-1 and multi-hop depth-2+ reachability on `P-204`.
- Cycle termination and cycle warning emission.
- Duplicate-path deduplication (`alternatePathCount`, merged `evidenceIds`, strongest explicit `CONFIRMED` path preference).
- `POTENTIAL` and `UNKNOWN` classification preservation without silent promotion.
- Missing start node error, empty graph, and isolated component `P-999` (no downstream dependencies).

### 2.2 Evidence Engine (`EvidenceService.test.ts`)
- `CURRENT`, `OUTDATED`, `MISSING`, and `CONFLICTING` evaluation.
- Synthetic `MISSING` record generation for unresolved or empty `evidenceIds`.
- Empty findings/catalog handling and worst-case severity precedence (`CONFLICTING > MISSING > OUTDATED > CURRENT`).

### 2.3 Remediation Security & Lifecycle (`RemediationService.test.ts`)
- `proposeRemediation` creates 0 Jira issues and rejects overwriting any existing proposal (`CONFLICT`).
- Invalid decision values (`'MAYBE'`, `'approve'`, `''`, `null`, `123`) rejected with `VALIDATION_ERROR`.
- Explicitly empty `approvedTaskIds: []` rejected with `VALIDATION_ERROR`; duplicate IDs normalized; partial approval marks unselected tasks `REJECTED`.
- `REJECT` clears `approvedBy`/`approvedAt` and blocks subsequent decisions (`CONFLICT`) and creation (`APPROVAL_REQUIRED`).
- `createRemediation` blocks unapproved/rejected tasks (`APPROVAL_REQUIRED`), invalid task IDs (`VALIDATION_ERROR`), unauthorized callers (`PERMISSION_DENIED`), client-injected server fields (`VALIDATION_ERROR`), and `idempotencyKey` task mismatches (`CONFLICT`).
- Verifies incremental per-task persistence, recovery labels (`partscope-task-...`), partial Jira failure recovery, and duplicate-free retries.

### 2.4 Jira Integration (`JiraIntegrationService.test.ts`)
- Pre-request validation of `projectKey`, `issueType`, `summary`, `description`.
- Valid ADF `doc` v1 description, sanitized labels, and graceful fallback on malformed `self` URL.
- `401`/`403` -> `PERMISSION_DENIED`; `400`/`429`/`500`/network error/malformed JSON/missing `key` or `id` -> `JIRA_API_ERROR`.

### 2.5 Repositories & KVS Transactions (`Repositories.test.ts`)
- Atomic proposal + change-index persistence (`RemediationRepository.save`).
- Full rollback on simulated KVS transaction failure (`saveWithIdempotency` leaves prior state intact).
- Enforcement of KVS transaction limits (max 25 operations, unique keys, max 500-char keys).

### 2.6 Resolver Boundary & Rovo (`ResolverWorkflow.test.ts`, `RovoIntegration.test.ts`)
- End-to-end `P-204 -> P-204B` workflow through `createPartscopeHandlers`.
- Missing Forge `accountId`, payload `accountId` injection rejection, unknown change ID, missing assessment, malformed payloads, and storage failure envelopes.
- Read-only Rovo handlers (`rovoGetAssessment`, `rovoGetEvidence`, `rovoGetRemediation`) preserve uncertainty counts, evidence gaps, `ROVO_GUARDRAILS`, and `verifiedInSite: false`.

## 3. Team Integration Acceptance Cases (Post-PR Merge)
- Merge `feature/data` (`data/fixtures/**`, `tests/fixtures/**`): `vitest` automatically picks up `tests/fixtures/**/*.test.ts`.
- Merge `feature/ui` (`src/frontend/**`, `tests/frontend/**`): run `npm run build:ui`, frontend tests, `forge deploy -e development`, `forge install --upgrade`, and full live Jira UI smoke tests.
