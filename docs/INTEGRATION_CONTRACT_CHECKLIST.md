# PARTSCOPE — Frontend / Backend Integration Contract Checklist

**Canonical Sources:**
- [`src/shared/constants.ts`](../src/shared/constants.ts) (`RESOLVER_OPERATIONS`)
- [`src/shared/api.ts`](../src/shared/api.ts) (`ApiResponse<T>` and request/response DTOs)
- [`src/frontend/src/api/forgeClient.ts`](../src/frontend/src/api/forgeClient.ts) (`partscopeApi`)
- [`src/backend/resolvers/partscopeResolver.ts`](../src/backend/resolvers/partscopeResolver.ts)

---

## 1. Operation Mapping Matrix

All operations return `ApiResponse<T>`: `{ ok: true, data: T } | { ok: false, error: { code, message, details? } }`.

| `RESOLVER_OPERATIONS` Key | Operation String | Request Shape | Response `data` Type | User Context (`req.context.accountId`) |
|---|---|---|---|---|
| `GET_HEALTH` | `getHealth` | `{}` | `AppHealthResponse` (with dataset diagnostics) | Optional |
| `REGISTER_CHANGE` | `registerChange` | `RegisterChangeRequest` | `RegisterChangeResponse` | Optional (recorded as `createdBy`) |
| `GET_CHANGE` | `getChange` | `{ changeId: string }` | `GetChangeResponse` | Optional |
| `LIST_CHANGES` | `listChanges` | `{}` | `ListChangesResponse` | Optional |
| `ANALYZE_CHANGE` | `analyzeChange` | `{ changeId: string }` | `AnalyzeChangeResponse` | Optional |
| `GET_ASSESSMENT` | `getAssessment` | `{ changeId: string }` | `GetAssessmentResponse` | Optional |
| `GET_EVIDENCE` | `getEvidence` | `{ changeId: string, evidenceIds?: string[] }` | `GetEvidenceResponse` | Optional |
| `PROPOSE_REMEDIATION` | `proposeRemediation` | `{ changeId: string, targetProjectKey: string }` | `ProposeRemediationResponse` | Optional |
| `RECORD_REMEDIATION_DECISION` | `recordRemediationDecision` | `RecordRemediationDecisionRequest` | `RecordRemediationDecisionResponse` | **Required** (`PERMISSION_DENIED` if absent) |
| `CREATE_REMEDIATION` | `createRemediation` | `CreateRemediationRequest` | `CreateRemediationResponse` | **Required** (must match `approvedBy`) |
| `INVESTIGATE_WITH_ROVO` | `investigateWithRovo` | `{ changeId: string }` | `RovoContextInvestigation` | Optional |

---

## 2. Error Codes

`VALIDATION_ERROR`, `NOT_FOUND`, `APPROVAL_REQUIRED`, `PERMISSION_DENIED`, `JIRA_API_ERROR`, `STORAGE_ERROR`, `CONFLICT`, `ROVO_UNAVAILABLE`, `INTERNAL_ERROR`.

---

## 3. Responsibilities Split

### Frontend (`feature/ui` — Anjali)
- Call `partscopeApi` in `src/frontend/src/api/forgeClient.ts` (never call Jira REST endpoints directly from the browser).
- Handle `res.ok === false` and render `res.error.code` / `res.error.message` cleanly (including `CONFLICT` on `proposeRemediation`, `APPROVAL_REQUIRED` before decision, `PERMISSION_DENIED`, and `JIRA_API_ERROR`).
- In Decision Room: pass `'APPROVE'` or `'REJECT'` explicitly; pass a **non-empty** `approvedTaskIds` array when selecting tasks (or omit `approvedTaskIds` to approve all tasks). Never pass `approved`, `approvedBy`, `accountId`, or server-managed fields.
- Independently check Forge `rovo.isEnabled()` via `@forge/bridge` on the UI side when deciding whether to launch Rovo chat.

### Backend (`main` — Maitray)
- Validate all payload shapes, string lengths, and disallowed server-managed overrides (`VALIDATION_ERROR`).
- Validate both `oldComponentId` and `proposedComponentId` against the active dataset at both `registerChange` and `analyzeChange` time: resolve by ID or code, require `node.type === 'COMPONENT'` (`NOT_FOUND` if missing, `VALIDATION_ERROR` if non-`COMPONENT` or same canonical ID).
- Derive `accountId` exclusively from Forge `req.context.accountId`, and never expose reviewer account IDs in Rovo responses.
- Compute `RovoRemediationSummary.approvalRequired` deterministically (`true` for `DRAFT` / `PENDING_APPROVAL` / `FAILED` without `approvedBy`; `false` for `APPROVED` / `REJECTED` / `PARTIALLY_CREATED` / `CREATED` / `FAILED` with `approvedBy`).
- Enforce server-side approval state transitions, caller authorization (`proposal.approvedBy === callerAccountId`), atomic KVS proposal/index writes, and per-task Jira persistence + idempotency.
- Expose live dataset validation diagnostics in `getHealth` without mutating stored datasets.
