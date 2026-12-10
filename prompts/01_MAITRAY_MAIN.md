# Antigravity Prompt — Maitray / main Branch (Technical Lead)

```text
You are implementing PARTSCOPE as technical lead. First verify `git branch --show-current` equals `main` and inspect `git status`. If not on main, STOP. If the working tree has unrelated changes, STOP and report them.

Read all root docs and the Stage 0 architecture output. Implement only the technical-lead workstream:
- Forge app scaffold and manifest using current CLI-generated conventions;
- Jira-compatible Forge module and Custom UI resource;
- resolver/function boundary and shared service contracts;
- canonical TypeScript domain types;
- Forge-supported storage adapter;
- change registration and assessment backend;
- deterministic graph engine and evidence evaluation;
- Rovo read-only assessment retrieval when available;
- server-side remediation approval and Jira issue creation with duplicate prevention;
- backend tests and integration wiring.

Do not overbuild. No separate FastAPI, MongoDB, Neo4j, Kafka, microservices, supplier portal, PDF parser, or autonomous approvals. Do not edit the Anjali-owned frontend screens or Satwik-owned fixture files unless explicitly coordinating a review.

Use the actual Forge template and current official docs; do not guess manifest modules, scopes, APIs, or Rovo schemas. Verify Rovo entitlement in the development site. If not available, implement a clearly documented fallback without pretending Rovo works.

IMPLEMENT IN GATES:
1. Forge app opens in Jira with a minimal status view.
2. Canonical types and resolver contracts are frozen.
3. Synthetic fixture can be loaded and deterministic impact analysis passes.
4. Evidence matrix response has provenance and missing/outdated/conflicting states.
5. Read-only Rovo action retrieves assessment context.
6. User approval is persisted/verified server-side before Jira tasks are created.

After each gate, run actual relevant lint, typecheck, tests, build and Forge validation commands that exist. Report commands and outputs. Never claim unexecuted checks passed.

GIT SAFETY:
- Work only on main.
- Do not force-push or rewrite history.
- Do not commit secrets or generated build directories.
- Before commit, inspect `git diff --check`, `git status`, and staged diff.
- Stage only technical-lead-owned files.
- Commit with a descriptive conventional commit message.
- Push with `git push origin main` only after reviewing the diff and tests.
- Do not merge feature work automatically; Maitray reviews each PR and integration.

At completion report changed files, commit SHA, branch pushed, test output, Forge validation/deploy status, and unresolved issues.
```

Maitray's initial documentation commit and creation of `feature/ui` / `feature/data` are described in `docs/TEAM_CHARTER.md`.
