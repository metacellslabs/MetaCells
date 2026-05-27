---
sidebar_position: 5
---

# Commands

- `recalc(condition, cellRef)` forces a target cell to run again when a condition becomes true.
- `update(cellRef, newValue)` changes another cell from a formula, useful for workflows and chained actions.
- `append(cellRef, text)` appends text to the end of a regular text cell or AI prompt cell.
- `VECSEARCH(region, value)` returns the closest semantic match from a region using the search service embeddings.
- `VECLOOKUPS(region, value, columnToReturn, [numberOfResults])` ranks rows by semantic similarity and spills the selected return column.
