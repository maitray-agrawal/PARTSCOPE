# PARTSCOPE — Repository Setup, Three-Member Plan & Antigravity Prompts

## Verified repository state

Repository: https://github.com/maitray-agrawal/PARTSCOPE  
Visibility: Public  
Default branch: `main`  
Initial state inspected: empty repository, zero commits, no branches.

The connected GitHub integration allowed repository inspection but rejected content writes with HTTP 403. Therefore this starter kit is prepared locally for you to commit. It does not claim that files or branches were pushed by the assistant.

## Product in one minute

PARTSCOPE is an Atlassian Forge application for evidence-backed automotive engineering change-impact assessment. Its core workflow is: register supplier component change P-204 → P-204B, calculate downstream impact deterministically, inspect evidence gaps, ask Rovo to explain retrieved findings, propose Jira remediation tasks, and create tasks only after explicit human approval.

Its core differentiator is not chat. It is deterministic dependency propagation with evidence provenance and explicit uncertainty labels.

## Team model

- **Maitray — `main`:** Forge foundation, manifest, shared contracts, backend, graph/evidence engines, Rovo, approval-gated Jira actions, integration and deployment.
- **Anjali — `feature/ui`:** React/TypeScript UI, screens, styles, state, frontend tests.
- **Satwik — `feature/data`:** synthetic data, fixtures, expected impact outputs, dataset docs, fixture tests.

The detailed ownership and Git procedure are in `docs/TEAM_CHARTER.md`.

## First local setup

1. Download and extract `PARTSCOPE_REPO_STARTER.zip`.
2. Clone the empty repository.
3. Copy the starter kit's `README.md`, `docs/`, and `prompts/` into the cloned folder.
4. Commit and push the first `main` commit.
5. Create and push `feature/ui` and `feature/data` from that main commit.
6. Only then ask Anjali and Satwik to clone their respective branches.

Commands:

```powershell
git clone https://github.com/maitray-agrawal/PARTSCOPE.git
cd PARTSCOPE
# Copy README.md, docs/, and prompts/ from extracted starter kit into this directory.
git status
git branch --show-current
git add README.md docs prompts
git diff --cached --check
git commit -m "docs: establish PARTSCOPE product and team foundation"
git push -u origin main

# Create both branches once, as the technical lead:
git switch -c feature/ui
git push -u origin feature/ui
git switch main
git switch -c feature/data
git push -u origin feature/data
git switch main
```

If `main` already has a commit by the time you run this, use `git switch main` and `git pull --ff-only origin main` rather than creating an orphan history.

## Antigravity sequence

1. Maitray opens the repo on `main` and runs `prompts/00_INITIAL_STAGE.md` in Plan mode. It must stop without product code.
2. Maitray reviews architecture, current Forge CLI docs, contracts, and exact file ownership.
3. Maitray runs `prompts/01_MAITRAY_MAIN.md` on main for the Forge scaffold and backend gates.
4. Anjali opens a clone on `feature/ui` and uses `prompts/02_ANJALI_UI.md`.
5. Satwik opens a clone on `feature/data` and uses `prompts/03_SATWIK_DATA.md`.
6. Each member commits and pushes only their branch; each opens a PR to main.
7. Maitray reviews and merges, then runs integration checks.

Use Antigravity Plan mode for Stage 0. Review diffs and commands. Keep Request Review/default permission settings for deployments, Git operations, package installs, and other sensitive operations. Google documents Plan mode, permission controls, command execution and diff review. See the official links in the build plan.

## Prompt files

- `prompts/00_INITIAL_STAGE.md` — repo audit, architecture, contracts and plan; no code, no push.
- `prompts/01_MAITRAY_MAIN.md` — technical lead implementation on main.
- `prompts/02_ANJALI_UI.md` — isolated frontend work plus commit/push/PR instructions.
- `prompts/03_SATWIK_DATA.md` — isolated dataset/testing work plus commit/push/PR instructions.

## Timebox

- 10 Dec: repository foundation, Forge environment, contracts.
- 11 Dec: graph engine and synthetic fixtures.
- 12 Dec: evidence service and impact UI.
- 13 Dec: Rovo read-only investigation and Jira remediation gate.
- 14 Dec: integration, regression, clean installation test.
- 15 Dec: final deployment, demo video, Devpost submission.

Freeze feature development by end of 14 December. The 15th is for verification and submission.
