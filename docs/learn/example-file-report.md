---
sidebar_position: 40
---

# Example: Turn A File Into A Report

Goal: upload a source file and generate a reviewed report.

## Steps

1. Select `A1`.
2. Open file selection with `Cmd/Ctrl+5`.
3. Upload a fake sample PDF or text file.
4. Name `A1` as `source_file`.
5. In `B1`, set AI prompt mode to `Value`.
6. Enter this prompt:

```text
Summarize @source_file into: key facts, risks, missing information, recommended next step.
```

7. Name `B1` as `report_text`.
8. In `C1`, create a PDF:

```text
=PDF("source-report.pdf", @report_text)
```

## Technique

Mentioning `@source_file` uses extracted file content when available. Keep the generated report in a separate cell before creating the final artifact.

## Limit

Some file types may not have extracted text. In that case the filename may be the only available display metadata.
