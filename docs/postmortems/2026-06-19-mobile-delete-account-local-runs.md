# 2026-06-19 Mobile Delete Account Local Runs

## Summary
Deleting a mobile account removed the backend account but did not clear account-associated state persisted by the mobile shell, so signing in again on the same device could show old local run history. The fix clears mobile local account state after successful backend deletion and broadens backend deletion coverage for actor-owned runtime records.

## Trigger
A user deleted their account from the mobile app, signed in again with the same provider account, and saw old runs.

## Impact
Mobile users could see stale on-device job history after account deletion. Backend virtual formula runs were already removable when stamped with `mobileClientUserId`, but local mobile jobs were not cleared, and some account-owned action/runtime records were not covered by `deleteAppUserAccount`.

## Root Cause
`apps/mobile/src-tauri/src/lib.rs` called `/api/auth/delete-account`, cleared auth, and reset push registration, but left `PersistedState.jobs`, installed automations, pending share state, and other local account state intact. Backend cleanup also only removed action requests by sheet ownership, missing direct user/actor references.

## Fix
`delete_mobile_account` now clears local installed automations, jobs, pending share payloads, auth state, push registration, and pending OAuth notices after backend deletion succeeds. `imports/api/auth/account-deletion.js` now removes direct user-owned action records, related request child records, AI usage events, and billing provider balance checks. Mobile run status also scopes owned backend runs to the authenticated user when an owner stamp exists. Sign in with Apple flows now remember an Apple revocation token when Apple token exchange is configured, and account deletion calls Apple’s revoke endpoint before deleting the local user.

## Verification
Ran JavaScript syntax checks for `server.js`, `imports/api/auth/server.js`, `imports/api/auth/account-deletion.js`, and `tests/account-deletion.test.mjs` with the repo-local Node binary. Ran `cargo check --manifest-path apps/mobile/src-tauri/Cargo.toml`. The new account-deletion regression test was added but could not complete because the local Postgres test database at `127.0.0.1:5433` was not running.

## Follow-Ups
Confirm on a real mobile build that deleting an account removes old local runs, returns to the auth gate, and a fresh sign-in starts with no old job history. Confirm production has Apple private-key token exchange configuration present so Apple revocation tokens are captured for future Apple-authenticated deletions.

## Search Terms
delete account, mobile local runs, delete_mobile_account, PersistedState.jobs, deleteAppUserAccount, mobileClientUserId, Apple account deletion
