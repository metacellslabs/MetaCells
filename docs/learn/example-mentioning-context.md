---
sidebar_position: 42
---

# Example: Use Mentioning To Control AI Context

Goal: use visible context, hidden context, ranges, raw source, and report inputs in one small workflow.

## Steps

1. Put a fake request in `A1` and name it `request`.
2. Put tone rules in `A2` and name it `tone_rules`.
3. Put sample prior replies in `A4:A8` and name the range `reply_examples`.
4. Put an uploaded fake file in `B1` and name it `source_file`.
5. In `C1`, set AI prompt mode to `Value`.
6. Enter this prompt:

```text
Write a reply to @request.
Use examples from @reply_examples.
Mention any facts from @source_file if relevant.
@@tone_rules
```

7. In `D1`, inspect raw file metadata when needed:

```text
=FILE("source-metadata.txt", _@source_file)
```

8. In Report View, expose only operator inputs:

```text
Input:@request:[Paste request]
File:@source_file:[Upload supporting file]
```

## Technique

Use `@` for visible context, `@@` for hidden AI context, `_@` for raw source data, and report inputs when an operator should run the workflow without editing internal cells.

## Next

Read [Mentioning](./mentioning.md) for the full syntax.
