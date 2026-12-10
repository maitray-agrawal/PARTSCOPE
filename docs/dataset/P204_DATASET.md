# Synthetic P-204 dataset

All entities, records and references in this fixture are fictional. P-204B is a proposed replacement and is neither approved nor certified. The graph points from the changed component toward affected records. P-999 is an isolated negative control.

P-204 reaches the EV sedan through H-410, the hybrid SUV directly, and the fleet van through H-410 on a potential, outdated allocation. The specification is reachable directly and through the harness. It leads to thermal shock and latch retention procedures; the latter covers a distinct engineering concern. The quality investigation link is unknown.

Evidence EV-MISSING-501 explicitly records an absent test report. EV-UNRESOLVED-701 is deliberately absent from the evidence catalog: validation reports a non-fatal warning and EvidenceService synthesizes a missing record when evaluating the investigation. EV-CONFLICT-401 records a fictional disagreement with EV-SPEC-201. These records are demonstration evidence, not engineering approval.

The Forge entry point supplies this synthetic fixture as the fallback when no dataset is stored. GraphRepository preserves and validates an existing stored dataset instead of overwriting it. Local service integration is tested; deployment and the actual site's stored dataset must be verified separately.
