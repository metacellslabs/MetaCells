---
sidebar_position: 47
---

# Example: Generate And Preview An Artifact

Goal: generate a PDF report from workbook text, inspect it, and add a review gate.

## Steps

1. Put fake source notes in `A1`.
2. Name `A1` as `source_notes`.
3. In `B1`, set AI prompt mode to `Value`.
4. Enter this prompt:

```text
Summarize @source_notes into sections: facts, risks, next actions.
```

5. Name `B1` as `summary_text`.
6. In `C1`, generate a PDF artifact:

```text
=PDF("summary-report.pdf", @summary_text)
```

7. Name `C1` as `report_pdf`.
8. Open Cell Inspector on `C1` and check the displayed artifact label.
9. Open the artifact preview or download/open action.
10. In `D1`, add approval before sharing:

```text
=CONFIRM("Approve this generated report?", @report_pdf, "", "Approve report")
```

## Technique

The source, generated text, artifact, and approval are separate cells. That makes the preview useful without hiding the workflow.

## Next

Read [Artifacts And Preview](./artifacts-preview.md), [Side Panels](./side-panels.md), and [Mentioning](./mentioning.md).
