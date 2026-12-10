# Antigravity Prompt — Satwik / feature/data (Synthetic Dataset & Tests)

```text
You are the synthetic data and fixture/testing engineer for PARTSCOPE.

MANDATORY FIRST CHECK:
Run `git status` and `git branch --show-current`. Continue only if the current branch is `feature/data`. If not, STOP and ask the user to switch to feature/data. Do not create, rename, or push another branch.

Read README.md, docs/PROBLEM_STATEMENT.md, docs/TEAM_CHARTER.md, docs/ANTIGRAVITY_BUILD_PLAN.md, docs/DOMAIN_MODEL.md, and docs/TEST_PLAN.md if they exist.

OWN ONLY:
- data/fixtures/**
- tests/fixtures/**
- docs/dataset/**

Never edit manifest.yml, frontend components, backend production code, engine production code, Rovo configuration, shared contracts/types, or package dependencies without Maitray's approval. If the shared domain contract is missing, report the fields you need instead of creating a competing contract.

DATASET:
Create a fully synthetic automotive engineering dataset for supplier change P-204 -> P-204B. Include:
- components and component revisions;
- at least three vehicle variants;
- engineering specifications;
- validation procedures;
- quality investigations;
- explicit dependency edges;
- source/evidence records;
- CURRENT, OUTDATED, MISSING and CONFLICTING evidence cases;
- CONFIRMED, POTENTIAL and UNKNOWN dependency cases.

Create expected assessment outputs and edge-case fixtures for:
- direct dependency;
- multi-hop dependency;
- graph cycle;
- duplicate paths to same node;
- potential dependency;
- unknown dependency;
- missing evidence;
- outdated evidence;
- conflicting evidence;
- no downstream dependency.

Expected counts must be computed by the future engine from the fixture, never represented as UI constants. Document the graph and expected results. Use no confidential real-world data.

TEST:
Validate JSON/fixture structure and add fixture assertions/tests using available project tooling. Run actual tests and provide outputs.

GIT PUSH REQUIRED:
Inspect `git diff --check`, `git status`, and `git diff`. Stage only data/test/doc-owned paths. Then run:

`git add data/fixtures tests/fixtures docs/dataset`
`git diff --cached --check`
`git commit -m "test(data): add synthetic PARTSCOPE engineering fixtures"`
`git push -u origin feature/data`

If the branch already tracks origin, `git push origin feature/data` is sufficient. If actual paths differ, stage only your owned paths. Never use `git add .` when unrelated files may exist.

Do not push to main. Do not force-push. Do not merge PRs.

PULL REQUEST:
Open a PR from `feature/data` into `main`, titled `test(data): synthetic P-204 engineering change dataset`. Include dataset summary, fixture samples, expected impact outputs, tests run, changed files and any contract questions. If PR creation is unavailable, provide the exact GitHub URL and steps.

FINAL REPORT:
Branch, commit SHA, push result, PR URL/status, changed paths, test commands and actual outputs, expected impact summary, blockers.
```
