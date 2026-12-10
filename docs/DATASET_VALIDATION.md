# PARTSCOPE — Synthetic Dataset Validation Contract

**Validator:** [`src/engine/DependencyDatasetValidator.ts`](../src/engine/DependencyDatasetValidator.ts)
**Repository:** [`src/backend/repositories/GraphRepository.ts`](../src/backend/repositories/GraphRepository.ts)
**Canonical Types:** [`src/shared/types.ts`](../src/shared/types.ts), [`src/shared/constants.ts`](../src/shared/constants.ts)
**Expected Incoming Fixture Location (`feature/data` — Satwik):** `data/fixtures/**` (or `src/backend/fixtures/p204ChangeDataset.ts` on integration)

---

## 1. Required `DependencyDataset` Structure

- `datasetId`: non-empty bounded identifier (`<= 128` chars, no leading/trailing whitespace or control chars)
- `version`: non-empty version string (e.g., `"1.0.0"`)
- `nodes`: `ImpactNode[]` (array; empty array is structurally valid with a diagnostic warning)
- `dependencies`: `Dependency[]` (array)
- `evidence`: `Evidence[]` (array)

## 2. Canonical Enumerations

- `ImpactNode.type`: `'COMPONENT' | 'VEHICLE_VARIANT' | 'SPECIFICATION' | 'VALIDATION_PROCEDURE' | 'QUALITY_INVESTIGATION'`
- `Dependency.relationType`: `'USED_IN' | 'GOVERNED_BY' | 'VALIDATED_BY' | 'INVESTIGATED_IN' | 'REPLACED_BY' | 'DEPENDS_ON'`
- `Dependency.classification`: `'CONFIRMED' | 'POTENTIAL' | 'UNKNOWN'`
- `Evidence.sourceType`: `'ENGINEERING_SPEC' | 'TEST_REPORT' | 'SUPPLIER_NOTICE' | 'QUALITY_RECORD' | 'BOM_RECORD' | 'CHANGE_RECORD'`
- `Evidence.status`: `'CURRENT' | 'OUTDATED' | 'MISSING' | 'CONFLICTING'`

## 3. Graph Validation Rules

1. **Unique identifiers:** Duplicate `node.id`, `dependency.id`, or `evidence.id` entries fail validation (`valid: false`, increments `duplicateIdentifierCount`).
   Evidence records must also contain a string `summary` and a `reviewDate` that is either `null` or a valid calendar date in `YYYY-MM-DD` format. Previously stored records missing these fields will fail validation and must be corrected deliberately; validation does not overwrite them.
2. **Endpoint integrity:** Every `dependency.sourceId` and `dependency.targetId` must reference an existing `node.id` in `dataset.nodes`. Missing endpoints fail validation (`valid: false`).
3. **Missing evidence references (non-fatal warning):** If `dependency.evidenceIds` references an ID absent from `dataset.evidence`, validation emits a deterministic warning, increments `unresolvedEvidenceReferenceCount`, and stays `valid: true` so [`EvidenceService`](../src/engine/EvidenceService.ts) can synthesize an explicit `MISSING` record (`sourceReference: "MISSING"`).
4. **Dependency cycles (non-fatal warning):** Cyclic paths are detected via iterative explicit-stack DFS (avoiding recursion stack exhaustion on deep graphs) and reported as diagnostic warnings without failing validation; [`ImpactEngine`](../src/engine/ImpactEngine.ts) bounds cycles safely via active-path tracking.
5. **Engineering component integrity:**
   - [`ComponentService`](../src/backend/services/ComponentService.ts) resolves component references by exact ID or case-insensitive ID/code and enforces `node.type === 'COMPONENT'`.
   - Missing component references return `NOT_FOUND`. Existing non-`COMPONENT` nodes (e.g. `VEHICLE_VARIANT`, `SPECIFICATION`) or same-canonical-node `oldComponentId`/`proposedComponentId` pairs return `VALIDATION_ERROR`.
   - Both `ChangeService.registerChange` and `AssessmentService.analyzeChange` validate both `oldComponentId` and `proposedComponentId` against the current validated active dataset.
6. **Repository enforcement:**
   - `GraphRepository.saveActiveDataset()` rejects invalid datasets with `VALIDATION_ERROR` before writing.
   - `GraphRepository.getActiveDataset()` validates both stored and fallback datasets and rejects invalid datasets with `VALIDATION_ERROR` (distinct from `STORAGE_ERROR`).
   - `GraphRepository.getActiveDatasetDiagnostics()` reports `DatasetDiagnostics` (`VALID` vs `INVALID`, warnings, error count, counts) without mutating or overwriting stored datasets.
