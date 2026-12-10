# PARTSCOPE — Team Charter & GitHub Collaboration Contract

Repository: https://github.com/maitray-agrawal/PARTSCOPE  
Default/integration branch: `main`  
Feature branches: `feature/ui`, `feature/data`

## 1. Team Responsibilities

| Member | Branch | Primary ownership | Must not modify |
|---|---|---|---|
| **Maitray (technical lead)** | `main` | Forge app, manifest, shared contracts, backend, graph/evidence engines, Rovo, Jira actions, integration and deployment | Frontend-owned screen implementation except integration fixes |
| **Anjali** | `feature/ui` | React/TypeScript UI, design system, screens, frontend state, mock service adapter, frontend tests | `manifest.yml`, backend, storage, impact engine, shared contracts |
| **Satwik** | `feature/data` | Synthetic data, fixture definitions, expected impact outputs, dataset docs, fixture/acceptance test cases | `manifest.yml`, frontend components, backend production implementation, shared contracts |

**One owner per file.** Shared contracts are owned by Maitray. Other members propose changes in a PR comment; they do not independently edit the contract files.

## 2. File Ownership

Adapt paths if the actual Forge scaffold differs, but preserve ownership.

```text
PARTSCOPE/
├── manifest.yml                 # MAITRAY ONLY
├── package.json                 # MAITRAY owns; coordinate dependency changes
├── src/
│   ├── frontend/                 # ANJALI ONLY
│   ├── backend/                  # MAITRAY ONLY
│   ├── engine/                   # MAITRAY ONLY
│   ├── rovo/                     # MAITRAY ONLY
│   └── shared/                   # MAITRAY owns; proposals via PR comments
├── data/fixtures/                # SATWIK ONLY
├── tests/
│   ├── frontend/                 # ANJALI ONLY
│   ├── fixtures/                 # SATWIK ONLY
│   └── backend/                  # MAITRAY ONLY
└── docs/
    ├── product/                  # MAITRAY owns canonical product docs
    └── dataset/                  # SATWIK ONLY
```

## 3. Canonical Contracts

Maitray creates and owns TypeScript definitions for:

- `EngineeringChange`
- `ImpactNode`
- `Dependency`
- `Evidence`
- `Assessment`
- `ImpactFinding`
- `RemediationProposal`

Relationship classifications: `CONFIRMED`, `POTENTIAL`, `UNKNOWN`.  
Evidence states: `CURRENT`, `OUTDATED`, `MISSING`, `CONFLICTING`.

The frontend uses typed mocks that match the contract. The data member supplies fixtures and expected outputs matching the same contract. No one invents alternative field names or status values.

## 4. Git Rules

- No feature member pushes directly to `main`.
- Anjali commits only to `feature/ui`.
- Satwik commits only to `feature/data`.
- All feature work is submitted through a pull request targeting `main`.
- Maitray reviews and merges PRs.
- No force-push, branch deletion, or history rewrite during the sprint.
- No secrets, `.env`, tokens, private keys, or personal credentials in Git.
- PRs must be small, focused, and include changed files, tests run, screenshots or fixture examples, and unresolved questions.
- Never use `git add .` if unrelated files may be present; stage only owned paths.

## 5. Maitray — Initial Repository Setup

The GitHub repository is currently an **empty repository** with default branch `main`. Clone it, copy this starter kit's contents into the clone, then make the first commit.

```powershell
git clone https://github.com/maitray-agrawal/PARTSCOPE.git
cd PARTSCOPE
# Copy README.md, docs/, and prompts/ from the starter kit into this folder.
git status
git branch --show-current
# The empty clone should be on its unborn main branch. If it is not, switch/create main safely.
git add README.md docs prompts
git diff --cached --check
git commit -m "docs: establish PARTSCOPE product and team foundation"
git push -u origin main
```

If `git branch --show-current` is not `main`, switch to the correct main branch before the first commit. Do not create a second root history if GitHub's branch has already received a commit.

Create the two feature branches after the first `main` commit has been pushed:

```powershell
git switch -c feature/ui
git push -u origin feature/ui
git switch main
git switch -c feature/data
git push -u origin feature/data
git switch main
```

These branch-creation commands are run once by Maitray. Do not have the other members independently create branches with different histories.

## 6. Anjali — Clone and Start

Only after Maitray pushes `feature/ui`:

```powershell
git clone https://github.com/maitray-agrawal/PARTSCOPE.git
cd PARTSCOPE
git fetch origin
git switch --track origin/feature/ui
git branch --show-current
```

Expected branch: `feature/ui`.

## 7. Satwik — Clone and Start

Only after Maitray pushes `feature/data`:

```powershell
git clone https://github.com/maitray-agrawal/PARTSCOPE.git
cd PARTSCOPE
git fetch origin
git switch --track origin/feature/data
git branch --show-current
```

Expected branch: `feature/data`.

## 8. Daily Commit and Push

Anjali:

```powershell
git switch feature/ui
git pull --ff-only origin feature/ui
git status
# Make changes only in frontend-owned files.
git add src/frontend tests/frontend
git diff --cached --check
git commit -m "feat(ui): implement PARTSCOPE assessment screens"
git push origin feature/ui
```

Satwik:

```powershell
git switch feature/data
git pull --ff-only origin feature/data
git status
# Make changes only in fixture/data-owned files.
git add data/fixtures tests/fixtures docs/dataset
git diff --cached --check
git commit -m "test(data): add synthetic engineering change fixtures"
git push origin feature/data
```

If the scaffold uses different paths, stage only the actual owned files. If the branch is not tracking its remote yet, use `git push -u origin <branch>` for the first push.

## 9. Pull Request Process

Create a PR with:
- Base: `main`
- Head: `feature/ui` or `feature/data`
- Summary and reason for changes
- Exact changed-file list
- Commands/tests actually run and results
- UI screenshots (Anjali) or fixture samples/expected output (Satwik)
- Known limitations and questions

Maitray reviews the file boundary, contracts, tests, and security, then merges. After each merge, Maitray updates local `main` and runs integration checks.

## 10. Sync a Feature Branch After a Main Merge

```powershell
git switch feature/ui  # or feature/data
git fetch origin
git merge origin/main
# Resolve conflicts only in files you own.
git push origin feature/ui  # or feature/data
```

Prefer merge over rebase for shared sprint branches. Do not force-push.

## 11. Integration Order

1. Maitray pushes the product docs, Forge scaffold, canonical shared types, and resolver contracts to `main`.
2. Satwik pushes fixture PR; Maitray reviews and merges it.
3. Maitray implements deterministic engine/backend against the fixtures.
4. Anjali pushes UI PR using typed mocks that match the contracts; Maitray reviews and merges it.
5. Maitray wires frontend service calls to Forge resolvers and implements Rovo/Jira actions.
6. All members test the same end-to-end P-204 → P-204B workflow.

## 12. Done Means

A task is complete only when it stays within ownership, matches canonical contracts, has actual test/verification evidence, contains no secrets, is committed and pushed to the correct branch, and is submitted as a PR to `main`.
