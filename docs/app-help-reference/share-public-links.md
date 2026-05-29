---
sidebar_position: 9
---

# Share And Public Links

MetaCells can create shareable links for generated websites, media artifacts, and external URLs.

Use public links when another person, channel, or workflow needs to open a preview without entering the workbook.

## Link Types

| Type | Where it starts | What it shares | Typical use |
| --- | --- | --- | --- |
| Website public link | Workbook cell or HTML preview | A snapshot of a previewable website or attachment cell | Share a generated landing page, HTML report, or website preview |
| Media public link | Media Library | A generated or uploaded media artifact | Share an image, video, PDF, or generated file |
| Short link | `=SHORT(url)` | Any URL you pass into the formula | Campaign links, report links, channel posts |
| Short link stats | `=SHORT_STATS(shortlink, [full])` | Click statistics for a short link | Follow-up, reporting, channel performance |

## Website Public Links

Website public links are created from previewable attachment cells.

The common source is:

```text
=WEBSITE(description, [context...])
```

When the generated HTML preview is open, use **Copy public link** or **Link** in the preview toolbar. MetaCells creates a public path like:

```text
/w/<code>
```

The link points to a stored snapshot of that cell preview. Anyone with the link can view that preview.

Use it for:

- generated landing pages;
- one-page HTML reports;
- microsite drafts;
- approved website previews;
- client review links.

Good workflow:

1. Generate a page with `=WEBSITE(@brief, @context)`.
2. Open the preview.
3. Check copy, media, and links.
4. Add a review gate with `=CONFIRM("Approve this website?", @website_page, "", "Approve website")` when the page is for external use.
5. Copy the public link only after approval.
6. Share the link in the target channel.

## Media Public Links

Media public links are created from the Media Library.

Use **Copy public link** to copy the link. Use **Share** when the browser supports the native share sheet; otherwise MetaCells copies the public link.

Before sharing, use Media Library to search for the artifact, open its fullscreen preview, check the source workbook/cell, and confirm the file is the intended reviewed output.

Media public links are useful for:

- generated images from `=IMAGE(prompt)`;
- generated videos from `=VIDEO(prompt, [referenceImage], [durationSeconds])`;
- generated PDFs, DOCX, XLSX, or other stored artifacts;
- uploaded media that should be reviewed outside the workbook.

Media public links use a signed public token. The generated token currently expires after 30 days.

## Short Links

Use `=SHORT(url)` when you already have a URL and want a compact, trackable link.

Example:

```text
=SHORT(@public_website_url)
```

Use `=SHORT_STATS(shortlink, [full])` to measure the link.

Examples:

```text
=SHORT_STATS(@campaign_shortlink)
=SHORT_STATS(@campaign_shortlink, TRUE)
```

Use short links for:

- social posts;
- campaign URLs;
- public website links;
- external reports;
- channel messages where the destination URL should be compact.

## Combining WEBSITE And SHORT

Use a public website link first, then shorten it when the destination is going into a campaign or channel.

Example workflow:

1. Generate the page:

```text
=WEBSITE(@landing_page_brief, @proof_points, @hero_image)
```

2. Review the page preview.
3. Copy the public website link.
4. Paste that link into `@public_website_url`.
5. Create a trackable short link:

```text
=SHORT(@public_website_url)
```

6. Use the short link in the post, email, or report.
7. Track clicks:

```text
=SHORT_STATS(@campaign_shortlink)
```

## What Public Links Do Not Do

Public links do not make the whole workbook public.

They expose the specific preview or media artifact represented by the link. Keep source cells, private workbook data, credentials, provider settings, and internal notes out of anything you publish.

## Safety Rules

- Review the preview before copying a public link.
- Do not share previews containing private customer data, credentials, unreleased campaign details, local paths, or provider payloads.
- Use fake data in documentation, templates, and Hub packages.
- Treat public links as externally visible.
- Use short links only for destinations that are already safe to share.
- If a public media link expires, create a new one from the Media Library.

## Troubleshooting

Public link button is missing:

- The cell may not be a previewable attachment.
- Generate or upload an artifact first.
- For websites, use `=WEBSITE(...)` and open the HTML preview.

Website public link fails:

- Confirm the workbook is accessible to the current user.
- Confirm the selected cell has a previewable HTML, text, or media attachment.

Media public link fails:

- Confirm the artifact appears in Media Library.
- Public media links require app auth secret configuration on the server.

Short link stays pending:

- Check shortener settings.
- Confirm `=SHORT(url)` receives a non-empty URL.

Stats do not load:

- Confirm the value is a short link created by the configured shortener service.
- Use `=SHORT_STATS(@campaign_shortlink, TRUE)` when you need detailed stats.

## Related Docs

- [WEBSITE Formula](./website.md)
- [Media](./media.md)
- [Built-In Formulas](./formulas.md)
- [Links Shortener](../products/links-shortener.md)
