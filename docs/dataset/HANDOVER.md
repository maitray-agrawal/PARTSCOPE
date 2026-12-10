# Dataset integration and demonstration handover

The synthetic dataset is `data/fixtures/p204-change-dataset.json`; its test-specific independent oracle is `p204-expected-assessment.json`. GraphRepository validates the fallback and selects a stored dataset first. The Forge entry point supplies the external fixture for an empty store; this does not migrate or replace stored data. The backend TypeScript build now emits under `dist/backend/src` and copies the JSON under `dist/backend/data`. Forge uses `src/index.ts`; actual Forge packaging and a site's active dataset require separate verification.

```mermaid
flowchart LR
  P[P-204] --> H[H-410]
  P --> S[SPEC-HV-012]
  P --> SUV[Hybrid SUV]
  P -. unknown .-> Q[Quality investigation]
  H --> EV[EV Sedan]
  H -. potential .-> V[Fleet Van]
  H --> S
  S --> T[Thermal shock]
  S --> L[Latch retention]
```

There are 11 nodes, 9 edges and 7 catalogued evidence records. The assessment has 8 unique findings: 6 confirmed, 1 potential and 1 unknown. Its 8 distinct cited evidence records include 4 current, 1 outdated, 2 missing and 1 conflicting, with 4 gaps. A finding's effective evidence status is the worst of its cited records; it is not the same thing as relationship classification. `EV-UNRESOLVED-701` intentionally generates a missing record and validator warning. `EV-MISSING-501` is an explicit missing record. See `P204_EXPECTED_RESULTS.md` for paths and provenance.

The diamond edge-case fixture checks distinct paths through a shared intermediate, a cycle, a self-loop, an isolated node, classification precedence, evidence union and input immutability. Validation tests exercise duplicate identifiers, an invalid endpoint and invalid enums. Existing backend tests cover additional validation, repository and workflow cases. Traverse limits are documented in `docs/DOMAIN_MODEL.md`: the engine fails explicitly at 100,000 path states, so no partial assessment should be interpreted as complete.

For Maitray: run `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build`. `tests/fixtures/externalWorkflow.test.ts` exercises an empty store and preservation of a stored dataset. Existing Jira and Rovo tests use local doubles; they do not verify an Atlassian site. Forge lint requires the Forge CLI. For Anjali: the resolver-backed workspace displays classifications, evidence, paths and proposal decisions; review its design and hosted behavior. It does not portray the replacement as approved.

Demo sequence: register P-204 to P-204B, show the three vehicle variants and paths, compare the two paths to the specification and procedures, then inspect the outdated fleet record, explicit and synthesized missing records, and thermal conflict. Review proposed tasks and explain that human approval is required before issue creation. Ask Rovo which variants are confirmed, why the fleet van and investigation are uncertain, and what evidence is missing; expected answers must cite the retrieved records. Rovo chat, Jira issue creation and deployed UI steps are conditional on actual site verification. This is decision support, not safety certification.
