---
sidebar_position: 2
---

# Cell Types

- `=formula` for calculations.
- `Prompt mode: None` keeps the cell as regular text with no AI shortcut.
- `Prompt mode: Value` returns one generated value in the current cell.
- `Prompt mode: List` returns generated items and spills them downward.
- `Prompt mode: Table` returns generated rows and spills them into a grid.
- `...Waiting for...` means the cell is queued or waiting on AI/channel work before a result is ready.
- `...Asking...` means the cell is actively sending or processing a request right now.
- `File cell` stores an uploaded file, shows its filename in the sheet, and uses extracted content in formulas and AI prompts.
