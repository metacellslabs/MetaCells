# Security OWASP Top 50 Remediation Plan

## Scope

This plan covers the `apps/app` security audit performed against the current OWASP Top 10 2025 categories.

OWASP does not define an official "Top 50" list. In this document, "Top 50" means the 50 concrete findings found in the local `apps/app` codebase, ranked by exploitability, blast radius, and implementation urgency.

Primary OWASP mapping:

- A01 Broken Access Control
- A02 Security Misconfiguration
- A03 Software Supply Chain Failures
- A04 Cryptographic Failures
- A05 Injection
- A06 Insecure Design
- A07 Authentication Failures
- A08 Software or Data Integrity Failures
- A09 Security Logging and Alerting Failures
- A10 Mishandling of Exceptional Conditions

## Remediation Principles

- Default to deny for privileged capabilities.
- Treat files, URLs, artifacts, channels, and packages as untrusted until authorized.
- Keep secrets server-side and encrypted at rest.
- Add coarse-grained guardrails first, then tighten individual surfaces.
- Prefer explicit role and ownership checks over hidden assumptions in UI state.
- Keep local desktop convenience features behind desktop-only trust boundaries.

## Priority Bands

### P0: Block Remote Code Execution and Unauthenticated Data Access

P0 work should be completed before exposing this app to untrusted users or networks.

1. Disable the Shell channel by default.
   - Files:
     - `imports/api/channels/connectors/SHELL.js`
     - `imports/api/channels/server/handlers/shell.js`
     - `imports/api/settings/index.js`
     - `imports/api/channels/server/index.js`
   - Work:
     - Set Shell connector default `enabled` to `false`.
     - Require an explicit server env flag, for example `METACELLS_ENABLE_SHELL_CHANNEL=true`.
     - Add admin-only enforcement before adding, testing, or sending through Shell.
     - Restrict allowed `shellPath` and `workingDirectory` to configured allowlists.
   - Acceptance:
     - Shell channel cannot be added or executed by a normal authenticated user.
     - Shell channel is unavailable when the env flag is absent.
     - Tests cover denied `channels.send` and denied `settings.addCommunicationChannel('shell')`.

2. Make app auth required for non-local deployments.
   - Files:
     - `imports/api/auth/index.js`
     - `imports/api/auth/server.js`
     - `server.js`
     - `.env.example`
   - Work:
     - Change production default so auth-disabled mode is only allowed for explicit local/dev mode.
     - Fail startup if public bind or production mode runs without `METACELLS_AUTH_REQUIRED=true`.
   - Acceptance:
     - `/api/rpc`, automation routes, and settings routes reject unauthenticated requests by default.
     - Startup fails loudly for unsafe production auth config.

3. Add ownership checks to artifact and channel attachment downloads.
   - Files:
     - `imports/api/artifacts/index.js`
     - `imports/api/artifacts/server.js`
     - `imports/api/channels/events-server.js`
     - `imports/api/sheets/index.js`
     - `server.js`
   - Work:
     - Store owner metadata on text and binary artifacts.
     - Require bearer auth for artifact and channel event attachment routes when app auth is enabled.
     - Resolve the current user and verify owner/workbook access before serving bytes.
     - Keep a signed temporary URL path only if needed for email/mobile downloads.
   - Acceptance:
     - User A cannot fetch User B artifacts by id.
     - Legacy ownerless artifacts are denied unless explicitly public.
     - Tests cover `/artifacts/:id` and `/channel-events/:id/attachments/:id`.

4. Remove arbitrary local file reads from public RPC.
   - Files:
     - `imports/api/files/index.js`
   - Work:
     - Remove or feature-flag `files.extractContentFromPath`.
     - If still needed for desktop/dev, restrict to configured workspace/import directories.
     - Reject `file://` outside allowlisted roots.
   - Acceptance:
     - RPC cannot read `.env`, credentials, arbitrary home files, or system paths.
     - Tests cover allowed and denied paths.

5. Add SSRF protection for server-side fetches.
   - Files:
     - `imports/api/ai/index.js`
     - `imports/api/provider-packages/index.js`
     - `imports/api/channels/server/handlers/imap.js`
     - `imports/api/channels/connectors/GMAIL.js`
   - Work:
     - Introduce a shared outbound URL/network policy helper.
     - Block localhost, private RFC1918 ranges, link-local, metadata IPs, and non-HTTP(S) schemes.
     - For Gmail, restrict defaults to known Google endpoints unless an admin enables custom hosts.
     - Apply policy before `fetch`, IMAP connect, SMTP connect, and provider health checks.
   - Acceptance:
     - Requests to `127.0.0.1`, `localhost`, `169.254.169.254`, private LAN IPs, and IPv6 local ranges are rejected.
     - Tests cover `ai.fetchUrlMarkdown`, provider health, and custom mail host validation.

### P1: Protect Secrets, Sessions, and Privileged Settings

6. Encrypt OAuth grants and channel secrets at rest.
   - Files:
     - `imports/api/oauth/index.js`
     - `imports/api/channels/server/oauth-sessions.js`
     - `imports/api/settings/index.js`
   - Work:
     - Add server-side encryption helpers backed by a required secret key.
     - Encrypt refresh tokens, access tokens, app passwords, API keys, hub tokens, shortener tokens, and channel OAuth session settings.
     - Add lazy migration for existing plaintext records.
   - Acceptance:
     - Database rows do not contain plaintext tokens after write/migration.
     - Existing records still work through decrypt-on-read migration.

7. Stop returning API keys and tokens from `settings.get`.
   - Files:
     - `imports/api/settings/index.js`
     - UI settings components that currently expect full secrets.
   - Work:
     - Return masked secret metadata only, for example `hasApiKey`.
     - Add write-only update flows for replacing secrets.
   - Acceptance:
     - Browser network responses do not include AI provider keys, hub tokens, shortener tokens, or channel passwords.

8. Add role gates for settings, package imports, and channels.
   - Files:
     - `imports/api/settings/index.js`
     - `imports/api/provider-packages/index.js`
     - `imports/api/channel-packages/index.js`
     - `imports/api/channels/server/index.js`
   - Work:
     - Add `requireAdmin(context)` helper.
     - Apply it to provider config, job settings, hub publish settings, shortener settings, channel add/update/delete/test/send for privileged connectors, and package imports.
   - Acceptance:
     - Normal users cannot change global runtime config, import packages, or configure privileged channels.
     - Admin users can perform existing workflows.

9. Restrict Google login to allowed domains or users.
   - Files:
     - `imports/api/auth/index.js`
     - `.env.example`
   - Work:
     - Add `METACELLS_AUTH_ALLOWED_EMAILS` and `METACELLS_AUTH_ALLOWED_DOMAINS`.
     - Enforce after Google profile email verification.
   - Acceptance:
     - Verified Google accounts outside policy are rejected.

10. Improve refresh token lifecycle.
    - Files:
      - `imports/api/auth/index.js`
      - `imports/api/auth/server.js`
      - auth storage models or new auth session collection.
    - Work:
      - Store hashed refresh token IDs server-side.
      - Rotate refresh tokens on every refresh.
      - Revoke tokens on logout and user disable.
    - Acceptance:
      - Reusing an old refresh token fails.
      - Logout invalidates the refresh token.

11. Move browser session storage away from long-lived `localStorage` tokens.
    - Files:
      - `lib/auth-client.js`
      - `imports/api/auth/server.js`
    - Work:
      - Prefer secure, HttpOnly, SameSite cookies for web.
      - Keep mobile/deep-link token flow separate.
      - If bearer tokens remain, reduce TTL and keep refresh server-bound.
    - Acceptance:
      - Web refresh token is not readable by JavaScript.

12. Remove WebSocket bearer token from query strings.
    - Files:
      - `lib/transport/ws-client.js`
      - `server/ws.js`
    - Work:
      - Authenticate WebSocket via secure cookie or first-frame auth message.
      - Avoid logging token-bearing URLs.
    - Acceptance:
      - `/ws?access_token=...` is no longer used by the client.

13. Narrow Gmail OAuth permissions and password mode.
    - Files:
      - `imports/api/channels/connectors/GMAIL.js`
      - `imports/api/channels/server/handlers/imap.js`
    - Work:
      - Split read/send scopes where possible.
      - Disable app-password mode unless explicitly enabled by admin.
      - Store only encrypted credentials.
    - Acceptance:
      - New Gmail connections request the least broad scope supported by the feature.

14. Fix OAuth account/grant ownership scoping.
    - Files:
      - `imports/api/oauth/index.js`
    - Work:
      - Include `ownerUserId` in account uniqueness checks.
      - Include account owner validation when reusing grants.
      - Add migration for existing account collisions.
    - Acceptance:
      - Two users can connect the same external email only according to explicit policy.
      - A user cannot adopt another user's OAuth grant.

15. Restrict channel OAuth return targets.
    - Files:
      - `imports/api/channels/server/oauth-sessions.js`
      - `imports/api/channels/server/oauth-connect-helpers.js`
    - Work:
      - Reuse app auth allowed return origins for web.
      - Permit mobile custom schemes only for mobile clients.
      - Deny arbitrary `http://` targets.
    - Acceptance:
      - Open redirect tests fail closed.

### P2: Hardening, XSS, Uploads, and Resource Abuse

16. Add security headers and a starter CSP.
    - Files:
      - `server.js`
      - `Caddyfile`
      - Tauri config if desktop webview needs a separate policy.
    - Work:
      - Add Helmet or equivalent explicit headers.
      - Add `Content-Security-Policy`, `Strict-Transport-Security`, `X-Frame-Options` or `frame-ancestors`, `X-Content-Type-Options`, and referrer policy.
      - Tune CSP for Vite/dev separately from production.
    - Acceptance:
      - Production responses include security headers.
      - Report editor and workbook UI still load under CSP.

17. Sanitize report editor/rendered HTML.
    - Files:
      - `imports/ui/metacell/runtime/report-editor-runtime.js`
      - `imports/ui/metacell/runtime/report-render-runtime.js`
      - `imports/ui/metacell/runtime/report-transform-runtime.js`
    - Work:
      - Add a sanitizer for stored report HTML and markdown output.
      - Strip scripts, event handlers, dangerous URLs, iframes unless explicitly allowed.
    - Acceptance:
      - Stored `<script>`, `onerror`, `javascript:` payloads do not execute.

18. Serve user files as attachments by default.
    - Files:
      - `imports/api/artifacts/server.js`
      - `imports/api/channels/events-server.js`
      - `server.js`
    - Work:
      - Use `Content-Disposition: attachment` for untrusted content.
      - Only allow `inline` for safe preview MIME types after authorization.
      - Add `X-Content-Type-Options: nosniff`.
    - Acceptance:
      - Uploaded HTML/SVG cannot execute in app origin.

19. Reduce request body limits and add route-specific limits.
    - Files:
      - `server.js`
    - Work:
      - Replace global `500mb` with small defaults.
      - Use explicit larger limits only for upload endpoints.
      - Add streaming upload path for large files if needed.
    - Acceptance:
      - Normal RPC requests are capped at a small size.
      - Large payload tests fail with 413.

20. Add rate limiting and abuse controls.
    - Files:
      - `server.js`
      - `server/ws.js`
      - auth routes
      - webhook routes
    - Work:
      - Add IP/user-based rate limits for auth, RPC, generated attachments, webhooks, URL fetch, and WebSocket connections.
      - Add per-user job enqueue limits.
    - Acceptance:
      - Burst tests are throttled.
      - Limits are observable in logs.

21. Lock down generated attachment downloads.
    - Files:
      - `server.js`
    - Work:
      - Require auth or signed short-lived payloads.
      - Do not accept arbitrary inline content from query strings for expensive conversion.
      - Add output size and generation time limits.
    - Acceptance:
      - Unauthenticated generated attachment requests are denied unless signed.

22. Sandbox file conversion and document generation.
    - Files:
      - `imports/api/files/index.js`
      - `server.js`
      - deployment/runtime scripts
    - Work:
      - Run converters in a low-privilege process/container.
      - Add CPU, memory, file size, page count, and timeout limits.
      - Treat converter failures as non-sensitive errors.
    - Acceptance:
      - Malicious documents cannot read app files or hang workers indefinitely.

23. Add file size limits before base64 decode and artifact reads.
    - Files:
      - `imports/api/files/index.js`
      - `imports/api/artifacts/index.js`
    - Work:
      - Reject oversized base64 inputs before allocation.
      - Track artifact byte size and enforce limits by type.
    - Acceptance:
      - Oversized extract requests fail without large memory allocation.

24. Normalize exceptional-condition handling.
    - Files:
      - `server.js`
      - shared error helpers
    - Work:
      - Return stable public error codes.
      - Hide internal `err.message`, stack traces, and arbitrary `details` from HTTP responses.
      - Keep detailed diagnostics only in server logs.
    - Acceptance:
      - RPC and automation errors no longer leak internal paths, stack traces, or provider responses.

25. Add security event logging.
    - Files:
      - auth server
      - settings methods
      - channel methods
      - artifact/download routes
      - SSRF policy helper
    - Work:
      - Log denied auth, forbidden access, token refresh failure, blocked SSRF, package import, and privileged settings changes.
      - Avoid logging secrets and bearer tokens.
    - Acceptance:
      - Security-relevant denials produce structured logs without secrets.

### P3: Supply Chain, Package Integrity, Desktop, and Repo Hygiene

26. Fix vulnerable dependencies.
    - Files:
      - `package.json`
      - `package-lock.json`
    - Work:
      - Upgrade or override vulnerable `path-to-regexp` dependency path.
      - Upgrade Vite and dev-only vulnerable packages.
      - Add `npm audit --omit=dev` to CI.
    - Acceptance:
      - Production audit has no high or critical findings.

27. Require package signatures or checksums for marketplace imports.
    - Files:
      - `imports/api/hub/index.js`
      - `imports/api/provider-packages/index.js`
      - `imports/api/channel-packages/index.js`
    - Work:
      - Add signed manifest or expected SHA-256 from Hub.
      - Verify ZIP before loading.
      - Record package provenance.
    - Acceptance:
      - Tampered ZIP imports are rejected.

28. Add ZIP size and entry limits.
    - Files:
      - `imports/api/hub/index.js`
    - Work:
      - Enforce max download bytes.
      - Enforce max uncompressed bytes and entry count.
      - Reject path traversal entries even if only metadata is expected.
    - Acceptance:
      - ZIP bombs and huge packages are rejected.

29. Gate provider and channel package import by admin role.
    - Files:
      - `imports/api/provider-packages/index.js`
      - `imports/api/channel-packages/index.js`
    - Work:
      - Apply the same admin helper as settings.
      - Distinguish preview from install if preview remains available.
    - Acceptance:
      - Normal users cannot install or activate packages.

30. Add desktop runtime integrity checks.
    - Files:
      - `src-tauri/tauri.conf.json`
      - `src-tauri/src/main.rs`
      - desktop prepare/package scripts
    - Work:
      - Generate and bundle hashes for runtime binaries and JS entrypoints.
      - Verify manifest paths stay inside runtime root.
      - Verify hash before spawning Node, worker, and NATS.
    - Acceptance:
      - Modified `.desktop-runtime` binaries fail startup.

31. Protect local desktop backend.
    - Files:
      - `src-tauri/src/main.rs`
      - `server.js`
      - auth middleware
    - Work:
      - Add a per-launch local auth secret between Tauri shell and backend.
      - Require it on localhost API requests in desktop mode.
      - Avoid broad CORS or unauthenticated local RPC.
    - Acceptance:
      - Another local process cannot call desktop RPC without the launch secret.

32. Remove committed runtime databases and debug artifacts.
    - Files:
      - `metacells-state.db`
      - `metacells-runtime.db`
      - `debug-log-blocks.json`
      - `output.gif`
      - `public/hello.pdf`
      - `.gitignore`
    - Work:
      - Move sample/test artifacts into explicit fixtures if needed.
      - Stop tracking runtime DBs and debug logs.
      - Add ignore rules for local generated data.
    - Acceptance:
      - `git ls-files` no longer includes runtime DBs or debug logs.

33. Move root credentials out of the working tree.
    - Files:
      - `credentials/`
      - deployment docs
      - `.gitignore` at the appropriate repository root
    - Work:
      - Store credentials in a secret manager or local untracked path.
      - Rotate exposed service account keys and APNS keys if they were shared.
      - Document required env variables instead of checked-in files.
    - Acceptance:
      - No private keys or service account JSON files live under the project root.

34. Harden Docker and local service defaults.
    - Files:
      - `Dockerfile`
      - `docker-compose.dev.yml`
      - `docker-compose.yml`
    - Work:
      - Run app as non-root.
      - Pin images and avoid installing packages at container startup.
      - Do not expose NATS ports by default outside localhost.
      - Add NATS auth for non-dev usage.
    - Acceptance:
      - Container runs as non-root and local dev ports are clearly dev-only.

## Detailed Findings Backlog

Use this section as the implementation checklist after the priority workstreams above are scheduled.

### Access Control

- [ ] Public artifact download lacks owner authorization.
- [ ] Public channel event attachment download lacks owner authorization.
- [ ] Generated attachment endpoint can resolve artifact content by id without owner authorization.
- [ ] Actions API trusts client-supplied `actorId`.
- [ ] Global sheet maintenance RPCs lack admin guard.
- [ ] Legacy ownerless sheet claim assigns all legacy sheets to the primary user.
- [ ] Settings mutation APIs lack admin/role gates.
- [ ] Provider/channel package imports lack admin/role gates.
- [ ] Privileged channel add/send/test lacks role-aware policy.
- [ ] Auth-disabled mode is too easy to run outside local development.

### Injection and Server-Side Execution

- [ ] Shell connector provides command execution.
- [ ] Shell connector is enabled by default.
- [ ] Local file path extraction reads arbitrary server files.
- [ ] External file converters process untrusted files without OS sandboxing.
- [ ] Generated DOCX/PDF conversion can be triggered by public requests.

### SSRF and Outbound Network Policy

- [ ] `ai.fetchUrlMarkdown` fetches arbitrary URLs.
- [ ] Provider runtime health checks can fetch package-controlled URLs.
- [ ] Gmail/IMAP custom host and port can target internal services.
- [ ] SMTP custom host and port can target internal services.
- [ ] Hub/package download paths need stricter URL origin policy.

### Secrets and Cryptography

- [ ] OAuth access tokens are stored plaintext.
- [ ] OAuth refresh tokens are stored plaintext.
- [ ] Channel OAuth session settings are stored plaintext.
- [ ] Settings API returns provider API keys to the browser.
- [ ] Hub publish tokens and shortener tokens are stored and returned as normal settings.
- [ ] Gmail app passwords are supported and need explicit admin enablement.
- [ ] Browser stores refresh token in `localStorage`.
- [ ] Refresh token rotation is missing.
- [ ] Logout does not revoke server-side credentials.

### Authentication

- [ ] Google login accepts any verified account.
- [ ] Allowed email/domain policy is missing.
- [ ] WebSocket auth uses query string token.
- [ ] Channel OAuth return target allows arbitrary web origins.
- [ ] OAuth account matching is not scoped by owner user.

### XSS and Browser Hardening

- [ ] Report editor restores stored HTML via `innerHTML`.
- [ ] Report live view renders transformed HTML via `innerHTML`.
- [ ] Markdown/report transform needs a sanitizer.
- [ ] CSP is missing.
- [ ] Security headers are missing.
- [ ] User artifacts are served inline.
- [ ] Channel attachments are served inline.
- [ ] Generated attachments are served inline.

### Resource Abuse and Exceptional Conditions

- [ ] Global request body limit is 500 MB.
- [ ] Webhooks use the large body limit.
- [ ] Base64 extraction lacks tight pre-decode limits.
- [ ] Public generated attachment generation lacks auth/rate limits.
- [ ] RPC responses expose internal error messages/details.
- [ ] Automation endpoints log stack traces and return raw errors.
- [ ] Rate limits are missing for auth, RPC, downloads, webhooks, URL fetches, and WebSockets.

### Supply Chain and Integrity

- [ ] Production dependency audit has high `path-to-regexp` finding.
- [ ] Dev dependency audit has high Vite/basic-ftp/picomatch findings.
- [ ] Hub ZIP imports are unsigned.
- [ ] Hub ZIP imports lack size and entry limits.
- [ ] Provider package definitions can introduce trusted runtime URLs.
- [ ] Desktop runtime manifest paths are trusted without integrity checks.
- [ ] Docker image runs as root by default.
- [ ] Dev NATS exposes ports without auth.

### Repository and Operational Hygiene

- [ ] Runtime SQLite databases are tracked.
- [ ] Debug log artifacts are tracked.
- [ ] Local generated files are tracked.
- [ ] Root `credentials/` contains private keys and service account files.
- [ ] Credential rotation policy is not documented.

## Suggested Execution Order

1. P0-1 to P0-5 in one security branch.
2. Add regression tests for P0 denial paths.
3. Ship P1 secret/session changes with migrations.
4. Add P2 browser/resource hardening.
5. Ship P3 supply-chain and desktop hardening.
6. Run an authenticated multi-user smoke test.
7. Run `npm audit --omit=dev`, full test suite, and manual artifact/channel download checks.

## Verification Checklist

- [ ] `npm audit --omit=dev` has no high or critical findings.
- [ ] Normal user cannot configure or execute Shell.
- [ ] Normal user cannot read another user's artifacts.
- [ ] Normal user cannot mutate global settings.
- [ ] Unauthenticated public routes are limited to intentional public assets.
- [ ] SSRF policy blocks localhost, private network, link-local, and metadata addresses.
- [ ] Browser network responses do not contain stored provider/channel secrets.
- [ ] Stored XSS payloads do not execute in report mode.
- [ ] Oversized requests fail with `413`.
- [ ] Security logs include denied auth/access/SSRF events without secrets.
- [ ] Desktop app validates bundled runtime integrity before spawning child processes.

## References

- OWASP Top 10 project page: https://owasp.org/www-project-top-ten/
- OWASP Top 10 2025 release: https://owasp.org/Top10/2025/
