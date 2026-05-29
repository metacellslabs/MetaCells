# Cell State MCP

`scripts/mcp-cell-state-server.mjs` is a local stdio MCP server for reading one workbook cell through the real browser runtime.

It opens the target URL in Puppeteer and returns:

- DOM state for the requested cell
- client debug state from `await window.__debugApp.getClientCellDebugSnapshotAsync(...)`
- server debug state from `rpc("sheets.debugCellState", ...)`
- direct upstream/downstream dependency state for the requested cell

The response is intentionally scoped to the requested cell. It does not return the full workbook snapshot, sync-controller log, websocket snapshot, or browser log dump.

The MCP server is still current for workbook cell inspection. Prefer extending this server when a debugging session needs more workbook/runtime state instead of creating a separate inspection script.

## Local Server Detection

The MCP server does not open a network listener. It runs over stdio and opens the workbook page through Puppeteer.

For local workbook checks it resolves the app server in this order:

- `base_url` passed to the tool
- `METACELLS_DEBUG_BASE_URL`
- `PORT`
- `http://127.0.0.1:3401` (`npm run local` / `npm run dev`)
- `http://127.0.0.1:3400` (`npm run start`)

If a provided workbook URL points at a stale local port, the MCP server rewrites only the origin to the reachable local app server and keeps the workbook path intact.

Set `METACELLS_DEBUG_BASE_URL` when the app server is running somewhere else:

```bash
METACELLS_DEBUG_BASE_URL=http://127.0.0.1:3411 npm run mcp:cell-state
```

## Start

```bash
cd apps/app
npm run mcp:cell-state
```

`npm run local` also starts this stdio MCP server after the local dev runtime is
ready. Runtime logs are written to stderr in that mode so stdout remains
available for MCP JSON-RPC frames. For MCP client configs, prefer calling the
script directly or using `npm --silent run local` to avoid npm's own stdout
preamble.

The server exits on `SIGINT`/`SIGTERM` and also exits if its original parent
process disappears. This prevents stale Codex MCP transports from leaving
orphan `mcp-cell-state-server.mjs` processes behind. If a Codex session reports
`Transport closed`, kill any old `mcp-cell-state-server.mjs` processes and start
a fresh Codex session; the in-process MCP client cannot reconnect a closed stdio
transport. A direct JSON-RPC invocation of `scripts/mcp-cell-state-server.mjs
--json-lines` is the supported fallback for the current session.

## Auth

The browser opened by Puppeteer must be able to reach the same authenticated app session as the workbook page.

Supported local options:

- `METACELLS_CELL_STATE_BROWSER_PROFILE_DIR`
  - Puppeteer user data dir to reuse a browser profile that is already signed in.
- `METACELLS_CELL_STATE_AUTH_SESSION_FILE`
  - path to a local JSON file shaped like the `metacells.auth.session` localStorage value. If the access token is missing or close to expiry, the MCP server refreshes it through the local app and rewrites this file with the new session.
- `METACELLS_CELL_STATE_AUTH_SESSION_JSON`
  - raw JSON value for the same localStorage session. This value can be refreshed in memory for one tool call, but the environment variable itself is not rewritten.
- `METACELLS_CELL_STATE_DEBUG_AUTH_TOKEN`
  - secret shared with the app server's `METACELLS_DEBUG_AUTH_TOKEN`. The MCP server also accepts `METACELLS_DEBUG_AUTH_TOKEN` directly as a fallback. When no browser profile or auth session is configured, it can request a short-lived one-time token from `/api/auth/debug/one-time-token` and append it to the workbook URL. This is intended for production cell-state inspection without bypassing normal app auth.
- `METACELLS_CELL_STATE_DEBUG_AUTH_TOKEN_FILE`
  - path to a local file containing the same secret. Prefer this for persistent MCP client configs so the config file stores only a path, not the secret value.
- `METACELLS_CELL_STATE_DEBUG_AUTH_EMAIL`
  - account email to impersonate through the one-time token. Defaults to `zentelechia@gmail.com`.

The production debug-auth endpoint is disabled unless `METACELLS_DEBUG_AUTH_TOKEN`
is configured on the app server. It only issues one-time, access-only sessions
for emails in `METACELLS_DEBUG_AUTH_EMAILS`; when that allowlist is omitted,
only `zentelechia@gmail.com` is allowed. Do not reuse a general app secret here.
When a debug token or debug token file is configured, the MCP server prefers that
path over any inherited browser profile or auth session file so stale local
sessions do not block production inspection.

Do not commit auth session files or token values. Status output only reports whether these env vars are configured; it does not print token values.

## Tool

The server exposes:

- `get_cell_state`
- `get_cell_state_mcp_status`

Required arguments:

- `cell_address`

Optional arguments:

- `url`
- `sheet_id`
- `base_url`
- `tab_id`
- `wait_ms`
- `timeout_ms`
- `include_workbook_snapshot` (deprecated and ignored)
- `headless`

Pass either `url` or `sheet_id`.

## Example MCP Client Config

```json
{
  "mcpServers": {
    "metacells-cell-state": {
      "command": "node",
      "args": ["scripts/mcp-cell-state-server.mjs"],
      "cwd": "/Users/zentelechia/projects/MetaCells/apps/app"
    }
  }
}
```

## Example Tool Arguments

```json
{
  "url": "http://127.0.0.1:3401/metacell/363c4c64f658d3b9b20aa24e/sheet-1",
  "cell_address": "C15"
}
```

If the URL still says `3400` while `npm run local` or `npm run dev` is running
on `3401`, the MCP server will use `3401`.

## Extension Guidance

Add new tools here when a debugging session repeatedly needs a structured workbook/runtime read, for example dependency graph state, formula recompute traces, selection/history snapshots, attachment state, or workbook sync diagnostics. Keep new tools local-only, bounded, and careful not to print secrets or full sensitive payloads by default.
