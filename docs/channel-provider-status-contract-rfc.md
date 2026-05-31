# Channel, Provider, And Formula Status Contract RFC

## Status

Proposed

## Context

Channels, provider handlers, and formulas often touch several different lifecycle domains in one file:

- external provider status from an API callback or polling response;
- channel auth or connection state;
- delivery or operation status for a send/search/call action;
- workbook cell state;
- user-facing runtime status text.

When these domains use ad hoc strings in logic, provider messages can be mistaken for app state, display text can be mistaken for a result, and generated artifacts can appear materialized before a real file exists.

## Decision

Future channels, provider handlers, formulas, and generated channel extensions must treat status as structured domain state. Provider-native strings may exist only at the boundary or in raw metadata. App-owned logic must branch on enums/registries and boundary-normalized values.

## Required Status Domains

New implementations must model these domains separately:

- Provider raw status: the exact provider payload value, stored only as debug/metadata such as `providerStatusRaw`.
- Provider normalized status: an app-owned enum returned by a provider-specific normalizer.
- Channel status/auth state: `CHANNEL_STATUSES` and `CHANNEL_AUTH_STATES` for account connection readiness, OAuth progress, expiry, and auth errors.
- Provider OAuth result status: `PROVIDER_OAUTH_RESULT_STATUSES` for OAuth callback result pages and redirects.
- Provider API result status: `PROVIDER_API_RESULT_STATUSES` for generic provider responses such as `success`/`error` after boundary normalization.
- Channel delivery status: `CHANNEL_DELIVERY_STATUSES` for queued/sent/delivered/failed/completed delivery lifecycle.
- Voice call/SMS status: `VOICE_CALL_STATUSES`, `VOICE_SMS_STATUSES`, `VOICE_TOOL_STATUSES`, and `VOICE_OUTCOMES` for voice-specific normalized state.
- Email and billing status: `EMAIL_DELIVERY_STATUSES`, `BILLING_SESSION_STATUSES`, and `BILLING_PROVIDER_BALANCE_STATUSES` for notification and payment lifecycle.
- Channel operation status: app-owned operation lifecycle for formula/runtime execution.
- Workbook cell state: serialized only through `getCellStatusName(CELL_STATUSES.*)` and parsed through `normalizeCellStatusCode(...)`.
- Artifact lifecycle: `ARTIFACT_STATUSES`/`artifactStatus`, never `statusText` as a predicate.
- Runtime display text: `runtimeStatusText(RUNTIME_STATUS_CODES.KEY, context)`.

Do not reuse one enum across these domains. Similar words such as `failed`, `error`, `completed`, and `connected` mean different things depending on the domain.

## Provider Boundary Normalizer

Every provider handler that receives status-like values must expose or use a normalizer near the boundary.

```js
export function normalizeProviderJobStatus(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (normalized === 'done') return AI_PROVIDER_JOB_STATUSES.DONE;
  if (normalized === 'failed') return AI_PROVIDER_JOB_STATUSES.FAILED;
  if (normalized === 'queued') return AI_PROVIDER_JOB_STATUSES.QUEUED;
  if (normalized === 'processing') return AI_PROVIDER_JOB_STATUSES.PROCESSING;
  return AI_PROVIDER_JOB_STATUSES.UNKNOWN;
}
```

Rules:

- Provider payload values may be copied to `metadata.providerStatusRaw`.
- Branching outside the normalizer must use normalized app status constants.
- Unknown provider values must map to an explicit unknown/unsupported state or fail with a clear error.
- Contract tests should cover every provider value the handler accepts.

## Channel Handler Contract

Channel handlers should return structured status fields instead of overloading `status`.

```js
return {
  ok: true,
  operationStatus: CHANNEL_DELIVERY_STATUSES.COMPLETED,
  deliveryStatus: CHANNEL_DELIVERY_STATUSES.SENT,
  authState: CHANNEL_AUTH_STATES.CONNECTED,
  displayValue: 'Sent',
  metadata: {
    providerStatusRaw: providerPayload.status,
  },
};
```

Rules:

- `authState` describes account readiness only.
- `deliveryStatus` describes delivery only.
- `operationStatus` describes app execution only.
- `displayValue` is UI copy/result copy, not a lifecycle source of truth.
- Workbook cell state is decided by the runtime/formula adapter and uses `CELL_STATUSES`, not provider or channel strings.

## Formula Result Contract

Formulas that create artifacts, request human action, call providers, or perform async work must return structured lifecycle state.

```js
return {
  kind: FORMULA_RESULT_KINDS.ARTIFACT,
  artifactStatus: ARTIFACT_STATUSES.GENERATING,
  statusCode: RUNTIME_STATUS_CODES.GENERATING_VIDEO,
  value: '',
  attachment: null,
};
```

Rules:

- A formula must not return `Generating...`, `Waiting...`, or provider status text as the computed value.
- UI labels are derived with `runtimeStatusText(...)`.
- Generated artifacts use `artifactStatus` until a real attachment exists.
- Materialized attachment affordances are shown only after durable artifact state exists.
- Nested formulas and future formula blueprints inherit this contract.

## Blueprint Checklist

Every new channel/provider/formula blueprint must include:

- status domains declared up front;
- app-owned enums added to `imports/lib/cell-state.js` or an approved domain registry;
- provider boundary normalizer for external status values;
- tests for the normalizer and runtime adapter;
- guard coverage in `scripts/check-no-hardcoded-domain-statuses.mjs` after migration;
- no branching on user-facing status text;
- no workbook cell-state writes with raw string literals.

## Guarding

After a domain is normalized, add its files to the hardcoded-status guard. Allow provider-native strings only in explicit boundary-normalizer or raw metadata lines.

## Compatibility

Existing provider payloads and stored metadata can keep their raw status fields for compatibility and debugging. App logic must not consume those raw fields directly after a normalizer exists.

## References

- [Cell Status Registry](./architecture/2026-05-29-cell-status-registry.md)
- [Artifact Generation UI Lifecycle](./architecture/2026-05-29-artifact-generation-ui-lifecycle.md)
- [Channel Handler Standard](./channel-handler-standard.md)
- [Channel Development Guide](./channel-development-guide.md)
- [Status Registry Completion Plan](../../../plans/scalability/status-registry-completion-plan.md)
