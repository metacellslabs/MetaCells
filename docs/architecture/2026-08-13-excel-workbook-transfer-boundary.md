# 2026-08-13 Excel Workbook Transfer Boundary

## Status

Accepted.

## Context

MetaCells could generate XLSX attachments, but users could not open an existing `.xls` or `.xlsx` workbook as an editable MetaCells workbook or download the whole edited workbook as Excel. Excel files are untrusted inputs, legacy `.xls` requires a binary parser, and a sparse or oversized workbook must not force an unbounded browser grid or database payload.

## Decision

Excel import is a two-boundary operation:

1. The browser reads `.xls` and `.xlsx` with the pinned SheetJS Community Edition package, converts supported authoring data to the MetaCells workbook contract, and never executes macros or external links.
2. `sheets.importWorkbook` repeats validation and normalization on the server, discards untrusted runtime/channel/provider metadata, enforces limits, and atomically creates a new user-owned workbook.

Import never replaces the currently open workbook. The transfer contract accepts at most 20 MB per file, 100 worksheets, 200,000 populated cells, 1 MB of text per cell, and 20 MB of cell text after conversion. Imported data beyond the initial UI comfort range remains stored, while explicit initial grid dimensions are capped at 500 rows and 100 columns.

Whole-workbook export is client-side and uses the current local workbook snapshot, so committed edits do not have to wait for an additional server read. ExcelJS writes `.xlsx` with worksheet names, cells, formulas and cached results, supported number/date formats, basic typography, alignment, fills, borders, and row/column sizes.

## Consequences

- Existing MetaCells workbooks and Runtime V2 authority are unchanged; import creates ordinary workbook authoring data and normal save/compute paths own later edits.
- Standard cell values and formulas remain editable. Unsupported Excel formulas are preserved as authored formula text with their cached result when available, but may not recalculate in MetaCells.
- VBA/macros, external connections, charts, images, conditional formatting, comments, sheet protection, and Excel-only metadata are not imported. Merged ranges are flattened to their stored cells and reported after import.
- Export is `.xlsx` only. Report tabs are represented as worksheets with report content in `A1`.
- The parsers are lazy-loaded, so normal app startup does not load the large Excel bundles.

## Alternatives Considered

- Server-side binary parsing was rejected because it would move large untrusted file parsing into the web process and require uploading the original file before the user sees validation errors.
- Replacing the active workbook was rejected because a parse or compatibility mistake could destroy user work.
- Relying on ExcelJS alone was rejected because it does not read legacy `.xls` files.

## Verification

- `node --test tests/excel-workbook-transfer.test.mjs tests/imported-workbook.test.mjs`
- `npm run check`
- `npm run build:frontend`
- `/Users/zentelechia/.codex/skills/metacells-runtime-formula-regression/scripts/run.sh`
- Local browser flow at `http://127.0.0.1:3401`: imported an XLSX workbook, edited `B2`, observed dependent formula recalculation, exported from the footer menu, and checked the 390 px layout without console errors.

## Follow-Up

Add richer fidelity only behind explicit conversion rules and regression fixtures. In particular, do not silently interpret VBA, external connections, or unsupported workbook objects as executable MetaCells behavior.
