import debugLogBlocks from '../../debug-log-blocks.json' with { type: 'json' };

function getDebugLogBlocks() {
  return debugLogBlocks && typeof debugLogBlocks === 'object'
    ? debugLogBlocks
    : {};
}

function isDebugLogBlockEnabledByLocalStorage(blockName) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    var profileAI = window.localStorage.getItem('PROFILE_AI_LATENCY') === '1';
    var profileCells = window.localStorage.getItem('PROFILE_CELL_UPDATES') === '1';
    if (
      profileAI &&
      /^ai(?:RecomputeDispatch|ComputeRpc|ClientEvent|ClientPatch|ClientRefresh)$/i.test(
        String(blockName || ''),
      )
    ) {
      return true;
    }
    if (profileCells && String(blockName || '') === 'cellProfileClient') {
      return true;
    }
    var raw = String(window.localStorage.getItem('DEBUG_LOG_BLOCKS') || '').trim();
    if (!raw) return false;
    if (raw.charAt(0) === '{') {
      var parsed = JSON.parse(raw);
      return !!(parsed && parsed[blockName] === true);
    }
    return raw
      .split(',')
      .map(function (item) {
        return item.trim();
      })
      .indexOf(String(blockName || '').trim()) !== -1;
  } catch (_error) {
    return false;
  }
}

export function isDebugLogBlockEnabled(blockName) {
  const key = String(blockName || '').trim();
  if (!key) return false;
  if (isDebugLogBlockEnabledByLocalStorage(key)) return true;
  const blocks = getDebugLogBlocks();
  return blocks[key] === true;
}

function normalizeDebugLogArgs(blockName, args) {
  const items = Array.isArray(args) ? args : [];
  const prefix = items.length ? String(items[0] || '') : '[debug]';
  const payload = items.length > 1 ? items[1] : undefined;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return prefix;
  }
  try {
    return JSON.stringify({
      block: String(blockName || ''),
      prefix,
      ...payload,
    });
  } catch (_error) {
    return prefix;
  }
}

export function debugLog(blockName, ...args) {
  if (!isDebugLogBlockEnabled(blockName)) return;
  const line = normalizeDebugLogArgs(blockName, args);
  if (typeof process === 'undefined' && typeof console !== 'undefined') {
    console.log(line);
    return;
  }
  const target =
    typeof process !== 'undefined' &&
    process.env &&
    process.env.METACELLS_STDIO_MCP_MODE === 'true'
      ? process.stderr
      : process.stdout;
  target.write(`${line}\n`);
}
