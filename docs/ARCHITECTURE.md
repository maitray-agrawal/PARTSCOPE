# PARTSCOPE — Technical Architecture

## 1. Architectural Overview

PARTSCOPE is a **Forge-first Atlassian Jira Cloud application** for automotive engineering change-impact intelligence. All runtime components run inside Atlassian Forge (`nodejs22.x`) using TypeScript:

- **UI Host (`manifest.yml`):** Jira Cloud (`jira:projectPage` and `jira:globalPage`) serving a React 19 + TypeScript Forge Custom UI bundle (`src/frontend/dist`).
- **Backend Boundary (`src/index.ts` → `src/backend/resolvers/partscopeResolver.ts`):** Exposed via `@forge/resolver` and called from React exclusively through `@forge/bridge` (`invoke()`).
- **Deterministic Engine (`src/engine/`):** Adjacency-list path traversal (`ImpactEngine`), dataset integrity validation (`DependencyDatasetValidator`), and evidence evaluation (`EvidenceService`). Authoritative for reachability, classifications, and evidence states; never delegated to an LLM.
- **Domain Services & Repositories (`src/backend/`):**
  - Services: `ComponentService`, `ChangeService`, `AssessmentService`, `RemediationService`, `JiraIntegrationService`.
  - Repositories: `GraphRepository`, `ChangeRepository`, `AssessmentRepository`, `RemediationRepository` backed by `StorageAdapter` (`ForgeKvsAdapter` in production, `InMemoryStorageAdapter` in tests).
- **Read-Only Rovo Layer (`src/rovo/`):** `RovoIntegrationService` and three `GET` action handlers (`rovoGetAssessment`, `rovoGetEvidence`, `rovoGetRemediation`) backing agent `partscope-change-analyst`.

No external backend server, microservice, or external database is used.

---

## 2. System Component Diagram

```mermaid
flowchart TD
    Jira["Jira Cloud (jira:globalPage & jira:projectPage)"] --> UI["React + TypeScript Custom UI (src/frontend/dist)"]
    UI -->|"@forge/bridge invoke()"| Resolver["Forge Resolver (src/backend/resolvers/partscopeResolver.ts)"]
    UI -.->|"rovo.isEnabled() / rovo.open() / view.getContext()"| HostBridge["Jira Host Runtime"]

    Resolver --> ChangeSvc["ChangeService"]
    Resolver --> AssessmentSvc["AssessmentService"]
    Resolver --> RemediationSvc["RemediationService"]
    Resolver --> RovoSvc["RovoIntegrationService"]

    ChangeSvc --> CompSvc["ComponentService"]
    AssessmentSvc --> CompSvc
    AssessmentSvc --> ImpactEngine["ImpactEngine (Bounded BFS, MAX 100k states)"]
    AssessmentSvc --> EvidenceSvc["EvidenceService"]

    CompSvc --> GraphRepo["GraphRepository (DependencyDatasetValidator)"]
    ChangeSvc --> Repo["Change / Assessment / Remediation Repositories"]
    AssessmentSvc --> Repo
    RemediationSvc --> Repo
    Repo --> KVS["StorageAdapter (@forge/kvs / InMemoryStorageAdapter)"]

    RemediationSvc -->|"Verified approval + accountId match"| JiraSvc["JiraIntegrationService"]
    JiraSvc -->|"api.asUser().requestJira()"| JiraAPI["Jira REST API v3\nGET /project/{key}\nPOST /search/jql\nPOST /issue"]

    RovoAgent["Rovo Agent (partscope-change-analyst)"] -->|"3 GET actions only"| RovoActions["rovoActions.ts"]
    RovoActions --> RovoSvc
```

---

## 3. Data Flow & Trust Boundaries

1. **Dataset Validation Boundary (`GraphRepository` + `DependencyDatasetValidator`):**
   - Active dataset loads from Forge KVS (`dataset:active`) or falls back to `data/fixtures/p204-change-dataset.json`.
   - Validates unique node/edge/evidence IDs, valid enums, and edge endpoint existence before traversal; emits warnings without failing for unresolved evidence references (`EV-UNRESOLVED-701`) or cyclic dependencies.
2. **Component Integrity Boundary (`ComponentService`):**
   - Exact node ID takes precedence, followed by unambiguous case-insensitive ID/code match. Ambiguous matches fail with `CONFLICT`; non-`COMPONENT` targets fail with `VALIDATION_ERROR`; equal canonical IDs fail with `VALIDATION_ERROR`.
3. **Deterministic Graph & Epistemic Propagation (`ImpactEngine`):**
   - BFS traversal along sorted dependency edges (`MAX_TRAVERSAL_STATES = 100_000`; exceeding limit fails closed with `TRAVERSAL_LIMIT_EXCEEDED` and writes zero partial findings).
   - Weakest link governs a single path (`UNKNOWN > POTENTIAL > CONFIRMED`). Across multiple paths to the same node, an explicit `CONFIRMED` path establishes `CONFIRMED`; otherwise `POTENTIAL` beats `UNKNOWN`.
4. **Evidence Evaluation Boundary (`EvidenceService`):**
   - Precedence `CONFLICTING > MISSING > OUTDATED > CURRENT`. Unresolved references synthesize explicit `MISSING` records (`sourceReference: 'MISSING'`) rather than dropping warnings silently.
5. **Human Decision & Remediation Boundary (`RemediationService` + `JiraIntegrationService`):**
   - Caller identity (`accountId`) is read exclusively from Forge resolver `req.context.accountId`; payloads injecting server-managed fields (`accountId`, `approvedBy`, `approved`, `status`, `tasks`, `targetProjectKey`) are rejected with `VALIDATION_ERROR`.
   - `proposeRemediation` & `updateProposalProjectKey` verify target project accessibility via `GET /rest/api/3/project/{key}` (`read:jira-work`). Project changes are blocked (`CONFLICT`) after any task becomes `CREATED` or proposal becomes `REJECTED`.
   - `createRemediation` requires `proposal.approvedBy === callerAccountId`, searches `POST /rest/api/3/search/jql` by `partscope-task-<taskId>` before calling `POST /rest/api/3/issue`, and persists each created key immediately via `RemediationRepository.save()`.
6. **Rovo Privacy & Containment Boundary (`RovoIntegrationService` + `rovoActions.ts`):**
   - Strips `approvedBy`, `rejectedBy`, `rejectedAt`, `rejectionReason`, and raw proposal payloads.
   - Enforces `ROVO_MAX_PAYLOAD_BYTES` (5 MB) and read-only `actionVerb: GET` declarations.
   - Leaves live site availability detection strictly to the Jira runtime (`rovo.isEnabled()`).

---

## 4. Storage Key Schema (`@forge/kvs`)

| Key Pattern | Stored Entity | Writer |
|---|---|---|
| `dataset:active` | Custom active `DependencyDataset` | `GraphRepository` |
| `change:<changeId>` | `EngineeringChange` | `ChangeRepository` |
| `assessment:<changeId>` | `Assessment` | `AssessmentRepository` |
| `remediation:<proposalId>` | `RemediationProposal` | `RemediationRepository` (transact) |
| `remediation-by-change:<changeId>` | Latest `proposalId` index | `RemediationRepository` (transact) |
| `remediation-idempotency:<proposalId>:<key>` | `{ fingerprint, issueKeys }` | `RemediationRepository` (transact) |
