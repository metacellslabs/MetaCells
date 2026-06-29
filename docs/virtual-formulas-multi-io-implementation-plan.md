# Virtual Formulas Multi-IO Implementation Plan

## Goal

Implement the RFC in:

- workbook authoring
- runtime package export
- publish UI
- Hub publishing and display
- mobile install/run/result flows

Related document:

- [virtual-formulas-multi-io-rfc.md](/Users/zentelechia/projects/MetaCells/apps/app/docs/virtual-formulas-multi-io-rfc.md)

## Short Diagnosis

The current `prices` bug is not primarily a mobile rendering bug.

The published package is already wrong.

Live package inspection showed:

- one normal input
- one file resource role
- output cell reused as the file resource location
- description populated from a cell reference token

That is consistent with current parser semantics:

- `args[1]` = inputs
- `args[2]` = output
- `args[3]` = description

See:

- [NEWFORMULA.js](/Users/zentelechia/projects/MetaCells/apps/app/imports/engine/formulas/NEWFORMULA.js#L5)
- [virtual-formula-methods.js](/Users/zentelechia/projects/MetaCells/apps/app/imports/engine/formula-engine/virtual-formula-methods.js#L288)

## Workstream 1: Change `NEWFORMULA` Syntax

## Goal

Move from:

```text
NEWFORMULA(name, @inputs, @output, description)
```

to:

```text
NEWFORMULA(name, inputs, outputs)
```

where `inputs` and `outputs` can each be:

- one ref
- one range
- a bracketed list of refs/ranges

## Files

- [NEWFORMULA.js](/Users/zentelechia/projects/MetaCells/apps/app/imports/engine/formulas/NEWFORMULA.js)
- [virtual-formula-methods.js](/Users/zentelechia/projects/MetaCells/apps/app/imports/engine/formula-engine/virtual-formula-methods.js)

## Changes

1. Update signature/help text/examples.
2. Replace `descriptionArg = args[3]` parsing.
3. Add parser support for bracket list syntax:
   - `[@A1,@B2]`
   - `[@A1:A3,@Sheet2!C4]`
4. Normalize single refs and bracket lists into arrays.
5. Reject extra positional args beyond the third argument.
6. Remove description from runtime definition source parsing.

## Validation

Hard-error cases:

- more than 3 args
- empty bracket lists
- unresolvable refs
- missing outputs

This is critical. Silent truncation must stop.

## Workstream 2: Represent Multiple Outputs In Runtime Definitions

## Goal

Runtime definitions and exported packages must always use arrays for outputs.

## Files

- [virtual-formula-methods.js](/Users/zentelechia/projects/MetaCells/apps/app/imports/engine/formula-engine/virtual-formula-methods.js)
- [index.js](/Users/zentelechia/projects/MetaCells/apps/app/imports/api/sheets/index.js#L3068)
- [index.js](/Users/zentelechia/projects/MetaCells/apps/app/imports/api/virtual-formulas/index.js#L1221)

## Changes

1. Replace singular `definition.output` assumptions with normalized `definition.outputs`.
2. Preserve output refs in definition defaults:
   - runtime output refs
   - portable output refs
3. Export `definition.outputs` as full schema entries, not just a single `output`.
4. Add `definition.title` as distinct from `definition.name`.

## Special Handling

Current export path builds only one output entry:

- [index.js](/Users/zentelechia/projects/MetaCells/apps/app/imports/api/sheets/index.js#L3081)

That must be generalized to N outputs.

## Workstream 3: Fix File Dependency Extraction

## Goal

Ensure attachment-backed inputs become distinct resource roles for every attached input cell.

## Files

- [index.js](/Users/zentelechia/projects/MetaCells/apps/app/imports/api/sheets/index.js#L3682)
- [index.js](/Users/zentelechia/projects/MetaCells/apps/app/imports/api/sheets/index.js#L3793)

## Changes

1. Continue collecting direct attachment-backed inputs.
2. Stop relying on accidental overlap between output dependencies and input attachments.
3. Ensure each attachment-backed declared input produces its own:
   - `runtimeResourceCells` entry
   - `resourceRoles` entry when install-time
   - `bundledResources` entry when bundled
4. Add regression coverage for:
   - one text + two file inputs
   - no outputs colliding with file resource cells

## Workstream 4: Separate Display Title From Callable Name

## Goal

Keep a user-facing title and a callable formula identifier without collapsing them together.

## Files

- [index.js](/Users/zentelechia/projects/MetaCells/apps/app/imports/api/virtual-formulas/index.js#L1221)
- [virtual-formula-methods.js](/Users/zentelechia/projects/MetaCells/apps/app/imports/engine/formula-engine/virtual-formula-methods.js)
- [formula-autocomplete-runtime.js](/Users/zentelechia/projects/MetaCells/apps/app/imports/ui/metacell/runtime/formula-autocomplete-runtime.js)

## Changes

1. Add `definition.title`.
2. Keep `definition.name` as the callable identifier.
3. Normalize package title precedence to:
   - display title from `definition.title` or `manifest.title`
   - callable name from `definition.name`
4. Update UI consumers to display title where appropriate.
5. Keep autocomplete and invocation bound to callable name.

## Workstream 5: Redesign Publish Dialog

## Goal

Replace the current thin publish form with a 2-column formula-publish editor.

## Current State

The current dialog only edits:

- title
- description
- tags
- connected-file bundle/install mode

See:

- [VirtualFormulaPublishDialog.jsx](/Users/zentelechia/projects/MetaCells/apps/app/imports/ui/app/components/workbook/VirtualFormulaPublishDialog.jsx#L49)
- [SheetPage.jsx](/Users/zentelechia/projects/MetaCells/apps/app/imports/ui/app/pages/SheetPage.jsx#L1731)

## New Layout

Left column:

- inputs list
- input labels
- input hints
- output list
- output labels
- output descriptions
- output type hints

Right column:

- display title
- callable formula name
- overall description
- tags
- file mode flags for already attached files

## Required Data Passed Into Dialog

Preview RPC must provide enough structure to prefill:

- normalized inputs
- normalized outputs
- file dependencies
- current callable name
- inferred default display title

## Workstream 6: Expand Publish Payload And Package Shape

## Goal

Write publish-authored metadata back into the package before sending to Hub.

## Files

- [SheetPage.jsx](/Users/zentelechia/projects/MetaCells/apps/app/imports/ui/app/pages/SheetPage.jsx#L1768)
- [WorkbookFormulaTrackerPanel.jsx](/Users/zentelechia/projects/MetaCells/apps/app/imports/ui/app/components/workbook/WorkbookFormulaTrackerPanel.jsx)
- [index.js](/Users/zentelechia/projects/MetaCells/apps/app/imports/api/hub/index.js#L407)

## Changes

1. Extend `hub.publishVirtualFormulaPackage` input with:
   - display title
   - callable formula name
   - input metadata
   - output metadata
2. Before zipping the package, patch:
   - `manifest.title`
   - `definition.title`
   - `definition.name`
   - `definition.description`
   - `definition.inputs[*].name/description/type`
   - `definition.outputs[*].name/description/type`
3. Continue sending Hub solution title as the display title.

## Workstream 7: Hub Display Changes

## Goal

Show formula display title in Hub consistently.

## Current State

Hub already renders `solution.title`.

Relevant files:

- [page.tsx](/Users/zentelechia/projects/MetaCells/apps/hub/frontend/src/app/solutions/[slug]/page.tsx)
- [solution-card.tsx](/Users/zentelechia/projects/MetaCells/apps/hub/frontend/src/components/solution-card.tsx)

## Changes

1. No major frontend redesign required if publish writes the right title.
2. Audit detail/install surfaces for any fallback to formula identifier.
3. Optional: show callable formula name as secondary metadata later, not as the primary title.

## Workstream 8: Mobile Install Schema Must Support N Inputs

## Goal

Make mobile use the package schema directly for any number of text/url/file inputs.

## Current State

Mobile schema extraction is already close:

- [lib.rs](/Users/zentelechia/projects/MetaCells/apps/mobile/src-tauri/src/lib.rs#L860)

The `prices` bug appears before this stage because the package only contains one file role.

## Changes

1. Keep schema-driven input extraction.
2. Remove any convenience logic that assumes one file field is the primary one.
3. Replace `firstFileField(...)` flows where needed:
   - [App.jsx](/Users/zentelechia/projects/MetaCells/apps/mobile/src/App.jsx#L118)
4. Ensure prefill/share flows can target the correct file field when multiple required files exist.

## Workstream 9: Mobile Results Must Support N Outputs

## Goal

Support multiple outputs, including multiple files, in mobile job/result storage and UI.

## Current State

Mobile job model is single-file:

- [lib.rs](/Users/zentelechia/projects/MetaCells/apps/mobile/src-tauri/src/lib.rs#L189)

Backend mobile result is also single-file oriented:

- [server.js](/Users/zentelechia/projects/MetaCells/apps/app/server.js#L1482)

## Changes

1. Replace:
   - `result_file_url`
   - `result_file_name`

   with an outputs collection, for example:

```json
{
  "outputs": [
    { "id": "price_text", "kind": "text", "text": "..." },
    { "id": "price_file", "kind": "file", "fileUrl": "...", "fileName": "prices.xlsx" }
  ]
}
```

2. Keep old fields as compatibility aliases during transition.
3. Update mobile UI to render:
   - multiple text blocks
   - multiple file blocks
   - concise summary rows in recent runs

## Workstream 10: Backend Mobile Run Contract

## Goal

Return structured outputs from mobile automation execution and status polling.

## Files

- [server.js](/Users/zentelechia/projects/MetaCells/apps/app/server.js#L1445)
- [server.js](/Users/zentelechia/projects/MetaCells/apps/app/server.js#L1508)
- [lib.rs](/Users/zentelechia/projects/MetaCells/apps/mobile/src-tauri/src/lib.rs#L1497)

## Changes

1. Generalize result summarization from:
   - one text
   - one file

   to:
   - N output slots
   - mixed result kinds
2. Return output metadata that maps back to declared output ids.
3. Keep a user-facing summary string for notifications and compact lists.

## Workstream 11: Workbook UX For Multiple Outputs

## Goal

Make workbook behavior explicit when multiple outputs are declared.

## Changes

1. Invocation cell should be treated as a trigger/status cell.
2. Declared output cells should be materialized targets.
3. UI should explain this in:
   - formula docs
   - autocomplete/help
   - publish preview

## V1 Constraint

Do not attempt row-relative output blocks in this slice.

Fixed output refs are acceptable for the first implementation.

## Workstream 12: Optional Paid Outputs

## Goal

Allow formula authors to mark some declared outputs as paid add-ons during export/publish.

## Product Shape

At export time, the publish dialog should let the author:

- mark one or more outputs as paid
- enter the expected provider cost basis for that output
- add a percentage markup
- show the final user-facing price before publish

Mobile run UI should then separate:

- free outputs available after the base run
- paid outputs that can be unlocked or requested explicitly

The exact UI/UX is intentionally deferred. The contract should make the difference visible before a mobile user spends credits or money.

## Data Contract Sketch

Extend output metadata with billing fields, for example:

```json
{
  "id": "vangogh_image",
  "name": "Van Gogh image",
  "type": "image",
  "billing": {
    "mode": "paid_optional",
    "providerCost": {
      "amount": 0.08,
      "currency": "USD",
      "basis": "estimated_ai_provider_cost"
    },
    "markupPercent": 40,
    "price": {
      "amount": 0.12,
      "currency": "USD"
    }
  }
}
```

## Implementation Notes

1. Keep paid-output metadata on declared outputs, not hidden in mobile-only state.
2. Mobile status/result responses should expose enough pricing metadata to render free vs paid groups.
3. Runtime must not execute or charge paid optional outputs until the user chooses them.
4. Provider-cost estimation must be auditable and should not expose provider secrets.
5. Billing and refund behavior need a separate risk gate before implementation.

## Workstream 13: Public Formula Result Galleries

## Goal

Support public formulas with public result pages where visitors can browse and search published results.

Example community:

- "Take a selfie"
- "Get yourself in the style of Van Gogh"
- browse generated images from other public runs

## Product Shape

Public formula pages should support:

- a public formula detail page
- a searchable result gallery scoped to that formula
- media-first browsing for image/video outputs
- result privacy controls at publish time and run time
- moderation/reporting hooks before broad public launch

This turns formulas into small AI communities around a repeatable transformation.

## Implementation Notes

1. Add a public visibility flag to formula packages and to individual run outputs.
2. Store searchable public result projections separate from private mobile run history.
3. Index only sanitized public metadata and approved public media references.
4. Require explicit user consent before publishing a run result to the public gallery.
5. Add moderation, deletion, and abuse controls before enabling unauthenticated public browsing.

## Workstream 14: Follow-On Formula Chips

## Goal

Show chips in formula run results for other formulas that can naturally run next.

The matching should be based on output/input compatibility, similar to TypeScript structural typing:

- a result that produces `{ kind: "image", mimeType: "image/png" }`
- can feed formulas that accept an image input
- a result that produces `{ kind: "text", language?: "en" }`
- can feed formulas that accept text

## Product Shape

Result screens should be able to show chips such as:

- "Upscale this image"
- "Write caption"
- "Make video from this image"
- "Post to Instagram"

Tapping a chip should open the target formula run screen with compatible inputs prefilled from the current result.

## Implementation Notes

1. Add structured input/output type descriptors to formula package metadata.
2. Match by compatible type descriptors, required fields, and media/file constraints.
3. Prefer deterministic local matching first; semantic matching can rank optional suggestions later.
4. Keep suggestions explainable: the UI should know which result output maps to which formula input.
5. Do not suggest formulas that require missing paid providers, missing channels, or unavailable file permissions.

## Workstream 15: Tests

## Required Coverage

1. Parser tests
   - single input/output short form
   - bracketed multi-input form
   - bracketed multi-output form
   - invalid extra positional args

2. Export tests
   - text + two files input package
   - multiple outputs package
   - file resource roles count matches declared file inputs

3. Publish dialog tests
   - metadata survives submit
   - file mode flags survive submit

4. Hub tests
   - solution title uses display title

5. Mobile tests
   - multiple file inputs render
   - required file roles block run until all required files are present
   - multiple output files render in results

6. Paid-output tests
   - export preserves paid/free output metadata
   - mobile result contract separates free outputs from paid optional outputs
   - paid optional outputs are not executed without explicit user choice

7. Public-gallery tests
   - private run outputs are excluded from public search
   - public result search only returns outputs from public formulas
   - deletion or unpublish removes public gallery visibility

8. Follow-on chip tests
   - compatible output/input descriptors produce suggestions
   - incompatible descriptors are not suggested
   - prefill maps the source result output to the target formula input

## Suggested Order

1. Parser and schema changes
2. Export/package shape changes
3. Publish dialog redesign
4. Hub publish payload updates
5. Mobile multi-input cleanup
6. Backend/mobile multi-output contract
7. Result UI
8. Regression tests
9. Paid optional outputs
10. Public result galleries
11. Follow-on formula chips

## Success Criteria

1. `prices`-style formulas with one text input and two file inputs export correctly.
2. Hub shows a display title with spaces while formula invocation still uses an English identifier.
3. Publish flow captures per-input and per-output metadata.
4. Mobile asks for all required files.
5. Mobile and backend can represent more than one output file.
6. Publish metadata can describe paid optional outputs without forcing immediate execution.
7. Public formulas can expose explicitly public, searchable result galleries.
8. Result screens can suggest compatible next formulas from structured input/output types.
