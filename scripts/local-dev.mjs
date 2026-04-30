const DEFAULT_LOCAL_ORIGIN = 'http://localhost:3401';

function normalizeOrigin(value) {
  const raw = String(value || '').trim() || DEFAULT_LOCAL_ORIGIN;
  try {
    const parsed = new URL(raw);
    parsed.pathname = '';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString().replace(/\/+$/, '');
  } catch (_error) {
    console.error(`[local] Invalid METACELLS_LOCAL_PUBLIC_ORIGIN: ${raw}`);
    process.exit(1);
  }
}

function toWebSocketOrigin(origin) {
  return origin.replace(/^http/i, (protocol) =>
    protocol.toLowerCase() === 'https' ? 'wss' : 'ws',
  );
}

function appendOriginList(existing, origin) {
  const values = String(existing || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (!values.includes(origin)) values.push(origin);
  return values.join(',');
}

const localOrigin = normalizeOrigin(process.env.METACELLS_LOCAL_PUBLIC_ORIGIN);
const localWsOrigin = toWebSocketOrigin(localOrigin);

process.env.METACELLS_STDIO_MCP_MODE = 'true';
process.env.PORT = '3401';
process.env.ROOT_URL = localOrigin;
process.env.METACELLS_PUBLIC_APP_URL = localOrigin;
process.env.METACELLS_PUBLIC_BASE_URL = localOrigin;
process.env.METACELLS_DEBUG_BASE_URL = localOrigin;
process.env.METACELLS_VITE_API_TARGET = localOrigin;
process.env.METACELLS_VITE_WS_TARGET = localWsOrigin;
process.env.VITE_METACELLS_API_ORIGIN = localOrigin;
process.env.METACELLS_CORS_ALLOWED_ORIGINS = appendOriginList(
  process.env.METACELLS_CORS_ALLOWED_ORIGINS,
  localOrigin,
);
process.env.METACELLS_AUTH_ALLOWED_RETURN_ORIGINS = appendOriginList(
  process.env.METACELLS_AUTH_ALLOWED_RETURN_ORIGINS,
  localOrigin,
);

console.error(`[local] starting MetaCells dev runtime at ${localOrigin}`);
console.error('[local] starting cell-state MCP server on stdio');

await import('./dev-watch.mjs');
await import('./mcp-cell-state-server.mjs');
