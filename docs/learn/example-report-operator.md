---
sidebar_position: 48
---

# Example: Build An Operator Report

Goal: create a report tab where an operator uploads notes, runs a summary workflow, and reviews the output.

## Steps

1. Create input cell `A1` and name it `brief`.
2. Create file cell `A2` and name it `source_file`.
3. In `B1`, set AI prompt mode to `Value`.
4. Enter this prompt:

```text
Summarize @brief and @source_file into: facts, risks, next actions.
```

5. Name `B1` as `summary_text`.
6. In `C1`, add an approval gate:

```text
=CONFIRM("Approve this report summary?", @summary_text, "", "Approve summary")
```

7. Create a report tab.
8. In report Edit mode, add:

```text
# Operator Report

Input:@brief:[Paste source notes]

File:@source_file:[Upload supporting file]

## Summary

@summary_text

Review source cell: !@summary_text
```

9. Switch to View mode.
10. Test with fake notes and a fake sample file.

## Technique

The report is the operator surface. The sheet keeps the workflow logic. Linked inputs and file inputs let the operator run the workflow without editing grid internals.

## Next

Read [Reports](./reports.md), [Mentioning](./mentioning.md), and [Artifacts And Preview](./artifacts-preview.md).
