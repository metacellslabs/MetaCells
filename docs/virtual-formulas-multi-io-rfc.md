# RFC: Virtual Formulas With Multiple Inputs, Multiple Outputs, and Publish Metadata

## Goal

Define a stable authoring, packaging, publish, Hub, and mobile contract for virtual formulas that need:

- multiple inputs
- multiple outputs
- a display title for Hub and UI
- a separate callable formula name for `=FORMULA_NAME(...)`
- publish-time metadata for input labels, hints, and output descriptions

This RFC also removes inline description text from `NEWFORMULA(...)`.

## Problem Statement

Today `NEWFORMULA` is defined as:

```text
NEWFORMULA(name, @inputs, @output, description)
```

See:

- [NEWFORMULA.js](/Users/zentelechia/projects/MetaCells/apps/app/imports/engine/formulas/NEWFORMULA.js#L5)
- [virtual-formula-methods.js](/Users/zentelechia/projects/MetaCells/apps/app/imports/engine/formula-engine/virtual-formula-methods.js#L288)

The parser reads only:

- `args[0]` as name
- `args[1]` as inputs
- `args[2]` as output
- `args[3]` as description

Any extra positional arguments are not part of the contract.

This already causes a real regression in the published `prices` package:

- one string input is exported
- one file input is exported
- the second file input is lost
- the output cell is reused as a file resource role
- the package description becomes a cell reference string

That is why mobile currently asks for only one file for `prices`: the package already contains only one file role.

## Product Decisions

### 1. New `NEWFORMULA` Shape

Canonical shape:

```text
=NEWFORMULA("FORMULA_NAME", inputs, outputs)
```

Where:

- `FORMULA_NAME` is the callable English identifier used in formulas
- `inputs` is either one ref or a bracketed ref list
- `outputs` is either one ref or a bracketed ref list

Examples:

```text
=NEWFORMULA("SUMMARY", @A1, @C1)
=NEWFORMULA("PRICES", [@B2,@B3,@B4], [@B10,@B11])
=NEWFORMULA("PACK", [@A1,@A2,@A3], [@D1,@E1,@F1])
```

### 2. Single Input / Output Short Form

If there is only one input or one output, brackets are optional.

Allowed:

```text
=NEWFORMULA("SUMMARY", @A1, @C1)
=NEWFORMULA("SUMMARY", [@A1], [@C1])
```

Canonical UI/export normalization should treat both as arrays internally.

### 3. No Description Inside `NEWFORMULA`

This RFC removes description from the formula definition syntax.

Description belongs to publish-time metadata, not to workbook formula syntax.

That means:

```text
=NEWFORMULA("PRICES", [@B2,@B3,@B4], [@B10,@B11])
```

not:

```text
=NEWFORMULA("PRICES", [@B2,@B3,@B4], [@B10,@B11], "...")
```

### 4. Separate Display Title and Callable Name

The system must support both:

- display title: `"Prices from Supplier Files"`
- callable formula name: `"PRICES"`

Rules:

- display title may contain spaces and normal product wording
- callable name remains an identifier usable in `=PRICES(...)`
- Hub and UI surfaces show display title
- formula engine, autocomplete, and invocation use callable name

### 5. Publish-Time Metadata

Publish flow must collect:

- display title
- callable formula name
- overall description
- per-input label
- per-input hint / help text
- per-output label
- per-output description
- per-output type hint
- bundled vs install-time handling for attached files already present in cells

## Authoring Syntax

## Inputs

Inputs may be:

- a single cell ref: `@A1`
- a single range: `@A1:A3`
- a list of refs/ranges: `[@A1,@B2,@Sheet2!C3,@D1:D5]`

Input order matters. Invocation args map to the normalized input list order.

## Outputs

Outputs may be:

- a single cell ref: `@D1`
- a single range ref: `@D1:F4`
- a list of refs/ranges: `[@D1,@E1,@F1]`

Output order matters. Materialization maps result slots to normalized output list order.

## Invalid Authoring

The following must be rejected with a user-facing error:

- extra positional args after `outputs`
- nested output lists
- empty bracket lists
- output refs that cannot be resolved
- ambiguous mixed syntax that would silently drop refs

The current permissive behavior must be replaced with explicit validation.

## Invocation Semantics

Formula invocation remains:

```text
=PRICES("query", @file1, @file2)
```

or more generally:

```text
=FORMULA_NAME(arg1, arg2, arg3)
```

Invocation arguments are mapped to normalized declared inputs in order.

## Multi-Output Semantics In The Sheet

## Core Rule

When a virtual formula declares multiple outputs, the invocation cell is not the result container.

Instead:

- the invocation cell is a trigger/status cell
- declared output cells are the materialized result locations

Example:

```text
=NEWFORMULA("PRICES", [@B2,@B3,@B4], [@B10,@B11])
```

and invocation:

```text
=PRICES("extract prices", @F2, @G2)
```

means:

- invocation cell shows status such as `Running`, `Waiting`, or `Done`
- `B10` receives output slot 1
- `B11` receives output slot 2

Those output cells are then used as normal worksheet values:

```text
=@B10
=PDF("quote.pdf", @B11)
```

## V1 Limitation

In this RFC version, outputs are worksheet-owned fixed targets.

That is acceptable for one workflow per sheet.

It is **not** yet the right contract for many independent row-level invocations of the same formula, because fixed outputs will conflict.

That row-relative or invocation-scoped output model is out of scope for this RFC.

## Packaging Contract

## Definition Shape

Package definition must preserve:

- display title
- callable formula name
- normalized inputs array
- normalized outputs array

Suggested shape:

```json
{
  "manifest": {
    "title": "Prices from Supplier Files"
  },
  "definition": {
    "id": "prices",
    "name": "PRICES",
    "title": "Prices from Supplier Files",
    "description": "Extract price lines from two uploaded supplier files.",
    "inputs": [
      {
        "id": "input_1",
        "name": "Request",
        "type": "string",
        "description": "Short prompt for the extraction task."
      },
      {
        "id": "supplier_file_1",
        "name": "Supplier file 1",
        "type": "file",
        "description": "First uploaded source file."
      },
      {
        "id": "supplier_file_2",
        "name": "Supplier file 2",
        "type": "file",
        "description": "Second uploaded source file."
      }
    ],
    "outputs": [
      {
        "id": "price_text",
        "name": "Price text",
        "type": "string",
        "description": "Human-readable extracted price summary."
      },
      {
        "id": "price_file",
        "name": "Price file",
        "type": "file",
        "description": "Generated output file with extracted prices."
      },
      {
        "id": "premium_image",
        "name": "Premium image",
        "type": "image",
        "description": "Optional generated image output.",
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
    ]
  }
}
```

## Output Materialization

Runtime output payload must support multiple output slots.

Suggested normalized shape:

```json
{
  "outputs": {
    "price_text": {
      "type": "string",
      "value": "..."
    },
    "price_file": {
      "type": "file",
      "fileUrl": "...",
      "fileName": "prices.xlsx"
    }
  }
}
```

Runtime then maps those slots to declared output refs in order or by output id.

## Hub Contract

Hub solution title must use display title, not callable formula name.

That means:

- solution `title` = display title
- package `definition.name` = callable formula name

Hub detail pages and solution cards should keep showing `solution.title`.

No Hub UI should need to show the callable formula name unless the product explicitly asks for it.

## Mobile Contract

Mobile install/run UI must use package schema, not heuristics, as the source of truth.

Required behavior:

- render all declared inputs, including multiple file roles
- render all declared outputs in results
- allow multiple file results
- allow mixed output types: text, file, table summary

The current single-file result model is not enough.

## Paid Output Contract

Declared outputs may include billing metadata.

The first supported paid shape is optional paid outputs:

- free outputs are produced by the normal mobile run
- paid optional outputs are shown before purchase or execution
- paid optional outputs are executed only after an explicit user choice

Billing metadata belongs on the output definition, not in a separate mobile-only table.

Suggested output fields:

- `billing.mode`: `free`, `paid_optional`, or future `paid_required`
- `billing.providerCost`: estimated AI/provider cost basis
- `billing.markupPercent`: author/platform markup
- `billing.price`: final user-facing price and currency

Mobile UI must expose which outputs are free and which outputs require payment before charging or running paid work.

## Public Formula Result Galleries

Public formulas may expose public result galleries.

This enables formula-centered communities, for example:

- upload or capture a selfie
- run a formula such as "Van Gogh style portrait"
- browse/search public image results produced by that formula

Public gallery visibility must be explicit:

- formula/package visibility controls whether the formula can have a public page
- each run output must have explicit public consent before appearing in a gallery
- private mobile run history must stay private by default

Public result indexes should store sanitized searchable metadata and public media references, not private run payloads.

Moderation, deletion, reporting, and unpublish behavior are required before broad unauthenticated browsing.

## Follow-On Formula Recommendations

Formula results may include recommended next formulas as chips.

The recommendation contract should use structured input/output type descriptors, similar to TypeScript structural compatibility:

```json
{
  "outputs": [
    {
      "id": "portrait",
      "type": {
        "kind": "image",
        "mimeTypes": ["image/png", "image/jpeg"],
        "semanticTags": ["portrait", "selfie"]
      }
    }
  ],
  "inputs": [
    {
      "id": "source_image",
      "type": {
        "kind": "image",
        "required": true
      }
    }
  ]
}
```

Matching rules:

- a result output can prefill a target formula input when the target input type is structurally compatible
- required fields and file/media constraints must be satisfied
- suggestions should be explainable as `sourceOutputId -> targetInputId`
- formulas that require missing providers, channels, permissions, or paid setup should be excluded or clearly gated

## Backward Compatibility

### Existing Packages

Existing packages without `definition.title` keep working:

- display title falls back to `manifest.title`
- callable name falls back to `definition.name`

### Existing `NEWFORMULA(...)`

The current 4-arg form should not keep silently reinterpreting extra args.

Recommended transition:

1. support current 4-arg parsing temporarily for old workbooks
2. emit a strong validation warning or error in authoring UI
3. migrate UI/docs to the 3-arg syntax

## Non-Goals

This RFC does not define:

- row-relative multi-output formulas
- spill-grid semantics for multiple invocation instances
- a new worksheet syntax for naming input/output slots inline

Those can be added later if needed.

## Acceptance Criteria

1. `NEWFORMULA("PRICES", [@B2,@B3,@B4], [@B10,@B11])` parses deterministically.
2. Extra positional args are rejected, not silently dropped.
3. Package export preserves all declared inputs and outputs.
4. Publish UI captures display title, callable name, per-input hints, and per-output descriptions.
5. Hub shows display title.
6. Mobile renders multiple file inputs when package schema contains them.
7. Mobile can show multiple output files, not only one `resultFileUrl`.
8. Paid optional outputs can be declared without executing or charging them by default.
9. Public formulas can expose only explicitly public results in searchable galleries.
10. Result screens can recommend compatible next formulas using structured input/output types.
