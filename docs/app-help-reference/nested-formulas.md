---
sidebar_position: 8
---

# Nested Formula Examples

Use nested formulas when a single cell needs a small, inspectable transformation. Keep large workflows split across named cells.

- `=IFERROR(XLOOKUP(lookupValue, lookupRange, returnRange, ifNotFound), fallback)` - lookup with a second safety fallback.
  Examples: `=IFERROR(XLOOKUP(@AccountId, @AccountIds, @AccountOwners, "Owner not found"), "Check account table")`.
- `=IF(AND(condition1, condition2), valueIfTrue, valueIfFalse)` - require multiple checks before choosing an output.
  Examples: `=IF(AND(@risk_score > 80, @contract_value > 50000), "Escalate", "Monitor")`.
- `=IF(OR(condition1, condition2), valueIfTrue, valueIfFalse)` - choose an output when any check is true.
  Examples: `=IF(OR(@is_enterprise, @has_security_review), "Use enterprise workflow", "Use standard workflow")`.
- `=UPPER(TRIM(text))` - clean pasted text and normalize it to uppercase.
  Examples: `=UPPER(TRIM(@country_code))`.
- `=ROUND(AVERAGE(values), digits)` - calculate an average and round it for display.
  Examples: `=ROUND(AVERAGE(@WeeklyUsage), 1)`.
- `=COUNTA(FILTER(range, criteriaRange, criteria))` - count rows returned by a filtered table.
  Examples: `=COUNTA(FILTER(@PipelineTable, @PipelineStage, "Blocked"))`.
- `=INDEX(VECLOOKUPS(region, value, columnToReturn, numberOfResults), rowNumber)` - take the first semantic lookup result.
  Examples: `=INDEX(VECLOOKUPS(@PolicyTable, @customer_question, 2, 3), 1)`.
- `=CONFIRM(message, PDF(name, content), [channel_action], [action_title])` - generate a file and ask for human approval before use.
  Examples: `=CONFIRM("Approve this brief?", PDF("renewal-brief.pdf", @renewal_brief), "", "Approve brief")`.
- `=RUN_ON(description, target, [with_confirmation])` - schedule a target cell that contains the approval or action logic.
  Examples: `=RUN_ON("friday 15:00", @weekly_pipeline_review)`, put `=CONFIRM("Approve weekly pipeline review?", @weekly_pipeline_review, "", "Approve review")` in the target workflow when approval is required.
- `=NEWFORMULA(name, inputs, outputs)` - package a workflow with named input and output cells instead of nesting the whole workflow in the definition.
  Examples: `=NEWFORMULA("support_review_pack", [@customer_notes,@support_policy], [@draft_reply,@escalation_note,@reply_approval])`, put `=CONFIRM("Approve reply?", @draft_reply, "", "Approve reply")` in `reply_approval`.
