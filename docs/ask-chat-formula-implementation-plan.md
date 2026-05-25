# ASK Chat Formula Implementation Plan

## Status

Superseded for public formula shape by
[ask-formula-rfc.md](ask-formula-rfc.md).

This implementation plan still captures useful runtime integration notes, but the
current product contract is `=ASK(@task)`, not `=ASK(@text, system_prompt)`.

## Goal

Add a formula:

```text
=ASK(@text, system_prompt)
```

that:

1. shows the initial `@text` to the user in the existing review chat UI
2. uses `system_prompt` as hidden chat behavior/instruction
3. asks follow-up questions when information is missing
4. confirms the current understanding before finalizing
5. returns the confirmed text as the formula result
6. works both in normal workbook cells and when the cell is evaluated inside virtual formula/runtime flows

This is a human-in-the-loop collection formula, not a normal one-shot AI completion.

## Recommendation

Do **not** build a new chat subsystem.

Do **not** implement this as a thin alias for the current one-shot `askAI(...)` path.

Implement `ASK()` as a new action-producing formula that reuses:

- `runtimeMeta.actionFormulaInvocation`
- `ActionRequest`
- `actions.respond`
- the existing workbook interact panel
- the existing runtime-action bridge used by virtual formula runs

But treat it as a **conversation-driven** interaction, not a **formula-preview-rerun** interaction like `INTERACT(...)`.

That distinction matters:

- `INTERACT(...)` changes slots/revisions and then recomputes another formula
- `ASK(...)` collects and normalizes text from the user and returns the confirmed draft directly

## Why The Existing Runtime Fits

The repo already has the right execution path:

- formulas can emit `runtimeMeta.actionFormulaInvocation`
- backend materializes that into `ActionRequest`
- `payload.interaction` already carries chat, preview, and control state
- `actions.respond(..., decision: "message")` already supports multi-turn chat
- confirmed requests already flow back into formula evaluation through `resolveActionFormulaInvocation`
- waiting virtual/runtime runs already bridge pending interaction requests through `resolvePendingRuntimeActionInvocation`

Relevant current files:

- [INTERACT.js](/Users/zentelechia/projects/MetaCells/app/imports/engine/formulas/INTERACT.js)
- [formula-runtime.js](/Users/zentelechia/projects/MetaCells/app/imports/api/actions/formula-runtime.js)
- [index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/actions/index.js)
- [runtime-action-evaluation.js](/Users/zentelechia/projects/MetaCells/app/imports/api/sheets/runtime-action-evaluation.js)
- [WorkbookInteractPanel.jsx](/Users/zentelechia/projects/MetaCells/app/imports/ui/app/components/workbook/WorkbookInteractPanel.jsx)

## Important Naming Conflict

Today the engine still treats `ASK(` as part of the legacy AI-value detection path in [ai-formula.js](/Users/zentelechia/projects/MetaCells/app/imports/lib/ai-formula.js).

That is a problem, because the proposed `ASK()` is not a one-shot AI value formula.

Recommended resolution:

1. reserve top-level `ASK(...)` for the new interactive formula
2. keep `askAI(...)` for one-shot inline completion behavior
3. remove top-level `ASK(` from legacy AI-value detection in `getAIResultMode`, `isAIFormula`, and `isExplicitAsyncAIFormula`

This looks low-risk in the current repo because tests and examples use `askAI(...)`, not `=ASK(...)`.

## Product Contract

## Formula Shape

```text
=ASK(text, system_prompt)
```

Arguments:

1. `text`
   - initial visible prompt / starting draft
   - may come from a cell reference like `@B4`
2. `system_prompt`
   - hidden instruction for the assistant
   - used to decide what to ask, how to normalize the answer, and when to ask for confirmation

Suggested MVP rules:

- both arguments are scalar text after normal formula evaluation
- attachments are out of scope for MVP
- `system_prompt` is optional in code shape if desired, but the requested product shape should support it explicitly

## User Experience

For a cell with `=ASK(@B1, @C1)`:

1. the cell enters pending state
2. the existing review panel opens
3. the panel shows:
   - the initial `@B1` text
   - current collected draft
   - chat thread
4. the assistant asks follow-up questions when needed
5. after enough information is collected, the assistant summarizes its understanding
6. the user confirms
7. the cell resolves to the confirmed text

## Return Semantics

- while pending: computed value is empty string, display text is `Waiting for answer`
- on confirm: computed value becomes the confirmed draft text
- on cancel: computed value becomes empty string

The confirmed text must stay stable until the formula inputs change and produce a new request fingerprint.

## Canonical Interaction Shape

Use the existing `payload.interaction` carrier, but extend it with ask-specific state.

Suggested shape:

```json
{
  "sourceKind": "ask-chat",
  "wrappedFormulaSource": "ASK(@B1, @C1)",
  "effectiveFormulaSource": "ASK(@B1, @C1)",
  "systemPromptSource": "@C1",
  "systemPrompt": "Collect the missing customer brief and return one final normalized sentence.",
  "chat": [],
  "preview": {
    "kind": "text",
    "value": "Initial text from @B1",
    "rawValue": "Initial text from @B1",
    "displayValue": "Initial text from @B1",
    "pending": false
  },
  "ask": {
    "initialText": "Initial text from @B1",
    "currentDraft": "Initial text from @B1",
    "status": "collecting"
  },
  "rewriteStrategy": "request_result"
}
```

Why add `interaction.ask`:

- `normalizeInteractPayload()` currently whitelists known fields
- ask-specific state should not be hidden in `slots` or overloaded into `preview`
- `currentDraft` and `initialText` need to persist across chat turns and request refreshes

## Formula Runtime Design

Create a new formula module:

- [ASK.js](/Users/zentelechia/projects/MetaCells/app/imports/engine/formulas/ASK.js)

Behavior:

1. evaluate `text` and `system_prompt`
2. build `interactionSpec` with `sourceKind: "ask-chat"`
3. set:
   - `runtimeMeta.displayValue = "Waiting for answer"`
   - `runtimeMeta.actionFormulaInvocation = { pending: true, kind: "interact", formulaName: "ASK", ... }`
4. return `''`

The formula should not call `aiService.ask(...)` directly during evaluation.

That would bypass the conversation loop and would collapse the product back into one-shot AI.

## Backend Conversation Logic

Add an ask-specific branch in [index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/actions/index.js) when handling:

```text
resolveActionRequest(... decision === "message")
```

Recommended split:

1. `isAskChatInteraction(interaction)`
2. `buildAskConversationContext(request, interaction, userMessage)`
3. `interpretAskUserMessage(request, interaction, userMessage, aiService)`
4. `applyAskIntent(interaction, intent)`

Suggested model output schema:

```json
{
  "assistant_reply": "string",
  "draft_answer": "string",
  "clarification_needed": true,
  "ready_to_confirm": false,
  "cancel": false
}
```

Expected behavior:

- if information is missing:
  - ask a short follow-up
  - keep `ready_to_confirm = false`
- if enough information is present:
  - produce a concise normalized `draft_answer`
  - explicitly ask for confirmation
  - set `ready_to_confirm = true`
- if the user clearly cancels:
  - set `cancel = true`

Then update:

- `interaction.ask.currentDraft`
- `interaction.ask.status`
- `interaction.preview.value/rawValue/displayValue`
- `interaction.awaitingProceedConfirmation`
- `interaction.chat`

No workbook formula rerun is needed for this interaction type.

## Confirm Semantics

`buildInteractResolvedResult()` currently resolves from `interaction.preview`.

That is good enough for `ASK()` if preview mirrors the current draft.

Recommended final result for confirmed `ASK()`:

```json
{
  "booleanValue": true,
  "finalValue": "<confirmed draft>",
  "finalRawValue": "<confirmed draft>",
  "finalDisplayValue": "<confirmed draft>",
  "finalPreviewKind": "text",
  "finalAttachment": null,
  "finalFormulaSource": "=ASK(@B1, @C1)",
  "resolutionReason": "confirm"
}
```

For `ASK()`, `finalFormulaSource` should be treated as provenance/debug info, not as a rewrite candidate.

That is why `rewriteStrategy: "request_result"` is a better fit than `self_contained_formula`.

## UI Behavior

Reuse the existing panel in [WorkbookInteractPanel.jsx](/Users/zentelechia/projects/MetaCells/app/imports/ui/app/components/workbook/WorkbookInteractPanel.jsx).

Small ask-specific improvements are enough:

1. when `sourceKind === "ask-chat"`:
   - show `initialText`
   - show `currentDraft` as the main preview
   - use `Waiting for answer` / `Ready to confirm` status text
2. keep the same `Send`, `Confirm`, `Cancel` controls
3. optionally disable `Confirm` until `currentDraft` is non-empty

No separate UI surface is needed.

## Virtual Formula Compatibility

This formula should work in virtual/runtime flows through the same bridge already used by pending action formulas.

Why:

- the bridge keys off `runtimeMeta.actionFormulaInvocation.pending`
- it does not require the formula to be `INTERACT(...)`
- confirmed action results already feed back through `resolveActionFormulaInvocation`

Two things still need to be updated:

1. pending-cell materialization regex in [index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/actions/index.js) currently looks for `CONFIRM|INTERACT`
2. client-side explicit async formula detection currently knows `CONFIRM` and `INTERACT`, not `ASK`

So `ASK` must be added to:

- [formula-runtime.js](/Users/zentelechia/projects/MetaCells/app/imports/api/actions/formula-runtime.js)
- [app-methods-generated-results.js](/Users/zentelechia/projects/MetaCells/app/imports/ui/metacell/runtime/app-methods-generated-results.js)
- the materialization scan in [index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/actions/index.js)

## Implementation Steps

## Phase 1: Reserve The Name

Change:

- [ai-formula.js](/Users/zentelechia/projects/MetaCells/app/imports/lib/ai-formula.js)

Work:

1. stop treating top-level `ASK(` as legacy AI-value syntax
2. keep `askAI(` behavior unchanged

## Phase 2: Add The Formula

Change:

- new [ASK.js](/Users/zentelechia/projects/MetaCells/app/imports/engine/formulas/ASK.js)
- [index.js](/Users/zentelechia/projects/MetaCells/app/imports/engine/formulas/index.js)

Work:

1. evaluate `text` and `system_prompt`
2. emit pending action invocation
3. build `interactionSpec` with `sourceKind: "ask-chat"`

## Phase 3: Persist Ask State

Change:

- [index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/actions/index.js)

Work:

1. extend `normalizeInteractPayload()` to preserve `interaction.ask`
2. extend merge helpers accordingly
3. set ask-specific default status text

## Phase 4: Add Ask Conversation Handling

Change:

- [index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/actions/index.js)

Work:

1. add `isAskChatInteraction`
2. add ask-specific AI prompt and result normalization
3. branch `resolveActionRequest(... decision === "message")`
4. update preview/current draft without formula rerun

## Phase 5: Wire Pending Detection

Change:

- [formula-runtime.js](/Users/zentelechia/projects/MetaCells/app/imports/api/actions/formula-runtime.js)
- [app-methods-generated-results.js](/Users/zentelechia/projects/MetaCells/app/imports/ui/metacell/runtime/app-methods-generated-results.js)
- [index.js](/Users/zentelechia/projects/MetaCells/app/imports/api/actions/index.js)

Work:

1. add `isAskFormulaRaw()`
2. include `ASK` in pending action materialization
3. include `ASK` in explicit async formula handling

## Phase 6: UI Polish

Change:

- [WorkbookInteractPanel.jsx](/Users/zentelechia/projects/MetaCells/app/imports/ui/app/components/workbook/WorkbookInteractPanel.jsx)
- optionally [InteractRequestThread.jsx](/Users/zentelechia/projects/MetaCells/app/imports/ui/app/components/actions/InteractRequestThread.jsx)

Work:

1. show ask draft clearly
2. use ask-specific labels/statuses
3. keep the same transport and controls

## Test Plan

## Unit Tests

Add tests for:

1. `ASK` formula emits pending action metadata with resolved initial text and system prompt
2. `normalizeInteractPayload()` preserves `interaction.ask`
3. ask chat message handling updates `currentDraft` and preview
4. confirm resolves to the current draft
5. cancel resolves to empty string

Likely files:

- [main.js](/Users/zentelechia/projects/MetaCells/app/tests/main.js)
- [runtime-action-evaluation.test.mjs](/Users/zentelechia/projects/MetaCells/app/tests/runtime-action-evaluation.test.mjs)

## Integration Tests

Add end-to-end coverage for:

1. workbook cell:
   - `A1 = ASK(@B1, @C1)`
   - request materializes
   - user sends clarification
   - assistant summarizes
   - confirm resolves `A1`
2. virtual/runtime flow:
   - pending `ASK` request materializes from run evaluation
   - confirm resumes the run with the confirmed scalar result

## Open Questions

1. Should `Confirm` be blocked until the assistant has explicitly entered `ready_to_confirm` state?
2. Should `system_prompt` support mention interpolation and attachments in MVP, or text only?
3. Should the assistant summary always overwrite `currentDraft`, or should user-edited wording be preserved more literally?
4. Is `cancel -> empty string` acceptable, or should there be a distinct cancelled marker?

## Bottom Line

The lowest-risk implementation is:

- add a dedicated `ASK()` formula
- reuse `ActionRequest` and the existing review chat UI
- treat `ASK()` as a conversation-driven interaction type
- keep `INTERACT()` for preview/rerun workflows
- remove the old top-level `ASK(` legacy shortcut so the new formula name is unambiguous

That gives the requested product behavior without adding a second human-action runtime.
