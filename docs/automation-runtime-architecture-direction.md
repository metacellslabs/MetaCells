# Automation Runtime Architecture Direction

## Status

Proposed architecture direction to guide virtual formulas, mobile runs, schedules, channels, and human-in-the-loop runtime work.

This document does not replace the current workbook runtime immediately.

It defines where new automation execution work should converge.

## Problem

MetaCells currently combines two different execution shapes:

1. spreadsheet-style workbook recompute
2. durable automation runtime behavior such as:
   - async AI and file processing
   - channel-triggered updates
   - explicit schedules and recurring runs
   - confirmations and other human actions
   - mobile-launched automation runs

The spreadsheet runtime already models cells, sheets, workbooks, dependency versions, and reactive recompute well.

The automation runtime already models durable runs, steps, checkpoints, watchers, jobs, and pending external work well.

The architectural tension is that durable automation behavior still often depends on workbook-owned identities such as:

- `sheetDocumentId`
- `sheetId`
- `cellId`

That ownership model works for normal workbook editing.

It is weaker for:

- mobile runs
- recurring automation schedules
- workflow-step confirmations
- reusable installed virtual formulas
- multi-surface delivery through desktop, mobile, and channels

## Decision

For automation runtime features, the canonical execution model should move toward:

- a durable computation graph
- explicit runs and steps
- explicit triggers and watchers
- explicit schedule ownership
- explicit installation and binding context

The spreadsheet runtime remains the primary:

- authoring surface
- local calculation surface for normal workbook formulas
- materialization surface for outputs and intermediate visibility

In other words:

- spreadsheet is the authoring and projection layer
- automation runtime is the durable execution layer

## Practical Interpretation

### 1. Keep the spreadsheet engine

Do not try to replace the normal workbook engine with a workflow engine everywhere.

The existing sheet/cell model is still the right default for:

- direct workbook editing
- ordinary formulas
- reactive recalculation
- visual inspection of intermediate state

### 2. Make automation runtime graph-first

For virtual formulas and installed automations, treat the execution as a durable computation graph.

That graph may include nodes implemented by:

- workbook formulas
- AI jobs
- file processors
- channel operations
- human-action steps
- schedule triggers

Some nodes may still delegate evaluation to the spreadsheet engine.

That is acceptable.

The important boundary is that orchestration ownership belongs to the automation runtime, not to an incidental workbook cell.

### 3. Treat virtual formula instances as graph runs

A virtual formula instance should be understood as:

- one definition
- one installation/binding context
- one invocation snapshot
- one durable run through a computation graph

This aligns directly with:

- run steps
- checkpoints
- waiting states
- supersession
- replay/resume

### 4. Treat external change as a first-class input

External changes should not be modeled as special workbook hacks.

They should be first-class graph triggers or inputs:

- channel events
- file/resource revisions
- cron/time schedules
- human responses
- mobile-triggered input submissions

## Why This Direction

This direction keeps the strengths of both existing layers:

- spreadsheet remains inspectable and easy to author
- automation runtime becomes durable, replayable, and multi-surface

It also avoids the worst hybrid failure mode:

- two different orchestration systems both trying to be the source of truth

The workbook dependency graph should continue to describe workbook recompute.

The automation computation graph should describe durable automation execution.

Do not create a second workbook-like graph that competes with the existing sheet runtime for normal cell ownership.

## Consequences

### Positive

- mobile runs can become first-class runtime executions instead of temporary-sheet hacks
- schedules can belong to installed automations or runtime steps, not only workbook cells
- confirmations and future interaction steps fit the same execution model as AI and channels
- observability becomes closer to workflow systems such as n8n:
  - step status
  - retries
  - waiting states
  - run history
  - replayable context
- virtual formulas become easier to reason about as reusable automations

### Negative

- there will still be two architectural layers, and the boundary must stay explicit
- some spreadsheet formulas are awkward to represent as explicit graph nodes
- spill ranges, workbook-local references, and report materialization remain complex integration points
- careless implementation could create duplicate dependency truth between workbook and automation runtime

## Non-Goals

This direction does not imply:

- replacing all spreadsheet formulas with workflow nodes
- making the automation runtime the canonical model for every normal cell edit
- forcing all workbook recompute through durable jobs
- exposing a full node editor instead of spreadsheet authoring

## Guidance For New Work

When building new automation features, prefer the following ownership model:

### Prefer

- `definition`
- `installation`
- `run`
- `step`
- `watcher`
- `schedule`
- `action request`

### Avoid

- making durable automation identity depend only on a temporary workbook cell
- requiring future recurring runs to recreate hidden transient sheets
- storing long-lived automation ownership only in local mobile app state

## Migration Strategy

Recommended migration order:

1. Keep normal workbook recompute on the current spreadsheet engine.
2. Continue moving virtual formulas toward durable run/step/checkpoint execution.
3. Add first-class runtime-step ownership for schedules and human actions.
4. Add durable schedule targets for installed automations and mobile-owned runs.
5. Use workbook cells as authoring/materialization nodes where useful, but keep orchestration ownership in the runtime layer.
6. Reassess later whether any broader graph-first treatment is needed for normal workbook cells.

## Product Direction For Mobile

To move mobile runs closer to n8n-like architecture:

- mobile should launch durable automation runs owned by installation/runtime identity
- recurring schedules should target installed automations, not temporary invocation sheets
- confirmations should remain part of the shared action-request runtime
- run history and status should come from the durable runtime layer

This does not require abandoning the spreadsheet UX.

It requires making the automation runtime the authoritative owner of automation execution.
