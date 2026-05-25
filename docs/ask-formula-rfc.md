# RFC: ASK Formula For Interactive User Input

## Status

Draft.

## Goal

Add an interactive formula:

```text
=ASK(@task)
```

that starts a short AI-guided dialog with the user, collects the information
described by `@task`, asks clarifying questions when needed, shows a final
summary for confirmation, and writes the confirmed answer back into the cell.

This is a human-in-the-loop input formula. It is not a one-shot AI completion.

## Problem

Some workflows cannot continue from existing spreadsheet values alone. They need
missing context from a person:

- a client brief
- a decision reason
- missing fields for a report
- a natural-language description of a task
- approval notes before a channel action
- structured inputs for a reusable workflow

Today those questions either have to be asked outside the workbook or encoded as
separate static input cells. That breaks the flow: the spreadsheet can compute,
but it cannot pause, ask the user for the missing information, normalize the
answer, and continue with a confirmed value.

`ASK()` should make this pattern native.

## Core Decision

`ASK()` evaluates to a pending interaction request, not to an immediate AI result.

The formula should reuse the existing runtime conversation infrastructure:

- formula evaluation emits `runtimeMeta.actionFormulaInvocation`
- backend materializes an `ActionRequest`
- UI renders the existing workbook interaction/chat panel
- user and assistant exchange messages
- confirmation resolves the request
- the confirmed value becomes the formula result

No new chat subsystem should be introduced for v1.

## Formula Contract

### Signature

```text
ASK(task)
```

Arguments:

- `task`: scalar text, cell reference, or formula result that describes what
  information must be collected from the user and how the final answer should be
  shaped.

Examples:

```text
=ASK("Ask the user for a concise customer support reply brief. Return the final reply in English.")
=ASK(@A1)
=ASK(CONCAT("Collect missing fields for this lead: ", @B2))
```

`@task` is both the assistant instruction and the visible purpose of the dialog.
The assistant should not simply answer the task itself. It should use the task to
decide what to ask the user.

### Result

While waiting:

```text
Waiting for answer
```

Confirmed:

```text
<confirmed answer>
```

Cancelled:

```text
""
```

The confirmed value must remain stable until the formula source or evaluated
`task` value changes.

## User Experience

For a cell with:

```text
=ASK(@A1)
```

the flow is:

1. The cell enters pending state.
2. The workbook opens or highlights an interaction panel for that cell.
3. The assistant reads the evaluated `@A1` task as its instruction.
4. The assistant asks the user for the missing information.
5. The user replies in chat.
6. The assistant asks follow-up questions until the task is complete.
7. The assistant shows the final normalized answer and asks for confirmation.
8. The user confirms or cancels.
9. On confirm, the cell resolves to the final answer.

The chat should be concise and task-oriented. `ASK()` is a data collection
surface, not a general-purpose assistant conversation.

## Assistant Behavior

The backend should interpret each user message into a structured state update:

```json
{
  "assistant_reply": "string",
  "draft_answer": "string",
  "missing_information": ["string"],
  "ready_to_confirm": false,
  "cancel": false
}
```

Rules:

- If required information is missing, ask one or two focused questions.
- If the user provides enough information, produce a normalized draft answer.
- Before resolving, explicitly ask the user to confirm the draft.
- Do not confirm automatically from an assistant message.
- If the user clearly cancels, mark the request cancelled.
- Keep the final answer aligned with the `task` instruction.

## Runtime Payload

Use `payload.interaction` as the canonical carrier and add ask-specific state:

```json
{
  "sourceKind": "ask",
  "wrappedFormulaSource": "ASK(@A1)",
  "effectiveFormulaSource": "ASK(@A1)",
  "systemPromptSource": "@A1",
  "systemPrompt": "Collect the missing customer brief and return one final paragraph.",
  "chat": [],
  "preview": {
    "kind": "text",
    "value": "",
    "rawValue": "",
    "displayValue": "",
    "pending": true
  },
  "ask": {
    "task": "Collect the missing customer brief and return one final paragraph.",
    "currentDraft": "",
    "missingInformation": [],
    "status": "collecting"
  },
  "rewriteStrategy": "request_result"
}
```

`interaction.ask.status` values:

- `collecting`
- `ready_to_confirm`
- `confirmed`
- `cancelled`

`preview` should mirror `ask.currentDraft` once a draft exists, because the
existing confirm path can resolve from the preview value.

## Formula Runtime Design

Add a formula module:

```text
imports/engine/formulas/ASK.js
```

Evaluation behavior:

1. Evaluate the `task` argument using normal formula semantics.
2. Normalize it to text.
3. If the task is empty, return an empty string or a validation error.
4. Emit `runtimeMeta.actionFormulaInvocation` with `sourceKind: "ask"`.
5. Set display text to `Waiting for answer`.
6. Return an empty string while pending.

`ASK()` must not call the AI provider during cell evaluation. The AI call belongs
to the action request message handler, where it has conversation state and user
messages.

## Backend Conversation Handling

Extend action request message handling for `sourceKind: "ask"`:

1. Append the user message to the request thread.
2. Build an AI prompt from:
   - the task
   - current draft
   - missing information
   - prior chat turns
   - the latest user message
3. Ask the AI provider for the structured state update.
4. Persist the assistant reply into the message thread.
5. Update `interaction.ask`.
6. Mirror `currentDraft` into `interaction.preview`.
7. Keep the request pending until the user confirms or cancels.

Confirm behavior:

- If `currentDraft` exists, resolve to `currentDraft`.
- If no draft exists, either block confirmation or resolve to the latest user
  message. Blocking is safer for v1.

Cancel behavior:

- Resolve to an empty string.

## Compatibility

This RFC narrows the earlier `ASK(text, system_prompt)` idea into a one-argument
formula where the task itself is the assistant instruction.

If a two-argument shape is still useful later, it should be added as an extension:

```text
ASK(task, options)
```

not as separate visible text plus hidden system prompt. That keeps the primary
mental model simple: `ASK(@task)` means "ask the user for the information this
task requires."

## Non-Goals

- Do not support attachments in v1.
- Do not let `ASK()` mutate other cells directly.
- Do not make `ASK()` a replacement for `INTERACT()` preview/rerun workflows.
- Do not use `ASK()` for silent AI completion.
- Do not expose raw system prompt internals in the chat UI.

## Implementation Plan

1. Reserve `ASK` as an explicit formula name and remove legacy top-level `ASK(`
   detection from one-shot AI formula routing.
2. Add `ASK.js` and register it in the formula index.
3. Materialize ask requests through `runtimeMeta.actionFormulaInvocation`.
4. Preserve `interaction.ask` in action payload normalization.
5. Add ask-specific message handling in `actions.respond` for
   `decision: "message"`.
6. Resolve confirm/cancel through the existing action request result path.
7. Add UI labels for `sourceKind: "ask"` in the workbook interaction panel.
8. Add tests for formula metadata, message handling, confirmation, cancellation,
   and virtual/runtime compatibility.

## Test Plan

Unit tests:

- `ASK(@A1)` emits pending action metadata with evaluated task text.
- Empty task is handled deterministically.
- Message handling updates `interaction.ask.currentDraft`.
- Confirmation resolves to the current draft.
- Cancellation resolves to an empty string.
- Legacy `askAI(...)` behavior remains unchanged.

Integration tests:

- A workbook cell with `=ASK(@A1)` creates an action request.
- The user can answer in chat and receive a follow-up question.
- The assistant can produce a ready-to-confirm draft.
- Confirm writes the final answer into the cell.
- A virtual formula or runtime flow can pause on `ASK()` and resume with the
  confirmed scalar result.

## Open Questions

1. Should the first assistant message be generated immediately when the request is
   created, or only after the user opens/sends the first message?
2. Should confirmation be disabled until `status = "ready_to_confirm"`?
3. Should the task text be visible in the UI, or only summarized as the request
   title?
4. Should the final answer support a structured JSON mode later?
5. Should cancelled `ASK()` return an empty string, `false`, or a distinct
   cancelled marker?

## Bottom Line

`ASK(@task)` should be implemented as a conversation-producing action formula.
It pauses computation, uses `@task` as the assistant's collection instruction,
collects missing information from the user through chat, and resolves the cell
only after the user confirms the final answer.
