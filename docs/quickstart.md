---
sidebar_position: 3
---

# Quickstart

Use this path to build a small reviewable workflow in 10 steps.

The example creates a client-facing website preview from notes, then adds approval and sharing steps.

## 10-Step Workflow

1. Open the browser workspace at [app.metacells.dev](https://app.metacells.dev).
2. Create a workbook or open an existing workbook.
3. Put source notes in one cell and name it `client_notes`.
4. Put the page goal in another cell and name it `website_brief`.
5. Generate a website preview:

```text
=WEBSITE(@website_brief, @client_notes)
```

6. Open the generated HTML preview.
7. Check copy, layout, media, and links.
8. Add an approval gate:

```text
=CONFIRM("Approve this website preview?", @website_page, "", "Approve website")
```

9. After approval, copy a public website link from the preview toolbar.
10. If the link is for a campaign, shorten it:

```text
=SHORT(@public_website_url)
```

## Minimal Formula Set

Use these formulas first:

- `=WEBSITE(description, [context...])` - create a previewable HTML page.
- `=CONFIRM(message, [media], [channel_action], [action_title])` - require human approval and optionally set the cell button label. [Подробнее >>](./app-help-reference/ai-operator-formulas.md#confirm)
- `=SHORT(url)` - create a compact public link.
- `=SHORT_STATS(shortlink, [full])` - measure a short link.
- `=NEWFORMULA(name, inputs, outputs)` - package stable workflow logic.

## Good Naming Pattern

Name inputs by purpose:

```text
client_notes
website_brief
hero_image
approval_status
public_website_url
campaign_shortlink
```

Then formulas read like the workflow:

```text
=WEBSITE(@website_brief, @client_notes, @hero_image)
```

## Safety Checklist

Before sharing any output:

- remove private customer data from examples;
- check every generated link;
- preview every artifact;
- use `CONFIRM` before external actions;
- only create public links for approved outputs;
- use fake data in screenshots, templates, and Hub packages.

## Next Steps

- [Welcome](./welcome.md)
- [WEBSITE Formula](./app-help-reference/website.md)
- [Share And Public Links](./app-help-reference/share-public-links.md)
- [Artifacts And Preview](./learn/artifacts-preview.md)
- [NEWFORMULA](./learn/newformula.md)
