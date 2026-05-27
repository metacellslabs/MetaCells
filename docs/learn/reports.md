---
sidebar_position: 43
---

# Reports

A report is a workbook tab for presenting and operating a workflow without exposing the whole sheet grid.

Use reports when a user should read outputs, provide inputs, upload files, or follow internal links without editing workflow internals.

## Report Modes

Reports have two modes:

- **Edit**: write report content, add mentions, add input controls, format text.
- **View**: render live values, linked inputs, file pickers, report tabs, and internal links.

Use Edit to build the surface. Use View to run it like an operator page.

![Report View with linked text input, file input, generated output, and internal link](/img/docs-ui/report-view.png)

## Good Uses

Use reports for:

- operator run screens
- customer-facing summaries
- internal review pages
- file upload workflows
- generated brief dashboards
- package instructions
- mobile-friendly workflow shape

## Report Mentions

Reports can include workbook values:

```text
@summary_text
```

```text
@Sheet 1!A1:B10
```

Report syntax also accepts sheet-cell references with `:`:

```text
Sheet 1:A1
```

Formulas should use the `!` sheet separator. Reports accept both report-friendly and formula-style references.

## Linked Inputs

Use `Input:@cell:[Placeholder]` to create a text input bound to a cell.

```text
Input:@brief:[Paste source notes]
```

When the user edits the report input, the linked cell changes.

Use this when the operator should provide input without finding the cell in the grid.

## File Inputs

Use `File:@cell:[Hint]` to create a file picker bound to a file cell.

```text
File:@source_file:[Upload source file]
```

Use this for PDF, image, video, audio, DOCX, XLSX, and text upload workflows.

## Internal Links

Use `!@name` to link to a named cell from the report.

```text
Review generated draft: !@draft_reply
```

Use internal links when the operator may need to inspect the source cell.

## Report Tabs

Reports can use tab markers to split content into sections.

Use them when one report has several operator views:

- setup
- run
- review
- output

## Report Workflow Shape

1. Keep source inputs and formulas in the sheet.
2. Name important input and output cells.
3. Create a report tab.
4. Add linked inputs for operator-provided values.
5. Add file inputs for uploaded source material.
6. Mention generated outputs.
7. Add internal links only where deeper inspection is useful.
8. Switch to View mode and test with fake data.

## Safety Rules

- Do not put secrets in report content.
- Do not expose private workbook internals unless the operator needs them.
- Do not use report text as the only source of workflow logic.
- Keep approval gates in formulas such as `CONFIRM` or `INTERACT`.
- Test reports with fake data before sharing.

## Practice

Use [Example: Build An Operator Report](./example-report-operator.md).
