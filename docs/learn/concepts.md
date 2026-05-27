---
sidebar_position: 31
---

# Core Concepts

## Workbook

A workbook is the container for a repeatable workflow.

Use a workbook when the same job will run again with new inputs.

## Cell

A cell can hold:

- text
- number
- formula
- AI prompt
- file attachment
- generated artifact
- workflow state

## Sheet

A sheet is the visible working surface.

Use sheets to separate stages:

- `Inputs`
- `Drafts`
- `Review`
- `Outputs`

## Formula

A formula starts with `=`.

Example:

```text
=SUM(A1:A5)
```

Use formulas for calculations, generated files, workflow actions, schedules, and reusable automation.

## Mention

A mention pulls another cell into a formula, prompt, or report.

Example:

```text
@CustomerNotes
```

Mentions make AI work inspectable. The user can see where context came from.

## AI Cell

An AI cell asks a model to produce a value, list, or table.

Use AI cells for direct generation. Use workflow formulas when you need reuse, approvals, schedules, channels, or artifacts.

## Channel

A channel connects MetaCells to another system.

Examples:

- Gmail
- Google Drive
- Hub
- Telegram
- GitHub
- mobile push

Use channels at the edge of a workflow. Keep transformation logic in the workbook.

## Artifact

An artifact is a generated or uploaded file.

Examples:

- image
- video
- PDF
- DOCX
- XLSX
- website HTML

Artifacts should be referenced from cells. Do not paste private file data into docs or examples.
