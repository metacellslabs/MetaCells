# Formula Reference Template

## Formula

`NAME(argument, [optionalArgument])`

## Purpose

What the formula produces and when to use it.

## Inputs

- `argument`: expected type and meaning.
- `[optionalArgument]`: default behavior.

## Examples

```text
=NAME(@InputCell, "sample option")
```

Expected result:

```text
Sample output shape
```

## Runtime Behavior

Whether the formula is deterministic, effectful, queued, cached, scheduled, media-aware, or channel-backed.

## Setup

Required provider, channel, service, or feature flag names only. Do not include credentials.

## Edge Cases

Invalid inputs, empty values, dependency waiting states, retry behavior, and user-facing errors.

## Verification

Unit tests, integration checks, sample workbook behavior, or Puppeteer screenshots.
