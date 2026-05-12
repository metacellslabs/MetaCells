function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function parseBooleanFlag(value) {
  const normalized = normalizeText(value).toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return false;
}

export function isVoiceCallFeatureEnabled(env = process.env) {
  return parseBooleanFlag(
    env.METACELLS_VOICE_CALLS_ENABLED ||
      env.METACELLS_CALLS_VOICE_ENABLED ||
      env.METACELLS_ENABLE_VOICE_CALLS,
  );
}

export function getVoiceCallFeatureDisabledMessage() {
  return 'Voice calls are disabled. Enable METACELLS_VOICE_CALLS_ENABLED=1 in the production deployment configuration.';
}
