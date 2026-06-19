---
sidebar_position: 7
---

# Built-In Formulas

Use examples as shapes. Replace sample cell names with your workbook names.

- `=ABS(value)` - returns the absolute value of a number.
  Examples: `=ABS(@monthly_variance)`, `=ABS(@refund_delta)`.
- `=AND(value1, value2, ...)` - returns `TRUE` only when every argument is truthy.
  Examples: `=AND(@has_budget, @legal_approved, @launch_date_ready)`, `=AND(@risk_score > 80, @contract_value > 50000)`.
- `=AUDIO(text)` - generates an audio attachment from text using the local TTS service.
  Examples: `=AUDIO(@voiceover_script)`, `=AUDIO("Your weekly pipeline review is ready.")`.
- `=AVERAGE(value1, value2, ...)` - returns the arithmetic mean of numeric values.
  Examples: `=AVERAGE(@NPS_Scores)`, `=AVERAGE(@Week1Usage, @Week2Usage, @Week3Usage)`.
- `=BRAINSTORM(goal, [materials], participants, [config])` - runs a bounded AI brainstorm over a goal, optional materials, participants, and config. [Подробнее >>](./ai-operator-formulas.md#brainstorm)
  Examples: `=BRAINSTORM("Find renewal risks", @account_notes, [@cs_lead,@finance_reviewer], "rounds=2")`, `=BRAINSTORM("Generate launch angles", [@campaign_brief,@market_notes], @reviewers, "rounds=3")`.
- `=CONFIRM(message, [media], [channel_action], [action_title])` - requests human confirmation before using an output or deferred channel action. [Подробнее >>](./ai-operator-formulas.md#confirm)
  Examples: `=CONFIRM("Approve this customer reply?", @draft_reply, "", "Approve reply")`, `=CONFIRM("Approve this PDF?", @renewal_brief_pdf, GMAIL_SEND(@recipient, @subject, @draft_reply), "Send follow-up")`.
- `=COUNT(value1, value2, ...)` - counts numeric values only.
  Examples: `=COUNT(@DealValues)`, `=COUNT(@Q1Revenue, @Q2Revenue, @Q3Revenue)`.
- `=COUNTA(value1, value2, ...)` - counts non-empty values.
  Examples: `=COUNTA(@CandidateNames)`, `=COUNTA(@A2:A50)`.
- `=COUNTIF(range, criteria)` - counts values in a range that match a criteria string.
  Examples: `=COUNTIF(@RiskLevel, "High")`, `=COUNTIF(@DealValues, ">50000")`.
- `=DATE(year, month, day)` - returns a spreadsheet date from numeric parts.
  Examples: `=DATE(2026, 5, 12)`, `=DATE(2026, 5, 12) + 12`.
- `=DATEVALUE(dateText)` - converts a date value or date text to its spreadsheet serial number.
  Examples: `=DATEVALUE("2026-05-12")`, `=DATEVALUE(@contract_start)`.
- `=DATEDIF(startDate, endDate, unit)` - returns the difference between two dates using `D`, `M`, or `Y`.
  Examples: `=DATEDIF(@contract_start, TODAY(), "M")`, `=DATEDIF(@trial_start, @trial_end, "D")`.
- `=DAY(date)` - returns the day of month from a date.
  Examples: `=DAY(@contract_start)`, `=DAY(DATE(2026, 5, 12))`.
- Date-formatted cells behave like spreadsheet dates in simple arithmetic. A date cell plus a number adds that many days, and one date cell minus another returns the day difference.
  Examples: if `@contract_start` is a date-formatted cell containing `12/05/26`, `=@contract_start+12` returns `2026-05-24`; `=@contract_end-@contract_start` returns the number of days between them. ISO dates such as `2026-05-12` are safest; slash dates in date-formatted cells are interpreted day-first.
- Date, time, and date time cell formats display spreadsheet serial numbers as calendar values.
  Examples: a date-formatted cell containing `46154` displays as May 12, 2026; a time-formatted cell containing `46154.5` displays noon.
- Date-formatted ranges compare as spreadsheet dates in criteria formulas.
  Examples: `=COUNTIF(@ContractDates, ">=2026-05-12")`, `=SUMIF(@ContractDates, "<2026-06-01", @Amounts)`, `=FILTER(@Deals, @ContractDates, ">=2026-05-12")`.
- `=DOCX(name, content)` - creates a DOCX attachment from Markdown or text content.
  Examples: `=DOCX("meeting-brief.docx", @meeting_brief)`, `=DOCX("candidate-pack.docx", @interview_summary)`.
- `=EDATE(startDate, months)` - returns the date a number of months before or after a start date.
  Examples: `=EDATE(@contract_start, 1)`, `=EDATE(DATE(2026, 5, 31), 1)`.
- `=EOMONTH(startDate, months)` - returns the last day of the month before or after a start date.
  Examples: `=EOMONTH(@contract_start, 0)`, `=EOMONTH(TODAY(), 1)`.
- `=FILE(name, content, [type])` - creates a downloadable file attachment from content.
  Examples: `=FILE("support-notes.txt", @support_summary)`, `=FILE("source-metadata.txt", _@source_file, "TEXT")`.
- `=FILTER(range, criteriaRange, criteria)` - returns rows from `range` whose aligned criteria values match.
  Examples: `=FILTER(@PipelineTable, @PipelineStage, "Blocked")`, `=FILTER(@TicketTable, @Priority, "High")`.
- `=HOUR(time)` - returns the hour from a time value.
  Examples: `=HOUR(TIME(13, 30, 0))`, `=HOUR(TIMEVALUE("1:30 PM"))`.
- `=IF(condition, valueIfTrue, valueIfFalse)` - returns one value when the condition is truthy and another when it is not.
  Examples: `=IF(@risk_score > 80, "Escalate", "Monitor")`, `=IF(@approved, @draft_reply, "Waiting for approval")`.
- `=IFERROR(value, fallback)` - returns fallback when the value resolves to an error-like result.
  Examples: `=IFERROR(@generated_summary, "Summary failed. Check source notes.")`, `=IFERROR(XLOOKUP(@AccountId, @AccountIds, @Owners, "Owner not found"), "Check account table")`.
- `=IMAGE(prompt, [referenceImage])` - generates an image attachment when the active AI provider supports image generation. When the second argument is an `@image` attachment, supported providers use it as the reference image and treat the prompt as edit instructions.
  Examples: `=IMAGE("Clean product mockup on white background for a billing dashboard")`, `=IMAGE("Change the background to a white studio", @product_photo)`.
- `=INDEX(range, rowNumber, [columnNumber])` - returns a value from a range by 1-based row and optional column index.
  Examples: `=INDEX(@TopAccounts, 1)`, `=INDEX(@TopAccounts, 1, 3)`.
- `=INTERACT(formula, [system_prompt])` - runs a formula through an interactive review chat before returning the final confirmed result. [Подробнее >>](./ai-operator-formulas.md#interact)
  Examples: `=INTERACT("Review @draft_reply")`, `=INTERACT("Review @draft_reply", "Ask for missing evidence before approving")`.
- `=LEFT(text, [count])` - returns the leftmost characters from text.
  Examples: `=LEFT(@AccountId)`, `=LEFT(@AccountId, 3)`.
- `=LEN(value)` - returns the length of a text value.
  Examples: `=LEN(@draft_subject)`, `=LEN(TRIM(@company_name))`.
- `=LOWER(text)` - converts text to lowercase.
  Examples: `=LOWER(@lead_email)`, `=LOWER(TRIM(@domain_name))`.
- `=MATCH(lookupValue, lookupRange, [matchType])` - returns the 1-based position of a matching value.
  Examples: `=MATCH(@selected_sku, @SkuList)`, `=MATCH(@selected_sku, @SkuList, 0)`.
- `=MAX(value1, value2, ...)` - returns the highest numeric value from the inputs.
  Examples: `=MAX(@WeeklyUsage)`, `=MAX(@Q1Revenue, @Q2Revenue, @Q3Revenue)`.
- `=MIN(value1, value2, ...)` - returns the lowest numeric value from the inputs.
  Examples: `=MIN(@WeeklyUsage)`, `=MIN(@Q1Revenue, @Q2Revenue, @Q3Revenue)`.
- `=MINUTE(time)` - returns the minute from a time value.
  Examples: `=MINUTE(TIME(13, 30, 45))`, `=MINUTE(TIMEVALUE("13:30"))`.
- `=MONTH(date)` - returns the month number from a date.
  Examples: `=MONTH(@contract_start)`, `=MONTH(DATE(2026, 5, 12))`.
- `=NEWFORMULA(name, inputs, outputs)` - registers a reusable runtime formula package. See [NEWFORMULA](../learn/newformula.md).
  Examples: `=NEWFORMULA("renewal_risk_review", [@account_notes,@usage_export], [@risk_summary,@draft_email])`, `=NEWFORMULA("customer_report", @customer_brief, @customer_report)`.
- `=NOW()` - returns the current date and time as a spreadsheet serial number.
  Examples: `=NOW()`, `=HOUR(NOW())`.
- `=OR(value1, value2, ...)` - returns `TRUE` when any argument is truthy.
  Examples: `=OR(@is_enterprise, @has_security_review, @manual_override)`, `=OR(@risk_score > 80, @customer_requested_escalation)`.
- `=PDF(name, content)` - creates a PDF attachment from content.
  Examples: `=PDF("renewal-brief.pdf", @renewal_brief)`, `=PDF("weekly-summary.pdf", @weekly_pipeline_review)`.
- `=PERSON(description, [materials])` - creates a reusable AI assistant profile/system prompt. [Подробнее >>](./ai-operator-formulas.md#person)
  Examples: `=PERSON("Careful customer success reviewer")`, `=PERSON("Careful customer success reviewer", @renewal_policy)`.
- `=RIGHT(text, [count])` - returns the rightmost characters from text.
  Examples: `=RIGHT(@invoice_id)`, `=RIGHT(@invoice_id, 4)`.
- `=ROUND(value, [digits])` - rounds a number to the requested decimal places.
  Examples: `=ROUND(@conversion_rate)`, `=ROUND(@conversion_rate, 2)`.
- `=RUN_AT(when, target, [with_confirmation])` - registers one explicit scheduled invocation without executing the target during formula evaluation.
  Examples: `=RUN_AT("2026-06-01 09:00", @weekly_brief)`, `=RUN_AT("2026-06-01T09:00:00+03:00", @weekly_brief, false)`.
- `=RUN_ON(description, target, [with_confirmation])` - registers a natural-language or recurring scheduled invocation.
  Examples: `=RUN_ON("monday 09:00", @pipeline_review)`, `=RUN_ON("weekday 17:00", @daily_digest, false)`.
- `=SELECT(options)` - renders a dropdown in the cell and returns the selected value.
  Examples: `=SELECT(["New","In review","Approved","Blocked"])`, `=SELECT(@StatusOptions)`.
- `=SECOND(time)` - returns the second from a time value.
  Examples: `=SECOND(TIME(13, 30, 45))`, `=SECOND(TIMEVALUE("13:30:45"))`.
- `=SET_NAME(cell_ref, name)` - assigns or clears a workbook name for a target cell or range.
  Examples: `=SET_NAME(A1, "account_notes")`, `=SET_NAME(A1:D20, "pipeline_table")`.
- `=SHORT(url)` - creates a short link through the configured shortener service.
  Examples: `=SHORT(@landing_page_url)`, `=SHORT("https://example.com/demo")`.
- `=SPEAK(text)` - speaks text through client system TTS and returns the same text.
  Examples: `=SPEAK(@call_script)`, `=SPEAK("Pipeline review is ready.")`.
- `=SHORT_STATS(shortlink, [full])` - returns click statistics for a short link.
  Examples: `=SHORT_STATS(@campaign_shortlink)`, `=SHORT_STATS(@campaign_shortlink, TRUE)`.
- `=SUM(value1, value2, ...)` - adds numbers from cells, ranges, lists, or scalar values.
  Examples: `=SUM(@ClosedWonValues)`, `=SUM(@Q1Revenue, @Q2Revenue, @Q3Revenue)`.
- `=SUMIF(range, criteria, [sumRange])` - adds values whose matching range entries satisfy a criteria string.
  Examples: `=SUMIF(@DealValues, ">50000")`, `=SUMIF(@Region, "EMEA", @Revenue)`.
- `=TIME(hour, minute, second)` - returns a time as a fraction of a day.
  Examples: `=TIME(12, 0, 0)`, `=TIME(13, 30, 45)`.
- `=TIMEVALUE(timeText)` - converts a time string to a fraction of a day.
  Examples: `=TIMEVALUE("13:30")`, `=TIMEVALUE("1:30 PM")`.
- `=TODAY()` - returns the current date as `YYYY-MM-DD`.
  Examples: `=TODAY()`, `=DATEDIF(@contract_start, TODAY(), "M")`.
- `=TRIM(value)` - removes leading/trailing spaces and collapses repeated internal whitespace.
  Examples: `=TRIM(@pasted_company_name)`, `=TRIM("  Acme   Inc  ")`.
- `=UPPER(text)` - converts text to uppercase.
  Examples: `=UPPER(@country_code)`, `=UPPER(TRIM(@country_code))`.
- `=VECLOOKUPS(region, value, columnToReturn, [numberOfResults])` - ranks rows by semantic similarity and spills values from the requested return column.
  Examples: `=VECLOOKUPS(@PolicyTable, @customer_question, 3)`, `=VECLOOKUPS(@PolicyTable, @customer_question, 3, 5)`.
- `=VECSEARCH(region, value)` - returns the closest semantic match from a region.
  Examples: `=VECSEARCH(@KnowledgeBase, @customer_question)`, `=VECSEARCH(@CaseStudies, @lead_description)`.
- `=VIDEO(prompt, [referenceImage], [durationSeconds])` - generates a video attachment, optionally with a reference image and custom duration.
  Examples: `=VIDEO("Short product walkthrough for the dashboard")`, `=VIDEO("Short product walkthrough for the dashboard", @hero_image, 5)`.
- `=VLOOKUP(lookupValue, table, columnIndex, [exactMatch])` - looks for a value in the first table column and returns another column from the same row.
  Examples: `=VLOOKUP(@selected_sku, @PriceTable, 3)`, `=VLOOKUP(@selected_sku, @PriceTable, 3, TRUE)`.
- `=WEEKDAY(date, [type])` - returns the weekday number for a date. Type `1` starts Sunday at `1`; type `2` starts Monday at `1`.
  Examples: `=WEEKDAY(@contract_start)`, `=WEEKDAY(TODAY(), 2)`.
- `=WEEKNUM(date, [type])` - returns the week number for a date.
  Examples: `=WEEKNUM(@contract_start)`, `=WEEKNUM(TODAY(), 2)`.
- `=WEBSITE(description, [context...])` - creates a rendered static HTML website attachment from a description and optional text, range, image, video, audio, or file context. [Подробнее >>](./website.md)
  Examples: `=WEBSITE("Landing page for the renewal risk package")`, `=WEBSITE("Landing page for the renewal risk package", @value_props, @screenshots)`.
- `=XLOOKUP(lookupValue, lookupRange, returnRange, [ifNotFound])` - looks for a value in one range and returns the aligned value from another range.
  Examples: `=XLOOKUP(@AccountId, @AccountIds, @AccountOwners)`, `=XLOOKUP(@AccountId, @AccountIds, @AccountOwners, "Owner not found")`.
- `=XLS(name, content...)` - creates an XLSX attachment from one or more cells, regions, AI list/table cells, or ref arrays.
  Examples: `=XLS("pipeline-review.xlsx", @PipelineTable)`, `=XLS("pipeline-review.xlsx", @PipelineTable, @RiskSummary)`.
- `=YEAR(date)` - returns the year from a date.
  Examples: `=YEAR(@contract_start)`, `=YEAR(TODAY())`.
