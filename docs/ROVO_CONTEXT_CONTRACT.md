# PARTSCOPE — Rovo Context & Action Contract

**Agent Key:** `partscope-change-analyst`
**Agent Name:** `PARTSCOPE Change Analyst`
**Manifest:** [`manifest.yml`](../manifest.yml)
**Implementation:** [`src/rovo/RovoIntegrationService.ts`](../src/rovo/RovoIntegrationService.ts), [`src/rovo/rovoActions.ts`](../src/rovo/rovoActions.ts), [`src/shared/api.ts`](../src/shared/api.ts)

---

## 1. Agent Prompt Contract

The `rovo:agent` prompt in `manifest.yml` instructs `PARTSCOPE Change Analyst` to use ONLY records returned by its three read-only `GET` actions and format responses with 12 explicit sections:
1. Engineering change summary
2. Affected vehicle variants
3. Affected components and assemblies
4. Engineering specifications requiring review
5. Validation procedures requiring review
6. Open quality investigations
7. Confirmed dependencies (`CONFIRMED`)
8. Potential dependencies (`POTENTIAL`)
9. Unknown dependencies (`UNKNOWN`)
10. Missing, outdated, and conflicting evidence (with evidence IDs and source references)
11. Proposed review actions (read-only remediation summary)
12. Explicit limitations

### Non-Negotiable Agent Guardrails
- Cite exact node IDs, codes, and evidence source references.
- Never invent source records or fabricate evidence.
- Never promote `POTENTIAL` or `UNKNOWN` to `CONFIRMED`.
- Never infer safety certification or declare a component substitution approved.
- Never create Jira issues or bypass the server-side PARTSCOPE human approval gate.

---

## 2. Action Input & Output Contracts

All three Forge `action` modules use `actionVerb: GET` and dedicated exported handlers in [`src/index.ts`](../src/index.ts).

| Action Key | Handler Export | Inputs (`payload`) | Output (`ApiResponse<T>`) |
|---|---|---|---|
| `get-assessment-context` | `index.rovoGetAssessment` | `changeId: string` (required) | `ApiResponse<RovoContextInvestigation>` |
| `get-evidence-details` | `index.rovoGetEvidence` | `changeId: string` (required), `evidenceId?: string` | `ApiResponse<RovoEvidenceActionResponse>` |
| `get-remediation-summary` | `index.rovoGetRemediation` | `changeId: string` (required) | `ApiResponse<RovoRemediationActionResponse>` |

Action handlers accept Forge's official top-level `payload` inputs (`payload.changeId`, `payload.evidenceId`) as well as `payload.inputs` wrappers for compatibility, and operate safely even when `context` is omitted. User account identifiers supplied inside `payload` are ignored and never trusted as authorization identity.

---

## 3. Privacy Minimization & Sanitized Remediation Projection

Rovo responses intentionally strip reviewer account identifiers and internal-only proposal metadata:
- `RovoRemediationSummary` exposes ONLY: `proposalId`, `status`, `approvalRequired`, `taskCount`, `createdJiraIssueKeys`, and sanitized `tasks[]` (`id`, `title`, `approvalState`, `classification`, `jiraIssueKey`, optional `jiraIssueUrl`).
- `approvedBy`, `approvedAt`, `rejectedBy`, `rejectedAt`, `rejectionReason`, and raw internal `RemediationProposal` objects (`assessmentId`, `description`, `targetProjectKey`, `lastError`) are **excluded** from all Rovo responses.
- `RovoRemediationActionResponse` returns `{ changeId, remediationSummary, guardrails }` — never the internal `RemediationProposal` entity.

### `approvalRequired` Proposal-State Table
- `DRAFT`: `true` (awaiting human submission/approval)
- `PENDING_APPROVAL`: `true` (awaiting reviewer approval)
- `APPROVED`: `false` (server-side human approval recorded)
- `REJECTED`: `false` (terminal rejection; no pending approval awaited and creation blocked)
- `PARTIALLY_CREATED`: `false` (server approval recorded; partial Jira creation in progress)
- `CREATED`: `false` (all approved tasks created)
- `FAILED`: `false` when prior server approval remains valid for retry (`approvedBy` persisted); `true` otherwise

Each task preserves its individual `approvalState` (`PROPOSED`, `APPROVED`, `REJECTED`, `CREATED`, `FAILED`) independently of the overall proposal `status`.

---

## 4. `RovoContextInvestigation` Structure

Returned by `get-assessment-context` (`rovoGetAssessment`) and resolver `investigateWithRovo`:

- `available`: `boolean` (`true`)
- `manifestConfigured`: `boolean` (`true`)
- `runtimeAvailabilityMode`: `'JIRA_RUNTIME_BRIDGE'`
- `statusMessage`: `string`
- `changeId`: `string`
- `summary`: `string`
- `confirmedFindingsCount` / `potentialFindingsCount` / `unknownFindingsCount`: `number` (computed from persisted `Assessment.summaryCounts`)
- `affectedVehicleVariants`: `RovoFindingView[]` (`type === 'VEHICLE_VARIANT'`)
- `affectedComponents`: `RovoFindingView[]` (`type === 'COMPONENT'`)
- `relevantProceduresAndSpecs`: `RovoFindingView[]` (`type === 'SPECIFICATION' | 'VALIDATION_PROCEDURE'`)
- `qualityInvestigations`: `RovoFindingView[]` (`type === 'QUALITY_INVESTIGATION'`)
- `allFindings`: complete normalized `RovoFindingView[]` preserving `findingId`, `nodeId`, `code`, `name`, `type`, `classification`, `depth`, `relationshipPath`, `edgeIds`, `alternatePathCount`, `evidenceIds`, `evidenceReferences`, `evidenceStatus`
- `evidenceGaps`: non-`CURRENT` `RovoEvidenceRecord[]` (`OUTDATED`, `MISSING`, `CONFLICTING`)
- `evidenceSources`: normalized `RovoEvidenceRecord[]` of all cited assessment evidence
- `dependencyPaths`: `RovoDependencyPathView[]`
- `assessmentWarnings`: `string[]`
- `remediationSummary`: sanitized `RovoRemediationSummary | null`
- `guardrails`: `ROVO_GUARDRAILS`

---

## 5. Evidence Provenance, Security & Payload Size

- **Evidence provenance:** Every `RovoFindingView.evidenceReferences` entry resolves `evidenceId` against persisted `Assessment.evidence` (`"<id>:<sourceReference> (<status>)"` or `"<id>:MISSING"`). Missing evidence remains explicitly marked `sourceReference: "MISSING"` and `status: "MISSING"`.
- **Security:** Actions are strictly `GET` read-only. They have no reference to `JiraIntegrationService.createIssue` or `RemediationService.recordDecision`/`createRemediation`.
- **Payload size limit:** Atlassian Forge Rovo action payloads are limited to **5 MB**. `rovoActions.ts` normalizes finding and evidence structures and enforces `ROVO_MAX_PAYLOAD_BYTES = 5 * 1024 * 1024` via `Buffer.byteLength`.
