---
sidebar_position: 41
---

# Artifacts And Preview

An artifact is a file or generated output that a workbook can store, preview, download, or pass into a review flow.

Artifacts keep large payloads out of normal cell text. The cell shows a label or preview, while the file body is stored behind an artifact reference.

## Artifact Types

Common artifacts:

- uploaded files
- generated images
- generated videos
- generated audio
- PDFs
- DOCX files
- XLSX files
- rendered websites or HTML from `=WEBSITE(description, [context...])`
- extracted text from attachments

## Where Artifacts Appear

| Surface | What to check |
| --- | --- |
| Workbook cell | File label, media thumbnail, generated attachment, or download link. |
| Cell Inspector | Raw content, formula, displayed value, resolved mentions, and attachment metadata. |
| Media Library | Search, filter, preview, download, share, and trace generated or uploaded artifacts back to their source workbook/cell. |
| Requests panel | Image, video, link, or artifact attached to an approval. |
| Generated Result panel | Preview of an `INTERACT` result, including media, text, HTML, or PDF. |
| Fullscreen preview | Larger view for generated artifacts during review. |

![Generated artifact preview with source formula and approval gate](/img/docs-ui/artifact-preview.png)

## Preview Behavior

Preview depends on artifact type:

- image: inline image preview
- video: inline video preview
- PDF: embedded frame when available
- HTML: rendered frame when available
- text: text preview
- unknown file: label or download/open action

If preview is unavailable, inspect the artifact label, file type, source cell, and generated output cell.

## Media Library Workflow

Use Media Library when an output should be reviewed or reused outside the current sheet:

1. Open `/media`.
2. Search by filename or prompt.
3. Filter by Images, Videos, PDF, DOCX, or XLS.
4. Sort by newest, oldest, name, or type.
5. Open the artifact preview.
6. Use the workbook/source link to inspect the cell that produced it.
7. Download the artifact, or create a public link only after review.

## Formula Examples

Create a PDF artifact:

```text
=PDF("summary.pdf", @summary_text)
```

Create a DOCX artifact:

```text
=DOCX("brief.docx", @decision_brief)
```

Create an XLSX artifact:

```text
=XLS("triage.xlsx", @A1:E20)
```

Create generated media:

```text
=IMAGE("Product mockup on a white background")
```

Use a generated or uploaded image attachment as a reference when the selected image provider supports image editing:

```text
=IMAGE("Change the background to a white studio and keep the product unchanged", @product_photo)
```

```text
=VIDEO("Short product walkthrough", @reference_image, 5)
```

## Mentioning Artifacts

Use a normal mention when the formula or AI prompt should use extracted content or supported media input:

```text
Summarize @source_file into risks and next actions.
```

Use an image mention when the selected AI provider supports vision:

```text
Describe layout issues in @screenshot.
```

Use raw source mention only when the workflow needs attachment metadata:

```text
=FILE("source-metadata.txt", _@source_file)
```

## Review Pattern

Use preview before approval:

1. Generate artifact in a cell.
2. Open Cell Inspector if the cell label is not enough.
3. Open the generated artifact preview.
4. Check content, media, or file shape.
5. Add `CONFIRM` before external use.

```text
=CONFIRM("Approve this generated report?", @report_pdf, "", "Approve report")
```

## Safety Rules

- Use fake data in docs and screenshots.
- Do not screenshot private files, customer data, provider payloads, local paths, or credential material.
- Do not paste artifact URLs from private environments into docs.
- Do not publish generated artifacts until a human has reviewed them.
- Store reusable workflow logic in cells and formulas, not only in preview state.

## Public Links

Some artifact previews can be shared outside the workbook:

- website/HTML previews can expose a public `/w/<code>` preview link;
- Media Library items can expose signed public media links;
- `=SHORT(url)` can turn an already safe public URL into a compact link;
- `=SHORT_STATS(shortlink, [full])` can measure short-link performance.

Only create public links for artifacts that are safe to show outside the workbook. Read [Share And Public Links](../app-help-reference/share-public-links.md).

## Practice

Use [Example: Generate And Preview An Artifact](./example-artifact-preview.md).
