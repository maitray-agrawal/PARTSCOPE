# PARTSCOPE — Test Plan

## 1. Automated Verification Commands

| Check | Command | Scope |
|---|---|---|
| Typecheck (Backend & Shared) | `npm run typecheck` | `src/index.ts`, `src/shared/`, `src/engine/`, `src/backend/`, `src/rovo/`, `tests/backend/` |
| Typecheck (Custom UI) | `npm run typecheck:ui` | `src/frontend/` + `src/shared/` |
| Lint | `npm run lint` | ESLint across backend, engine, rovo, shared, and tests |
| Unit & Integration Tests | `npm test` | Vitest suite under `tests/backend/` |
| Full Build | `npm run build` | Backend TS compile + Vite Custom UI bundle (`src/frontend/dist`) |
| Forge Manifest Validation | `npm run forge:lint` | Requires `@forge/cli` installed + `forge login` + registered `app.id` |

## 2. Backend & Engine Test Coverage (`tests/backend/`)

### 2.1 Graph Engine (`ImpactEngine.test.ts`)
- **Direct relationships:** depth-1 reachability from `P-204` (`COMP-H-410`, `VAR-HYBRID-SUV`, `SPEC-HV-012`).
- **Multi-hop relationships:** depth-2+ traversal (`P-204 -> H-410 -> VAR-EV-SEDAN`, `P-204 -> SPEC-HV-012 -> VAL-THERM-09`).
- **Cycles:** cyclic edge `B -> A` terminates cleanly with cycle trace warning.
- **Duplicate paths:** diamond paths merge `evidenceIds`, increment `alternatePathCount`, and avoid duplicate findings.
- **Potential & Unknown classifications:** `CONFIRMED` downstream of `POTENTIAL` remains `POTENTIAL`; `UNKNOWN` remains `UNKNOWN`; an explicit `CONFIRMED` alternate path preserves `CONFIRMED`.
- **No downstream dependency:** isolated component `P-999` returns 0 findings with explicit warning.

### 2.2 Evidence Engine (`EvidenceService.test.ts`)
- Evaluates `CURRENT`, `OUTDATED`, `MISSING`, and `CONFLICTING` evidence states.
- Synthesizes explicit `MISSING` gap records when a dependency cites an absent evidence ID or has `evidenceIds: []`.
- Verifies worst-case precedence (`CONFLICTING > MISSING > OUTDATED > CURRENT`).

### 2.3 Remediation & Jira Gate (`RemediationService.test.ts`)
- `proposeRemediation` creates 0 Jira issues.
- `createRemediation` rejects unapproved proposals (`APPROVAL_REQUIRED`) even if a client passes `{ approved: true }`.
- Rejecting a proposal blocks Jira issue creation (`APPROVAL_REQUIRED`).
- Invalid task IDs return `VALIDATION_ERROR`.
- Successful creation stores `jiraIssueKey` per task and on `Assessment.createdJiraIssueKeys`.
- Retries (same or new `idempotencyKey`) skip already-created tasks without creating duplicate Jira issues.
- Jira `403` maps to `PERMISSION_DENIED`; Jira `500`/network error maps to `JIRA_API_ERROR`; partial failures persist created keys and safely retry only remaining failed tasks.

### 2.4 Resolver Workflow & Rovo (`ResolverWorkflow.test.ts`, `RovoIntegration.test.ts`)
- End-to-end `P-204 -> P-204B` lifecycle across `createPartscopeHandlers`.
- Read-only guarantees on `getAssessment` and `getEvidence`.
- Rovo action handlers return strictly persisted records, preserve uncertainty counts, disclose evidence gaps, attach `ROVO_GUARDRAILS`, and report `verifiedInSite: false` until verified on a live Rovo site.

## 3. Team Integration Acceptance Cases (Post-PR Merge)
- Merge `feature/data` (`data/fixtures/**`, `tests/fixtures/**`) and execute deterministic engine assertions against Satwik's full fixture set.
- Merge `feature/ui` (`src/frontend/**`, `tests/frontend/**`) and run `npm run build:ui`, frontend tests, and live Jira installation test on a Forge development site.
