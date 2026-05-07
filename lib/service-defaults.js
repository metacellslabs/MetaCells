function readEnv(name) {
  if (!name) return '';
  const env =
    typeof globalThis !== 'undefined' &&
    globalThis.process &&
    globalThis.process.env &&
    typeof globalThis.process.env === 'object'
      ? globalThis.process.env
      : typeof process !== 'undefined' &&
          process.env &&
          typeof process.env === 'object'
        ? process.env
        : null;
  return env ? String(env[name] || '').trim() : '';
}

export function normalizeBaseUrl(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

export function getConfiguredPort(name, fallback) {
  const raw = readEnv(name);
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function getDefaultLoopbackHost() {
  return readEnv('METACELLS_LOOPBACK_HOST') || '127.0.0.1';
}

export function buildLocalServiceBaseUrl(port, options = {}) {
  const host = String(options.host || getDefaultLoopbackHost()).trim() || '127.0.0.1';
  const protocol = String(options.protocol || 'http').trim() || 'http';
  const path = String(options.path || '').trim();
  const normalizedPort = Number.parseInt(String(port || ''), 10);
  const base =
    Number.isFinite(normalizedPort) && normalizedPort > 0
      ? `${protocol}://${host}:${normalizedPort}`
      : `${protocol}://${host}`;
  return path ? `${base}/${path.replace(/^\/+/, '')}` : base;
}

export function getPublicAppBaseUrl() {
  const explicit = normalizeBaseUrl(
    readEnv('METACELLS_PUBLIC_BASE_URL') ||
      readEnv('METACELLS_PUBLIC_APP_URL') ||
      readEnv('ROOT_URL'),
  );
  if (explicit) return explicit;
  return buildLocalServiceBaseUrl(getConfiguredPort('PORT', 3400));
}

export function getDefaultDebugBaseUrl() {
  return normalizeBaseUrl(readEnv('METACELLS_DEBUG_BASE_URL')) || getPublicAppBaseUrl();
}

export function getDefaultSearchServiceBaseUrl() {
  return (
    normalizeBaseUrl(readEnv('METACELLS_SEARCH_API_URL')) ||
    buildLocalServiceBaseUrl(getConfiguredPort('METACELLS_SEARCH_API_PORT', 8001))
  );
}

export function getDefaultTtsServiceBaseUrl() {
  return (
    normalizeBaseUrl(readEnv('METACELLS_TTS_API_URL')) ||
    buildLocalServiceBaseUrl(getConfiguredPort('METACELLS_TTS_API_PORT', 8000))
  );
}

export function getDefaultImageGeneratorBaseUrl() {
  return (
    normalizeBaseUrl(readEnv('METACELLS_IMAGE_GENERATOR_BASE_URL')) ||
    buildLocalServiceBaseUrl(
      getConfiguredPort('METACELLS_IMAGE_GENERATOR_API_PORT', 5500),
    )
  );
}

export function getDefaultLtxVideoGeneratorBaseUrl() {
  return (
    normalizeBaseUrl(readEnv('METACELLS_LTX_VIDEO_GENERATOR_BASE_URL')) ||
    buildLocalServiceBaseUrl(
      getConfiguredPort('METACELLS_LTX_VIDEO_GENERATOR_API_PORT', 8420),
    )
  );
}

export function getDefaultComfyUiBaseUrl() {
  return (
    normalizeBaseUrl(readEnv('COMFY_BASE') || readEnv('METACELLS_COMFY_BASE_URL')) ||
    buildLocalServiceBaseUrl(getConfiguredPort('METACELLS_COMFY_API_PORT', 8188))
  );
}

export function getDefaultOllamaBaseUrl() {
  return (
    normalizeBaseUrl(readEnv('METACELLS_OLLAMA_BASE_URL')) ||
    buildLocalServiceBaseUrl(getConfiguredPort('METACELLS_OLLAMA_PORT', 11434), {
      path: '/v1',
    })
  );
}

export function getDefaultLmStudioBaseUrl() {
  return (
    normalizeBaseUrl(readEnv('METACELLS_LM_STUDIO_BASE_URL')) ||
    buildLocalServiceBaseUrl(getConfiguredPort('METACELLS_LM_STUDIO_PORT', 1234), {
      path: '/v1',
    })
  );
}

export function getDefaultShortenerApiBaseUrl() {
  return (
    normalizeBaseUrl(readEnv('SHORTENER_API_URL') || readEnv('SHORTENER_PUBLIC_BASE_URL')) ||
    buildLocalServiceBaseUrl(getConfiguredPort('SHORTENER_PORT', 3501))
  );
}

export function getDefaultHubPublishApiBaseUrl() {
  return normalizeBaseUrl(readEnv('METACELLS_HUB_API_URL')) || 'https://hub.metacells.dev';
}

export function getDefaultNatsUrl() {
  return (
    normalizeBaseUrl(readEnv('METACELLS_NATS_URL') || readEnv('NATS_URL')) ||
    `nats://${getDefaultLoopbackHost()}:${getConfiguredPort('METACELLS_NATS_PORT', 4222)}`
  );
}

export const INTERNAL_URL_PARSE_BASE = 'https://metacells.invalid';
