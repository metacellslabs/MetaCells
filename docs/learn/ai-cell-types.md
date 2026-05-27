---
sidebar_position: 33
---

# AI Cell Types

MetaCells supports normal cells and AI prompt modes.

## Regular Text

Use regular text for stable data:

- labels
- instructions
- sample input
- manually reviewed output

Shortcut:

```text
Cmd/Ctrl+1
```

## AI Value

AI Value returns one result in the current cell.

Use it for:

- summary
- classification
- score
- title
- rewritten paragraph

Shortcut:

```text
Cmd/Ctrl+2
```

Example prompt:

```text
Classify @request as Billing, Bug, Feature, or Other. Return one label only.
```

## AI List

AI List returns items downward.

Use it for:

- action items
- keywords
- risks
- content ideas
- extracted entities

Shortcut:

```text
Cmd/Ctrl+3
```

Example prompt:

```text
Extract the top 5 customer objections from @call_notes. Return one objection per row.
```

## AI Table

AI Table returns rows and columns.

Use it for:

- triage tables
- comparison matrices
- content calendars
- research extraction
- lead qualification

Shortcut:

```text
Cmd/Ctrl+4
```

Example prompt:

```text
Turn @support_threads into a table with columns: customer, problem, urgency, owner, next_step.
```

## File Cell

A File cell stores an uploaded file and exposes extracted content when available.

Use file cells for:

- PDFs
- images
- videos
- audio
- DOCX
- XLSX
- text files

Mention the file:

```text
@source_file
```

Mention an image when the model supports vision:

```text
@product_screenshot
```
