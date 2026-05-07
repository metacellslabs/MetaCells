# Unified Editable Surface And Contenteditable Migration Plan

## Goal

Move formula bar, inline cell editing, and the editor dialog toward one shared editable surface. The target surface is a `div contenteditable` that can render and edit formulas, plain values, AI prompts, mention tokens, and lightweight inline styling consistently across all three contexts.

The migration must preserve the current workbook editing semantics while reducing duplicated rendering and event handling.

## Current State

Editing is currently split across three DOM/control families:

- Formula bar: `input#formula-input` plus formula-bar-specific events in `imports/ui/metacell/runtime/formula-bar-runtime.js`.
- Inline cell editor: readonly grid `input.cell-anchor-input` that becomes the editing text control through `imports/ui/metacell/runtime/editing-input-runtime.js`.
- Editor dialog/overlay/fullscreen: `textarea` controls in `WorkbookEditorOverlay.jsx` and `WorkbookOverlays.jsx`, with overlay-specific runtime behavior in `editing-input-runtime.js` and `editor-overlay-runtime.js`.

Mention visualization is also duplicated. The existing implementation renders highlighted mentions in a mirror element beside the real text control:

- `imports/ui/metacell/runtime/mention-token-highlight-runtime.js`

That approach keeps native input behavior, but creates visual drift and scroll/caret synchronization work.

## Migration Principle

Do not replace all text controls with `contenteditable` at once.

First introduce an editable-surface adapter with a stable contract:

- `getText()`
- `setText(text)`
- `focus()`
- `blur()`
- `getSelectionOffsets()`
- `setSelectionOffsets(start, end)`
- `insertText(text)`
- `replaceRange(start, end, text)`
- `getCaretClientRect()`
- `syncDecorations()`

Existing `input` and `textarea` controls should use this adapter first. After the runtime depends on the adapter instead of direct `.value`, `.selectionStart`, and `.setSelectionRange` access, individual surfaces can switch to `contenteditable` behind the same contract.

## Target Architecture

### 1. Editable Surface Runtime

Add `imports/ui/metacell/runtime/editable-surface-runtime.js`.

Responsibilities:

- Wrap native text controls.
- Wrap future `contenteditable` elements.
- Provide plain-text serialization.
- Preserve plain-text selection offsets.
- Insert and replace text consistently.
- Dispatch compatible `input` events after programmatic edits.

### 2. Decoration Runtime

Extend the current mention highlighting model into a decoration pipeline:

- raw source string -> token ranges
- token ranges -> inline DOM spans for contenteditable
- contenteditable DOM -> raw source string

The first token type should be mentions (`@A1`, `@@brief`, `@name`, ranges). Later token types can include formula functions, strings, errors, or attachment chips.

### 3. Editing Behavior Runtime

Converge formula bar, cell input, and overlay key/input/paste logic onto shared helpers. Keep surface-specific policy decisions explicit:

- Formula bar `Enter`: commit and restore grid focus.
- Cell `Enter`: commit and move.
- Overlay `Enter`: keep multiline editing unless save shortcut is used.
- Cell paste: structured grid paste remains special.
- All surfaces: mention autocomplete and formula autocomplete arbitration should use the same adapter APIs.

## Phased Implementation

### Phase 1. Adapter-first foundation

- Add editable-surface runtime.
- Add parity tests for text controls and contenteditable-compatible behavior.
- Start using adapter helpers in low-level insertion/selection code without changing UI markup.

### Phase 2. Runtime call-site migration

- Replace direct `.value` and selection reads in shared editor helpers.
- Keep public app fields (`formulaInput`, `activeInput`, `editorOverlayInput`) during the transition.
- Add `app.getEditableSurface(control)` or equivalent only after the low-level helpers are stable.

### Phase 3. Overlay contenteditable

- Convert the editor overlay textarea to the shared editable surface first.
- Preserve raw/display conversion via `formula-bar-display-runtime.js`.
- Verify mention autocomplete, formula autocomplete, save, discard, fullscreen handoff, and caret restore.

### Phase 4. Formula bar contenteditable

- Replace formula bar input with contenteditable using the same adapter.
- Update autocomplete anchor positioning to use adapter caret rects.
- Keep formula bar locked/read-only behavior equivalent.

### Phase 5. Inline cell contenteditable

- Keep `input.cell-anchor-input` as a technical cell identity/focus anchor at first.
- Render the shared editable surface as the visible editor inside the active cell.
- Only remove or demote the anchor input after focus proxy, grid navigation, range selection, copy/cut/paste, and attachment paste are stable.

## Risks And Guardrails

- `contenteditable` has no native `.value`, `.selectionStart`, or `.setSelectionRange`; adapter parity is mandatory.
- Browser paste can insert HTML; editable surfaces must normalize paste to plain text unless a specific rich-content path is introduced.
- Mention spans must serialize back to the exact formula source. Do not use atomic non-editable mention chips for formulas until range and partial-token editing behavior is designed.
- Grid structured paste and attachment paste must remain cell-specific, not generic editor behavior.
- Autocomplete positioning must be based on caret rects, not full editor rects, once contenteditable is enabled.

## Test Coverage

Required existing suites:

- `tests/editing-input-paste-runtime.test.mjs`
- `tests/editor-focus-runtime.test.mjs`
- `tests/formula-editing-navigation-runtime.test.mjs`
- `tests/fullscreen-runtime.test.mjs`
- `tests/mention-autocomplete-runtime.test.mjs`
- `tests/mention-token-highlight-runtime.test.mjs`

New coverage:

- text-control editable surface parity
- contenteditable plain-text serialization
- contenteditable selection offset mapping
- programmatic insertion dispatches input
- mention decoration round-trip from raw string to DOM text and back
