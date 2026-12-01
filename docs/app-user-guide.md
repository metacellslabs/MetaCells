---
sidebar_position: 2
---

# App User Guide

MetaCells is an AI-native spreadsheet runtime. Users build workbooks made of sheets and cells; cells can hold data, formulas, file attachments, AI prompts, connector calls, approvals, and generated outputs.

## Main Screens

- `/` and `/home` open the main workspace entry point.
- `/metacell/:sheetId` and `/sheet/:sheetId` open an editable workbook sheet.
- `/report/:sheetId/:tabId` opens a published report view.
- `/actions` lists human approval and interaction requests.
- `/media` opens Media Library for generated and uploaded media assets.
- `/marketplace` and `/hub` open reusable workbook and formula packages.
- `/settings` manages providers, channels, auth-related setup, and local app preferences.
- `/billing`, `/billing/usage`, and `/billing/top-up` expose hosted billing flows when the app is not running as the desktop shell.
- `/runs` and `/runs/:runId` show runtime execution status.

Related public surfaces:

- Website: [metacells.dev](https://metacells.dev)
- App: [app.metacells.dev](https://app.metacells.dev)
- Hub: [hub.metacells.dev](https://hub.metacells.dev)
- Desktop app: see [Desktop App](./app-desktop-app.md)
- Mobile app: see [Mobile App](./app-mobile-app.md)

## Workbook Workflow

1. Create or open a workbook from the home page, marketplace, or direct sheet URL.
2. Enter normal values or formulas in cells.
3. Use cell references, named cells, mentions, attachments, and formula autocomplete to connect work steps.
4. Run formulas locally or through server-backed jobs when the formula requires AI, files, connectors, schedules, or durable execution.
5. Review run status, generated output, artifacts, and approval requests before using or publishing a result.

![Workbook overview with cells, formulas, approval state, and Cell Inspector](/img/docs-ui/workbook-overview.png)

Use the cell graph toolbar button to switch the workbook surface from the spreadsheet grid to a node graph of the current sheet. In graph mode the workbook toolbar hides spreadsheet-only editing rows and replaces them with graph layout and fit controls. Each node represents a non-empty cell or referenced cell, and edges show visible cell dependencies. Nodes show a short title under the cell address; Cell Inspector lets you edit and regenerate that title, and cells without a saved title get an initial short AI summary with a local fallback when AI is unavailable. Cells that neither mention other cells nor are mentioned by other cells are kept in a separate area apart from the dependency graph. Referenced cells that belong to known AI list/table spill output are shown with a dashed border and a dashed edge from the AI source cell that will fill them. Drag nodes to rearrange them, drag the canvas to pan, and use the mouse wheel or graph controls to zoom; graph controls can auto-layout upstream dependencies left-to-right or top-to-bottom while keeping primary dependency branches aligned. Click a node to select that cell and open Cell Inspector on the right with its content, formula, value, run state, and attachment controls; node action icons can run or recalculate runnable cells from the graph. Nodes that are processing, waiting, or regenerating show their current status, block run/recalculate actions, and keep a stop action available for cancelling active jobs.

For the in-app Help overlay content as a standalone reference, see [App Help Reference](./app-help-reference.md).

For manual runs, retries, scheduled runs, and run status inspection, see [Runs](./learn/runs.md).

For layered formulas that combine refs, ranges, retrieval, generated artifacts, review gates, schedules, and reusable packages, see [Advanced Formulas](./learn/advanced-formulas.md).

For workbook chat, file-assisted setup, and plain-language workbook edits, see [AI Assistant](./learn/ai-assistant.md).

For workbook side panels such as Cell Inspector, Requests, Generated Result, AI Assistant, and Formula Tracker, see [Side Panels](./learn/side-panels.md).

For common symptoms and fixes, see [Troubleshooting](./learn/troubleshooting.md).

For report tabs, linked report inputs, file pickers, and operator-facing report surfaces, see [Reports](./learn/reports.md).

For reusable runtime formulas, package boundaries, mobile-ready automations, and Hub publishing preparation, see [NEWFORMULA](./learn/newformula.md).

## Open And Export Excel Workbooks

On the Create page, select **Open Excel** and choose a local `.xls` or `.xlsx` file. MetaCells opens the file as a new workbook, preserving supported worksheets, populated cells, formulas with cached results, number/date formats, basic fonts, alignment, fills, borders, and row/column sizes. The source Excel file and any workbook already open in MetaCells are not modified.

Edit the imported workbook like any other MetaCells workbook. Supported spreadsheet formulas recalculate through the normal workbook runtime when referenced cells change. Excel-only formulas remain visible as authored formulas and keep their cached value when the file contains one, but they may show an error after a MetaCells recalculation.

To download the edited workbook, open **Export** in the workbook footer and select **Download .xlsx**. Export uses the current local workbook snapshot and includes committed edits, worksheets, formulas and computed results, supported formats, and basic cell presentation. Report tabs are exported as worksheets with their report content in the first cell.

Import limits are 20 MB per file, 100 worksheets, and 200,000 populated cells. VBA/macros, external data connections, charts, embedded images, comments, conditional formatting, sheet protection, and other Excel-only metadata are not executed or preserved. Merged ranges are flattened during import, and MetaCells reports that limitation after opening the file. Export is `.xlsx`; legacy `.xls` is accepted for import only.

## Formula Categories

- Spreadsheet formulas: `SUM`, `AVERAGE`, `COUNT`, `IF`, `VLOOKUP`, `XLOOKUP`, `FILTER`, text helpers, date helpers, and similar deterministic calculations.
- AI and content formulas: `BRAINSTORM`, `IMAGE`, `AUDIO`, `VIDEO`, `DOCX`, `PDF`, `XLS`, and website/file helpers.
- Workflow formulas: `CONFIRM`, `INTERACT`, `RUN_AT`, `RUN_ON`, `NEWFORMULA`, `SELECT`, and channel-backed formulas.
- Vector/search formulas: `VECSEARCH`, `VECLOOKUPS`, and provider-backed retrieval helpers.

The formula engine in `imports/engine` is the source of truth for parsing, dependency tracking, recompute, and formula definitions.

## Channels And Providers

For workbooks explicitly using Runtime V2, an accepted calculation continues
through dependent AI and formula cells after you close the browser tab. Reopen
the workbook to read the current results. The server and background worker must
remain running; closing an entire local runtime pauses background work. This
behavior applies to supported V2 formulas and does not switch existing workbooks
to V2 automatically.

If a V2 AI request loses its response, the cell can show that the request may
have completed and automatic retry is paused. Re-running unchanged inputs will
not send that uncertain request again. Check the provider's request history
before deliberately starting a new operation. A response already saved by
MetaCells is reused during recovery; a late original response can still resolve
the cell while its inputs remain unchanged.

Channels connect workbook formulas and automations to external systems. Current connector definitions include Gmail, Google Drive, Instagram, LinkedIn, TikTok, X/Twitter, Reddit, Facebook, Telegram, GitHub, IMAP, OneDrive, SharePoint, Google Places, voice, cards, Shell, Claude Code, and provider-specific card integrations.

When a channel-backed formula runs before its channel is configured, the cell stays pending and shows a connect-account action linking to Channels settings instead of resolving to a generic error.

Credentials must be configured through environment variables, channel settings, or server-side secret references. Do not paste tokens, API keys, client secrets, private keys, or OAuth refresh tokens into cells, docs, screenshots, or package exports.

## Files, Media, And Artifacts

The app supports uploads, generated files, thumbnails, artifact-backed attachments, document rendering, image/audio/video outputs, and media library views. Durable file payloads are represented through artifact references rather than duplicated into every cell payload when possible.

Media Library is the `/media` page for browsing stored artifacts across workbooks. Use it to search old generated outputs, filter by media type, preview images/videos/PDFs, download files, open the source workbook/cell, and create public media links after review.

The workbook toolbar can also record directly into the active cell. Use the record button to choose camera video, camera image, screen recording, fullscreen screenshot, voice audio, or voice transcription. MetaCells opens a preview dialog first; recordable modes use Record, Pause, Stop, playback review, Save, and Recapture controls, while still-image modes use Capture, Save, or Recapture. Saved media goes through the same attachment lifecycle as uploaded files; voice transcription writes recognized text into the selected cell.

Extraction-supported uploads include spreadsheets (`.xlsx`, `.xls`, `.csv`, `.tsv`), documents (`.docx`, `.odt`, `.pdf`, `.pptx`, `.rtf`, `.epub`, `.html`, `.htm`), images (`.png`, `.jpg`, `.jpeg`, `.tiff`, `.tif`, `.bmp`, `.gif`, `.webp`, `.svg`), and text/code files such as `.txt`, `.md`, `.json`, `.xml`, `.yaml`, `.js`, `.ts`, `.css`, `.sql`, and common source files. Unsupported or oversized files can still be attached when upload succeeds, but formulas and AI prompts only receive extracted text when extraction is available.

For the detailed extraction list and mention behavior, see [Media](./app-help-reference/media.md).

For artifact preview behavior, generated files, media previews, and review gates, see [Artifacts And Preview](./learn/artifacts-preview.md).

## Approvals And Human Actions

Formulas such as `CONFIRM` and `INTERACT` can create user-facing requests. The `/actions` page and workbook sidebars show pending items, context, media, and thread-style interaction state.

## Publishing And Marketplace

Workbooks and virtual formulas can be packaged for Hub/marketplace flows. The publish path includes security moderation concepts: package metadata should not contain secrets, private local paths, raw provider payloads, or credential-like strings.
