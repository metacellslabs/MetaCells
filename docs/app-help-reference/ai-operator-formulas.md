---
sidebar_position: 8
---

# AI Operator Formulas

`BRAINSTORM`, `PERSON`, `CONFIRM`, and `INTERACT` are formulas for building AI operator workflows.

Use them when a workflow needs roles, visible context, review, approval, or iterative refinement instead of a single one-off AI answer.

## When To Use This Section

Use these formulas when you need to:

- turn several perspectives into one decision draft;
- create reusable AI reviewer or specialist behavior;
- require human approval before external action;
- review and revise generated output before it becomes final;
- keep risky AI work visible in the workbook.

## Formula Map

| Formula | Role In Workflow | Best For |
| --- | --- | --- |
| `=BRAINSTORM(goal, [materials], participants, [config])` | structured multi-perspective ideation | options, angles, risks, decision drafts |
| `=PERSON(description, [materials])` | reusable AI role/profile | reviewers, specialists, tone profiles |
| `=CONFIRM(message, [media], [channel_action], [action_title])` | human approval gate | sending, publishing, sharing, approving files |
| `=INTERACT(formula, [system_prompt])` | interactive review loop | revising generated text, images, websites, files |

## BRAINSTORM

`=BRAINSTORM(goal, [materials], participants, [config])` - runs a bounded AI brainstorm over a goal, optional materials, participant prompts, and config.

Use it when one answer should consider several perspectives.

Arguments:

- `goal`: the question or decision target.
- `materials`: optional context cells, ranges, files, notes, or lists.
- `participants`: required participant prompts, names, roles, or persona cells.
- `config`: optional settings such as `rounds=2`, `guidanceScale=3`, `outcome=decision memo`, `format=table`, or `style=concise`.

Examples:

```text
=BRAINSTORM("Find renewal risks", @account_notes, [@cs_lead, @finance_reviewer], "rounds=2; outcome=decision memo")
```

```text
=BRAINSTORM("Choose launch angle", [@campaign_brief, @market_notes], @reviewers, "rounds=3; format=ranked list")
```

Case: Renewal Risk Review

1. Put customer notes in `@account_notes`.
2. Put product usage in `@usage_export`.
3. Create participant cells: `@cs_lead`, `@finance_reviewer`, `@support_reviewer`.
4. Run `=BRAINSTORM("Find renewal risks and next actions", [@account_notes, @usage_export], [@cs_lead, @finance_reviewer, @support_reviewer], "rounds=2; outcome=decision memo")`.
5. Review the result for unsupported claims.
6. Use the output as context for a follow-up draft or report.

Best practices:

- Keep participant roles short and distinct.
- Use named cells so reviewers can inspect source context.
- Use `rounds=1` for fast synthesis and `rounds=2` or `rounds=3` when tradeoffs matter.
- Ask for a concrete output shape in `outcome` or `format`.

## PERSON

`=PERSON(description, [materials])` - creates a reusable AI assistant profile/system prompt from a description and optional materials.

Use it when the same reviewer, specialist, or voice should be reused across multiple cells.

Arguments:

- `description`: the role, behavior, limits, and review style.
- `materials`: optional policies, examples, scoring rubrics, brand rules, or reference notes.

Examples:

```text
=PERSON("Careful customer success reviewer. Flag unsupported claims and ask for evidence.", @renewal_policy)
```

```text
=PERSON("SaaS pricing strategist. Be skeptical, concise, and numbers-first.", [@pricing_notes, @positioning_rules])
```

Case: Reusable Reviewer

1. Put review rules in `@review_policy`.
2. Create the reviewer with `=PERSON("Strict client-facing copy reviewer. Check claims, tone, and missing evidence.", @review_policy)`.
3. Name the result `copy_reviewer`.
4. Mention `@copy_reviewer` in AI prompts or use it as a participant in `BRAINSTORM`.
5. Update `@review_policy` when client rules change.

Best practices:

- Put stable behavior in `PERSON`.
- Put task-specific context in the calling prompt or formula.
- Keep materials small and relevant.
- Do not store private credentials, legal terms, or customer secrets in persona materials.

## CONFIRM

`=CONFIRM(message, [media], [channel_action], [action_title])` - requests human confirmation before using an output or deferred channel action.

Use it whenever a workflow reaches a point where a human should approve, reject, or inspect the result.

Arguments:

- `message`: what the reviewer is approving.
- `media`: optional cell, attachment, report, image, PDF, website, or draft output to review.
- `channel_action`: optional supported channel formula to defer until approval.
- `action_title`: optional button label to show in the cell while the request is waiting.

Examples:

```text
=CONFIRM("Approve this customer reply?", @draft_reply, "", "Approve reply")
```

```text
=CONFIRM("Approve this PDF before sending?", @renewal_brief_pdf, GMAIL_SEND(@recipient, @subject, @draft_reply))
```

```text
=CONFIRM("Approve this PDF before sending?", @renewal_brief_pdf, GMAIL_SEND(@recipient, @subject, @draft_reply), "Send follow-up")
```

Case: Approve Before Send

1. Draft the message in `@draft_reply`.
2. Generate supporting media, such as `@renewal_brief_pdf`.
3. Add `=CONFIRM("Approve this customer follow-up?", @renewal_brief_pdf, GMAIL_SEND(@recipient, @subject, @draft_reply), "Send follow-up")`.
4. The cell shows a `Send follow-up` request button until the reviewer responds.
5. The channel action runs only after the reviewer approves it.
6. After a response, the cell shows `Confirmed` or `Rejected`; clicking it opens the archived request.
7. If rejected, revise the draft and rerun the approval step, or open the archived request and confirm it.

Best practices:

- Use `CONFIRM` before email, social posts, public links, file exports, calls, or scheduled external actions.
- Include the exact media or draft the reviewer must inspect.
- Make the message specific: say what approval means.
- Use `action_title` for the visible action button, such as `Send follow-up` or `Publish post`.
- Do not use approval as a substitute for permissions or compliance review.

## INTERACT

`=INTERACT(formula, [system_prompt])` - runs a formula through an interactive review chat before returning the final confirmed result.

Use it when a generated result needs guided revision, not just approve/reject.

Arguments:

- `formula`: the formula or expression to review.
- `system_prompt`: optional review behavior, constraints, or questions the reviewer should ask.

Examples:

```text
=INTERACT(WEBSITE(@website_brief, @proof_points, @hero_image), "Ask for missing proof before approving. Preserve useful layout.")
```

```text
=INTERACT(IMAGE(@hero_prompt), "Help the user refine the prompt until the image matches the campaign brief.")
```

```text
=INTERACT("Review @draft_reply", "Ask for missing evidence before approving")
```

Case: Review A Generated Website

1. Put the page brief in `@website_brief`.
2. Put proof points in `@proof_points`.
3. Put an approved image in `@hero_image`.
4. Use `=INTERACT(WEBSITE(@website_brief, @proof_points, @hero_image), "Review copy, links, and proof. Ask before major changes.")`.
5. Use the interaction panel to request revisions.
6. Approve the final preview.
7. Add `=CONFIRM("Approve this public page?", @reviewed_website, "", "Approve page")` before sharing externally.

Best practices:

- Use `INTERACT` for iterative review.
- Use `CONFIRM` for final approval.
- Keep the system prompt focused on review behavior.
- Use it with generated artifacts such as `WEBSITE`, `IMAGE`, `VIDEO`, `PDF`, and `DOCX`.

## Combined Workflow Example

Use all four formulas when a client-facing output needs ideation, role-based review, interactive refinement, and final approval.

1. Create a reviewer:

```text
=PERSON("Strict customer-facing reviewer. Flag unsupported claims and risky promises.", @review_policy)
```

2. Generate options:

```text
=BRAINSTORM("Choose the strongest renewal save angle", [@account_notes, @usage_export], [@cs_lead, @copy_reviewer], "rounds=2; outcome=ranked options")
```

3. Build a page:

```text
=INTERACT(WEBSITE(@landing_page_brief, @brainstorm_output, @hero_image), "Ask for missing evidence and keep links internal unless provided.")
```

4. Approve before sharing:

```text
=CONFIRM("Approve this public landing page?", @reviewed_page, "", "Approve page")
```

5. Copy a public link only after approval.

## Safety Rules

- Keep source context visible with mentions.
- Use fake data in examples, screenshots, and Hub packages.
- Add `CONFIRM` before external action.
- Review generated artifacts before public links are created.
- Do not put credentials, private customer data, local file paths, provider payloads, or secrets in prompts or examples.

## Related Docs

- [AI Operators](../learn/ai-operators.md)
- [AI Workflows](./ai-workflows.md)
- [Mentioning](./mentioning.md)
- [Share And Public Links](./share-public-links.md)
- [WEBSITE Formula](./website.md)
