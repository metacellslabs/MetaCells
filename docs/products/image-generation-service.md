---
sidebar_position: 27
---

# Image Generation Service

Image Generation Service creates image attachments from workbook prompts.

Use it when a workflow needs to:

- generate product visuals, thumbnails, social images, ad concepts, or illustration drafts;
- turn structured workbook inputs into repeatable image prompts;
- keep generated images attached to the cell that requested them;
- preview, approve, download, or reuse the generated asset in a later step.

Primary formula:

```text
=IMAGE(prompt)
```

Example:

```text
=IMAGE("minimal product photo of a ceramic mug on a white background")
```

Typical workbook pattern:

1. Put product facts, style notes, and constraints into separate cells.
2. Combine them into a final prompt cell.
3. Use `=IMAGE(@final_prompt)` in the output cell.
4. Review the attachment preview.
5. Reference the approved image in a report, package, or publishing workflow.

## Limits

- Generated images should be reviewed before external publishing.
- Do not include private customer data or secrets in prompts.
- Use placeholders in documentation examples.

## Related Docs

- [Artifacts And Preview](../learn/artifacts-preview.md)
- [Reports](../learn/reports.md)
- [Media](../app-help-reference/media.md)
