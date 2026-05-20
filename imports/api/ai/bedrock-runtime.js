import crypto from 'node:crypto';
import fs from 'node:fs';

const DEFAULT_BEDROCK_REGION = 'eu-central-1';
const BEDROCK_SERVICE = 'bedrock';
const BEDROCK_RUNTIME_SERVICE = 'bedrock';
const AWS_ALGORITHM = 'AWS4-HMAC-SHA256';

function normalizeText(value) {
  return String(value || '').trim();
}

function readFirstEnv(...keys) {
  for (let index = 0; index < keys.length; index += 1) {
    const key = normalizeText(keys[index]);
    if (!key) continue;
    const value = normalizeText(process.env[key]);
    if (value) return value;
  }
  return '';
}

function parseCredentialsFile(filePath, profileName) {
  const targetPath = normalizeText(filePath);
  if (!targetPath) return {};
  let content = '';
  try {
    content = fs.readFileSync(targetPath, 'utf8');
  } catch (_error) {
    return {};
  }
  const targetProfile = normalizeText(profileName) || 'default';
  const result = {};
  let active = '';
  let sawSection = false;
  content.split(/\r?\n/).forEach((line) => {
    const trimmed = String(line || '').trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) return;
    const section = trimmed.match(/^\[([^\]]+)\]$/);
    if (section) {
      sawSection = true;
      active = normalizeText(section[1]).replace(/^profile\s+/, '');
      return;
    }
    if (sawSection && active !== targetProfile) return;
    const equalsSeparator = trimmed.indexOf('=');
    const colonSeparator = trimmed.indexOf(':');
    const separator =
      equalsSeparator >= 0
        ? equalsSeparator
        : colonSeparator >= 0
          ? colonSeparator
          : -1;
    if (separator < 0) return;
    const key = normalizeText(trimmed.slice(0, separator))
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
    const value = normalizeText(trimmed.slice(separator + 1));
    if (!key) return;
    if (key === 'aws_access_key_id') result.aws_access_key_id = value;
    else if (key === 'aws_secret_access_key') result.aws_secret_access_key = value;
    else if (key === 'aws_session_token') result.aws_session_token = value;
    else result[key] = value;
  });
  return result;
}

export function getBedrockRegion(provider = null) {
  return (
    readFirstEnv('AWS_REGION', 'AWS_DEFAULT_REGION', 'BEDROCK_REGION') ||
    normalizeText(provider && provider.region) ||
    DEFAULT_BEDROCK_REGION
  );
}

export function getBedrockModelId(provider = null, modelId = '') {
  return (
    normalizeText(modelId) ||
    readFirstEnv('BEDROCK_MODEL_ID', 'AWS_BEDROCK_MODEL_ID') ||
    normalizeText(provider && provider.model) ||
    'eu.amazon.nova-micro-v1:0'
  );
}

export function getBedrockCredentials() {
  const profile = readFirstEnv('AWS_PROFILE') || 'default';
  const fileCredentials = parseCredentialsFile(
    readFirstEnv('AWS_SHARED_CREDENTIALS_FILE', 'METACELLS_AWS_CREDENTIALS_FILE'),
    profile,
  );
  const accessKeyId =
    readFirstEnv('AWS_ACCESS_KEY_ID') || normalizeText(fileCredentials.aws_access_key_id);
  const secretAccessKey =
    readFirstEnv('AWS_SECRET_ACCESS_KEY') || normalizeText(fileCredentials.aws_secret_access_key);
  const sessionToken =
    readFirstEnv('AWS_SESSION_TOKEN') || normalizeText(fileCredentials.aws_session_token);
  return {
    accessKeyId,
    secretAccessKey,
    sessionToken,
    configured: !!(accessKeyId && secretAccessKey),
  };
}

export function isNativeBedrockProvider(provider) {
  const source = provider && typeof provider === 'object' ? provider : {};
  const providerType = normalizeText(source.type).toLowerCase();
  if (providerType !== 'bedrock') return false;
  const mode = readFirstEnv('METACELLS_AWS_BEDROCK_NATIVE');
  if (/^(0|false|no|off)$/i.test(mode)) return false;
  if (/^(1|true|yes|on)$/i.test(mode)) return true;
  const baseUrl = normalizeText(source.baseUrl).toLowerCase();
  if (!baseUrl) return true;
  if (baseUrl.includes('bedrock-runtime.')) return true;
  if (baseUrl.includes('example.internal') || baseUrl.includes('example.com')) return true;
  return getBedrockCredentials().configured;
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function hmac(key, value, encoding = undefined) {
  return crypto.createHmac('sha256', key).update(value).digest(encoding);
}

function toAmzDate(date) {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, '');
}

function toDateStamp(amzDate) {
  return String(amzDate || '').slice(0, 8);
}

function buildSigningKey(secretAccessKey, dateStamp, region) {
  const dateKey = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const regionKey = hmac(dateKey, region);
  const serviceKey = hmac(regionKey, BEDROCK_SERVICE);
  return hmac(serviceKey, 'aws4_request');
}

function normalizeHeaderValue(value) {
  return String(value || '').trim().replace(/\s+/g, ' ');
}

function canonicalUri(pathname) {
  return String(pathname || '/')
    .split('/')
    .map((segment) =>
      encodeURIComponent(decodeURIComponent(segment)).replace(/%/g, '%25'),
    )
    .join('/');
}

export function signBedrockRequest({ method = 'POST', url, body = '', headers = {}, region }) {
  const credentials = getBedrockCredentials();
  if (!credentials.configured) {
    throw new Error('AWS Bedrock credentials are not configured.');
  }
  const parsedUrl = new URL(url);
  const amzDate = toAmzDate(new Date());
  const dateStamp = toDateStamp(amzDate);
  const payloadHash = sha256Hex(body);
  const requestHeaders = {
    ...headers,
    host: parsedUrl.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (credentials.sessionToken) {
    requestHeaders['x-amz-security-token'] = credentials.sessionToken;
  }

  const signedHeaderNames = Object.keys(requestHeaders)
    .map((key) => key.toLowerCase())
    .sort();
  const canonicalHeaders = signedHeaderNames
    .map((key) => `${key}:${normalizeHeaderValue(requestHeaders[key])}\n`)
    .join('');
  const signedHeaders = signedHeaderNames.join(';');
  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri(parsedUrl.pathname),
    parsedUrl.searchParams.toString(),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');
  const credentialScope = `${dateStamp}/${region}/${BEDROCK_RUNTIME_SERVICE}/aws4_request`;
  const stringToSign = [
    AWS_ALGORITHM,
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');
  const signature = hmac(
    buildSigningKey(credentials.secretAccessKey, dateStamp, region),
    stringToSign,
    'hex',
  );

  return {
    ...requestHeaders,
    Authorization:
      `${AWS_ALGORITHM} Credential=${credentials.accessKeyId}/${credentialScope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

function messagePartText(part) {
  if (typeof part === 'string') return part;
  if (!part || typeof part !== 'object') return '';
  if (typeof part.text === 'string') return part.text;
  return '';
}

function messageContentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map(messagePartText).filter(Boolean).join('\n');
}

export function buildNovaInvokeBody(messages, options = {}) {
  const source = Array.isArray(messages) ? messages : [];
  const system = [];
  const novaMessages = [];
  source.forEach((message) => {
    const role = normalizeText(message && message.role).toLowerCase();
    const text = messageContentText(message && message.content).trim();
    if (!text) return;
    if (role === 'system') {
      system.push({ text });
      return;
    }
    novaMessages.push({
      role: role === 'assistant' ? 'assistant' : 'user',
      content: [{ text }],
    });
  });
  const body = {
    messages: novaMessages.length
      ? novaMessages
      : [{ role: 'user', content: [{ text: 'Reply with OK.' }] }],
    inferenceConfig: {
      maxTokens: Math.max(1, Number(options.maxTokens) || 1000),
      temperature: Number.isFinite(Number(options.temperature))
        ? Number(options.temperature)
        : 0.2,
    },
  };
  if (system.length) body.system = system;
  return body;
}

export function extractNovaResponseText(data) {
  const output = data && data.output && typeof data.output === 'object' ? data.output : {};
  const message =
    output.message && typeof output.message === 'object' ? output.message : {};
  const content = Array.isArray(message.content) ? message.content : [];
  return content
    .map((part) => (part && typeof part.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n')
    .trim();
}

export function buildBedrockInvokeRequest(provider, modelId, messages, options = {}) {
  const region = getBedrockRegion(provider);
  const model = getBedrockModelId(provider, modelId);
  const encodedModel = encodeURIComponent(model);
  const url = `https://bedrock-runtime.${region}.amazonaws.com/model/${encodedModel}/invoke`;
  const body = JSON.stringify(buildNovaInvokeBody(messages, options));
  const headers = signBedrockRequest({
    method: 'POST',
    url,
    region,
    body,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
    },
  });
  return {
    requestUrl: url,
    requestHeaders: headers,
    requestBody: body,
    region,
    model,
  };
}
