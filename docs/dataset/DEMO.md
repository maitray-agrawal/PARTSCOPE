# P-204 demonstration guide

All records are synthetic. The frontend provides a resolver-backed assessment workspace; its complete hosted workflow and deployed site still require verification. Outside Jira the form renders, but requests report that the Forge bridge is unavailable. The steps below describe the intended workflow, not a claim of live verification.

1. Introduce the discontinuation of P-204 and the proposed P-204B replacement. A proposal is not approval or proof of interchangeability.
2. Register the change and analyze it. On an empty store the Forge entry point selects the synthetic fallback; check dataset diagnostics first because a previously stored dataset takes precedence.
3. Show the three vehicle findings: the EV Sedan via H-410 and the Hybrid SUV directly are confirmed; the Fleet Van via H-410 is potential and relies on outdated evidence.
4. Follow the direct and H-410 paths to the specification and then to both thermal shock and latch retention procedures. Each procedure has an alternate path; the harness-path BOM evidence is retained.
5. Show the unknown quality investigation link, the explicitly missing thermal report, the synthesized missing investigation reference, and the conflicting replacement datasheet. Explain that relationship certainty and evidence status are separate.
6. Generate proposed review tasks, and explain that an authenticated human decision is required before any Jira issue is created. Local tests verify the gate and rejection; live Jira creation has not been demonstrated.
7. If the deployed site and entitlement are verified, ask Rovo the questions below and compare its citations with the persisted assessment. Otherwise use the assessment records directly.

| Question | Expected grounded answer |
|---|---|
| Which vehicles are affected? | EV Sedan and Hybrid SUV are confirmed; Fleet Van is potential. |
| What is missing? | EV-MISSING-501 is an explicit missing thermal report; EV-UNRESOLVED-701 produces a synthesized missing record for the unknown investigation link. |
| What is outdated or conflicting? | EV-OLD-301 is outdated; EV-CONFLICT-401 conflicts with EV-SPEC-201. |
| Which procedures need review? | VAL-THERM-09 and VAL-LATCH-10; both have direct and harness-mediated specification paths. |
| Is P-204B approved? | No. It is a proposed replacement requiring qualified engineering review; PARTSCOPE does not certify safety. |
| What is excluded? | Isolated P-999 and the proposed replacement are not downstream findings in this fixture. |

Use `npm test`, `npm run typecheck`, `npm run typecheck:ui`, `npm run lint`, and `npm run build` to reproduce local checks. Jira and Rovo live behavior, Forge packaging, and the full frontend require separate verification; do not create live Jira issues as a test.
