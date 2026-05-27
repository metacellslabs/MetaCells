---
sidebar_position: 39
---

# AI Assistant

AI Assistant is the workbook chat panel. Use it when you want to ask for workbook changes in plain language.

It is different from an AI cell:

- AI Assistant changes or analyzes the workbook through chat.
- AI cells produce values, lists, tables, or files inside cells.
- Formulas make repeatable workflow steps.
- AI operators are packaged workflow patterns with boundaries and review gates.

## Where It Lives

Open AI Assistant from the workbook toolbar button labeled `Open AI assistant`.

The panel includes:

- provider selector
- conversation messages
- uploaded file chips
- recent tool activity
- message box
- attach file button
- clear conversation button

Use `Cmd/Ctrl+Enter` to send a message.

![AI Assistant panel next to a workbook with recent tool activity](/img/docs-ui/ai-assistant-panel.png)

## Good Uses

Use AI Assistant to:

- create a first workbook layout
- add or rewrite formulas
- build a report tab
- explain what a sheet is doing
- attach a file and ask how to use it
- create schedules or review gates
- convert a rough idea into named cells and steps

## Poor Uses

Do not use AI Assistant to:

- hide important workflow logic from the sheet
- send external messages without review
- store secrets in chat
- paste real tokens, passwords, provider keys, or private payloads
- replace final human review for risky actions

## Prompt Pattern

Give the assistant four things:

1. Goal.
2. Source cells or files.
3. Required output shape.
4. Review or safety rule.

Example:

```text
Build a renewal risk workflow.
Use @account_notes and @usage_metrics as inputs.
Create a short brief with sections: risk, evidence, next action.
Add a CONFIRM step before any customer-facing follow-up.
```

## Assistant With Mentioning

Mention cells when the assistant should use existing workbook context.

Good:

```text
Rewrite the prompt in @draft_prompt so it uses @source_file and returns a table.
```

Better:

```text
Rewrite @draft_prompt.
Use @source_file as visible context.
Use @@style_rules as hidden tone guidance.
Return a table with columns: claim, evidence, risk.
```

## Assistant With Files

Attach files when the assistant should use uploaded material to update the workbook.

Workflow:

1. Open AI Assistant.
2. Attach a fake sample file.
3. Ask the assistant to put the file into an input cell.
4. Ask it to create a named cell such as `source_file`.
5. Ask it to create a summary or extraction workflow.
6. Review the generated cells before using the output.

## Assistant With Tool Activity

The assistant panel can show recent tool activity.

Use this area to check what the assistant attempted. If an action failed, read the tool activity before asking again.

## Guardrails

- Ask for small changes.
- Review workbook changes after each assistant response.
- Keep repeatable logic in cells and formulas.
- Put `CONFIRM` or `INTERACT` before risky actions.
- Keep secrets out of chat, cells, screenshots, and package examples.

## Practice

Use [Example: Use AI Assistant To Build A Workflow](./example-ai-assistant-workflow.md).
