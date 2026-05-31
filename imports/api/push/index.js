import crypto from 'node:crypto';
import fs from 'node:fs';
import { connect as connectHttp2, constants as http2Constants } from 'node:http2';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineModel } from '../../../lib/orm.js';
import {
  ACTION_DECISIONS,
  ACTION_REQUEST_STATUSES,
} from '../../lib/cell-state.js';

export const MobilePushDevices = defineModel('mobile_push_devices');

const FIREBASE_OAUTH_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const FIREBASE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FIREBASE_FCM_API_BASE_URL = 'https://fcm.googleapis.com/v1/projects';
const APNS_PRODUCTION_API_BASE_URL = 'https://api.push.apple.com';
const APNS_DEVELOPMENT_API_BASE_URL = 'https://api.sandbox.push.apple.com';
const APNS_PROVIDER_TOKEN_TTL_MS = 50 * 60 * 1000;
const DEFAULT_ANDROID_CHANNEL_ID = 'metacells-approvals';
const DEFAULT_ANDROID_CHANNEL_NAME = 'Approvals';
const DEFAULT_IOS_APNS_TOPIC = 'com.metacells.app';

let firebaseAccessTokenCache = {
  accessToken: '',
  expiresAt: 0,
};

let apnsProviderTokenCache = {
  providerToken: '',
  expiresAt: 0,
  keyId: '',
  teamId: '',
  privateKeyFingerprint: '',
};

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeStringArray(value) {
  const items = Array.isArray(value) ? value : [];
  const seen = new Set();
  const result = [];
  for (let index = 0; index < items.length; index += 1) {
    const text = normalizeText(items[index]);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    result.push(text);
  }
  return result;
}

function normalizePushProvider(value) {
  const normalized = normalizeText(value).toLowerCase();
  if (normalized === 'fcm' || normalized === 'apns') {
    return normalized;
  }
  return '';
}

function normalizeApnsEnvironment(value) {
  const normalized = normalizeText(value).toLowerCase();
  if (normalized === 'development' || normalized === 'sandbox') {
    return 'development';
  }
  if (normalized === 'production') {
    return 'production';
  }
  return '';
}

function looksLikeApnsDeviceToken(value) {
  const token = normalizeText(value);
  return !!token && /^[0-9a-f]{64,}$/i.test(token) && token.length % 2 === 0;
}

function defaultApnsEnvironment() {
  const explicit = normalizeApnsEnvironment(process.env.METACELLS_PUSH_APNS_ENVIRONMENT);
  if (explicit) {
    return explicit;
  }
  return normalizeText(process.env.NODE_ENV).toLowerCase() === 'production'
    ? 'production'
    : 'development';
}

function summarizePushToken(value) {
  const token = normalizeText(value);
  if (!token) return '';
  if (token.length <= 12) return token;
  return `${token.slice(0, 8)}...${token.slice(-4)}`;
}

function summarizeAccessTokenForLog(value) {
  const token = normalizeText(value);
  if (!token) {
    return {
      present: false,
      preview: '',
      length: 0,
      sha256: '',
    };
  }
  return {
    present: true,
    preview: summarizePushToken(token),
    length: token.length,
    sha256: crypto.createHash('sha256').update(token).digest('hex').slice(0, 16),
  };
}

function summarizePushDeviceForLog(device) {
  const source = device && typeof device === 'object' ? device : {};
  const normalizedDevice = normalizeStoredPushDevice(source);
  return {
    deviceId: normalizeText(source._id),
    userId: normalizeText(source.userId),
    actorIds: normalizeStringArray(source.actorIds),
    platform: normalizedDevice.platform,
    provider: normalizedDevice.provider,
    deviceLabel: normalizeText(source.deviceLabel),
    appVersion: normalizeText(source.appVersion),
    token: summarizePushToken(normalizedDevice.token),
    apnsEnvironment: normalizedDevice.apnsEnvironment,
    disabledAt: source.disabledAt || null,
  };
}

function nowDate() {
  return new Date();
}

function repoRootDir() {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, '../../../../../');
}

function appRootDir() {
  return path.join(repoRootDir(), 'apps', 'app');
}

function readJsonFile(filePath) {
  const resolvedPath = normalizeText(filePath);
  if (!resolvedPath) return null;
  try {
    return JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
  } catch (_error) {
    return null;
  }
}

function readTextFile(filePath) {
  const resolvedPath = normalizeText(filePath);
  if (!resolvedPath) return '';
  try {
    return fs.readFileSync(resolvedPath, 'utf8');
  } catch (_error) {
    return '';
  }
}

function resolveFirebaseServiceAccountPath() {
  const explicitPath = normalizeText(process.env.METACELLS_FIREBASE_SERVICE_ACCOUNT_PATH);
  if (explicitPath) {
    const candidates = [
      explicitPath,
      path.resolve(appRootDir(), explicitPath),
      path.resolve(repoRootDir(), explicitPath),
    ];
    for (let index = 0; index < candidates.length; index += 1) {
      const candidate = candidates[index];
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }

  const credentialsDir = path.join(repoRootDir(), 'credentials');
  if (!fs.existsSync(credentialsDir)) {
    return '';
  }

  const entries = fs.readdirSync(credentialsDir);
  const match = entries.find((entry) => /firebase-adminsdk/i.test(entry) && entry.endsWith('.json'));
  return match ? path.join(credentialsDir, match) : '';
}

function resolveApnsPrivateKeyPath() {
  const explicitPath = normalizeText(process.env.METACELLS_APNS_PRIVATE_KEY_PATH);
  if (!explicitPath) {
    return '';
  }
  const candidates = [
    explicitPath,
    path.resolve(appRootDir(), explicitPath),
    path.resolve(repoRootDir(), explicitPath),
  ];
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return '';
}

function normalizePrivateKey(value) {
  return normalizeText(value).replace(/\\n/g, '\n');
}

function readFirebaseServiceAccountConfig() {
  const projectIdFromEnv = normalizeText(process.env.METACELLS_FIREBASE_PROJECT_ID);
  const clientEmailFromEnv = normalizeText(process.env.METACELLS_FIREBASE_CLIENT_EMAIL);
  const privateKeyFromEnv = normalizePrivateKey(process.env.METACELLS_FIREBASE_PRIVATE_KEY);
  if (projectIdFromEnv && clientEmailFromEnv && privateKeyFromEnv) {
    return {
      projectId: projectIdFromEnv,
      clientEmail: clientEmailFromEnv,
      privateKey: privateKeyFromEnv,
      source: 'env',
    };
  }

  const serviceAccountPath = resolveFirebaseServiceAccountPath();
  const payload = readJsonFile(serviceAccountPath) || {};
  const projectId = normalizeText(payload.project_id || payload.projectId);
  const clientEmail = normalizeText(payload.client_email || payload.clientEmail);
  const privateKey = normalizePrivateKey(payload.private_key || payload.privateKey);
  if (!projectId || !clientEmail || !privateKey) {
    return {
      projectId: '',
      clientEmail: '',
      privateKey: '',
      source: '',
    };
  }
  return {
    projectId,
    clientEmail,
    privateKey,
    source: serviceAccountPath,
  };
}

export function isFirebaseMessagingConfigured() {
  const config = readFirebaseServiceAccountConfig();
  return !!(config.projectId && config.clientEmail && config.privateKey);
}

function readApnsAuthConfig() {
  const teamId = normalizeText(process.env.METACELLS_APNS_TEAM_ID);
  const keyId = normalizeText(process.env.METACELLS_APNS_KEY_ID);
  const privateKeyFromEnv = normalizePrivateKey(process.env.METACELLS_APNS_PRIVATE_KEY);
  if (teamId && keyId && privateKeyFromEnv) {
    return {
      teamId,
      keyId,
      privateKey: privateKeyFromEnv,
      source: 'env',
      topic: normalizeText(process.env.METACELLS_PUSH_APNS_TOPIC) || DEFAULT_IOS_APNS_TOPIC,
    };
  }

  const privateKeyPath = resolveApnsPrivateKeyPath();
  const privateKey = normalizePrivateKey(readTextFile(privateKeyPath));
  return {
    teamId,
    keyId,
    privateKey,
    source: privateKeyPath,
    topic: normalizeText(process.env.METACELLS_PUSH_APNS_TOPIC) || DEFAULT_IOS_APNS_TOPIC,
  };
}

export function isApnsMessagingConfigured() {
  const config = readApnsAuthConfig();
  return !!(config.teamId && config.keyId && config.privateKey && config.topic);
}

export function isMobilePushConfigured() {
  return isFirebaseMessagingConfigured() || isApnsMessagingConfigured();
}

function base64UrlEncodeJson(value) {
  return Buffer.from(JSON.stringify(value))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlEncodeBuffer(value) {
  return Buffer.from(value)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function buildSignedServiceAccountJwt(config) {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const encodedHeader = base64UrlEncodeJson({
    alg: 'RS256',
    typ: 'JWT',
  });
  const encodedPayload = base64UrlEncodeJson({
    iss: config.clientEmail,
    sub: config.clientEmail,
    scope: FIREBASE_OAUTH_SCOPE,
    aud: FIREBASE_OAUTH_TOKEN_URL,
    iat: nowSeconds,
    exp: nowSeconds + 3600,
  });
  const unsignedToken = `${encodedHeader}.${encodedPayload}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsignedToken);
  signer.end();
  const signature = signer
    .sign(config.privateKey, 'base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  return `${unsignedToken}.${signature}`;
}

async function getFirebaseAccessToken() {
  const now = Date.now();
  if (
    firebaseAccessTokenCache.accessToken &&
    firebaseAccessTokenCache.expiresAt - 60_000 > now
  ) {
    return firebaseAccessTokenCache.accessToken;
  }

  const config = readFirebaseServiceAccountConfig();
  if (!config.projectId || !config.clientEmail || !config.privateKey) {
    throw new Error('Firebase messaging is not configured');
  }

  const assertion = buildSignedServiceAccountJwt(config);
  const response = await fetch(FIREBASE_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
  });
  const text = normalizeText(await response.text());
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch (_error) {
    payload = null;
  }
  if (!response.ok) {
    throw new Error(
      normalizeText(
        (payload && (payload.error_description || payload.error)) ||
          text ||
          `Firebase OAuth failed with HTTP ${response.status}`,
      ) || 'Firebase OAuth failed',
    );
  }

  const accessToken = normalizeText(payload && payload.access_token);
  const expiresInSeconds = Math.max(300, Number(payload && payload.expires_in) || 3600);
  if (!accessToken) {
    throw new Error('Firebase OAuth response did not include an access token');
  }

  firebaseAccessTokenCache = {
    accessToken,
    expiresAt: now + expiresInSeconds * 1000,
  };
  return accessToken;
}

function buildSignedApnsProviderToken(config) {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const encodedHeader = base64UrlEncodeJson({
    alg: 'ES256',
    kid: config.keyId,
    typ: 'JWT',
  });
  const encodedPayload = base64UrlEncodeJson({
    iss: config.teamId,
    iat: nowSeconds,
  });
  const unsignedToken = `${encodedHeader}.${encodedPayload}`;
  const signature = crypto.sign('sha256', Buffer.from(unsignedToken), {
    key: config.privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  return `${unsignedToken}.${base64UrlEncodeBuffer(signature)}`;
}

function apnsPrivateKeyFingerprint(config) {
  return crypto
    .createHash('sha256')
    .update(normalizeText(config && config.privateKey))
    .digest('hex')
    .slice(0, 16);
}

function getApnsProviderToken(config) {
  const now = Date.now();
  const fingerprint = apnsPrivateKeyFingerprint(config);
  if (
    apnsProviderTokenCache.providerToken &&
    apnsProviderTokenCache.expiresAt - 60_000 > now &&
    apnsProviderTokenCache.keyId === config.keyId &&
    apnsProviderTokenCache.teamId === config.teamId &&
    apnsProviderTokenCache.privateKeyFingerprint === fingerprint
  ) {
    return apnsProviderTokenCache.providerToken;
  }

  const providerToken = buildSignedApnsProviderToken(config);
  apnsProviderTokenCache = {
    providerToken,
    expiresAt: now + APNS_PROVIDER_TOKEN_TTL_MS,
    keyId: config.keyId,
    teamId: config.teamId,
    privateKeyFingerprint: fingerprint,
  };
  return providerToken;
}

function normalizeStoredPushDevice(device) {
  const source = device && typeof device === 'object' ? device : {};
  const platform = normalizeText(source.platform).toLowerCase();
  const explicitProvider = normalizePushProvider(source.provider);
  const pushToken = normalizeText(source.pushToken);
  const legacyFcmToken = normalizeText(source.fcmToken);
  const token = pushToken || legacyFcmToken;
  let provider = '';
  if (platform === 'ios' && looksLikeApnsDeviceToken(token)) {
    provider = 'apns';
  } else if (explicitProvider) {
    provider = explicitProvider;
  } else if (pushToken) {
    if (platform === 'ios') {
      provider = 'apns';
    } else if (platform === 'android') {
      provider = 'fcm';
    }
  } else if (legacyFcmToken) {
    provider = 'fcm';
  }
  return {
    platform,
    provider,
    token,
    apnsEnvironment: normalizeApnsEnvironment(source.apnsEnvironment),
  };
}

function looksLikeInvalidFcmToken(errorText) {
  const normalized = normalizeText(errorText).toUpperCase();
  return (
    normalized.includes('UNREGISTERED') ||
    normalized.includes('INVALID_ARGUMENT') ||
    normalized.includes('REGISTRATION TOKEN IS NOT A VALID FCM REGISTRATION TOKEN') ||
    normalized.includes('NOT A VALID FCM REGISTRATION TOKEN') ||
    normalized.includes('REQUESTED ENTITY WAS NOT FOUND')
  );
}

function looksLikeInvalidApnsToken(errorText) {
  const normalized = normalizeText(errorText);
  if (!normalized) return false;
  try {
    const parsed = JSON.parse(normalized);
    const reason = normalizeText(parsed && parsed.reason);
    return (
      reason === 'BadDeviceToken' ||
      reason === 'DeviceTokenNotForTopic' ||
      reason === 'Unregistered' ||
      reason === 'ExpiredToken'
    );
  } catch (_error) {
    return false;
  }
}

function extractPushErrorCode(errorText) {
  const normalized = normalizeText(errorText);
  if (!normalized) return '';
  try {
    const parsed = JSON.parse(normalized);
    const apnsReason = normalizeText(parsed && parsed.reason);
    if (apnsReason) {
      return apnsReason;
    }
    const details =
      parsed &&
      parsed.error &&
      Array.isArray(parsed.error.details)
        ? parsed.error.details
        : [];
    const fcmDetail = details.find(
      (entry) => entry && typeof entry === 'object' && normalizeText(entry.errorCode),
    );
    return normalizeText((fcmDetail && fcmDetail.errorCode) || (parsed.error && parsed.error.status));
  } catch (_error) {
    return '';
  }
}

async function disableMobilePushDevice(deviceId, reason) {
  const normalizedId = normalizeText(deviceId);
  if (!normalizedId) return;
  await MobilePushDevices.updateAsync(
    { _id: normalizedId },
    {
      $set: {
        disabledAt: nowDate(),
        disableReason: normalizeText(reason) || 'disabled',
      },
    },
  );
}

function buildPushNotificationTitle(request) {
  const payload = request && typeof request.payload === 'object' ? request.payload : {};
  const eventType = normalizeText(request && request.pushEventType);
  if (eventType === 'approval_request_resolved') {
    const status = normalizeText(request && request.status).toLowerCase();
    return status === ACTION_REQUEST_STATUSES.CANCELLED
      ? 'Approval cancelled'
      : 'Approval confirmed';
  }
  return (
    normalizeText(payload.title) ||
    normalizeText(request && request.title) ||
    'Approval required'
  );
}

function buildPushNotificationBody(request) {
  const payload = request && typeof request.payload === 'object' ? request.payload : {};
  const eventType = normalizeText(request && request.pushEventType);
  if (eventType === 'approval_request_resolved') {
    const status = normalizeText(request && request.status).toLowerCase();
    return status === ACTION_REQUEST_STATUSES.CANCELLED
      ? 'This request was cancelled. No further action is needed.'
      : 'This request was confirmed. No further action is needed.';
  }
  return (
    normalizeText(request && request.statusText) ||
    normalizeText(payload.originLabel) ||
    'Review this request in MetaCells.'
  );
}

function buildPushRequestData(request) {
  const result = request && typeof request.result === 'object' ? request.result : {};
  return {
    type: normalizeText(request && request.pushEventType) || 'approval_request',
    requestId: normalizeText(request && request._id),
    runId: normalizeText(request && request.runId),
    jobId: normalizeText(request && request.jobId),
    screen: normalizeText(request && request.pushScreen) || 'approvals',
    requestStatus: normalizeText(request && request.status),
    decision: normalizeText(request && request.pushDecision),
    resolvedBy: normalizeText(result.resolvedBy),
    resolvedVia: normalizeText(result.resolvedVia),
  };
}

function buildApnsPayload({ title, body, data }) {
  const screen = normalizeText(data && data.screen);
  const category = screen === 'results' ? 'AUTOMATION_RESULT' : 'APPROVAL_REQUEST';
  return {
    aps: {
      alert: {
        title,
        body,
      },
      sound: 'default',
      category,
      badge: 1,
    },
    ...data,
  };
}

function buildFcmMessagePayload({ token, title, body, data, androidChannelId, apnsTopic, request }) {
  const screen = normalizeText(data && data.screen);
  const category = screen === 'results' ? 'AUTOMATION_RESULT' : 'APPROVAL_REQUEST';
  return {
    message: {
      token,
      notification: {
        title,
        body,
      },
      data,
      android: {
        priority: 'high',
        notification: {
          channel_id: androidChannelId,
          sound: 'default',
          tag: normalizeText(request && request._id),
          click_action: screen === 'results' ? 'OPEN_RESULTS' : 'OPEN_APPROVALS',
        },
      },
      apns: {
        headers: {
          'apns-priority': '10',
          'apns-push-type': 'alert',
          'apns-topic': apnsTopic,
        },
        payload: {
          aps: {
            alert: {
              title,
              body,
            },
            sound: 'default',
            category,
            badge: 1,
          },
        },
      },
    },
  };
}

function summarizeFcmRequestForLog({ endpoint, projectId, device, requestId, payload }) {
  const message = payload && typeof payload.message === 'object' ? payload.message : {};
  const normalizedDevice = normalizeStoredPushDevice(device);
  return {
    endpoint,
    projectId,
    requestId,
    deviceId: normalizeText(device && device._id),
    platform: normalizedDevice.platform,
    provider: normalizedDevice.provider,
    token: summarizePushToken(message.token),
    notification: message.notification || null,
    data: message.data || null,
    android: message.android || null,
    apns: message.apns || null,
  };
}

function summarizeApnsRequestForLog({ endpoint, topic, environment, device, requestId, payload }) {
  const normalizedDevice = normalizeStoredPushDevice(device);
  return {
    endpoint,
    topic,
    environment,
    requestId,
    deviceId: normalizeText(device && device._id),
    platform: normalizedDevice.platform,
    provider: normalizedDevice.provider,
    token: summarizePushToken(normalizedDevice.token),
    aps: payload && payload.aps ? payload.aps : null,
    data: payload
      ? {
          type: normalizeText(payload.type),
          requestId: normalizeText(payload.requestId),
          screen: normalizeText(payload.screen),
        }
      : null,
  };
}

function sendApnsHttp2Request({ endpoint, deviceToken, providerToken, topic, payload }) {
  return new Promise((resolve, reject) => {
    const client = connectHttp2(endpoint);
    let settled = false;
    let responseHeaders = null;
    let statusCode = 0;
    const chunks = [];

    function settleError(error) {
      if (settled) return;
      settled = true;
      try {
        client.close();
      } catch (_error) {
        // ignore close errors after request failure
      }
      reject(error);
    }

    function settleSuccess() {
      if (settled) return;
      settled = true;
      try {
        client.close();
      } catch (_error) {
        // ignore close errors after request completion
      }
      resolve({
        statusCode,
        headers: responseHeaders,
        body: Buffer.concat(chunks).toString('utf8'),
      });
    }

    client.once('error', settleError);
    const request = client.request({
      [http2Constants.HTTP2_HEADER_METHOD]: 'POST',
      [http2Constants.HTTP2_HEADER_PATH]: `/3/device/${deviceToken}`,
      [http2Constants.HTTP2_HEADER_SCHEME]: 'https',
      [http2Constants.HTTP2_HEADER_AUTHORITY]: new URL(endpoint).host,
      authorization: `bearer ${providerToken}`,
      'apns-topic': topic,
      'apns-push-type': 'alert',
      'apns-priority': '10',
      'apns-expiration': '0',
      'apns-id': crypto.randomUUID(),
      'content-type': 'application/json',
    });

    request.once('response', (headers) => {
      responseHeaders = headers;
      statusCode = Number(headers[http2Constants.HTTP2_HEADER_STATUS]) || 0;
    });
    request.on('data', (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    request.once('error', settleError);
    request.once('end', settleSuccess);
    request.end(JSON.stringify(payload));
  });
}

async function sendFcmMessageToDevice(device, request) {
  const config = readFirebaseServiceAccountConfig();
  const normalizedDevice = normalizeStoredPushDevice(device);
  const token = normalizedDevice.token;
  if (!config.projectId || !token) {
    return {
      ok: false,
      reason: 'missing-config-or-token',
    };
  }

  const title = buildPushNotificationTitle(request);
  const body = buildPushNotificationBody(request);
  const data = buildPushRequestData(request);
  const androidChannelId =
    normalizeText(process.env.METACELLS_PUSH_ANDROID_CHANNEL_ID) || DEFAULT_ANDROID_CHANNEL_ID;
  const androidChannelName =
    normalizeText(process.env.METACELLS_PUSH_ANDROID_CHANNEL_NAME) || DEFAULT_ANDROID_CHANNEL_NAME;
  const apnsTopic =
    normalizeText(process.env.METACELLS_PUSH_APNS_TOPIC) || DEFAULT_IOS_APNS_TOPIC;
  const endpoint = `${FIREBASE_FCM_API_BASE_URL}/${encodeURIComponent(config.projectId)}/messages:send`;
  const payload = buildFcmMessagePayload({
    token,
    title,
    body,
    data,
    androidChannelId,
    apnsTopic,
    request,
  });
  console.log('[push] sending request to firebase', summarizeFcmRequestForLog({
    endpoint,
    projectId: config.projectId,
    device,
    requestId: normalizeText(request && request._id),
    payload,
  }));

  const accessToken = await getFirebaseAccessToken();
  console.log('[push] firebase request auth summary', {
    endpoint,
    projectId: config.projectId,
    serviceAccountEmail: config.clientEmail,
    serviceAccountSource: config.source,
    authorizationScheme: 'Bearer',
    accessToken: summarizeAccessTokenForLog(accessToken),
  });
  const response = await fetch(
    endpoint,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    },
  );
  const text = normalizeText(await response.text());
  if (!response.ok) {
    if (looksLikeInvalidFcmToken(text)) {
      await disableMobilePushDevice(device && device._id, text || 'invalid-token');
    }
    throw new Error(text || `FCM request failed with HTTP ${response.status}`);
  }

  await MobilePushDevices.updateAsync(
    { _id: device._id },
    {
      $set: {
        lastSentAt: nowDate(),
        lastErrorAt: null,
        lastErrorText: '',
        androidChannelId,
        androidChannelName,
      },
    },
  );
  return {
    ok: true,
  };
}

async function sendApnsMessageToDevice(device, request) {
  const normalizedDevice = normalizeStoredPushDevice(device);
  const token = normalizedDevice.token;
  const config = readApnsAuthConfig();
  if (!config.teamId || !config.keyId || !config.privateKey || !config.topic || !token) {
    return {
      ok: false,
      reason: 'missing-config-or-token',
    };
  }

  const environmentOverride = normalizeApnsEnvironment(process.env.METACELLS_PUSH_APNS_ENVIRONMENT);
  const environment =
    environmentOverride ||
    normalizedDevice.apnsEnvironment ||
    defaultApnsEnvironment();
  const endpoint =
    environment === 'production'
      ? APNS_PRODUCTION_API_BASE_URL
      : APNS_DEVELOPMENT_API_BASE_URL;
  const title = buildPushNotificationTitle(request);
  const body = buildPushNotificationBody(request);
  const data = buildPushRequestData(request);
  const payload = buildApnsPayload({
    title,
    body,
    data,
  });

  console.log('[push] sending request to apns', summarizeApnsRequestForLog({
    endpoint,
    topic: config.topic,
    environment,
    device,
    requestId: normalizeText(request && request._id),
    payload,
  }));

  const providerToken = getApnsProviderToken(config);
  console.log('[push] apns request auth summary', {
    endpoint,
    topic: config.topic,
    environment,
    teamId: config.teamId,
    keyId: config.keyId,
    keySource: config.source,
    authorizationScheme: 'bearer',
    providerToken: summarizeAccessTokenForLog(providerToken),
  });

  const response = await sendApnsHttp2Request({
    endpoint,
    deviceToken: token,
    providerToken,
    topic: config.topic,
    payload,
  });
  const text = normalizeText(response.body);
  if (response.statusCode < 200 || response.statusCode >= 300) {
    if (looksLikeInvalidApnsToken(text)) {
      await disableMobilePushDevice(device && device._id, text || 'invalid-token');
    }
    throw new Error(text || `APNs request failed with HTTP ${response.statusCode}`);
  }

  await MobilePushDevices.updateAsync(
    { _id: device._id },
    {
      $set: {
        lastSentAt: nowDate(),
        lastErrorAt: null,
        lastErrorText: '',
        apnsTopic: config.topic,
        apnsEnvironment: environment,
      },
    },
  );
  return {
    ok: true,
  };
}

async function sendPushMessageToDevice(device, request) {
  const normalizedDevice = normalizeStoredPushDevice(device);
  if (normalizedDevice.platform === 'ios' && normalizedDevice.provider !== 'apns') {
    await disableMobilePushDevice(device && device._id, 'stale-ios-fcm-registration');
    throw new Error(JSON.stringify({
      reason: 'stale-ios-fcm-registration',
      message: 'iOS device is still registered as FCM. Reopen the mobile app to refresh the APNs token.',
    }));
  }
  if (normalizedDevice.provider === 'apns') {
    return sendApnsMessageToDevice(device, request);
  }
  return sendFcmMessageToDevice(device, request);
}

function normalizeActorIds(actorIds, userId) {
  return normalizeStringArray([
    ...(Array.isArray(actorIds) ? actorIds : []),
    normalizeText(userId),
    'local-user',
  ]);
}

export async function registerMobilePushDevice({
  userId,
  actorIds,
  platform,
  provider,
  token,
  apnsEnvironment,
  appVersion,
  deviceLabel,
}) {
  const normalizedUserId = normalizeText(userId);
  const normalizedPlatform = normalizeText(platform).toLowerCase();
  const requestedProvider = normalizePushProvider(provider);
  const normalizedProvider =
    normalizedPlatform === 'ios'
      ? 'apns'
      : requestedProvider || 'fcm';
  const normalizedToken = normalizeText(token);
  if (!normalizedUserId) {
    throw new Error('Authenticated user id is required');
  }
  if (normalizedPlatform !== 'android' && normalizedPlatform !== 'ios') {
    throw new Error('Platform must be android or ios');
  }
  if (!normalizedProvider) {
    throw new Error('Push provider is required');
  }
  if (!normalizedToken) {
    throw new Error(
      normalizedProvider === 'apns' ? 'APNs token is required' : 'FCM token is required',
    );
  }

  const normalizedActorIds = normalizeActorIds(actorIds, normalizedUserId);
  const normalizedApnsEnvironment =
    normalizedProvider === 'apns'
      ? normalizeApnsEnvironment(apnsEnvironment) || defaultApnsEnvironment()
      : '';
  if (normalizedPlatform === 'ios' && requestedProvider && requestedProvider !== 'apns') {
    console.warn('[push] overriding unsupported ios push provider', {
      userId: normalizedUserId,
      requestedProvider,
      normalizedProvider,
      token: summarizePushToken(normalizedToken),
    });
  }
  const existing = await MobilePushDevices.findOneAsync({
    $or: [
      { pushToken: normalizedToken },
      { fcmToken: normalizedToken },
    ],
  });
  const updateDoc = {
    userId: normalizedUserId,
    actorIds: normalizedActorIds,
    platform: normalizedPlatform,
    provider: normalizedProvider,
    pushToken: normalizedToken,
    fcmToken: normalizedProvider === 'fcm' ? normalizedToken : '',
    apnsEnvironment: normalizedApnsEnvironment,
    appVersion: normalizeText(appVersion),
    deviceLabel: normalizeText(deviceLabel),
    lastSeenAt: nowDate(),
    disabledAt: null,
    disableReason: '',
  };

  if (existing) {
    await MobilePushDevices.updateAsync(
      { _id: existing._id },
      {
        $set: updateDoc,
      },
    );
    if (normalizedPlatform === 'ios') {
      await MobilePushDevices.updateAsync(
        {
          userId: normalizedUserId,
          platform: 'ios',
          disabledAt: null,
          _id: { $ne: existing._id },
        },
        {
          $set: {
            disabledAt: nowDate(),
            disableReason: 'superseded-by-apns-registration',
          },
        },
        { multi: true },
      );
    }
    const updated = await MobilePushDevices.findOneAsync(existing._id);
    console.log('[push] mobile push device synced', summarizePushDeviceForLog(updated));
    return updated;
  }

  const insertedId = await MobilePushDevices.insertAsync(updateDoc);
  if (normalizedPlatform === 'ios') {
    await MobilePushDevices.updateAsync(
      {
        userId: normalizedUserId,
        platform: 'ios',
        disabledAt: null,
        _id: { $ne: insertedId },
      },
      {
        $set: {
          disabledAt: nowDate(),
          disableReason: 'superseded-by-apns-registration',
        },
      },
      { multi: true },
    );
  }
  const inserted = await MobilePushDevices.findOneAsync(insertedId);
  console.log('[push] mobile push device registered', summarizePushDeviceForLog(inserted));
  return inserted;
}

export async function unregisterMobilePushDevice({
  userId,
  token,
}) {
  const normalizedUserId = normalizeText(userId);
  const normalizedToken = normalizeText(token);
  if (!normalizedUserId || !normalizedToken) {
    return null;
  }
  const existing = await MobilePushDevices.findOneAsync({
    userId: normalizedUserId,
    $or: [
      { pushToken: normalizedToken },
      { fcmToken: normalizedToken },
    ],
  });
  if (!existing) {
    return null;
  }
  await disableMobilePushDevice(existing._id, 'unregistered');
  return MobilePushDevices.findOneAsync(existing._id);
}

function requestActorIds(request) {
  return normalizeStringArray(
    request &&
      request.resolutionPolicy &&
      request.resolutionPolicy.eligibleActors,
  );
}

function requestTargetUserIds(request) {
  return normalizeStringArray([
    ...(request && Array.isArray(request.targetUserIds) ? request.targetUserIds : []),
    request && request.ownerUserId,
    request && request.userId,
  ]);
}

export async function sendMobilePushForActionRequest(request) {
  const requestId = normalizeText(request && request._id);
  if (!isMobilePushConfigured()) {
    console.warn('[push] skipped mobile push for request', {
      requestId,
      reason: 'push-not-configured',
    });
    return {
      sent: 0,
      skipped: 'push-not-configured',
    };
  }

  const targetUserIds = requestTargetUserIds(request);
  const actorIds = requestActorIds(request);
  if (!targetUserIds.length && !actorIds.length) {
    console.warn('[push] skipped mobile push for request', {
      requestId,
      reason: 'no-targets',
    });
    return {
      sent: 0,
      skipped: 'no-targets',
    };
  }

  const rows = await MobilePushDevices.find({
    disabledAt: null,
  }).fetchAsync();
  const devices = rows.filter((row) => {
    const deviceUserId = normalizeText(row && row.userId);
    if (targetUserIds.length) {
      return targetUserIds.includes(deviceUserId);
    }
    const deviceActorIds = normalizeStringArray(row && row.actorIds);
    return deviceActorIds.some((actorId) => actorIds.includes(actorId));
  });
  if (!devices.length) {
    console.warn('[push] skipped mobile push for request', {
      requestId,
      reason: 'no-active-devices',
      targetUserIds,
      actorIds,
    });
  } else {
    console.log('[push] attempting mobile push delivery', {
      requestId,
      attempted: devices.length,
      targetUserIds,
      actorIds,
      deviceIds: devices.map((device) => normalizeText(device && device._id)),
    });
  }

  let sent = 0;
  for (let index = 0; index < devices.length; index += 1) {
    const device = devices[index];
    try {
      const result = await sendPushMessageToDevice(device, request);
      if (result.ok) {
        sent += 1;
      }
    } catch (error) {
      await MobilePushDevices.updateAsync(
        { _id: device._id },
        {
          $set: {
            lastErrorAt: nowDate(),
            lastErrorText: normalizeText(error && error.message) || 'FCM send failed',
          },
        },
      );
      console.error('[push] failed to send mobile push', {
        requestId,
        deviceId: normalizeText(device && device._id),
        provider: normalizeStoredPushDevice(device).provider,
        errorCode: extractPushErrorCode(error && error.message ? error.message : String(error)),
        message: error && error.message ? error.message : String(error),
      });
    }
  }

  console.log('[push] mobile push delivery result', {
    requestId,
    attempted: devices.length,
    sent,
  });
  return {
    sent,
    attempted: devices.length,
  };
}

export async function sendMobilePushForActionResolution(request) {
  const status = normalizeText(request && request.status).toLowerCase();
  if (
    status !== ACTION_REQUEST_STATUSES.CONFIRMED &&
    status !== ACTION_REQUEST_STATUSES.CANCELLED
  ) {
    return {
      sent: 0,
      skipped: 'not-resolved',
    };
  }
  return sendMobilePushForActionRequest({
    ...(request && typeof request === 'object' ? request : {}),
    pushEventType: 'approval_request_resolved',
    pushScreen: 'approvals',
    pushDecision:
      status === ACTION_REQUEST_STATUSES.CONFIRMED
        ? ACTION_DECISIONS.CONFIRM
        : ACTION_DECISIONS.CANCEL,
  });
}

export async function sendMobilePushForAutomationRun(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const runId = normalizeText(source.runId || source._id);
  const userId = normalizeText(source.userId || source.ownerUserId);
  if (!isMobilePushConfigured()) {
    console.warn('[push] skipped mobile push for automation run', {
      runId,
      reason: 'push-not-configured',
    });
    return {
      sent: 0,
      skipped: 'push-not-configured',
    };
  }
  if (!userId) {
    console.warn('[push] skipped mobile push for automation run', {
      runId,
      reason: 'no-user',
    });
    return {
      sent: 0,
      skipped: 'no-user',
    };
  }

  const rows = await MobilePushDevices.find({
    disabledAt: null,
    userId,
  }).fetchAsync();
  const devices = Array.isArray(rows) ? rows : [];
  if (!devices.length) {
    console.warn('[push] skipped mobile push for automation run', {
      runId,
      reason: 'no-active-devices',
      userId,
    });
    return {
      sent: 0,
      skipped: 'no-active-devices',
    };
  }

  const request = {
    _id: runId,
    title: normalizeText(source.title) || 'Formula completed',
    statusText: normalizeText(source.body) || 'Open the result in MetaCells.',
    pushEventType: 'automation_run_completed',
    pushScreen: 'results',
    runId,
    jobId: normalizeText(source.jobId),
  };

  let sent = 0;
  for (let index = 0; index < devices.length; index += 1) {
    const device = devices[index];
    try {
      const result = await sendPushMessageToDevice(device, request);
      if (result.ok) {
        sent += 1;
      }
    } catch (error) {
      await MobilePushDevices.updateAsync(
        { _id: device._id },
        {
          $set: {
            lastErrorAt: nowDate(),
            lastErrorText: normalizeText(error && error.message) || 'Automation run push failed',
          },
        },
      );
      console.error('[push] failed to send mobile push for automation run', {
        runId,
        deviceId: normalizeText(device && device._id),
        provider: normalizeStoredPushDevice(device).provider,
        errorCode: extractPushErrorCode(error && error.message ? error.message : String(error)),
        message: error && error.message ? error.message : String(error),
      });
    }
  }

  console.log('[push] automation run push delivery result', {
    runId,
    attempted: devices.length,
    sent,
  });
  return {
    sent,
    attempted: devices.length,
  };
}

export async function sendStartupPushTestToAllDevices() {
  if (!isMobilePushConfigured()) {
    console.warn('[push] skipped startup push test', {
      reason: 'push-not-configured',
    });
    return {
      attempted: 0,
      sent: 0,
      skipped: 'push-not-configured',
    };
  }

  const rows = await MobilePushDevices.find({
    disabledAt: null,
  }).fetchAsync();
  const devices = Array.isArray(rows) ? rows : [];
  if (!devices.length) {
    console.warn('[push] skipped startup push test', {
      reason: 'no-active-devices',
    });
    return {
      attempted: 0,
      sent: 0,
      skipped: 'no-active-devices',
    };
  }

  const request = {
    _id: `startup-${Date.now()}`,
    title: 'MetaCells test push',
    statusText: 'Server startup push test',
    pushEventType: 'startup_test',
    pushScreen: 'approvals',
  };
  console.log('[push] attempting startup push test', {
    requestId: request._id,
    attempted: devices.length,
    deviceIds: devices.map((device) => normalizeText(device && device._id)),
  });

  let sent = 0;
  for (let index = 0; index < devices.length; index += 1) {
    const device = devices[index];
    try {
      const result = await sendPushMessageToDevice(device, request);
      if (result.ok) {
        sent += 1;
      }
    } catch (error) {
      await MobilePushDevices.updateAsync(
        { _id: device._id },
        {
          $set: {
            lastErrorAt: nowDate(),
            lastErrorText: normalizeText(error && error.message) || 'FCM startup test failed',
          },
        },
      );
      console.error('[push] failed startup push test', {
        requestId: request._id,
        deviceId: normalizeText(device && device._id),
        provider: normalizeStoredPushDevice(device).provider,
        errorCode: extractPushErrorCode(error && error.message ? error.message : String(error)),
        message: error && error.message ? error.message : String(error),
      });
    }
  }

  console.log('[push] startup push test result', {
    requestId: request._id,
    attempted: devices.length,
    sent,
  });
  return {
    attempted: devices.length,
    sent,
  };
}

export const __testing = {
  buildPushRequestData,
  buildPushNotificationTitle,
  buildPushNotificationBody,
};
