function parseBooleanEnv(value, defaultValue) {
  const raw = String(value == null ? '' : value)
    .trim()
    .toLowerCase();
  if (!raw) return defaultValue;
  if (raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on') {
    return true;
  }
  if (raw === '0' || raw === 'false' || raw === 'no' || raw === 'off') {
    return false;
  }
  return defaultValue;
}

export function isChannelServerLoggingEnabled() {
  return parseBooleanEnv(
    typeof process !== 'undefined'
      ? process.env.METACELLS_ENABLE_CHANNEL_SERVER_LOGS
      : '',
    true,
  );
}

export function logChannelServerMessage(scope, event, payload) {
  if (!isChannelServerLoggingEnabled()) return;
  console.log(`[${String(scope || 'channels')}] ${event}`, payload);
}
