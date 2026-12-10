# PARTSCOPE — Google Antigravity Build Plan

## 1. Working Method

Use Antigravity as an agentic engineering environment with explicit task boundaries:

1. Open the cloned PARTSCOPE folder as the project workspace.
2. Confirm Git branch before every implementation task.
3. Start in **Plan** mode for architecture and first-stage analysis.
4. Require repository inspection and a file-by-file plan before changes.
5. Review the generated plan and diffs before accepting substantial edits.
6. Implement one bounded workstream at a time.
7. Run tests, typecheck, lint, build, and Forge validation commands that actually exist.
8. Commit and push only after inspecting `git diff` and `git status`.

Google Antigravity documents Plan execution mode, permission settings, diff/artifact review, and commands such as `/goal`, `/browser`, and `/grill-me`. Keep command execution on Request Review / default permissions for sensitive operations. Do not give agents blanket permission to push, deploy, rewrite branches, or change secrets without review.

## 2. MVP Architecture

```mermaid
flowchart TD
  J[Jira Cloud] --> UI[Forge Custom UI - React + TypeScript]
  UI --> R[Forge Resolver / Function Boundary]
  R --> C[Change Service]
  R --> I[Deterministic Impact Engine]
  R --> E[Evidence Service]
  R --> S[Forge Storage]
  I --> S
  E --> S
  R --> RV[Rovo Actions - read-only retrieval]
  RV --> AG[Rovo Engineering Change Analyst]
  R --> AP[Approval-gated Remediation Service]
  AP --> JR[Jira REST API - create linked tasks]
```

Use Forge-native app modules, functions/resolvers, storage, and Jira APIs. Do not add FastAPI, MongoDB, Neo4j, Kafka, or microservices for this time-boxed MVP. Confirm the actual Forge CLI template, manifest module keys, scopes, resolver conventions, and Rovo configuration using current official documentation. Never guess platform APIs.

## 3. Core Domain Model

- `EngineeringChange`: change reference, supplier, old component, proposed component, summary, status, timestamps.
- `ImpactNode`: component, vehicle variant, specification, validation procedure, or quality investigation.
- `Dependency`: directed source/target edge, relation type, classification, evidence IDs.
- `Evidence`: source reference, revision, status, review date.
- `Assessment`: change ID, findings, approval status, created Jira issue keys.
- `ImpactFinding`: affected entity, relationship path, classification, evidence references, rationale.
- `RemediationProposal`: candidate task, reason, linked findings, approval state, resulting Jira issue key.

Keep domain models separate from storage API models.

## 4. Resolver / Service Contracts

| Operation | Purpose | Side effect |
|---|---|---|
| `registerChange` | Validate and register change | Writes change |
| `getChange` | Read change | None |
| `analyzeChange` | Deterministic impact analysis | Writes assessment result |
| `getAssessment` | Read findings and evidence | None |
| `getEvidence` | Retrieve cited evidence | None |
| `proposeRemediation` | Build reviewable Jira task proposals | No Jira creation |
| `createRemediation` | Create approved Jira tasks | Jira issue creation, server-side approval check |

`createRemediation` must not trust a client-provided `approved: true` flag alone. Persist/verify approval state on the server, validate the approved proposal IDs, and prevent duplicate creation on retry.

## 5. Impact Engine Requirements

Use a typed adjacency list and breadth-first/depth-first traversal suitable for a small seeded graph. Track visited nodes to prevent cycles; deduplicate nodes reached by multiple paths; preserve relationship path, classification and evidence IDs. Do not silently treat potential/unknown edges as confirmed. LLM output is not the source of truth for graph reachability.

## 6. UI Screens

1. **Engineering Cockpit:** active changes, assessments, evidence gaps, recent Jira remediation; primary action to register a change.
2. **Change Registration:** supplier, change reference, old part, proposed part, summary.
3. **Impact Explorer:** dependency graph/list, affected variants and downstream records, classification labels.
4. **Evidence Matrix:** finding, source, revision, state, classification, review action.
5. **Decision Room:** Rovo investigation, evidence-backed findings, remediation proposals, approve/reject, created Jira links.

Required states: loading, empty, invalid input, no impact, missing/outdated/conflicting evidence, permission failure, API failure, Rovo unavailable, successful task creation.

## 7. Rovo Constraints

Start with read-only actions that retrieve existing PARTSCOPE assessment/evidence. The Rovo agent must use returned records only, cite source identifiers, preserve CONFIRMED/POTENTIAL/UNKNOWN, disclose missing/outdated/conflicting evidence, and state that it cannot approve engineering substitutions. Do not give the agent a shortcut to create Jira issues. User approval in the application triggers a separate backend remediation service.

Rovo availability, workspace configuration, product compatibility, and permission scopes must be verified in the actual Atlassian development site before it is treated as a critical path. If unavailable, do not fake the integration; retain the deterministic assessment and Jira workflow.

## 8. Team Workstreams

| Member | Branch | Deliverables |
|---|---|---|
| Maitray | `main` | Forge setup, manifest, shared TypeScript contracts, resolver layer, storage, graph/evidence services, Rovo, approval-gated Jira creation, integration/deploy |
| Anjali | `feature/ui` | Four/five frontend screens, component library, typed mock adapter, interaction states, frontend tests, screenshots |
| Satwik | `feature/data` | Synthetic P-204 dataset, dependencies/evidence, expected result file, edge-case fixtures, dataset docs and fixture tests |

File ownership is specified in `TEAM_CHARTER.md`. No shared-file edits from feature branches.

## 9. Five-Day Schedule (10–15 December)

| Day | Maitray | Anjali | Satwik |
|---|---|---|---|
| 10 Dec | Repo foundation, Forge login/scaffold, contracts | Screen layout and typed mock interface | Dataset schema and relationship catalogue |
| 11 Dec | Resolvers, change service, deterministic graph engine | Cockpit and registration | Synthetic dataset and expected outputs |
| 12 Dec | Evidence service/storage, integration | Impact explorer, evidence matrix, states | Edge-case fixtures and tests |
| 13 Dec | Rovo retrieval, proposals, approval-gated Jira creation | Decision room, integration polish | End-to-end fixture verification, failure cases |
| 14 Dec | Integration, permissions, deployment tests | UI bug fixes/screenshots | Regression and acceptance testing |
| 15 Dec | Release and Devpost submission | Demo support | Submission assets and test verification |

**Build freeze:** end of 14 December. Reserve 15 December for final deployment, clean installation verification, demo video, write-up, and submission. If Rovo is not working by 13 December, protect the core workflow and use the documented fallback.

## 10. Acceptance Tests

- Direct component-to-variant dependency
- Multi-hop dependency
- Cycle and duplicate-path handling
- Potential and unknown dependency classification
- Missing, outdated and conflicting evidence
- No downstream dependency
- Rovo action returns only retrieved records
- Agent preserves evidence status and uncertainty
- Proposal alone does not create Jira issue
- Rejecting proposal creates no issue
- Approving creates linked issue(s)
- Retry does not create duplicates
- Permission/API failure is shown without false success

## 11. Definition of Done

- Forge app installs in Jira development site.
- P-204 → P-204B workflow runs from registration to assessment.
- Impact figures are calculated from fixture data, not hardcoded.
- Every finding has evidence provenance or explicit unknown/missing state.
- Rovo uses retrieved assessment only, if enabled.
- Jira task creation is server-side, approval-gated, and idempotent.
- Tests and install steps are reproducible.
- No secrets or real confidential data are committed.
