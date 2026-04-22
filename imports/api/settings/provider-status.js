function hasApiKeyField(provider) {
  const fields = Array.isArray(provider && provider.fields) ? provider.fields : [];
  return fields.some((field) => String(field && field.key ? field.key : '').trim() === 'apiKey');
}

function getApiKeyMode(provider) {
  const apiKeyMode = String(provider?.auth?.apiKeyMode || '').trim().toLowerCase();
  if (apiKeyMode === 'required' || apiKeyMode === 'optional' || apiKeyMode === 'none') {
    return apiKeyMode;
  }
  if (provider?.auth?.apiKey === true) return 'required';
  if (!hasApiKeyField(provider)) return 'none';
  return 'optional';
}

function getHostname(baseUrl) {
  try {
    return String(new URL(String(baseUrl || '').trim()).hostname || '')
      .trim()
      .toLowerCase();
  } catch (_error) {
    return '';
  }
}

function isPlaceholderHostname(hostname) {
  return (
    hostname === 'ai-gateway.company.com' ||
    hostname.endsWith('.example.com') ||
    hostname.endsWith('.example.internal') ||
    hostname === 'example.com' ||
    hostname === 'example.internal'
  );
}

function isLocalHostname(hostname) {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '0.0.0.0' ||
    hostname === '::1' ||
    hostname === '[::1]' ||
    hostname === 'host.docker.internal'
  );
}

function hashProviderTestValue(value) {
  const input = String(value || '');
  let hash = 5381;
  for (let index = 0; index < input.length; index += 1) {
    hash = ((hash << 5) + hash + input.charCodeAt(index)) >>> 0;
  }
  return hash.toString(36);
}

function normalizeProviderTestBaseUrl(baseUrl) {
  return String(baseUrl || '').trim().replace(/\/+$/, '');
}

export function buildProviderTestSignature(provider) {
  const source = provider && typeof provider === 'object' ? provider : {};
  return JSON.stringify({
    type: String(source.type || '').trim().toLowerCase(),
    baseUrl: normalizeProviderTestBaseUrl(source.baseUrl),
    model: String(source.model || source.defaultModelId || '').trim(),
    apiKeyHash: hashProviderTestValue(source.apiKey),
  });
}

export function providerHasMatchingTest(provider) {
  const source = provider && typeof provider === 'object' ? provider : null;
  if (!source) return false;
  const lastTestAt = source.lastTestAt || null;
  const lastTestConfigSignature = String(source.lastTestConfigSignature || '').trim();
  if (!lastTestAt || !lastTestConfigSignature) return false;
  return lastTestConfigSignature === buildProviderTestSignature(source);
}

export function providerLooksConfigured(provider) {
  const source = provider && typeof provider === 'object' ? provider : null;
  if (!source) return false;

  const apiKey = String(source.apiKey || '').trim();
  if (apiKey) return true;

  const rawBaseUrl = String(source.baseUrl || '').trim();
  if (!rawBaseUrl) return false;

  const hostname = getHostname(rawBaseUrl);
  if (!hostname || isPlaceholderHostname(hostname)) return false;

  const apiKeyMode = getApiKeyMode(source);
  if (apiKeyMode === 'required') return false;
  if (apiKeyMode === 'none') return true;

  return isLocalHostname(hostname) || String(source.sourceType || '').trim() === 'local';
}
