# Dataset and test catalogue

The fixture is a `DependencyDataset`: `datasetId` and `version` identify a fixed snapshot; `nodes` hold engineering entities, `dependencies` are directed source-to-target relationships, and `evidence` contains source records. Node `id` is the edge endpoint, `code` is an engineering reference, `type` is a canonical node type, and `revision` is an optional synthetic revision. A dependency has an ID, source, target, relation type, classification and evidence IDs. Evidence has an ID, title, source reference and type, revision, status, review date, summary and optional conflict references.

## Relationship catalogue

| Edge | Source → target | Classification | Evidence |
|---|---|---|---|
| DEP-01 | P-204 → H-410 | CONFIRMED | EV-BOM-101 |
| DEP-02 | H-410 → EV Sedan | CONFIRMED | EV-BOM-102 |
| DEP-03 | P-204 → Hybrid SUV | CONFIRMED | EV-BOM-101 |
| DEP-04 | H-410 → Fleet Van | POTENTIAL | EV-OLD-301 |
| DEP-05 | P-204 → SPEC-HV-012 | CONFIRMED | EV-SPEC-201, EV-CONFLICT-401 |
| DEP-06 | SPEC-HV-012 → VAL-THERM-09 | CONFIRMED | EV-MISSING-501 |
| DEP-07 | P-204 → QI-2026-07 | UNKNOWN | EV-UNRESOLVED-701 |
| DEP-08 | H-410 → SPEC-HV-012 | CONFIRMED | EV-SPEC-201 |
| DEP-09 | SPEC-HV-012 → VAL-LATCH-10 | CONFIRMED | EV-LATCH-601 |

## Evidence catalogue

| ID | Status | Meaning |
|---|---|---|
| EV-BOM-101, EV-BOM-102 | CURRENT | Synthetic allocation and release |
| EV-SPEC-201 | CURRENT | Synthetic specification |
| EV-LATCH-601 | CURRENT | Synthetic procedure, not replacement results |
| EV-OLD-301 | OUTDATED | Superseded fleet allocation |
| EV-CONFLICT-401 | CONFLICTING | Replacement datasheet conflicts with EV-SPEC-201 |
| EV-MISSING-501 | MISSING | Explicitly absent thermal report |
| EV-UNRESOLVED-701 | MISSING | Not catalogued; synthesized when cited |

## Coverage and reproduction

`p204ExpectedAssessment.test.ts` checks the independently traced demo paths and evidence; `p204AlternatePaths.test.ts` checks descendants and the traversal limit. `edgeCases.test.ts` covers a mixed diamond, cycle, self-loop, isolated and missing roots, duplicate IDs, broken endpoint, invalid enums and malformed evidence. `evidenceCases.test.ts` checks all statuses, missing and unresolved records, duplicates and shared evidence. Existing backend suites cover additional graph, persistence, resolver, approval, Jira recovery and Rovo cases. `externalWorkflow.test.ts` exercises the external fallback, stored data precedence and local proposal/Rovo behavior.

Run `npm test`, `npm run typecheck`, `npm run typecheck:ui`, `npm run lint`, and `npm run build`. Date and revision interpretations beyond the documented validation rules are not inferred. The graph has a 100,000-state limit; exceeding it fails rather than yielding an incomplete result. See `HANDOVER.md` for the demo and integration boundaries.
