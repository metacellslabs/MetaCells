---
sidebar_position: 45
---

# Example: Use AI Assistant To Build A Workflow

Goal: ask AI Assistant to create a small workbook workflow, then make the result repeatable.

## Steps

1. Open a workbook.
2. Click the AI Assistant toolbar button.
3. Paste this request:

```text
Create a decision brief workflow.
Use one input cell named meeting_notes.
Create an AI Value cell that returns sections: decision, evidence, risks, next actions.
Create a DOCX export cell.
Keep the workflow easy to inspect.
```

4. Send with `Cmd/Ctrl+Enter`.
5. Review the assistant message and recent tool activity.
6. Inspect the cells it created or changed.
7. Rename unclear cells if needed.
8. Add a review gate:

```text
=CONFIRM("Approve this decision brief?", @decision_brief, "", "Approve brief")
```

9. Test the workflow with fake meeting notes.
10. Move stable instructions into named cells if the workflow will be reused.

## Technique

AI Assistant is useful for creating the first workbook shape. After that, make the process durable with named cells, formulas, mentioning, and review gates.

## Next

Read [AI Assistant](./ai-assistant.md), [Mentioning](./mentioning.md), and [Formulas](./formulas.md).
