# Security Policy

## Reporting a Vulnerability

If you discover a security issue in PARTSCOPE, please report it privately rather than opening a public GitHub issue or pull request.

- Open a private security advisory through GitHub Security Advisories on `maitray-agrawal/PARTSCOPE`, or contact the repository maintainer directly.
- Include reproduction steps, affected component/module paths, and potential impact.

Do **not** include Atlassian API tokens (`FORGE_API_TOKEN`), email credentials, signed Forge distribution URLs (`?signature=...`), Jira tenant session cookies, or private tenant data in reports, issues, or commits.

## Security Architecture Summary

PARTSCOPE is built on Atlassian Forge (`nodejs22.x` runtime) with minimal scopes:

- `storage:app`
- `read:jira-work`
- `write:jira-work`

Key security controls enforced in the backend (`src/backend/` and `src/rovo/`):

1. **Server-Side Identity Enforcement:** Reviewer and approval decisions in `partscopeResolver.ts` and `RemediationService.ts` derive the acting user strictly from Forge `context.accountId`, rejecting spoofed identity or lifecycle fields in client payloads.
2. **Human-Gated Remediation:** Proposal creation, approval/rejection (`recordRemediationDecision`), and Jira issue creation (`createRemediation`) are separated into explicit, confirmation-gated stages. Issue creation executes only after server-recorded approval and enforces `proposal.approvedBy === callerAccountId`.
3. **Read-Only Rovo Integration:** All three manifest-declared Rovo actions (`get-assessment-context`, `get-evidence-details`, `get-remediation-summary`) declare `actionVerb: GET`, expose no mutation tools, strip reviewer account identifiers from summaries, and validate payloads against Forge's 5 MB size limit.
4. **Synthetic Data Boundary:** All bundled datasets (`data/fixtures/`, `src/backend/fixtures/`) contain synthetic automotive engineering examples only. Never commit proprietary OEM, supplier, or customer engineering data.
