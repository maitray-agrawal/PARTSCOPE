# PARTSCOPE — Rovo Verification Log

**App:** `Partscope` (`ari:cloud:ecosystem::app/7b1ea5cb-2111-4071-9d7e-95794268dd2d`)
**Environment:** `development` (deployed **version `2.2.0`**, installation `7c060b98-a441-4594-bbc2-ab68b00f03b5`)
**Site:** `https://one-atlas-euxm.atlassian.net`
**`verifiedInSite` Flag:** `false` (retained until live workspace verification succeeds)

---

## 1. Unit & Handler Verification (`tests/backend/RovoIntegration.test.ts`)

| Scenario | Status | Verified Behavior |
|---|---|---|
| Affected vehicle variants, components, specs, quality investigations | **VERIFIED** | `affectedVehicleVariants` returns `VAR-EV-SEDAN`, `VAR-FLEET-VAN`, `VAR-HYBRID-SUV`; `affectedComponents` returns `COMP-H-410`; `relevantProceduresAndSpecs` returns `SPEC-HV-012`, `VAL-THERM-09`; `qualityInvestigations` returns `QI-2026-07`. |
| Classification preservation | **VERIFIED** | `CONFIRMED`, `POTENTIAL`, and `UNKNOWN` labels preserved across `allFindings`, `dependencyPaths`, and counts (`5` / `1` / `1`). |
| Evidence statuses & provenance | **VERIFIED** | `CURRENT` (`EV-BOM-101`, `PLM-EBOM-4410`), `OUTDATED` (`EV-OUTDATED-301`), `MISSING` (`EV-VAL-501`, `EV-MISSING-QI-2026-07` with `sourceReference: 'MISSING'`), and `CONFLICTING` (`EV-CONFLICT-401`) preserved. |
| Unknown `evidenceId` handling | **VERIFIED** | `getEvidence` returns `evidenceFound: false`, `evidence: []`, and explicit warning without fabricating records. |
| Read-only remediation & approval safety | **VERIFIED** | `getRemediation` and `getAssessment` expose read-only `remediationSummary` (`approvalRequired: true` when `PENDING_APPROVAL`) and never call `JiraClient.createIssue`. |
| Payload validation & routing | **VERIFIED** | Top-level `payload.changeId` and `payload.inputs` routing verified; `null`, `undefined`, array, primitive, empty/oversized `changeId`, invalid `evidenceId` type, missing assessment (`NOT_FOUND`), missing `context`, and storage failure return structured `ApiResponse` errors. |

## 2. Live Workspace Verification (`one-atlas-euxm.atlassian.net`)

- **Attempted check:** Browser automation targeted `https://one-atlas-euxm.atlassian.net/jira/apps/7b1ea5cb-2111-4071-9d7e-95794268dd2d/f4420521-4580-469d-b441-aa621c7655df`.
- **Result:** **BLOCKED / NOT TESTED** — Chrome DevTools MCP failed with `ENOENT: no such file or directory, open 'C:\Users\agraw\AppData\Local\Google\Chrome\User Data\DevToolsActivePort'` (Chrome remote debugging is not enabled in the host environment).
- **Status decision (Stage 8):** `RovoIntegrationService` retains `verifiedInSite: false`. Live Rovo tenant entitlement, `PARTSCOPE Change Analyst` agent discovery, and live chat invocation remain **NOT TESTED** pending Maitray's interactive browser verification on `one-atlas-euxm.atlassian.net`.
