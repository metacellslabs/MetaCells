---
sidebar_position: 22
---

# Role Blueprint Template

Use this template when creating a new solution guide for a role.

Before drafting, review [Solution Best Practices](./best-practices.md).

## Role

Name the role and describe the work context in one short paragraph.

## Repeated Job

Describe the recurring task in outcome language.

## Current Pain

- What is copied, checked, rewritten, or approved manually?
- Which tools and files are involved?
- What goes wrong when the process is rushed?

## Automation Goal

State the concrete result the automation should produce.

## Inputs

- Required cells, files, URLs, channel objects, or uploaded media.
- Optional inputs and defaults.
- Sensitive inputs that must stay out of docs, screenshots, and package examples.

## Workflow Blueprint

1. Capture the input.
2. Normalize or enrich the data.
3. Generate the core output.
4. Ask for human review when needed.
5. Publish, send, export, or store the result.

## Formula Examples

```text
=NEWFORMULA("role_specific_package", @InputA, @InputB)
```

```text
=CONFIRM("Approve this output?", @Draft, "", "Approve output")
```

```text
=RUN_AT("2026-06-01 09:00", @FollowUp)
```

Replace the examples with formulas that match the role guide. Keep examples small, copyable, and sanitized.

## Channels And Setup

List required channels by name only, for example Gmail, Google Drive, Instagram, LinkedIn, Hub, or mobile push. Describe setup prerequisites without embedding credentials.

## User Flow

Describe how the builder sets up the workbook and how the operator runs it from the app, mobile app, or Hub package.

## Screenshots

Add Puppeteer screenshots when the UI state helps:

- setup screen
- workbook formula state
- generated result
- approval request
- run monitor
- mobile/operator view

Use fake data only.

## Verification

- What should the output look like?
- Which cells or run monitor states prove success?
- What tests or manual checks should run?

## Packaging

Describe what becomes reusable: workbook, virtual formula, Hub package, mobile-installed automation, or scheduled run.

## Guardrails

List review steps, data privacy limits, approval requirements, and actions that should remain human-controlled.
