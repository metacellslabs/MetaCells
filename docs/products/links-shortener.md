---
sidebar_position: 26
---

# Links Shortener

Links Shortener is the MetaCells service for creating trackable public short links from workbook outputs.

Use it when a workflow needs to:

- share a report, preview, landing page, generated artifact, or external URL in a compact form;
- keep campaign links consistent across channels;
- track clicks with `=SHORT_STATS(shortlink, [full])`;
- generate short links directly from a workbook with `=SHORT(url)`.
- turn a reviewed public website link or media link into a compact campaign URL.

Typical workbook pattern:

1. Create or paste the destination URL in a cell.
2. Use `=SHORT(@destination_url)` to request a short link.
3. Wait for the cell to resolve from pending state to the final link.
4. Use the short link in a report, approval request, social post, or email draft.
5. Use `=SHORT_STATS(@short_link)` when click count matters for follow-up.

Combine it with public links:

1. Generate and review a website, media artifact, or report preview.
2. Create the public link from the preview or Media Library.
3. Paste the public link into `@destination_url`.
4. Use `=SHORT(@destination_url)` to create a compact link.
5. Use `=SHORT_STATS(@short_link, TRUE)` when you need detailed performance data.

Shortener settings live in the app settings area. Documentation may mention setting names, but must not include real service tokens.

## Limits

- Redirects are public on the shortener service.
- Do not shorten links that expose private workbook data.
- Keep access tokens out of docs, screenshots, formulas, and shared packages.

## Related Docs

- [Share And Public Links](../app-help-reference/share-public-links.md)
- [Reports](../learn/reports.md)
- [Runs](../learn/runs.md)
- [Formula Reference](../app-help-reference/formulas.md)
