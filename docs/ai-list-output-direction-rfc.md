# RFC: AI List Output Direction and Extended Result Mode

| Field | Value |
| --- | --- |
| Status | Proposed |
| Owner | MetaCells product/runtime |
| Last updated | 2026-05-16 |
| Primary surfaces | Sheet cell actions, AI list/table formulas, multi-field formulas, spill runtime |

## Summary

AI list mode should let the user choose where generated list items are placed:

- down under the prompt cell, filling the same column
- right from the prompt cell, filling the same row

The control should be a compact direction button with a down arrow / right arrow
state. The button changes the result shape without changing the user's prompt.

The same mode should support formulas that naturally produce several pieces of
information per result. For example, a `call`-style formula may produce:

- status
- value
- link

In normal mode the sheet may show the primary value. In extended list mode the
spill should also expose the supporting fields, and the same down/right
direction control should decide the orientation of the result layout.

## Problem

Today AI list/table output assumes one dominant shape: results spill downward
under the source cell. That is a good default for vertical lists, but it makes
horizontal workflows awkward:

- users cannot quickly create column headers or row-oriented drafts
- list output may collide with cells below even when the row to the right is free
- users have to manually transpose or rearrange generated results
- the same AI result cannot be reused in both column-first and row-first layouts

Some formulas also return richer records, but the grid often surfaces only one
piece of information. That hides useful runtime context and makes it harder to
build workflows from formula results. Examples:

- call formulas need both a human-facing value and a source link
- async or external formulas need status alongside the result
- lookup/search formulas may need value, confidence, and provenance
- action formulas may need status, output value, and follow-up URL

The layout direction is a sheet interaction decision, not an AI reasoning
decision. Users should be able to switch it directly in the grid.

## Goals

1. Add a visible direction toggle for AI list output.
2. Support vertical output under the source cell.
3. Support horizontal output to the right of the source cell.
4. Preserve the same logical result items in both directions.
5. Make the selected direction persistent for the formula/cell.
6. Avoid adding inline search/filter/sort controls back into the default list
   output.
7. Add an extended mode for formulas that produce multiple output fields per
   result.
8. Let extended mode show supporting fields without changing the formula prompt
   or primary result value.

## Non-Goals

This RFC does not propose:

- freeform drag-to-place result ranges
- diagonal or custom matrix output directions
- automatic layout inference based on surrounding cells
- changing AI prompt semantics
- changing table output column modeling
- reintroducing always-visible list adjustment controls
- forcing every formula to expose status/value/link fields
- replacing dedicated table output for formulas that already return real tables

## UX

The AI list cell should expose a compact direction button near the formula cell
or inside the explicit AI list adjustment surface.

States:

- `ArrowDown`: output items go under the source cell
- `ArrowRight`: output items go to the right of the source cell

Behavior:

- clicking the button toggles between down and right
- tooltip text should describe the active action, for example:
  - "Place results downward"
  - "Place results to the right"
- the icon should communicate direction without requiring visible explanatory
  text in the sheet
- the current direction should be obvious before running or rerunning the list

Default:

- new AI list formulas default to `down`
- existing workbooks without direction metadata are interpreted as `down`
- extended output is off unless the formula or user explicitly enables it

## Result Placement Semantics

Assume a source cell `B2` and logical list result:

```text
["Alpha", "Beta", "Gamma"]
```

With direction `down`:

```text
B3 = Alpha
B4 = Beta
B5 = Gamma
```

With direction `right`:

```text
C2 = Alpha
D2 = Beta
E2 = Gamma
```

The source cell remains the prompt/formula cell. Result items begin in the
adjacent cell in the selected direction.

## Extended Result Mode

Some formulas should be able to expose multiple fields per logical item. The
runtime should treat each result as a record with one primary field and optional
supporting fields.

Example logical result:

```js
[
  { status: "done", value: "Call completed", link: "https://example.com/call/1" },
  { status: "queued", value: "Follow-up scheduled", link: "https://example.com/call/2" }
]
```

The formula defines or reports an ordered field list:

```js
["status", "value", "link"]
```

The primary value remains `value` unless the formula declares another primary
field.

### Extended Down Layout

With source cell `B2`, direction `down`, and fields `status`, `value`, `link`:

```text
B3 = status
C3 = value
D3 = link
B4 = done
C4 = Call completed
D4 = https://example.com/call/1
B5 = queued
C5 = Follow-up scheduled
D5 = https://example.com/call/2
```

In down mode, logical items advance by row. Fields expand to the right.

### Extended Right Layout

With source cell `B2`, direction `right`, and fields `status`, `value`, `link`:

```text
C2 = status
D2 = done
E2 = queued
C3 = value
D3 = Call completed
E3 = Follow-up scheduled
C4 = link
D4 = https://example.com/call/1
E4 = https://example.com/call/2
```

In right mode, logical items advance by column. Fields expand downward.

### Simple vs Extended Display

Simple list mode shows one value per item:

- down: one item per row
- right: one item per column

Extended list mode shows records:

- down: one item per row, one field per column
- right: one item per column, one field per row

This keeps the direction button meaningful in both modes. The arrow controls the
axis where result items advance; supporting fields use the perpendicular axis.

## Data Model

The selected direction should be stored as metadata on the AI list cell or spill
definition, not encoded into the natural-language prompt.

Suggested internal shape:

```js
{
  type: "ai-list",
  outputDirection: "down" | "right",
  outputMode: "simple" | "extended",
  outputFields: ["status", "value", "link"],
  primaryField: "value"
}
```

If persisted metadata is unavailable, the runtime must default to `down`.
If output mode is unavailable, the runtime must default to `simple`.

Formula adapters that can return richer records should declare:

- supported extended fields
- stable field order
- primary field
- whether extended output is recommended for that formula

## Formula Contract

The preferred product behavior is metadata-driven direction, not a new required
formula argument. The same applies to extended mode. This keeps formulas
readable and lets the sheet UI control layout.

If a formula-level escape hatch is later needed, it should be optional and
backward-compatible, for example:

```text
=AI.LIST("Generate launch tasks", { direction: "right" })
=CALL("Lead name", { output: "extended", direction: "down" })
```

This RFC does not require that syntax for the first implementation.

## Collision Behavior

Direction changes can make the spill range collide with existing cells.

Required behavior:

- preview or compute should detect occupied target cells
- the user should receive a clear blocked-spill error
- changing direction must not overwrite user-authored cells
- rerun should succeed after the user clears or moves conflicting cells

Recommended blocked messages:

- `AI list output is blocked below this cell.`
- `AI list output is blocked to the right of this cell.`
- `Extended formula output is blocked by existing cells.`

## Interaction With Adjust List/Table

The direction toggle can ship in either of these surfaces:

1. directly as a small cell action for AI list cells
2. inside the planned `Adjust List/Table` menu/surface

If both exist, they must update the same underlying `outputDirection` metadata.

The default sheet output should still show only real generated rows/items. The
direction control should not appear as a spilled row or generated cell.

Extended mode can be exposed in the same adjustment surface as a compact toggle,
for example:

- `Simple`: show only primary values
- `Extended`: show status/value/link or the formula's declared fields

For formulas where extended output is strongly implied, the UI may default to
extended mode. For general AI lists, the default should remain simple.

## Open Questions

- Should table output support rightward orientation for single-column tables
  only, or for all table shapes through transposition?
- Should the direction button be available before the first run, after the first
  run, or both?
- Should `right` output reserve the source row only, or should it also support
  wrapping into multiple rows when the result is long?
- Which formulas should default to extended mode versus merely offer it?
- Should field headers be real spilled cells, protected metadata labels, or UI
  overlays that do not occupy cells?
- Should users be able to hide individual extended fields such as `status` or
  `link`?

## Implementation Notes

Likely implementation areas:

- AI list/table formula metadata serialization
- formula result schema declaration for multi-field outputs
- spill range calculation
- blocked spill detection
- cell action menu / AI list adjustment UI
- tests for backward compatibility, both output directions, and extended output
  orientation

Minimum acceptance criteria:

- existing AI list workbooks continue to spill downward
- a new or existing AI list can be switched to rightward output
- rightward output places item `n` at source column `+ n + 1`
- downward output places item `n` at source row `+ n + 1`
- simple mode continues to show only the primary value for multi-field formulas
- extended down mode advances items by row and fields by column
- extended right mode advances items by column and fields by row
- formula-declared field order is stable across reruns
- direction survives workbook save/load
- extended/simple mode survives workbook save/load
- occupied target cells are not overwritten
