---
sidebar_position: 9
---

# Mentioning

- `A1`, `Sheet 1!A1`, `A1:B5`, `Sheet 1!A1:B5` are direct cell and region references in formulas.
- `'Sheet 1'!A1` and `@'Sheet 1'!A1` are accepted when a sheet name needs explicit quoting.
- `@A1`, `@Sheet 1!A1`, `@A1:B5`, `@Sheet 1!A1:B5` insert cell or region values into formulas, AI prompts, and report content.
- `@A1:10` expands to `@A1:A10` for row-only mention ranges.
- `@idea` inserts the value of the named cell `idea`.
- `@@idea` inserts the named cell as hidden AI context, useful for tone, instructions, or persona.
- `_@A1`, `_@Sheet 1!A1`, `_@idea` insert the raw source instead of the computed value.
- `@@A1` and `@@Sheet 1!A1` add hidden AI context from a cell; double-at mentions are not visible prompt text.
- `!@idea` creates an internal report link to the named cell.
- `Sheet 1:A1` and `Sheet 1!A1` both resolve in Report View; formulas use the `!` sheet separator.
- `@fileCell` inserts extracted file content when the referenced cell is a file cell.
- `@imageCell` in AI prompts attaches the image itself when the chosen AI model supports vision input.
- `Input:@cell:[Placeholder]` renders a report text input bound to a cell.
- `File:@cell:[Hint]` renders a report file picker bound to a cell.
