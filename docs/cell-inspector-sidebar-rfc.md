# Cell Inspector Sidebar RFC

## Goal

Unify the right sidebar around a single cell model instead of building a custom
panel for every formula. The sidebar should answer three questions:

- what is selected
- what will run
- what can be changed or executed now

It should stay compact: show only settings and actions that apply to the active
cell.

## Cell Inspector Model

Every active cell is normalized into one model:

```js
{
  identity: { cellId, sheetId, sheetName, namedRef },
  source: { raw, kind, formulaName, isEffectful },
  status: { state, title, detail, primaryAction },
  input: { mentions, resolvedContent },
  output: { value, attachment, error },
  settings: { resultMode, aiMode, channelBinding },
  actions: []
}
```

Formula-specific behavior is expressed as capabilities on this model. One cell
can have several capabilities.

## Capabilities

- `empty`: no source
- `value`: plain text or number
- `spreadsheet_formula`: pure formula such as `SUM`, `FILTER`, `VLOOKUP`
- `ai_prompt`: plain source with `meta.ai.resultMode`
- `effect_formula`: formula with `effectPolicy`
- `attachment_result`: output is an attachment
- `scheduled`: `RUN_AT` or `RUN_ON`
- `interactive`: `CONFIRM` or `INTERACT`, or a pending human request
- `virtual_formula`: `NEWFORMULA` or virtual formula invocation
- `channel_bound`: prompt or source bound to a configured channel

These capabilities keep the UI stable while still supporting built-ins, channel
formulas, AI media formulas, and future virtual formulas.

## Layout

The sidebar has a fixed structure:

1. Header: cell id, source kind, current status.
2. Quick Settings: small controls that are relevant to the active cell.
3. Tabs:
   - `Content`: resolved prompt/action content after mention substitution.
   - `Formula`: raw source plus parsed references.
   - `Value`: current value, attachment, and status detail.
4. Actions: compact buttons for the active capabilities.

## Quick Settings

Show at most these groups:

- `Result`: `Plain`, `Value`, `List`, `Table`.
  - Visible only for prompt-like cells whose source does not start with `=`.
- `Run`: `Manual`, `Auto`, and `Run`/`Retry`.
  - Visible for formula-like cells and AI prompts.
- `Channel`: `None`, `Incoming`, `Send`.
  - Visible only when configured channels exist and the source can be channel
    bound.

The panel should not duplicate global settings screens.

## Actions

Actions are capability based:

- Always: `Copy`, `Fullscreen`, `Edit`.
- Runnable: `Run`, `Retry`.
- Attachment: `Preview`, `Show Content`, `Download`, `Remove`, and `Copy Public
  Link` for website/html attachments.
- Interactive: open the related request or session.
- Scheduled: `Run Now`, `Pause/Resume`, `History`.
- Brainstorm: `View Session`.
- Virtual formula: `Publish/Export`, `Show Inputs/Outputs`.

Initial implementation should reuse existing runtime methods rather than adding
new command plumbing.

## Non-Goals

- Do not render the full formula catalog in the sidebar.
- Do not build one UI per formula.
- Do not implement a complete formula argument parser in the first version.
- Do not show inactive settings or low-value metadata.

## V1 Scope

- Build the normalized model in the sidebar component.
- Add status, quick settings, and actions around the existing tabs.
- Reuse runtime APIs for:
  - `applyAIResultMode`
  - `applyAIMode`
  - `applyChannelBindingSelection`
  - `clearChannelBindingSelection`
  - `runFormulaForCell`
  - `copyCellValue`
  - `openFullscreenCell`
  - attachment preview/open/download/remove actions
- Keep `Content` as the primary tab with resolved mentions highlighted.
