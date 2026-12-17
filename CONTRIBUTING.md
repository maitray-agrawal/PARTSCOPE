# Contributing to PARTSCOPE

Thank you for your interest in contributing to PARTSCOPE.

## Repository Scope

Keep changes focused, well-tested, and clean:

- Do **not** commit `node_modules/`, build outputs (`dist/`, `src/frontend/dist/`), `coverage/`, local `.env` files, personal tokens, signed Forge installation URLs, or large media recordings.
- Keep all demonstration and test datasets strictly synthetic (`data/fixtures/`).

## Prerequisites

- Node.js 22.x LTS or 24.x (CI targets Node `24.22.1`)
- npm 10+
- Atlassian Forge CLI (`@forge/cli@16.1.0`) for `forge lint` and Forge site deployments

## Local Setup

```powershell
npm install
npm --prefix src/frontend install
```

## Verification Checks

Run all checks locally before opening a pull request:

```powershell
npm run typecheck
npm run typecheck:ui
npm run lint
npm test -- --coverage
npm run build
forge lint   # Requires local Forge CLI authentication
```

## Pull Request Guidelines

- Branch cleanly from `main`; avoid committing unrelated formatting changes or generated logs.
- Update relevant tests under `tests/` and concise documentation under `docs/` when behavior or contracts change.
- Fill out `.github/pull_request_template.md` accurately using only observed verification results.
