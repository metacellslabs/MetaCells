---
sidebar_position: 3
---

# AI Workflows

- `PERSON(description, [materials])` creates a reusable assistant profile/system prompt from a role description and optional notes, ranges, or named cells.
- `BRAINSTORM(goal, [materials], participants, [config])` runs a bounded AI session with participant profiles, optional source material, and config such as `rounds=2` or `guidanceScale=3`.
- `BRAINSTORM(goal, participants, config)` is accepted when you do not need materials.
- `BRAINSTORM` materials and participants can come from ranges, named cells, direct text, or arrays such as `[@marketNotes, "skeptical CFO"]`.
- `View session` on a `BRAINSTORM` cell opens the latest recorded session transcript when a job has run for that cell.
- `Live BRAINSTORM progress` appears in the AI assistant chat while the queued session is running.
- `Completed BRAINSTORM sessions` can create a markdown transcript artifact linked to the source cell job metadata.
- `Prompt mode` AI cells are still best for one-off ask/list/table generation; use workflow formulas when you need reusable participants, materials, approvals, schedules, or channel actions.
