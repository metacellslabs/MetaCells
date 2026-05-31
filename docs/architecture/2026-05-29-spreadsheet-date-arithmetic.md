# 2026-05-29 Spreadsheet Date Arithmetic

## Context

Date-formatted workbook cells previously stored and referenced the same string as ordinary text. A cell containing `12/05/26` could render through browser `Date` parsing as December 5, 2026, while a dependent formula such as `=@J5+12` concatenated strings and returned `12/05/2612`.

## Decision

Date-formatted cell references now carry spreadsheet date semantics inside the formula engine. A date-formatted cell plus a number adds days, a date-formatted cell minus another date-formatted cell returns the day difference, and date rendering uses the shared spreadsheet date parser instead of browser `new Date(text)` parsing.

The formula engine also exposes spreadsheet-style date/time functions on top of the same typed date value:

- `DATE`, `DATEVALUE`, `YEAR`, `MONTH`, `DAY`
- `EDATE`, `EOMONTH`, `WEEKDAY`, `WEEKNUM`, `DATEDIF`, `TODAY`, `NOW`
- `TIME`, `TIMEVALUE`, `HOUR`, `MINUTE`, `SECOND`

`DATE(...)` and `TODAY()` participate in date arithmetic while a top-level formula result is serialized as ISO text for storage. `NOW()` returns a serial with a fractional day component until custom date-time formats exist. `DATEVALUE(...)` returns a Google Sheets-style serial number. Time values are day fractions, matching spreadsheet arithmetic conventions. Top-level comparisons such as `DATE(2026,5,12)=DATE(2026,5,12)` are routed through a formula comparison helper so typed date values compare by serial instead of JavaScript object identity.

The render layer supports `date`, `time`, and `datetime` cell formats for spreadsheet serial display. Serial values are treated as timezone-less spreadsheet calendar values and rendered with UTC components to avoid browser-local date drift; workbook locale can be supplied through `app.workbookLocale`/`workbook.settings.locale` and otherwise falls back to the browser/runtime locale.

Range references preserve date semantics for date-formatted cells by wrapping each evaluated range item through the same formula reference date wrapper used by single-cell references. Criteria helpers such as `COUNTIF`, `SUMIF`, and `FILTER` parse both the candidate and criteria operand as spreadsheet dates when possible, then compare serials instead of strings.

ISO dates (`YYYY-MM-DD`) are canonical. Slash dates in date-formatted cells are interpreted day-first until workbook-level locale settings exist. Ordinary text cells that happen to look like dates remain text and keep existing string behavior.

## Consequences

The formula engine owns the date wrapper and arithmetic helper so client and server evaluation share the same behavior. The render layer imports the same parser for date display. Existing resolved formulas are not automatically migrated; they must be recomputed to replace old persisted outputs.

Future date work should preserve the distinction between typed date values and plain strings, and should introduce workbook locale/timezone settings before changing slash-date interpretation or making `TODAY()`/future `NOW()` workbook-timezone aware.

## Verification

- `node --test tests/date-formula-runtime.test.mjs tests/formula-engine-errors.test.mjs`
- `npm run check`
- `npm run docs:build`
- MCP verification confirmed `J5` now renders `12/05/2026`; `K5` still shows the old persisted result until recomputed.
