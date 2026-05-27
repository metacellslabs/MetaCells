---
sidebar_position: 35
---

# Mentioning

Mentioning is the main way to connect cells, prompts, files, reports, and formulas.

Use mentions to make context visible.

![Formula bar showing visible, hidden, and raw source mentions](/img/docs-ui/mentioning-formula-bar.png)

## Direct Cell Mention

Use `@A1` to insert the computed value of a cell.

```text
Summarize @A1 in 3 bullets.
```

## Range Mention

Use `@A1:C10` to insert a region as table-like text.

```text
Find the highest-risk rows in @A1:C10.
```

Range mentions are useful for AI Table prompts and report sections.

## Sheet Mention

Use a sheet name when the source is on another sheet:

```text
@Research!A1:D20
```

Quote the sheet name when needed:

```text
@'Customer Notes'!A1
```

## Named Cell Mention

Name important cells, then mention the name:

```text
@customer_notes
```

Use named cells for workflow inputs. They survive layout changes better than raw coordinates.

## Hidden Context Mention

Use `@@name` to provide hidden AI context.

```text
Write a reply to @customer_message.
@@support_policy
```

The hidden context affects the AI response but does not appear as visible prompt text.

Use hidden context for:

- tone rules
- policy
- persona
- evaluation criteria
- internal instructions

Do not use hidden context to hide risky behavior from reviewers.

## Raw Source Mention

Use `_@name` to pass raw source metadata instead of the computed display value.

```text
Use _@source_file metadata to check the uploaded file type.
```

Use raw source mentions only when the formula or workflow needs source details.

## File Mention

Use `@file_cell` to pass extracted file content when available.

```text
Summarize @uploaded_contract into risks and next actions.
```

Supported extraction formats include spreadsheets, common documents, PDFs, presentations, HTML, CSV/TSV, image files, and text/code files. If the file is unsupported, too large for converter extraction, or an image without a configured vision model, the mention may only provide the attachment label and metadata.

See [Media](../app-help-reference/media.md) for the full supported extraction list.

For image-aware AI models, `@image_cell` can pass the image itself:

```text
Describe layout issues in @product_screenshot.
```

## Report Input Mention

Report View can bind controls to cells:

```text
Input:@brief:[Paste source notes]
```

```text
File:@source_file:[Upload source file]
```

Use report inputs when an operator should run a workflow without editing the sheet grid.

## Internal Report Link

Use `!@name` to link to a named cell inside a report.

```text
Review the generated draft: !@draft_reply
```

## Mentioning Rules

- Use `@name` for visible context.
- Use `@@name` for hidden AI context.
- Use `_@name` for raw source data.
- Use `@A1:B10` for table-like context.
- Use named cells for reusable workflows.
- Keep sensitive data out of examples and screenshots.

## Common Mistakes

- Referencing a large range when the AI only needs one column.
- Using coordinates when a named cell would be clearer.
- Hiding important review instructions in `@@context`.
- Mentioning private customer data in examples.
- Expecting every file type to have extracted text.

## Practice

Use [Example: Use mentioning to control AI context](./example-mentioning-context.md) to build a small workflow that uses visible context, hidden context, range context, and report inputs.
