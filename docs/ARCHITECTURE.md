# PARTSCOPE — Architecture

## 1. Architectural Overview

PARTSCOPE is a **Forge-first Atlassian Jira Cloud application** for automotive engineering change-impact intelligence. All runtime components run inside Atlassian Forge using TypeScript:

- **UI Host:** Jira Cloud (`jira:projectPage` and `jira:globalPage`) serving a Forge Custom UI React + TypeScript bundle (`src/frontend/dist`).
- **Backend Boundary:** Forge Resolver (`src/index.ts` → `src/backend/resolvers/partscopeResolver.ts`) invoked via `@forge/bridge` `invoke()`.
- **Deterministic Engine (`src/engine/`):** Adjacency-list graph traversal (`ImpactEngine`) and evidence gap evaluator (`EvidenceService`). Authoritative for reachability, classifications, and evidence status; never delegated to an LLM.
- **Domain Services & Repositories (`src/backend/`):** Strict separation between domain orchestration (`ChangeService`, `ComponentService`, `AssessmentService`, `RemediationService`, `JiraIntegrationService`) and persistence (`StorageAdapter` backed by `@forge/kvs` in production and `InMemoryStorageAdapter` in unit tests).
- **Contextual AI Layer (`src/rovo/`):** Read-only `rovo:agent` (`partscope-change-analyst`) with three `GET` `action` modules (`get-assessment-context`, `get-evidence-details`, `get-remediation-summary`) grounded strictly in persisted assessment records.

No external FastAPI server, MongoDB, Neo4j, Kafka, or microservice cluster is used.

## 2. System Component Diagram

```mermaid
flowchart TD
    Jira["Jira Cloud (Project & Global Page)"] --> UI["Forge Custom UI (React + TypeScript)"]
    UI -->|"@forge/bridge invoke()"| Resolver["Forge Resolver Boundary (src/index.ts)"]
    Resolver --> ChangeSvc["ChangeService"]
    Resolver --> AssessmentSvc["AssessmentService"]
    Resolver --> EvidenceSvc["EvidenceService"]
    Resolver --> RemediationSvc["RemediationService"]
    Resolver --> RovoSvc["RovoIntegrationService"]

    AssessmentSvc --> ImpactEngine["ImpactEngine (Deterministic BFS Adjacency List)"]
    AssessmentSvc --> ComponentSvc["ComponentService (Dataset / Fixtures)"]
    AssessmentSvc --> EvidenceSvc

    ChangeSvc --> Repo["Repositories (Change / Assessment / Remediation)"]
    AssessmentSvc --> Repo
    RemediationSvc --> Repo
    Repo --> Storage["StorageAdapter (@forge/kvs / InMemory)"]

    RemediationSvc -->|"Server-side approval verified"| JiraSvc["JiraIntegrationService"]
    JiraSvc -->|"api.asUser().requestJira(POST /rest/api/3/issue)"| JiraAPI["Jira REST API v3"]

    RovoAgent["Rovo Agent (partscope-change-analyst)"] -->|"GET Actions"| RovoHandlers["Rovo Action Handlers"]
    RovoHandlers --> AssessmentSvc
    RovoHandlers --> EvidenceSvc
    RovoHandlers --> RemediationSvc
```

## 3. End-to-End Sequence Flow

```mermaid
sequenceDiagram
    actor Engineer
    participant UI as Custom UI (React)
    participant Res as Forge Resolver
    participant Eng as ImpactEngine & EvidenceService
    participant KVS as Forge Storage (@forge/kvs)
    participant Rovo as Rovo Agent (Read-Only)
    participant Jira as Jira REST API v3

    Engineer->>UI: Register supplier change (P-204 -> P-204B)
    UI->>Res: invoke("registerChange", payload)
    Res->>KVS: Persist EngineeringChange (DRAFT)
    Res-->>UI: EngineeringChange

    Engineer->>UI: Run Impact Analysis
    UI->>Res: invoke("analyzeChange", { changeId })
    Res->>Eng: Traverse dependency graph from P-204
    Eng-->>Res: Findings + Evidence gaps + Summary counts
    Res->>KVS: Persist Assessment + Update Change (ANALYZED)
    Res-->>UI: Assessment

    Engineer->>Rovo: Ask about affected variants & evidence gaps
    Rovo->>Res: GET action get-assessment-context / get-evidence-details
    Res->>KVS: Read persisted Assessment & Evidence
    Res-->>Rovo: Grounded findings (read-only)
    Rovo-->>Engineer: Explanation citing source IDs & uncertainty labels

    Engineer->>UI: Generate Remediation Proposals
    UI->>Res: invoke("proposeRemediation", { changeId, targetProjectKey })
    Res->>KVS: Persist RemediationProposal (PENDING_APPROVAL)
    Res-->>UI: Proposed tasks (no Jira issues created)

    Engineer->>UI: Explicitly Approve selected tasks
    UI->>Res: invoke("recordRemediationDecision", { decision: "APPROVE", approvedTaskIds })
    Res->>KVS: Persist server-side approval (accountId + timestamp)

    Engineer->>UI: Create Approved Jira Tasks
    UI->>Res: invoke("createRemediation", { changeId, proposalId, taskIds })
    Res->>KVS: Verify server-side approval & check idempotency
    Res->>Jira: POST /rest/api/3/issue (per uncreated approved task)
    Jira-->>Res: Created Issue Keys (e.g. ENG-101)
    Res->>KVS: Persist jiraIssueKey & update Assessment/Change
    Res-->>UI: Created issue keys & URLs
```

## 4. Security & Governance Boundaries

1. **Least-Privilege Scopes (`manifest.yml`):**
   - `storage:app` — access to `@forge/kvs` application-scoped key-value store.
   - `read:jira-work` — read project/issue context in Jira.
   - `write:jira-work` — create approved remediation tasks via Jira REST API v3.
2. **Server-Side Approval Gate:** `createRemediation` ignores any client-supplied approval boolean. It reads the persisted `RemediationProposal` from `@forge/kvs`, verifies `status === 'APPROVED'` (or `'PARTIALLY_CREATED'` for retries) and task `approvalState === 'APPROVED'`, and verifies `approvedBy` was recorded by a prior server-side `recordRemediationDecision` call using Forge `context.accountId`.
3. **Idempotent Jira Creation:** Each `RemediationTask` persists its `jiraIssueKey` immediately upon creation. Retrying `createRemediation` skips tasks with `approvalState === 'CREATED'` and a non-null `jiraIssueKey`, preventing duplicate Jira issues.
4. **Rovo Containment:** Rovo actions are strictly `actionVerb: GET`. Rovo has zero write or Jira-creation actions and receives deterministic assessment data accompanied by explicit guardrails.

## 5. Git Branch & Team Ownership

```mermaid
flowchart LR
    Main["main (Maitray: manifest, contracts, backend, engine, rovo, integration)"]
    UI["feature/ui (Anjali: src/frontend/**, tests/frontend/**)"]
    Data["feature/data (Satwik: data/fixtures/**, tests/fixtures/**, docs/dataset/**)"]

    Main -->|"Branch created from initial main"| UI
    Main -->|"Branch created from initial main"| Data
    UI -->|"PR to main (Maitray reviews & merges)"| Main
    Data -->|"PR to main (Maitray reviews & merges)"| Main
```

- **Custom UI Scaffold Path:** `src/frontend/` (compiled static bundle output at `src/frontend/dist`, referenced by `manifest.yml` `resources.main.path`).
- **Shared Contracts:** `src/shared/types.ts`, `src/shared/api.ts`, `src/shared/constants.ts`. Owned by Maitray; Anjali and Satwik consume these types without creating competing definitions.
