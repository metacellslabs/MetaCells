# Solution Blueprint Template

## Role

Name the role and describe the work context.

## Repeated Job

The recurring task in outcome language.

## Current Pain

- Manual copy/check/rewrite/approval steps.
- Tools and files involved.
- Failure modes when rushed.

## Automation Goal

The concrete result the automation should produce.

## Inputs

- Required cells, files, URLs, channel objects, or uploaded media.
- Optional inputs and defaults.
- Sensitive inputs that must stay out of docs and screenshots.

## Workflow Blueprint

1. Capture input.
2. Normalize or enrich data.
3. Generate output.
4. Ask for human review when needed.
5. Publish, send, export, or store result.

## Formula Examples

```text
=NEWFORMULA("role_specific_package", @InputA, @InputB)
```

```text
=CONFIRM("Approve this output?", @Draft)
```

## Channels And Setup

List required channels by business name and purpose. Do not include credentials.

## Screenshots

Use fake data and placeholder accounts only.

## Verification

Expected output shape, cells/artifacts to inspect, run states, and package install/run checks.

## Packaging

Workbook, virtual formula, Hub package, mobile-installed automation, or scheduled run.

## Guardrails

Human review, data privacy limits, approval requirements, and risky actions that remain controlled.
