---
sidebar_position: 39
---

# Example: Build An Advanced Formula Workflow

Goal: create a reusable support escalation workflow with retrieval, draft output, review, and package boundary.

## Steps

1. Put a fake customer issue in `A1`.

```text
Customer cannot finish onboarding because billing verification keeps failing.
```

2. Name `A1` as `customer_issue`.

3. Put a small fake policy table in `C1:D4`.

```text
Topic | Policy
Billing verification | Escalate to billing ops with account id and failure screenshot.
Onboarding | Offer guided setup if the user is blocked for more than one day.
Refund | Do not promise refunds before finance review.
```

4. Name `C1:D4` as `support_policy`.

5. Retrieve the closest policy in `B1`.

```text
=VECSEARCH(@support_policy, @customer_issue)
```

6. Draft a reply in `B2`.

```text
Write a concise support reply using @customer_issue and @B1. Do not promise a refund.
```

7. Add a review gate in `B3`.

```text
=CONFIRM("Approve this support reply?", @B2, "", "Approve reply")
```

8. Add an operator fallback in `B4`.

```text
=IFERROR(@B2, "Draft failed. Check customer_issue and support_policy.")
```

9. Package the stable workflow in `B5`.

```text
=NEWFORMULA("support_escalation_pack", [@customer_issue,@support_policy], [@B1,@B2,@B3])
```

10. Run the workflow, inspect `B1:B5` in Cell Inspector, and retry only after fixing missing inputs.

## Result

The workflow has:

- one named customer input;
- one named policy range;
- one retrieval step;
- one draft output;
- one approval step;
- one reusable `NEWFORMULA` package boundary.

## Technique

This example combines retrieval, AI output, human review, fallback text, and packaging.

Use the same pattern for:

- renewal risk review;
- candidate interview summaries;
- content approval workflows;
- incident update drafts;
- customer onboarding checklists.

## Next

Read [Advanced Formulas](./advanced-formulas.md) for the design rules behind the example.
