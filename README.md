# PARTSCOPE

**Automotive Engineering Change Intelligence — Atlassian Forge application**

PARTSCOPE turns fragmented component-change records into an evidence-backed impact assessment and controlled Jira remediation workflow.

## Start here

1. [Problem statement and solution](docs/PROBLEM_STATEMENT.md)
2. [Team charter and Git workflow](docs/TEAM_CHARTER.md)
3. [Antigravity build and integration plan](docs/ANTIGRAVITY_BUILD_PLAN.md)
4. [Architecture](docs/ARCHITECTURE.md)
5. [Canonical domain model](docs/DOMAIN_MODEL.md)
6. [API & resolver contracts](docs/API_CONTRACTS.md)
7. [Test plan](docs/TEST_PLAN.md)
8. [Development setup & Forge deployment](docs/DEVELOPMENT_SETUP.md)
9. [Initial-stage prompt](prompts/00_INITIAL_STAGE.md)
10. [Maitray — main branch prompt](prompts/01_MAITRAY_MAIN.md)
11. [Anjali — UI branch prompt](prompts/02_ANJALI_UI.md)
12. [Satwik — data branch prompt](prompts/03_SATWIK_DATA.md)

## Repository

https://github.com/maitray-agrawal/PARTSCOPE

## Team branch model

| Member | Branch | Ownership |
|---|---|---|
| Maitray | `main` | Forge foundation, manifest, shared contracts, backend, impact/evidence engines, Rovo, Jira actions, integration |
| Anjali | `feature/ui` | React/TypeScript screens (`src/frontend/`), components, styles, frontend tests (`tests/frontend/`) |
| Satwik | `feature/data` | Synthetic dataset (`data/fixtures/`), expected outputs, fixture tests (`tests/fixtures/`) and dataset documentation (`docs/dataset/`) |

All feature branches submit pull requests to `main`. Maitray is the only person who merges into `main`.

## Product workflow

Register supplier change → deterministic dependency analysis → evidence review → Rovo investigation → propose remediation → human approval → create Jira issues.

## Quick verification

```powershell
npm install
npm --prefix src/frontend install
npm run typecheck
npm run typecheck:ui
npm run lint
npm test
npm run build
```

## Boundaries

- Synthetic demonstration data only.
- Rovo explains retrieved evidence; it does not calculate authoritative graph reachability.
- Relationships must distinguish `CONFIRMED`, `POTENTIAL`, and `UNKNOWN`.
- Jira task creation must be server-side, approval-gated and idempotent.
- PARTSCOPE does not approve engineering substitutions or certify vehicle safety.
