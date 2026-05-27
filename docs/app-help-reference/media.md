---
sidebar_position: 4
---

# Media

- `File:@cell:[Hint]` in Report View creates a file picker bound to the referenced cell.
- `File cell` media is stored as an attachment; images, video, audio, PDFs, documents, and text files keep their filename plus extracted or generated content when available.
- `Image attachment` cells are recognized by media type such as `image/png`, `image/jpeg`, or `image/webp` and by an attachment preview/download artifact URL.
- `Video attachment` cells are recognized by media type such as `video/mp4` and can be previewed or passed to channel actions that accept video.
- `VIDEO(prompt, durationSeconds)` is accepted when you do not need a reference image.
- `Document attachment` cells use extracted text in normal formulas and AI prompts when extraction is available; otherwise the filename is only display metadata.
- `Supported extraction files` include `.xlsx`, `.xls`, `.csv`, `.tsv`, `.docx`, `.odt`, `.pdf`, `.pptx`, `.rtf`, `.epub`, `.html`, `.htm`, image files (`.png`, `.jpg`, `.jpeg`, `.tiff`, `.tif`, `.bmp`, `.gif`, `.webp`, `.svg`), and text/code files such as `.txt`, `.md`, `.json`, `.xml`, `.yaml`, `.yml`, `.js`, `.jsx`, `.ts`, `.tsx`, `.css`, `.sql`, `.py`, `.rb`, `.java`, `.c`, `.cc`, `.cpp`, `.h`, and `.hpp`.
- `Extraction limit` is 20 MB per uploaded file for converter-backed extraction. Larger files can still be stored as attachments when upload succeeds, but extracted text may be unavailable.
- `Unsupported extraction files` remain attached with their filename, type, preview/download metadata, and artifact reference when available. AI prompts that mention them only receive extracted text if extraction succeeded.
- `Image extraction` uses an image/vision description flow when a visual model is configured. If no visual model is selected, the cell can still keep the image attachment and thumbnail, but text extraction may ask you to choose a visual model.
- `=XLS("report.xlsx", @A1:D12)` creates a downloadable XLSX workbook from cells, ranges, AI list/table spill cells, or arrays of refs.
- `XLS` writes each content argument from A1 downward in the generated workbook; multiple regions are separated by one blank row and copied source cell formatting is preserved when available.
- `@mediaCell` in a formula resolves according to the formula: regular formulas usually receive the attachment text/display value, while media-aware actions such as `CONFIRM(..., @mediaCell, ...)` and channel publish formulas can use the attachment metadata.
- `@imageCell` inside an AI prompt is passed as an image part to the AI provider when the selected provider/model supports vision input.
- `@fileCell` inside an AI prompt is passed as attached text content when extracted text is available.
- `@@mediaCell` is hidden AI context and is treated as text context; use single `@mediaCell` when the AI should see the image itself.
- `_@mediaCell` sends the raw attachment source metadata instead of the computed value or image content.
- `@A1:B5` region mentions serialize values as table-like text; they do not attach every media cell in the region as separate image inputs.
- `Vision model required` means image mentions are only sent as images when the selected AI provider/model supports image input; otherwise the request keeps the text parts and omits image parts.
- `Local and hosted artifacts` are read server-side before AI calls, so MetaCells image attachments work from local development and hosted deployments without exposing private artifact URLs to the provider.

## Media Library

Open `/media` to review generated and uploaded artifacts outside a single workbook cell.

Use Media Library when you need to:

- find old outputs after a cell was recalculated or deleted;
- search by file name or prompt text;
- filter by type: images, videos, PDF, DOCX, or XLS;
- sort by newest, oldest, name, or file type;
- open a fullscreen preview for image, video, and PDF artifacts;
- download the stored artifact;
- jump back to the source workbook or source cell when metadata is available;
- create a public media link with **Copy public link**;
- use **Share** to open the browser native share sheet, or copy the public link when native share is unavailable.

Media Library cards show filename, type, size, creation time, workbook, source cell, prompt text when available, and video duration when metadata can be read.

`Copy public link` in Media Library creates a shareable artifact URL for generated or uploaded media. Current public media links use a signed token that expires after 30 days.

Read [Share And Public Links](./share-public-links.md) for website preview links, media public links, `SHORT`, and `SHORT_STATS`.
