# PARTSCOPE — Development Setup & Deployment Guide

## 1. Prerequisites

- **Node.js:** v22.x LTS or v24.x (verified locally on `v24.15.0`)
- **npm:** v10+ (verified locally on `12.0.1`)
- **Git:** v2.40+
- **Atlassian Forge CLI:** `@forge/cli` (install globally: `npm install -g @forge/cli`)
- **Atlassian Cloud Developer Site:** Jira Cloud development site with Forge app installation enabled (and Rovo enabled if testing Rovo agent modules)

## 2. Local Repository Setup

```powershell
git clone https://github.com/maitray-agrawal/PARTSCOPE.git
cd PARTSCOPE
npm install
npm --prefix src/frontend install
```

Run verification checks locally (no Atlassian login required):

```powershell
npm run typecheck
npm run typecheck:ui
npm run lint
npm test
npm run build
```

## 3. Forge CLI Authentication, Registration & Deployment (Maitray Only)

1. Verify Node / Forge CLI compatibility:
   - `@forge/cli@16.1.0` requires Node.js `^22.23.4 || ^24.22.1 || >=26.12.1`.
   - If running on Node.js `v24.15.0`, either upgrade Node.js to `>=24.22.1` (recommended) or invoke `@forge/cli@14.2.0` (`npx --yes @forge/cli@14.2.0 ...`, or close background Node processes and run `npm install -g @forge/cli@14.2.0`).

```powershell
forge --version
```

2. Authenticate with Atlassian:

```powershell
forge login
```

3. Build the Custom UI static bundle (`src/frontend/dist`) and register the app to obtain your real `app.id` in `manifest.yml`:

```powershell
npm run build
forge register
```

4. Validate the manifest, deploy to the development environment, and install into your Jira Cloud site:

```powershell
forge lint
forge deploy
forge install
```

5. For local live development with tunneling:

```powershell
forge tunnel
```

## 4. Team Branch Workflows

- **Anjali (`feature/ui`):** Own `src/frontend/**` and `tests/frontend/**`. The Forge Custom UI resource path in `manifest.yml` is `src/frontend/dist`. Use `src/frontend/src/api/forgeClient.ts` and shared contracts from `src/shared/`.
- **Satwik (`feature/data`):** Own `data/fixtures/**`, `tests/fixtures/**`, and `docs/dataset/**`. Match canonical types in `src/shared/types.ts`.
- **Maitray (`main`):** Owns `manifest.yml`, `package.json`, `src/shared/`, `src/engine/`, `src/backend/`, `src/rovo/`, and `tests/backend/`.

## 5. Known Limitations & Rovo Status

- **Forge CLI / Site Verification:** `@forge/cli` is not pre-installed in the automated build environment and no Atlassian API token/site login is configured. Consequently, `forge register`, `forge lint`, `forge deploy`, and `forge install` must be executed by Maitray with Atlassian credentials.
- **Rovo Entitlement:** `rovo:agent` (`partscope-change-analyst`) and three read-only `GET` `action` modules are declared in `manifest.yml` and backed by `src/rovo/`. Live Rovo workspace entitlement and chat invocation remain **unverified** until deployed to a Rovo-enabled Atlassian site. If Rovo is unavailable on the target site, the deterministic impact engine, Evidence Matrix, and Jira remediation workflow operate independently without disruption.
- **Dataset:** Backend currently ships an internal synthetic seed (`src/backend/fixtures/syntheticSeed.ts`) until Satwik's `feature/data` PR is merged into `main`.
