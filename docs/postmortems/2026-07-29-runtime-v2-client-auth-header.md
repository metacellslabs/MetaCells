# 2026-07-29 Runtime V2 Client Auth Header

## Summary

Authenticated local users could load the workbook shell and connect an authenticated WebSocket, but the workbook then showed `Runtime V2 request failed with HTTP 401`.

## Trigger

Opening a workbook using the development-default `v2-only` authority caused the frontend to read its rollout from `/api/v2`.

## Impact

Runtime V2 workbook loading was blocked whenever app authentication was enabled, including local development with a valid stored session.

## Root Cause

`imports/ui/metacell/runtime/runtime-v2-client.js` used the browser's raw `fetch`. App access tokens are stored client-side and must be attached through the shared `fetchWithAppAuth` transport, so the Runtime V2 request reached the protected router without an `Authorization` header.

## Fix

The Runtime V2 client now uses `fetchWithAppAuth` for every V2 request. This adds the current bearer token and preserves the shared one-time refresh-and-retry behavior for expired access tokens.

A regression test confirms that Runtime V2 projection requests include the stored bearer token.

## Verification

- `node --test tests/runtime-v2-client.test.mjs`
- `node --test tests/app-auth-client-runtime.test.mjs`
- `node scripts/check-dependency-version-entrypoints.mjs`
- Reference runtime-formula regression: 18 tests passed.
- `npm run docs:build`
- Rebuilt and restarted the local app.
- Opened the affected local workbook through the authenticated cell-state browser flow.
- Confirmed the Runtime V2 rollout request returned HTTP 200 with an authenticated user context.

## Follow-Ups

None.

## Search Terms

Runtime V2, HTTP 401, Authorization header, bearer token, `fetchWithAppAuth`, workbook rollout, local authentication
