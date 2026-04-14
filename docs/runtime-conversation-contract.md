# Runtime Conversation Contract

This document describes the current shared contract and the next constraints on it.

Detailed migration sequencing and longer-term cleanup live in:

- `app/docs/runtime-interaction-unification-plan.md`

## Goal

Unify all cell-scoped human-in-the-loop execution into one runtime conversation mechanism.

This should cover:

- `INTERACT(...)`
- future virtual/runtime formulas that need clarification before continuing
- resumable workflow steps that need user input in the context of one cell
- controlled reruns with temporary parameter overrides

## Current Status

This is no longer only a design target.

The repo now supports the same interaction carrier for:

- `INTERACT(...)`
- pending virtual/runtime steps that emit `pendingInvocation.interaction`

Implemented now:

1. backend materializes runtime waiting steps into `ActionRequest`
2. request identity and UI both key off `payload.interaction`
3. runtime interaction requests carry control metadata pointing back to `runId` and `stepId`
4. user messages can update interaction state
5. runtime interaction amendments can trigger rerun with updated `invocationArgs`
6. `confirm` resumes the waiting run
7. `cancel` fails the waiting run
8. interaction chat is mirrored into a dedicated typed message collection keyed by `requestKey`
9. message thread can be read independently of the request payload via `actions.listMessages`

Still not implemented:

- named non-arg control slots as a first-class runtime producer pattern
- deterministic generalized rerun snapshots for every possible runtime producer

## Core Rule

Do not treat `INTERACT()` as a special UI feature.

Treat it as the first producer of a general `runtime conversation` request.

The shared protocol should be:

1. runtime evaluation emits structured pending metadata
2. backend materializes an `ActionRequest`
3. request carries a normalized `payload.interaction`
4. UI renders that interaction as a chat attached to the originating cell
5. user messages update run-scoped interaction state
6. backend either:
   - asks a clarification question
   - applies temporary input changes and reruns
   - proceeds
   - cancels
7. dependent computation resumes from the resolved state

## Canonical Data Shape

The canonical request-level carrier is:

```json
{
  "kind": "runtime-interaction",
  "scope": "cell-evaluation",
  "sheetDocumentId": "...",
  "sheetId": "sheet-1",
  "cellId": "C2",
  "payload": {
    "interaction": {
      "sourceKind": "image|video|ai-value|channel-action|runtime-step",
      "wrappedFormulaSource": "INSTAGRAM_POST(@C10, \"hello\")",
      "effectiveFormulaSource": "INSTAGRAM_POST(\"__TEMP__\", \"hello\")",
      "systemPromptSource": "",
      "systemPrompt": "",
      "slots": [],
      "revisions": [],
      "chat": [],
      "preview": {},
      "awaitingProceedConfirmation": false,
      "rewriteStrategy": "self_contained_formula",
      "control": {
        "kind": "virtual-formula-run",
        "runId": "run-123",
        "stepId": "await-external"
      }
    }
  }
}
```

`payload.interaction` is the real contract.

`payload.interaction.chat` still exists as the compatibility carrier for request materialization and UI hydration, but it is no longer the only persisted conversation source. The backend now mirrors it into typed `ActionRequestMessages`, grouped by `requestKey`, so one conversation can survive request supersede / rerun cycles.

`kind` may stay `interact` for backward compatibility, but new producers should be allowed to use:

- `runtime-interaction`
- `review`
- `conversation`

The UI/backend keys off the presence of `payload.interaction`, not only one formula name.

Important distinction:

- formula-driven interaction uses workbook/cell recompute to refresh preview
- runtime-controlled interaction uses `interaction.control` to update a paused run

## Runtime Producer Contract

Any runtime that wants this flow should be able to emit one of:

1. `runtimeMeta.actionFormulaInvocation`
2. `pendingInvocation`

with enough data to materialize the same `payload.interaction`.

Minimum fields:

- origin cell identity
- pending status text
- structured interaction payload
- rerun capability with run-scoped overrides

For runtime-scoped interaction, the practical minimum today is:

- `kind: "runtime-interaction"`
- `statusText`
- `interaction`
- `interaction.sourceKind = "runtime-step"`
- `runId` and waiting-step identity carried through materialization

## Conversation Semantics

Each user turn should be interpreted into one of four outcomes:

1. `clarify`
2. `apply_changes`
3. `proceed`
4. `cancel`

`apply_changes` updates only run-scoped state:

- slot overrides
- revision instructions
- lightweight control flags

It must not mutate source cells directly unless a separate explicit commit step is requested.

Current runtime behavior:

- slot changes are mapped back into run-scoped `invocationArgs` when the slot id is `arg:n`
- the paused run is rerun
- the run returns to `await-external` if it still needs review
- a fresh `pendingInvocation.interaction` is materialized back into the same conversation thread via the same `requestKey`

## Execution Control

The backend supports these generic controls for runtime conversation:

- `send_message`
- `rerun`
- `proceed`
- `cancel`
- later: `restart_from_step`, `skip_step`, `apply_to_source`

Current producer coverage:

- `send_message`
- `rerun`
- `proceed`
- `cancel`

For `INTERACT(...)`, rerun is preview refresh against workbook/cell context.

For runtime-controlled interaction, rerun means:

1. persist updated interaction state on the waiting step
2. derive updated `invocationArgs`
3. reopen `await-external`
4. rerun the runtime producer
5. rematerialize the request from the fresh waiting state

## Resume Semantics

After `proceed`, the runtime resolves in one of two ways:

1. return a final cell value immediately
2. resume the upstream runtime step and continue the computation graph

This is already the bridge used by waiting virtual runs.

## Why This Is Reusable

This mechanism is reusable because it separates:

- UI chat rendering
- request persistence
- user intent interpretation
- run-scoped overrides
- actual runtime execution

from any one formula.

`INTERACT()` is only one producer.

Runtime waiting steps are now another producer through `pendingInvocation.interaction`.

## Next Step

The next useful step is to standardize richer runtime slot semantics beyond `arg:n`, so producers can expose:

- branch choice
- retry mode
- target channel
- publish scope
- restart point

Planned direction, not implemented yet:

- keep `arg:n` for positional invocation args
- add named slot namespaces such as `control:*`, `config:*`, `resource:*`
- let runtime-controlled interactions declare deterministic `slotBindings`
- apply those bindings through one generic backend layer instead of producer-specific parsing

The concrete goal is to let a runtime producer ask for things like:

- `control:branch`
- `control:retryMode`
- `control:targetChannel`
- `control:restartStep`

without encoding those decisions into positional args.

without custom parsing per producer.
