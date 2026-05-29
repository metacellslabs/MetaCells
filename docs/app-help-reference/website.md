---
sidebar_position: 8
---

# WEBSITE Formula

`=WEBSITE(description, [context...])` - creates a rendered static HTML website attachment from a description and optional context.

Use `WEBSITE` when the output should be a previewable web page, landing page, one-page report, microsite draft, or interactive-looking static artifact instead of plain text.

Aliases:

- `=website(description, [context...])`
- `=WEB(description, [context...])`
- `=WEBPAGE(description, [context...])`
- `=PAGE(description, [context...])`

## What It Returns

The formula returns an HTML attachment.

During generation the cell can show a pending attachment with status `Generating website...`. After generation, the cell resolves to an attachment with:

- file type `text/html`;
- generated kind `WEBSITE`;
- a generated filename based on the description;
- preview/open/download behavior through the normal artifact UI.

The generated page is static HTML. It should not depend on custom JavaScript.

## Arguments

`description` is required.

Use it to describe the page goal, audience, structure, copy direction, design constraints, and call to action.

`context...` is optional.

Pass one or more cells, named cells, ranges, or attachment cells. Context can include:

- text cells;
- named ranges;
- tables;
- generated image attachments;
- generated video attachments;
- audio attachments;
- PDFs or other files with available metadata or extracted text.

## Examples

Simple landing page:

```text
=WEBSITE("Landing page for a workflow audit offer. Audience: operations leaders. CTA: book a 30 minute review.")
```

Landing page with structured context:

```text
=WEBSITE("Create a conversion-focused landing page for this renewal risk package.", @value_props, @proof_points, @cta)
```

Page that uses a generated image:

```text
=WEBSITE("Create a product announcement page. Use the image as the hero visual.", @announcement_copy, @hero_image)
```

Page from a table:

```text
=WEBSITE("Create a comparison page from this pricing table. Keep it concise and executive-friendly.", @pricing_table)
```

Nested example with generated media:

```text
=WEBSITE(
  "Create a one-page launch page. Use the generated hero image and include the short product video.",
  IMAGE(@hero_prompt),
  VIDEO(@video_prompt, @hero_image, 6),
  @launch_notes
)
```

## Context Handling

Text context is serialized into the generation prompt with a reference label.

Range context is serialized row by row. Use named ranges when possible, because names make the prompt easier to inspect:

```text
=WEBSITE("Create a customer proof page from these examples.", @case_studies)
```

Attachment context is passed as metadata plus a safe placeholder. When an image, video, audio, or file has a stored artifact id, `WEBSITE` gives the generator a placeholder such as:

```text
{{WEBSITE_ASSET:<artifact-id>}}
```

The generated HTML must use that exact placeholder as `src` or `href` when it includes the asset. The runtime can then resolve the placeholder to the real artifact URL for preview.

For image attachments, the formula explicitly tells the generator to include the image unless the description says not to.

## Good Description Pattern

Write the description as an implementation brief:

```text
=WEBSITE(
  "Create a single-page website for a finance automation package.
  Audience: CFOs and finance operations leads.
  Sections: hero, pain, workflow, proof, FAQ, CTA.
  Tone: direct, practical, no hype.
  CTA: clone the package in MetaCells.",
  @package_summary,
  @workflow_steps,
  @hero_image
)
```

Include:

- audience;
- purpose;
- sections;
- tone;
- CTA;
- visual constraints;
- context cells to reuse.

Avoid vague prompts like:

```text
=WEBSITE("Make a nice website")
```

## Link Rules

`WEBSITE` is strict about links.

The generated page should not invent pages that do not exist. Navigation links should point to sections inside the same HTML document, for example:

```html
<a href="#pricing">Pricing</a>
```

External URLs are allowed only when the description or context explicitly provides them.

## Refining A Website

When `WEBSITE` is used inside an interactive review flow, MetaCells can pass the current generated HTML back into the next generation step.

Use refinement instructions that change the existing page instead of restating the whole original brief:

```text
Make the hero shorter, add a proof section after the workflow, and keep the existing image.
```

The generator is instructed to preserve useful structure, styling, media references, and copy that still fits.

## Review Workflow

Use a review step before publishing:

1. Put the page brief in `@website_brief`.
2. Put source material in named cells such as `@value_props`, `@proof_points`, and `@hero_image`.
3. Generate the page with `=WEBSITE(@website_brief, @value_props, @proof_points, @hero_image)`.
4. Open the HTML preview from the cell or Cell Inspector.
5. Check copy, layout, links, and media.
6. Revise the brief or use an interactive refinement.
7. Add `=CONFIRM("Approve this website?", @website_page, "", "Approve website")` before using it externally.

## Public Links

After the generated HTML preview is reviewed, use **Copy public link** or **Link** in the preview toolbar to create a public website preview link.

MetaCells creates a public path like:

```text
/w/<code>
```

The link points to a stored snapshot of the previewable cell. Anyone with the link can view that preview, so only create it after checking the generated page.

Use public website links for client review, social campaign destinations, lightweight reports, and landing pages. If you need a compact or trackable campaign URL, copy the public website link into a cell and use:

```text
=SHORT(@public_website_url)
```

Read [Share And Public Links](./share-public-links.md) for the full sharing workflow.

## Common Problems

Empty result:

- The `description` argument is empty.

Generation unavailable:

- The active runtime does not expose website generation.
- Check AI/provider setup before retrying.

Missing image or video:

- Confirm the referenced cell is a stored attachment.
- Pass the attachment cell as a separate context argument.
- Tell the formula how to use it: `Use @hero_image as the hero visual`.

Bad links:

- Add explicit external URLs in context.
- Ask for same-page anchors only.
- Review all links before publishing.

Too much context:

- Pass the smallest useful named ranges.
- Summarize long source material before giving it to `WEBSITE`.

## Safety Rules

- Do not put secrets, credentials, private customer data, or local file paths in the description.
- Do not publish generated pages before review.
- Use fake sample data in shared packages, screenshots, and documentation.
- Treat generated HTML as an artifact to inspect, not as final approved marketing copy.

## Related Docs

- [Artifacts And Preview](../learn/artifacts-preview.md)
- [Media](./media.md)
- [Mentioning](./mentioning.md)
- [Nested Formula Examples](./nested-formulas.md)
