# Cell State MCP

`scripts/mcp-cell-state-server.mjs` is a local stdio MCP server for reading one workbook cell through the real browser runtime.

It opens the target URL in Puppeteer and returns:

- DOM state for the requested cell
- client debug state from `await window.__debugApp.getClientCellDebugSnapshotAsync(...)`
- server debug state from `rpc("sheets.debugCellState", ...)`

## Secret

Set `METACELLS_CELL_STATE_MCP_SECRET` in `app/.env` or in the process environment before starting the server.

Example:

```bash
cd app
printf '%s\n' 'METACELLS_CELL_STATE_MCP_SECRET=replace-this' >> .env
```

The secret stays in the MCP server process environment. Tool calls do not need to include it.

## Start

```bash
cd app
npm run mcp:cell-state
```

## Tool

The server exposes one tool: `get_cell_state`

Required arguments:

- `url`
- `cell_address`

Optional arguments:

- `tab_id`
- `wait_ms`
- `timeout_ms`
- `include_workbook_snapshot`
- `headless`

## Example MCP Client Config

```json
{
  "mcpServers": {
    "metacells-cell-state": {
      "command": "node",
      "args": ["scripts/mcp-cell-state-server.mjs"],
      "cwd": "/Users/zentelechia/projects/MetaCells/app"
    }
  }
}
```

## Example Tool Arguments

```json
{
  "url": "http://127.0.0.1:3400/metacell/363c4c64f658d3b9b20aa24e/sheet-1",
  "cell_address": "C15"
}
```
