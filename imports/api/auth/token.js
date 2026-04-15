import crypto from 'node:crypto';

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecode(input) {
  const normalized = String(input || '').replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(`${normalized}${padding}`, 'base64');
}

function encodeJson(value) {
  return base64UrlEncode(JSON.stringify(value));
}

function decodeJson(value) {
  return JSON.parse(base64UrlDecode(value).toString('utf8'));
}

function createSignature(message, secret) {
  return crypto
    .createHmac('sha256', String(secret || ''))
    .update(String(message || ''))
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function signHs256Token(payload, secret) {
  const header = encodeJson({
    alg: 'HS256',
    typ: 'JWT',
  });
  const body = encodeJson(payload);
  const message = `${header}.${body}`;
  const signature = createSignature(message, secret);
  return `${message}.${signature}`;
}

export function verifyHs256Token(token, secret) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid token format');
  }
  const [header, body, signature] = parts;
  const message = `${header}.${body}`;
  const expected = createSignature(message, secret);
  const valid =
    signature.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  if (!valid) {
    throw new Error('Invalid token signature');
  }

  const parsedHeader = decodeJson(header);
  if (String(parsedHeader.alg || '') !== 'HS256') {
    throw new Error('Unsupported token algorithm');
  }

  const payload = decodeJson(body);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (Number.isFinite(payload.nbf) && nowSeconds < Number(payload.nbf)) {
    throw new Error('Token is not active yet');
  }
  if (Number.isFinite(payload.exp) && nowSeconds >= Number(payload.exp)) {
    throw new Error('Token expired');
  }
  return payload;
}
