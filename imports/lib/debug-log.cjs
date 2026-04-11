const debugLogBlocks = require('../../debug-log-blocks.json');

function getDebugLogBlocks() {
  return debugLogBlocks && typeof debugLogBlocks === 'object'
    ? debugLogBlocks
    : {};
}

function isDebugLogBlockEnabled(blockName) {
  const key = String(blockName || '').trim();
  if (!key) return false;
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

function debugLog(blockName, ...args) {
  if (!isDebugLogBlockEnabled(blockName)) return;
  console.log(normalizeDebugLogArgs(blockName, args));
}

module.exports = {
  debugLog,
  isDebugLogBlockEnabled,
};
