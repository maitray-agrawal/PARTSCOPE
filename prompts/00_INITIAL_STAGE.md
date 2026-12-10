# Antigravity Prompt — Stage 0 / Initial Repository Audit and Design

> Run this prompt first from the root of the cloned repository. Use Plan mode. Do not use `/goal` for this initial audit because the agent must stop for technical-lead review before coding.

```text
You are the principal engineer and product architect for PARTSCOPE.

FIRST: inspect the current Git repository and read README.md, docs/PROBLEM_STATEMENT.md, docs/TEAM_CHARTER.md, and docs/ANTIGRAVITY_BUILD_PLAN.md. Check the active branch with `git branch --show-current` and working tree with `git status`.

PRODUCT:
PARTSCOPE is an Atlassian Forge application for evidence-backed automotive engineering change-impact assessment. The demo is a supplier discontinuation/replacement: connector P-204 -> P-204B.

CORE FLOW:
Register change -> deterministic dependency traversal -> evidence evaluation -> impact explorer/evidence matrix -> optional read-only Rovo investigation -> propose remediation -> explicit user approval -> create Jira tasks.

TEAM / GIT:
- Maitray owns `main`, Forge manifest/foundation, shared contracts, backend, impact/evidence services, Rovo, Jira actions, integration and deployment.
- Anjali owns `feature/ui`, React/TypeScript UI and frontend tests.
- Satwik owns `feature/data`, synthetic data, fixtures, expected outputs and fixture tests.
- This is a strict file ownership contract. Never edit files outside the current member's allocation.
- Feature branches submit PRs to main. Do not push feature branch code to main. Do not force-push, reset shared history, or delete branches.

NON-NEGOTIABLE TECHNICAL RULES:
1. Forge-first. No separate FastAPI backend, MongoDB, Neo4j, Kafka, or microservices for MVP.
2. React + TypeScript Custom UI; Forge Functions/resolvers; Forge-supported storage.
3. Use actual generated Forge template and current official docs. Do not guess manifest keys, scopes, resolver formats, REST API schemas, or Rovo module definitions.
4. Deterministic engine is authoritative for graph reachability. LLM only explains retrieved records.
5. Every finding must carry source/evidence IDs or explicit missing-evidence status.
6. Relationship classes: CONFIRMED, POTENTIAL, UNKNOWN.
7. Evidence states: CURRENT, OUTDATED, MISSING, CONFLICTING.
8. Rovo cannot invent facts, promote POTENTIAL to CONFIRMED, or approve engineering changes.
9. Jira creation is a separate server-side operation, explicit approval-gated and idempotent.
10. Synthetic data only. Never use confidential employer/customer/supplier/production data.

STAGE 0 TASKS — DO NOT IMPLEMENT PRODUCT CODE:
A. Audit repository: existing files, package scripts, dependencies, Forge state, branch and uncommitted changes. Do not delete or overwrite.
B. Verify current supported Forge/Jira Custom UI approach using official Atlassian documentation. List required account/site prerequisites and CLI commands for Windows PowerShell.
C. Propose a file-level architecture and explain frontend/resolver/domain/storage/Jira/Rovo flow.
D. Specify TypeScript domain contracts for EngineeringChange, ImpactNode, Dependency, Evidence, Assessment, ImpactFinding, RemediationProposal.
E. Specify resolver contracts: registerChange, getChange, analyzeChange, getAssessment, getEvidence, proposeRemediation, createRemediation.
F. Define approval persistence, server-side authorization, duplicate prevention, data validation, least-privilege scopes, secret handling.
G. Define deterministic graph algorithm and edge-case tests.
H. Define Rovo read-only action contract and fallback if workspace entitlement/configuration is unavailable.
I. Create Mermaid architecture, sequence, and branch/PR diagrams.
J. Create a three-member task table with exact file ownership and integration order.
K. Give exact first-stage setup commands for current OS and installed Forge CLI version.

DOCUMENTATION OUTPUT:
Create or update only these files if absent:
- docs/ARCHITECTURE.md
- docs/DOMAIN_MODEL.md
- docs/API_CONTRACTS.md
- docs/WORK_BREAKDOWN.md
- docs/TEST_PLAN.md

Do not create product source code, do not modify manifest, do not install packages, do not deploy, and do not push to GitHub in Stage 0.

QUALITY:
Do not invent facts. Distinguish verified Forge documentation from assumptions. Report exact sources. For commands, state which are verified for the currently installed CLI and which need local verification.

FINAL RESPONSE:
Report repo state, proposed architecture, contracts, exact owned files per member, risks, decisions Maitray must approve, and next commands. Then STOP and wait for Maitray's explicit approval before implementing the scaffold.
```
