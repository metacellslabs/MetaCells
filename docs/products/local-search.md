---
sidebar_position: 25
---

# Local Search

Local Search is the MetaCells service for private retrieval over local or workspace data.

Use it when a workflow needs to:

- search local files, notes, emails, exports, or prepared knowledge folders;
- find relevant source material before an AI cell writes an answer;
- keep retrieval close to the user workspace instead of copying data into a public prompt;
- support semantic lookup with formulas such as `=VECSEARCH(region, value)`.

Typical workbook pattern:

1. Put source snippets, file summaries, or extracted records into a table.
2. Name the source region, for example `@knowledge_base`.
3. Write the user question in a separate input cell.
4. Use `=VECSEARCH(@knowledge_base, @question)` to retrieve the closest match.
5. Mention the retrieved result in an AI cell that writes the final answer.

Local Search is best for internal knowledge, research packets, support notes, and repeatable workflows where provenance matters.

## Limits

- Do not index private files unless the user has approved that source.
- Use sanitized sample data in shared packages and screenshots.
- Treat search results as context for review, not as automatic permission to publish or send external messages.

## Related Docs

- [Mentioning](../learn/mentioning.md)
- [Advanced Formulas](../learn/advanced-formulas.md)
- [AI Assistant](../learn/ai-assistant.md)
