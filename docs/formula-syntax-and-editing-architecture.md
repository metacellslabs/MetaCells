# Formula Syntax And Editing Architecture

## Purpose

This document captures the current architecture around formula syntax, formula mentions, formula autocomplete, and user-driven formula editing across:

- cell editor
- formula bar
- editor overlay / edit dialog
- drag-to-reference flows
- report mention parsing where it overlaps with workbook syntax

It also records the current duplication points and the target refactor direction so the work can be done incrementally without changing behavior by accident.

## Current Authoritative Layers

### 1. Shared formula engine syntax and semantics

The main source of truth for formula syntax is the engine layer:

- [imports/lib/cell-reference.js](../imports/lib/cell-reference.js)
- [imports/engine/formula-engine/parser-methods.js](../imports/engine/formula-engine/parser-methods.js)
- [imports/engine/formula-engine/mention-methods.js](../imports/engine/formula-engine/mention-methods.js)
- [imports/engine/formula-engine/ai-methods.js](../imports/engine/formula-engine/ai-methods.js)
- [imports/engine/formula-engine/virtual-formula-methods.js](../imports/engine/formula-engine/virtual-formula-methods.js)

Important notes:

- `CELL_REFERENCE_SOURCE` and cell normalization already live in one place in `cell-reference.js`.
- `parser-methods.js` is the main syntax preprocessor for:
  - cell refs
  - region refs
  - sheet refs
  - `@`, `_@`, and string-literal mention interpolation
  - `CONFIRM`, `INTERACT`, `RUN_AT`, `RUN_ON`, `NEWFORMULA`
  - `update`, `append`, `recalc`
  - absolute reference normalization
- `mention-methods.js` is the main semantic layer for explicit mention token collection and dependency resolution.

### 2. Client runtime uses the shared engine

The client formula engine runtime already re-exports the shared engine modules instead of maintaining a second parser:

- [imports/ui/metacell/runtime/formula-engine/parser-methods.js](../imports/ui/metacell/runtime/formula-engine/parser-methods.js)
- [imports/ui/metacell/runtime/formula-engine/mention-methods.js](../imports/ui/metacell/runtime/formula-engine/mention-methods.js)
- [imports/ui/metacell/runtime/formula-engine.js](../imports/ui/metacell/runtime/formula-engine.js)

This is good and should remain true after refactoring.

### 3. Server compute depends on the shared engine

Server-side compute also uses the same engine contracts:

- [imports/api/sheets/server/compute.js](../imports/api/sheets/server/compute.js)

Relevant current uses:

- pending mention dependency checks
- `preprocessFormula(...)`
- virtual formula parsing and runtime evaluation paths

## Current UI Editing Surface

Formula editing behavior is currently split across several runtime files.

### Input event binding

- [imports/ui/metacell/runtime/editing-input-runtime.js](../imports/ui/metacell/runtime/editing-input-runtime.js)
- [imports/ui/metacell/runtime/formula-bar-runtime.js](../imports/ui/metacell/runtime/formula-bar-runtime.js)

These files currently decide how `keydown`, `input`, `blur`, `paste`, `copy`, and `cut` behave for:

- grid cell editor
- formula bar
- editor overlay

### Editing lifecycle and cross-surface synchronization

- [imports/ui/metacell/runtime/editor-controller-runtime.js](../imports/ui/metacell/runtime/editor-controller-runtime.js)
- [imports/ui/metacell/runtime/formula-bar-display-runtime.js](../imports/ui/metacell/runtime/formula-bar-display-runtime.js)
- [imports/ui/metacell/runtime/editor-overlay-runtime.js](../imports/ui/metacell/runtime/editor-overlay-runtime.js)

These files currently own:

- enter/commit/cancel editing
- raw vs display draft synchronization
- blur/escape/enter behavior
- focus restoration
- mention preview application after grid navigation

### Formula reference navigation and preview insertion

- [imports/ui/metacell/runtime/formula-mention-runtime.js](../imports/ui/metacell/runtime/formula-mention-runtime.js)
- [imports/ui/metacell/runtime/drag-selection-runtime.js](../imports/ui/metacell/runtime/drag-selection-runtime.js)

These files currently own:

- whether arrow keys should start formula reference navigation
- token insertion and preview replacement
- range extension with `Shift`
- drag-selection mention preview

### Formula autocomplete

- [imports/ui/metacell/runtime/formula-autocomplete-runtime.js](../imports/ui/metacell/runtime/formula-autocomplete-runtime.js)
- [imports/ui/metacell/runtime/formula-autocomplete-facade.js](../imports/ui/metacell/runtime/formula-autocomplete-facade.js)

These files currently own:

- formula function token boundary detection
- autocomplete visibility
- selection handling
- anchor positioning

### Mention autocomplete

- [imports/ui/metacell/runtime/mention-runtime.js](../imports/ui/metacell/runtime/mention-runtime.js)
- [imports/ui/metacell/runtime/report-editor-runtime.js](../imports/ui/metacell/runtime/report-editor-runtime.js)
- [imports/ui/metacell/runtime/report-mention-runtime.js](../imports/ui/metacell/runtime/report-mention-runtime.js)

These files currently own:

- `@`, `@@`, and `/channel` autocomplete triggers
- report editor mention parsing
- report mention resolution

## Current Duplication And Drift Risks

### A. Formula mention helper duplication

There are two formula mention helper implementations:

- [imports/ui/metacell/runtime/formula-mention-runtime.js](../imports/ui/metacell/runtime/formula-mention-runtime.js)
- [imports/ui/metacell/runtime/mention-runtime.js](../imports/ui/metacell/runtime/mention-runtime.js)

Duplicated helper families include:

- `canInsertFormulaMention`
- `buildMentionTokenForSelection`
- `getMentionSheetPrefix`
- `insertTextIntoInputAtCursor`
- `applyFormulaMentionPreview`

This is the clearest client-side duplication and should be removed by making `formula-mention-runtime.js` the only formula mention helper layer.

### B. Multiple independent argument splitters

`splitFormulaArgumentList` currently exists in more than one place:

- [imports/engine/formula-engine/parser-methods.js](../imports/engine/formula-engine/parser-methods.js)
- [imports/api/schedules/index.js](../imports/api/schedules/index.js)
- [imports/api/actions/index.js](../imports/api/actions/index.js)

These implementations are not identical. That creates drift risk for:

- nested calls
- brackets and braces
- trailing commas
- whitespace trimming

The engine version should become the only authoritative implementation.

### C. Independent fallback parsing of `NEWFORMULA`

There is engine-native parsing:

- [imports/engine/formula-engine/virtual-formula-methods.js](../imports/engine/formula-engine/virtual-formula-methods.js)

And a separate fallback parser:

- [imports/api/sheets/index.js](../imports/api/sheets/index.js)

That fallback should either call the engine parser directly or be removed once the call path is safe.

### D. UI dependency hint parsing reimplements mention syntax

Client-side dependency hint logic currently parses formula text with its own regex set:

- [imports/ui/metacell/runtime/selection-dependency-runtime.js](../imports/ui/metacell/runtime/selection-dependency-runtime.js)
- [imports/ui/metacell/runtime/app-methods-local-compute.js](../imports/ui/metacell/runtime/app-methods-local-compute.js)

This is a problem because these regexes only cover a subset of the real mention syntax handled by the engine.

They should eventually use shared mention token collection instead of maintaining a partial parser.

## Known Rule Boundaries And Semantics

### Cell references

The base cell reference syntax is defined by:

- [imports/lib/cell-reference.js](../imports/lib/cell-reference.js)

Current normalized behavior:

- absolute markers like `$C$7`, `$C7`, `C$7` normalize to `C7`
- local refs are normalized to uppercase

### Formula references and mentions

Current workbook formula syntax includes:

- `A1`
- `Sheet 1!A1`
- `A1:B5`
- `Sheet 1!A1:B5`
- `@A1`
- `@Sheet 1!A1`
- `@A1:B5`
- `@Sheet 1!A1:B5`
- `_@A1`
- `_@Sheet 1!A1`
- `@named_ref`

Attachment-generating formulas such as `XLS` accept the same cell, region,
AI spill-cell, and ref-array inputs. `XLS("report.xlsx", @A1:D12, @F1:G4)`
serializes each input block into the generated workbook starting at `A1`,
inserts one blank row between multiple blocks, and carries over source cell
presentation formatting when it is available. `XSL` remains a compatibility
alias for old workbooks, but formula help and examples should use `XLS`.

### AI-only hidden context syntax

`@@...` has special meaning in AI prompt preparation:

- [imports/engine/formula-engine/ai-methods.js](../imports/engine/formula-engine/ai-methods.js)

This is not a generic workbook mention syntax. It is context-sensitive and primarily belongs to AI prompt processing.

### Report syntax overlap

Report mention parsing currently accepts workbook-like tokens but also supports report-specific usage:

- [imports/ui/metacell/runtime/report-editor-runtime.js](../imports/ui/metacell/runtime/report-editor-runtime.js)
- [imports/ui/metacell/runtime/report-mention-runtime.js](../imports/ui/metacell/runtime/report-mention-runtime.js)

One important difference is that report reference parsing currently allows `:` and `!` between sheet name and cell id, while formula engine syntax is centered on `!`.

That distinction should remain documented explicitly rather than being left implicit in regexes.

## Known Tensions And Possible Contradictions

### 1. Formula autocomplete and formula mention navigation use separate boundary rules

Current implementations:

- formula mention arrow-entry: [imports/ui/metacell/runtime/formula-mention-runtime.js](../imports/ui/metacell/runtime/formula-mention-runtime.js)
- formula function autocomplete context: [imports/ui/metacell/runtime/formula-autocomplete-runtime.js](../imports/ui/metacell/runtime/formula-autocomplete-runtime.js)

The operator sets are similar but not defined in one shared boundary helper.

Risk:

- one path may start treating a caret position as a token boundary while the other path still rejects it

### 2. `@@` is exposed by generic mention autocomplete but semantically belongs to AI prompt flows

Current sources:

- generic mention autocomplete: [imports/ui/metacell/runtime/mention-runtime.js](../imports/ui/metacell/runtime/mention-runtime.js)
- AI context handling: [imports/engine/formula-engine/ai-methods.js](../imports/engine/formula-engine/ai-methods.js)
- user-facing help text: [docs/help content lives in code at imports/ui/help/helpContent.js](../imports/ui/help/helpContent.js)

Risk:

- autocomplete may make `@@` look like a general formula token even though its semantics are only meaningful in AI prompt contexts

### 3. Client-side dependency hint parsing is weaker than engine mention parsing

Current client hint parsing does not fully match engine mention semantics for:

- named regions
- hidden AI context
- richer prompt-level mention handling
- future syntax additions

Risk:

- UI hints and local pending-state messaging diverge from server dependency behavior

## Target Architecture

The target state should separate two concerns instead of mixing them:

### 1. `formula-syntax`

This layer should own all reusable syntax rules and token helpers.

Suggested responsibilities:

- regex sources and compiled patterns
- cell and region normalization
- mention token classification
- argument splitting
- deferred target normalization
- formula boundary helpers
- `NEWFORMULA` parsing

Suggested outputs:

- shared constants such as `CELL_REF`, `REGION_REF`, `SHEET_REF`, `MENTION`
- helper functions such as:
  - `splitFormulaArgumentList`
  - `collectExplicitMentionTokens`
  - `normalizeDeferredTargetReference`
  - `isFormulaReferenceBoundary`
  - `getFormulaAutocompleteContext`

### 2. `formula-editing`

This layer should own all user-driven editing behavior across surfaces.

Suggested responsibilities:

- keydown arbitration between:
  - mention autocomplete
  - formula autocomplete
  - formula reference navigation
  - plain arrow commit-and-move
- enter / escape / blur behavior
- shared cell / formula bar / overlay event handling
- mention preview lifecycle
- drag-to-reference
- surface synchronization for drafts and selection

The goal is not one file. The goal is one coherent module boundary with one source of truth for editing rules.

## Recommended Refactor Order

### Phase 1. Extract shared syntax rules without changing behavior

First move reusable syntax constants and helper functions into a shared syntax module, then re-point:

- `parser-methods.js`
- `mention-methods.js`
- `ai-methods.js`

No UI behavior changes in this phase.

### Phase 2. Remove duplicated low-level parsers

Replace local copies of:

- `splitFormulaArgumentList`
- fallback `NEWFORMULA` parsing

with shared helpers.

### Phase 3. Unify formula editing behavior

Make a single editing layer own:

- token boundary logic
- formula reference arrow behavior
- preview insertion
- interaction between formula bar, cell editor, and overlay

### Phase 4. Re-point client hint parsers to shared mention token collection

Replace partial regex parsing in:

- `selection-dependency-runtime.js`
- `app-methods-local-compute.js`

with shared syntax helpers from the engine-side mention model.

## Test Coverage Required For Safe Refactoring

The following areas should remain covered or gain stronger parity tests:

- [tests/formula-editing-navigation-runtime.test.mjs](../tests/formula-editing-navigation-runtime.test.mjs)
- [tests/mention-autocomplete-runtime.test.mjs](../tests/mention-autocomplete-runtime.test.mjs)
- [tests/absolute-cell-references.test.mjs](../tests/absolute-cell-references.test.mjs)

Additional parity coverage is recommended for:

- shared `splitFormulaArgumentList`
- formula mention boundary detection
- formula autocomplete boundary detection
- drag-selection mention insertion
- `NEWFORMULA` parsing parity
- client dependency hints vs engine-collected explicit mention tokens

## Non-Goals

This refactor direction does not require:

- changing formula syntax
- changing report syntax immediately
- changing AI prompt semantics immediately
- merging report mention resolution into workbook formula evaluation

The first goal is to centralize existing behavior, document context-specific syntax clearly, and reduce drift between server and client.
