import crypto from 'node:crypto';
import express from 'express';
import WebSocket from 'ws';
import { defineModel } from '../../../../../lib/orm.js';
import { defineChannelHandler } from '../handler-definition.js';
import { insertChannelEvent } from '../../events.js';
import {
  findConfiguredChannelByConnectorId,
  findConfiguredChannelById,
  getChannelSettingsContextFromSource,
} from '../../configured-channels.js';

const VOICE_CONNECTOR_ID = 'voice';
const DEFAULT_TWILIO_API_BASE_URL = 'https://api.twilio.com/2010-04-01';
const DEFAULT_ZADARMA_API_BASE_URL = 'https://api.zadarma.com';
const OPENAI_MONITOR_CLOSE_MS = 75 * 60 * 1000;
const ZADARMA_CALL_POLL_DELAYS_MS = [90 * 1000, 180 * 1000, 300 * 1000];
const ZADARMA_STATISTICS_MIN_REFRESH_AGE_MS = 60 * 1000;
const ZADARMA_STATISTICS_LOOKAHEAD_MS = 10 * 60 * 1000;
const ZADARMA_PBX_FORWARDING_SETTLE_MS = Number.parseInt(
  process.env.METACELLS_ZADARMA_PBX_FORWARDING_SETTLE_MS || '15000',
  10,
);
const ZADARMA_CALLBACK_PREDICTED_ENABLED =
  process.env.METACELLS_ZADARMA_CALLBACK_PREDICTED !== '0';
const VOICE_WEBHOOK_DEBUG_ENABLED = process.env.METACELLS_VOICE_WEBHOOK_DEBUG === '1';

export const VoiceFormulaState = defineModel('voice_formula_state');
const ACTIVE_OPENAI_CALL_MONITORS = new Map();
const ACTIVE_ZADARMA_CALL_POLLS = new Map();
const ACTIVE_VOICE_FORMULA_ACTIONS = new Map();
const SYSTEM_ZADARMA_CHANNEL_ID = 'voice-zadarma-system';
let activeZadarmaPbxForwardingLaunch = Promise.resolve();

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function firstNonEmpty(...values) {
  for (let i = 0; i < values.length; i += 1) {
    const text = normalizeText(values[i]);
    if (text) return text;
  }
  return '';
}

function normalizePhoneNumber(value) {
  return normalizeText(value).replace(/[^\d+]/g, '');
}

function isValidE164(value) {
  return /^\+[1-9]\d{6,14}$/.test(normalizePhoneNumber(value));
}

function envValue(name) {
  const key = normalizeText(name);
  return key ? normalizeText(process.env[key]) : '';
}

function resolveSettingSecret(settings, key, envKey, fallbackEnvKey = '') {
  const ref = normalizeText(settings[`${key}Ref`] || settings[`${key}Env`] || envKey);
  return (
    envValue(ref) ||
    envValue(fallbackEnvKey)
  );
}

function normalizePublicBaseUrl(settings) {
  return firstNonEmpty(
    settings.publicBaseUrl,
    process.env.METACELLS_PUBLIC_BASE_URL,
    process.env.METACELLS_PUBLIC_APP_URL,
  ).replace(/\/+$/, '');
}

function normalizeSipUri(value) {
  const uri = normalizeText(value);
  if (!uri) return '';
  if (!/^sip:[^@\s]+@[^;\s?]+/i.test(uri)) {
    throw new Error('OpenAI SIP URI must be a SIP URI');
  }
  return uri;
}

function normalizeProvider(value) {
  return normalizeText(value || 'twilio').toLowerCase();
}

function isSystemZadarmaVoiceProviderEnabled() {
  return normalizeText(
    process.env.METACELLS_SYSTEM_VOICE_PROVIDER ||
      process.env.METACELLS_VOICE_PROVIDER,
  ).toLowerCase() === 'zadarma';
}

function buildSystemZadarmaVoiceChannel() {
  if (!isSystemZadarmaVoiceProviderEnabled()) return null;
  return {
    id: SYSTEM_ZADARMA_CHANNEL_ID,
    connectorId: VOICE_CONNECTOR_ID,
    type: 'voice',
    label: 'voice',
    enabled: true,
    status: 'connected',
    authState: 'connected',
    systemLevel: true,
    settings: {
      systemLevel: true,
      provider: 'zadarma',
      fromNumber: process.env.ZADARMA_FROM_NUMBER || '',
      zadarmaApiKeyRef: 'ZADARMA_API_KEY',
      zadarmaApiSecretRef: 'ZADARMA_API_SECRET',
      zadarmaSipId: process.env.ZADARMA_SIP_ID || '',
      zadarmaCallbackFrom: process.env.ZADARMA_CALLBACK_FROM || '',
      publicBaseUrl:
        process.env.METACELLS_PUBLIC_BASE_URL ||
        process.env.METACELLS_PUBLIC_APP_URL ||
        '',
      sipDestinationUri:
        process.env.METACELLS_VOICE_SIP_DESTINATION_URI ||
        process.env.OPENAI_SIP_DESTINATION_URI ||
        '',
      openaiApiKeyRef: 'OPENAI_API_KEY',
      openaiWebhookSecretRef: 'OPENAI_WEBHOOK_SECRET',
      defaultModel: process.env.OPENAI_REALTIME_MODEL || 'gpt-realtime',
      defaultVoice: process.env.OPENAI_REALTIME_VOICE || 'marin',
      defaultInstructions:
        process.env.METACELLS_VOICE_DEFAULT_INSTRUCTIONS ||
        'You are a concise voice agent for this workbook.',
    },
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

async function findConfiguredOrSystemVoiceChannel(options = {}) {
  const systemChannel = buildSystemZadarmaVoiceChannel();
  if (systemChannel) return systemChannel;
  return findConfiguredChannelByConnectorId(VOICE_CONNECTOR_ID, options);
}

function buildVoiceRuntimeSettings(settingsInput = {}) {
  const settings = asPlainObject(settingsInput);
  const provider = normalizeProvider(settings.provider);
  const accountSid = firstNonEmpty(settings.accountSid, process.env.TWILIO_ACCOUNT_SID);
  const authToken = resolveSettingSecret(
    settings,
    'authToken',
    'TWILIO_AUTH_TOKEN',
  );
  const webhookAuthToken = resolveSettingSecret(
    settings,
    'webhookAuthToken',
    'TWILIO_WEBHOOK_AUTH_TOKEN',
    'TWILIO_AUTH_TOKEN',
  );
  const fromNumber = normalizePhoneNumber(
    firstNonEmpty(
      settings.fromNumber,
      provider === 'zadarma' ? process.env.ZADARMA_FROM_NUMBER : '',
      process.env.TWILIO_FROM_NUMBER,
    ),
  );
  const apiBaseUrl =
    normalizeText(
      provider === 'zadarma'
        ? settings.zadarmaApiBaseUrl || settings.apiBaseUrl
        : settings.twilioApiBaseUrl || settings.apiBaseUrl,
    ) ||
    (provider === 'zadarma' ? DEFAULT_ZADARMA_API_BASE_URL : DEFAULT_TWILIO_API_BASE_URL);
  const maxCallDurationSeconds = Math.max(
    1,
    Math.min(14400, parseInt(settings.maxCallDurationSeconds, 10) || 600),
  );
  const sipDestinationUri = normalizeSipUri(
    firstNonEmpty(settings.sipDestinationUri, process.env.OPENAI_SIP_DESTINATION_URI),
  );
  const openaiApiKey = resolveSettingSecret(settings, 'openaiApiKey', 'OPENAI_API_KEY');
  const openaiWebhookSecret = resolveSettingSecret(
    settings,
    'openaiWebhookSecret',
    'OPENAI_WEBHOOK_SECRET',
  );
  const zadarmaApiKey = resolveSettingSecret(settings, 'zadarmaApiKey', 'ZADARMA_API_KEY');
  const zadarmaApiSecret = resolveSettingSecret(
    settings,
    'zadarmaApiSecret',
    'ZADARMA_API_SECRET',
  );
  const zadarmaSipId = firstNonEmpty(settings.zadarmaSipId, process.env.ZADARMA_SIP_ID);
  const zadarmaCallbackFrom = firstNonEmpty(
    settings.zadarmaCallbackFrom,
    process.env.ZADARMA_CALLBACK_FROM,
    zadarmaSipId,
    fromNumber,
  );

  if (provider !== 'twilio' && provider !== 'zadarma') {
    throw new Error(`Unsupported voice provider: ${provider}`);
  }
  if (provider === 'twilio' && !accountSid) throw new Error('Twilio account SID is required');
  if (provider === 'twilio' && !authToken) throw new Error('Twilio auth token is required');
  if (provider === 'zadarma' && !zadarmaApiKey) throw new Error('Zadarma API key is required');
  if (provider === 'zadarma' && !zadarmaApiSecret) throw new Error('Zadarma API secret is required');
  if (provider === 'zadarma' && !zadarmaCallbackFrom) {
    throw new Error('Zadarma callback from value is required');
  }
  if (!fromNumber) throw new Error('Voice from number is required');
  if (!isValidE164(fromNumber)) {
    throw new Error('Voice from number must be E.164, for example +15551234567');
  }

  return {
    provider,
    accountSid,
    authToken,
    webhookAuthToken: webhookAuthToken || authToken,
    fromNumber,
    publicBaseUrl: normalizePublicBaseUrl(settings),
    apiBaseUrl: apiBaseUrl.replace(/\/+$/, ''),
    maxCallDurationSeconds,
    sipDestinationUri,
    openaiApiKey,
    openaiWebhookSecret,
    zadarmaApiKey,
    zadarmaApiSecret,
    zadarmaSipId,
    zadarmaCallbackFrom,
    defaultModel: normalizeText(settings.defaultModel) || 'gpt-realtime',
    defaultVoice: normalizeText(settings.defaultVoice) || 'marin',
    defaultInstructions:
      normalizeText(settings.defaultInstructions) ||
      'You are a concise voice agent for this workbook.',
  };
}

function formatNestedError(error) {
  if (!error) return '';
  if (error.message) return String(error.message);
  return String(error);
}

function redactPhone(value) {
  const text = normalizePhoneNumber(value);
  if (text.length <= 4) return text ? '****' : '';
  return `${text.slice(0, 2)}***${text.slice(-4)}`;
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

export function buildVoiceFormulaRequestSignature(input = {}) {
  const source = asPlainObject(input);
  return sha256(
    JSON.stringify({
      connectorId: VOICE_CONNECTOR_ID,
      kind: normalizeText(source.kind).toLowerCase(),
      channelId: normalizeText(source.channelId),
      phone: normalizePhoneNumber(source.phone || source.to),
      text: normalizeText(source.text || source.body),
      task: normalizeText(source.task),
    }),
  );
}

function buildStateId(input = {}) {
  const source = asPlainObject(input);
  return [
    VOICE_CONNECTOR_ID,
    normalizeText(source.sheetDocumentId) || 'no-doc',
    normalizeText(source.activeSheetId) || 'no-sheet',
    normalizeText(source.rootCellId).toUpperCase() || 'no-cell',
    normalizeText(source.kind).toLowerCase() || 'unknown',
  ].join(':');
}

function buildVoiceCallJobId() {
  return `voice-job-${crypto.randomUUID()}`;
}

async function loadVoiceFormulaState(input = {}) {
  const _id = buildStateId(input);
  const state = await VoiceFormulaState.findOneAsync(_id);
  return { _id, state: asPlainObject(state) };
}

async function saveVoiceFormulaState(_id, patch = {}) {
  const existing = await VoiceFormulaState.findOneAsync(_id);
  if (existing) {
    await VoiceFormulaState.updateAsync(_id, { $set: asPlainObject(patch) });
    return VoiceFormulaState.findOneAsync(_id);
  }
  return VoiceFormulaState.createAsync({ _id, ...asPlainObject(patch) });
}

async function withVoiceFormulaActionLock(actionId, fn) {
  const normalizedActionId = normalizeText(actionId);
  if (!normalizedActionId) return fn();
  const previous = ACTIVE_VOICE_FORMULA_ACTIONS.get(normalizedActionId);
  if (previous) {
    try {
      await previous;
    } catch (_error) {
      // The waiting caller should still re-read state and decide for itself.
    }
  }
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  ACTIVE_VOICE_FORMULA_ACTIONS.set(normalizedActionId, current);
  try {
    return await fn();
  } finally {
    if (ACTIVE_VOICE_FORMULA_ACTIONS.get(normalizedActionId) === current) {
      ACTIVE_VOICE_FORMULA_ACTIONS.delete(normalizedActionId);
    }
    release();
  }
}

function wait(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, Number(ms) || 0));
    if (timer && typeof timer.unref === 'function') timer.unref();
  });
}

async function withZadarmaPbxForwardingLaunchLock(settings, fn) {
  const needsLock = Boolean(
    settings &&
    settings.sipDestinationUri &&
    /sip\.metacells\.dev/i.test(normalizeText(settings.sipDestinationUri)) &&
    isZadarmaPbxExtension(settings.zadarmaCallbackFrom),
  );
  if (!needsLock) return fn();

  const previous = activeZadarmaPbxForwardingLaunch;
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const queued = previous.catch(() => {}).then(() => current);
  activeZadarmaPbxForwardingLaunch = queued;
  await previous.catch(() => {});
  try {
    const result = await fn();
    await wait(ZADARMA_PBX_FORWARDING_SETTLE_MS);
    return result;
  } finally {
    release();
    if (activeZadarmaPbxForwardingLaunch === queued) {
      activeZadarmaPbxForwardingLaunch = Promise.resolve();
    }
  }
}

async function resolveVoiceChannelContext(preferredLabel = '', contextOrOptions = null) {
  const channel = await findConfiguredOrSystemVoiceChannel({
    preferredLabel,
    contextOrOptions,
    includeDisabled: false,
  });
  if (!channel) {
    throw new Error('Voice communication channel is not configured');
  }
  return {
    channel,
    settings: asPlainObject(channel.settings),
  };
}

async function callTwilioApi(settings, path, bodyParams = {}) {
  const url = `${settings.apiBaseUrl}/Accounts/${encodeURIComponent(settings.accountSid)}${path}`;
  const body = new URLSearchParams();
  Object.keys(bodyParams).forEach((key) => {
    const value = bodyParams[key];
    if (value == null || value === '') return;
    if (Array.isArray(value)) {
      value.forEach((item) => {
        if (item == null || item === '') return;
        body.append(key, String(item));
      });
      return;
    }
    body.set(key, String(value));
  });

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${settings.accountSid}:${settings.authToken}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });
  const text = await response.text();
  let payload = {};
  try {
    payload = text ? JSON.parse(text) : {};
  } catch (_error) {
    payload = { message: text };
  }

  if (!response.ok) {
    const message =
      normalizeText(payload && (payload.message || payload.error_message)) ||
      `${response.status} ${response.statusText}`;
    throw new Error(`Twilio API request failed: ${message}`);
  }

  return payload;
}

function buildZadarmaParams(params = {}) {
  const body = new URLSearchParams();
  Object.keys(asPlainObject(params))
    .sort()
    .forEach((key) => {
      const value = params[key];
      if (value == null || value === '') return;
      body.set(key, String(value));
    });
  return body;
}

function signZadarmaApiRequest(path, params, secret) {
  const methodPath = normalizeText(path);
  const query = buildZadarmaParams(params).toString();
  const md5 = crypto.createHash('md5').update(query).digest('hex');
  const hexDigest = crypto
    .createHmac('sha1', normalizeText(secret))
    .update(`${methodPath}${query}${md5}`)
    .digest('hex');
  return Buffer.from(hexDigest).toString('base64');
}

async function callZadarmaApi(settings, method, path, params = {}) {
  const methodName = normalizeText(method || 'GET').toUpperCase();
  const methodPath = normalizeText(path);
  const normalizedParams = asPlainObject(params);
  const query = buildZadarmaParams(normalizedParams);
  const signature = signZadarmaApiRequest(
    methodPath,
    normalizedParams,
    settings.zadarmaApiSecret,
  );
  const url = new URL(methodPath, `${settings.apiBaseUrl}/`);
  const headers = {
    Authorization: `${settings.zadarmaApiKey}:${signature}`,
  };
  const options = {
    method: methodName,
    headers,
  };
  if (methodName === 'GET' || methodName === 'DELETE') {
    url.search = query.toString();
  } else {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    options.body = query.toString();
  }

  const response = await fetch(url.toString(), options);
  const text = await response.text();
  let payload = {};
  try {
    payload = text ? JSON.parse(text) : {};
  } catch (_error) {
    payload = { message: text };
  }

  if (!response.ok || normalizeText(payload && payload.status).toLowerCase() === 'error') {
    const message =
      normalizeText(payload && (payload.message || payload.error_message)) ||
      `${response.status} ${response.statusText}`;
    throw new Error(`Zadarma API request failed: ${message}`);
  }

  return payload;
}

function buildStatusCallbackUrl(settings, actionId = '') {
  if (!settings.publicBaseUrl) return '';
  const providerPath =
    settings.provider === 'zadarma'
      ? '/channels/voice/zadarma/status'
      : '/channels/voice/twilio/status';
  const url = new URL(providerPath, settings.publicBaseUrl);
  if (actionId) url.searchParams.set('actionId', actionId);
  return url.toString();
}

function escapeXml(value) {
  return normalizeText(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildCallTwiml(task) {
  const message = normalizeText(task);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    `<Say voice="alice">${escapeXml(message)}</Say>`,
    '</Response>',
  ].join('');
}

function appendSipHeaders(sipUri, headers = {}) {
  const entries = Object.keys(headers)
    .map((key) => [normalizeText(key), normalizeText(headers[key])])
    .filter(([key, value]) => key && value)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
  if (!entries.length) return sipUri;
  return `${sipUri}${sipUri.includes('?') ? '&' : '?'}${entries.join('&')}`;
}

function encodeSipActionToken(actionId) {
  const normalized = normalizeText(actionId);
  return normalized ? `mca-${Buffer.from(normalized).toString('base64url')}` : '';
}

function decodeSipActionToken(value) {
  const token = normalizeText(value);
  if (!token.startsWith('mca-')) return '';
  try {
    return Buffer.from(token.slice(4), 'base64url').toString('utf8');
  } catch (_error) {
    return '';
  }
}

function normalizeZadarmaSipUri(value) {
  const uri = normalizeSipUri(value)
    .replace(/^sip:/i, '')
    .replace(/\?.*$/, '');
  return uri;
}

function buildZadarmaForwardingDestination(settings, actionToken = '') {
  const destination = normalizeZadarmaSipUri(settings && settings.sipDestinationUri);
  const token = normalizeText(actionToken);
  if (!destination || !token || !/sip\.metacells\.dev/i.test(destination)) {
    return destination;
  }
  const atIndex = destination.indexOf('@');
  const hostPart = atIndex >= 0 ? destination.slice(atIndex + 1) : destination;
  return `${token}@${hostPart}`;
}

function isZadarmaPbxExtension(value) {
  return /^\d{2,6}$/.test(normalizeText(value));
}

async function configureZadarmaPbxSipForwarding(settings, actionToken = '') {
  if (!settings.sipDestinationUri || !isZadarmaPbxExtension(settings.zadarmaCallbackFrom)) {
    return;
  }
  await callZadarmaApi(settings, 'POST', '/v1/pbx/redirection/', {
    pbx_number: settings.zadarmaCallbackFrom,
    status: 'on',
    type: 'sip_uri',
    destination: buildZadarmaForwardingDestination(settings, actionToken),
    condition: 'always',
  });
}

function buildSipDialTwiml(settings, actionId) {
  const sipUri = appendSipHeaders(settings.sipDestinationUri, {
    'x-metacells-action-id': actionId,
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    '<Dial>',
    `<Sip>${escapeXml(sipUri)}</Sip>`,
    '</Dial>',
    '</Response>',
  ].join('');
}

async function insertVoiceEvent(channel, payload) {
  const source = asPlainObject(payload);
  return insertChannelEvent({
    channelId: normalizeText(channel && channel.id),
    label: normalizeText(channel && channel.label),
    connectorId: VOICE_CONNECTOR_ID,
    event: normalizeText(source.event),
    messageId: normalizeText(source.messageId),
    threadId: normalizeText(source.threadId),
    from: source.from ? [{ phone: redactPhone(source.from) }] : [],
    to: source.to ? [{ phone: redactPhone(source.to) }] : [],
    text: normalizeText(source.text),
    summary: normalizeText(source.summary),
    date: new Date().toISOString(),
    data: {
      ...asPlainObject(source.data),
      provider: normalizeText(source.provider) || 'twilio',
      status: normalizeText(source.status),
      direction: normalizeText(source.direction),
      fromMasked: redactPhone(source.from),
      toMasked: redactPhone(source.to),
    },
  });
}

async function sendSms({ channel, settings, to, text, actionId = '' }) {
  const phone = normalizePhoneNumber(to);
  const body = normalizeText(text);
  if (!isValidE164(phone)) throw new Error('SMS phone number must be E.164');
  if (!body) throw new Error('SMS text is required');
  if (settings.provider !== 'twilio') {
    throw new Error(`SMS is not implemented for voice provider: ${settings.provider}`);
  }

  const callbackUrl = buildStatusCallbackUrl(settings, actionId);
  const payload = await callTwilioApi(settings, '/Messages.json', {
    To: phone,
    From: settings.fromNumber,
    Body: body,
    StatusCallback: callbackUrl,
  });
  const messageId = normalizeText(payload.sid);
  const status = normalizeText(payload.status) || 'queued';
  const eventDoc = await insertVoiceEvent(channel, {
    event: 'voice.sms.queued',
    messageId,
    from: settings.fromNumber,
    to: phone,
    text: body,
    status,
    direction: 'outbound',
    data: {
      provider: settings.provider,
      actionId,
      messageId,
      price: payload.price || '',
      errorCode: payload.error_code || '',
      errorMessage: payload.error_message || '',
    },
  });
  return { payload, eventDoc };
}

async function startTwilioCall({ channel, settings, phone, callTask, actionId = '' }) {
  const callbackUrl = buildStatusCallbackUrl(settings, actionId);
  const payload = await callTwilioApi(settings, '/Calls.json', {
    To: phone,
    From: settings.fromNumber,
    Twiml: settings.sipDestinationUri
      ? buildSipDialTwiml(settings, actionId)
      : buildCallTwiml(callTask),
    StatusCallback: callbackUrl,
    StatusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'],
    TimeLimit: settings.maxCallDurationSeconds,
  });
  const callId = normalizeText(payload.sid);
  const status = normalizeText(payload.status) || 'queued';
  const eventDoc = await insertVoiceEvent(channel, {
    event: 'voice.call.started',
    messageId: callId,
    threadId: callId,
    from: settings.fromNumber,
    to: phone,
    text: callTask,
    status,
    direction: 'outbound',
    provider: settings.provider,
    data: {
      actionId,
      callId,
      duration: payload.duration || '',
      sipDestinationUri: settings.sipDestinationUri ? 'configured' : '',
    },
  });
  return { payload, eventDoc };
}

async function startZadarmaCall({ channel, settings, phone, callTask, actionId = '', jobId = '' }) {
  const actionToken = encodeSipActionToken(jobId || actionId);
  const startedAt = new Date().toISOString();
  const payload = await withZadarmaPbxForwardingLaunchLock(settings, async () => {
    await configureZadarmaPbxSipForwarding(settings, actionToken);
    return callZadarmaApi(settings, 'GET', '/v1/request/callback/', {
      from: settings.zadarmaCallbackFrom,
      to: phone,
      sip: settings.sipDestinationUri || isZadarmaPbxExtension(settings.zadarmaCallbackFrom)
        ? ''
        : settings.zadarmaSipId,
      predicted: ZADARMA_CALLBACK_PREDICTED_ENABLED ? 1 : '',
    });
  });
  const callId = firstNonEmpty(
    payload.pbx_call_id,
    payload.call_id,
    payload.id,
    `${Date.now()}`,
  );
  const providerStatus = normalizeText(payload.status);
  const status = providerStatus === 'success'
    ? 'calling'
    : providerStatus || 'queued';
  const eventDoc = await insertVoiceEvent(channel, {
    event: 'voice.call.started',
    messageId: callId,
    threadId: callId,
    from: settings.fromNumber,
    to: phone,
    text: callTask,
    status,
    direction: 'outbound',
    provider: settings.provider,
    data: {
      actionId,
      jobId,
      callId,
      providerStatus,
      zadarmaSipId: settings.zadarmaSipId,
      actionToken: actionToken ? 'configured' : '',
      predicted: ZADARMA_CALLBACK_PREDICTED_ENABLED ? 'enabled' : 'disabled',
      callbackFrom: settings.zadarmaCallbackFrom ? 'configured' : '',
      sipDestinationUri: settings.sipDestinationUri ? 'configured' : '',
    },
  });
  startZadarmaCallStatusPoll({
    channel,
    settings,
    actionId,
    jobId,
    callId,
    phone,
    startedAt,
  });
  return {
    payload: {
      ...payload,
      sid: callId,
      jobId,
      status,
      providerStatus,
    },
    eventDoc,
  };
}

async function startCall({ channel, settings, to, task, actionId = '' }) {
  const phone = normalizePhoneNumber(to);
  const callTask = normalizeText(task);
  if (!isValidE164(phone)) throw new Error('Call phone number must be E.164');
  if (!callTask) throw new Error('Call task is required');

  if (settings.provider === 'zadarma') {
    return startZadarmaCall({ channel, settings, phone, callTask, actionId, jobId: buildVoiceCallJobId() });
  }
  return startTwilioCall({ channel, settings, phone, callTask, actionId });
}

function buildResolvedSmsResult(channel, settings, input, payload, eventDoc) {
  const status = normalizeText(payload.status) || 'queued';
  const messageId = normalizeText(payload.sid);
  return {
    pending: false,
    state: 'resolved',
    error: '',
    computedValue: status,
    displayValue: status,
    record: {
      type: 'voice.sms_result',
      messageId,
      status,
      to: normalizePhoneNumber(input.phone || input.to),
      from: settings.fromNumber,
      text: normalizeText(input.text || input.body),
      provider: settings.provider,
      channelId: normalizeText(channel && channel.id),
      eventsViewUrl: eventDoc && eventDoc._id ? `/channel-events/${eventDoc._id}` : '',
      createdAt: new Date().toISOString(),
    },
  };
}

function buildResolvedCallResult(channel, settings, input, payload, eventDoc) {
  const providerStatus = firstNonEmpty(payload.providerStatus, payload.status);
  const status = providerStatus === 'success'
    ? 'calling'
    : providerStatus || 'queued';
  const callId = normalizeText(payload.sid);
  return {
    pending: false,
    state: 'resolved',
    error: '',
    computedValue: status,
    displayValue: status,
    record: {
      type: 'voice.call_result',
      callId,
      jobId: normalizeText(payload.jobId),
      status,
      outcome: status,
      summary: status === 'calling' ? 'Call started' : `Call ${status}`,
      result: {},
      transcript: [],
      task: normalizeText(input.task),
      to: normalizePhoneNumber(input.phone || input.to),
      from: settings.fromNumber,
      provider: settings.provider,
      providerStatus,
      channelId: normalizeText(channel && channel.id),
      eventsViewUrl: eventDoc && eventDoc._id ? `/channel-events/${eventDoc._id}` : '',
      startedAt: new Date().toISOString(),
    },
  };
}

function normalizeTranscriptEntry(source) {
  const item = asPlainObject(source);
  const role = normalizeText(item.role || item.speaker || item.type) || 'unknown';
  const text = normalizeText(item.text || item.transcript || item.delta);
  if (!text) return null;
  return {
    role,
    text,
    at: normalizeText(item.at) || new Date().toISOString(),
    itemId: normalizeText(item.itemId || item.item_id),
    responseId: normalizeText(item.responseId || item.response_id),
  };
}

function normalizeCallReport(value) {
  const source = asPlainObject(value);
  const outcome = normalizeText(source.outcome) || 'needs_followup';
  const summary = normalizeText(source.summary) || 'No summary was provided.';
  return {
    outcome,
    summary,
    answered: source.answered === true,
    needsFollowup: source.needsFollowup !== false && source.needs_followup !== false,
    notes: normalizeText(source.notes),
    result: asPlainObject(source.result),
  };
}

function buildFallbackCallReport(record, monitorState, finalStatus = '') {
  const transcript = Array.isArray(monitorState && monitorState.transcript)
    ? monitorState.transcript
    : [];
  const userLines = transcript.filter((item) => item.role === 'callee' || item.role === 'user');
  const assistantLines = transcript.filter((item) => item.role === 'assistant');
  const status = normalizeText(finalStatus || record.status);
  const answered = userLines.length > 0;
  const summary = answered
    ? userLines.slice(-3).map((item) => item.text).join(' ')
    : status
      ? `Call ended with status ${status}.`
      : 'Call ended before a final report was submitted.';
  return {
    outcome: answered ? 'needs_followup' : (status || 'hung_up'),
    summary,
    answered,
    needsFollowup: true,
    notes: assistantLines.length ? `Assistant turns: ${assistantLines.length}` : '',
    result: {},
  };
}

function buildSubmitCallReportTool() {
  return {
    type: 'function',
    name: 'submit_call_report',
    description:
      'Submit the final structured report for this phone call before ending the conversation.',
    parameters: {
      type: 'object',
      properties: {
        outcome: {
          type: 'string',
          description:
            'One of confirmed, declined, no_answer, busy, failed, hung_up, needs_followup, qualified, not_qualified.',
        },
        summary: {
          type: 'string',
          description: 'Concise human-readable call summary.',
        },
        answered: {
          type: 'boolean',
          description: 'Whether the callee answered and interacted.',
        },
        needsFollowup: {
          type: 'boolean',
          description: 'Whether a human or automation should follow up.',
        },
        notes: {
          type: 'string',
          description: 'Additional relevant notes.',
        },
        result: {
          type: 'object',
          description: 'Task-specific structured facts collected during the call.',
          additionalProperties: true,
        },
      },
      required: ['outcome', 'summary'],
      additionalProperties: false,
    },
  };
}

function buildOpenAICallInstructions(settings, record) {
  const task = normalizeText(record && record.task);
  return [
    settings.defaultInstructions,
    task ? `Call task: ${task}` : '',
    'Keep the call concise. If the task is complete, briefly confirm and end the call.',
    'If the callee asks to stop, acknowledge and end the call.',
    'Before ending the call, call submit_call_report with the final structured result.',
    'If the call ends early, the system will infer a fallback report from the transcript.',
  ].filter(Boolean).join('\n\n');
}

function buildOpenAIAcceptPayload(settings, record) {
  return {
    type: 'realtime',
    model: settings.defaultModel,
    instructions: buildOpenAICallInstructions(settings, record),
    tools: [buildSubmitCallReportTool()],
    tool_choice: 'auto',
    audio: {
      input: {
        transcription: {
          model: 'gpt-4o-transcribe',
        },
      },
    },
  };
}

function safeJsonParse(text) {
  try {
    return JSON.parse(String(text || ''));
  } catch (_error) {
    return null;
  }
}

function extractAssistantTranscriptFromResponseDone(event) {
  const response = asPlainObject(event && event.response);
  const output = Array.isArray(response.output) ? response.output : [];
  const entries = [];
  output.forEach((item) => {
    const content = Array.isArray(item && item.content) ? item.content : [];
    content.forEach((part) => {
      const transcript = normalizeText(part && (part.transcript || part.text));
      if (!transcript) return;
      entries.push({
        role: 'assistant',
        text: transcript,
        itemId: normalizeText(item && item.id),
        responseId: normalizeText(response.id),
      });
    });
  });
  return entries;
}

function extractSubmitCallReport(event) {
  const response = asPlainObject(event && event.response);
  const output = Array.isArray(response.output) ? response.output : [];
  for (let i = 0; i < output.length; i += 1) {
    const item = output[i] && typeof output[i] === 'object' ? output[i] : {};
    if (
      normalizeText(item.type) === 'function_call' &&
      normalizeText(item.name) === 'submit_call_report'
    ) {
      const parsed = safeJsonParse(item.arguments);
      if (parsed) return normalizeCallReport(parsed);
    }
  }
  return null;
}

function buildVoiceCallRecordPatch(record, monitorState, report, finalStatus = '') {
  const normalizedReport = normalizeCallReport(report);
  const status = normalizeText(finalStatus) || normalizeText(record.status) || 'completed';
  return {
    ...record,
    status,
    outcome: normalizedReport.outcome,
    summary: normalizedReport.summary,
    result: normalizedReport.result,
    transcript: Array.isArray(monitorState.transcript) ? monitorState.transcript : [],
    report: normalizedReport,
    openaiCallId: normalizeText(monitorState.callId || record.openaiCallId),
    usage: asPlainObject(monitorState.usage),
    endedAt: new Date().toISOString(),
  };
}

async function updateVoiceCallMonitorState(actionId, patch = {}) {
  const normalizedActionId = normalizeText(actionId);
  if (!normalizedActionId) return null;
  const existing = await VoiceFormulaState.findOneAsync(normalizedActionId);
  if (!existing) return null;
  const record = asPlainObject(existing.record);
  await VoiceFormulaState.updateAsync(normalizedActionId, {
    $set: {
      ...asPlainObject(patch),
      record: {
        ...record,
        ...asPlainObject(patch.record),
      },
    },
  });
  return VoiceFormulaState.findOneAsync(normalizedActionId);
}

async function finalizeOpenAICallMonitor({ channel, actionId, monitorState, status = '' }) {
  const existing = actionId ? await VoiceFormulaState.findOneAsync(actionId) : null;
  const record = asPlainObject(existing && existing.record);
  const report =
    monitorState.report ||
    buildFallbackCallReport(record, monitorState, status || 'completed');
  const nextRecord = buildVoiceCallRecordPatch(record, monitorState, report, status || 'completed');
  const eventDoc = await insertVoiceEvent(channel, {
    event: 'voice.call.report',
    messageId: normalizeText(monitorState.callId),
    threadId: normalizeText(monitorState.callId),
    status: nextRecord.status,
    summary: nextRecord.summary,
    data: {
      actionId,
      callId: normalizeText(monitorState.callId),
      outcome: nextRecord.outcome,
      transcriptCount: nextRecord.transcript.length,
      report: nextRecord.report,
    },
  });
  if (existing && actionId) {
    await VoiceFormulaState.updateAsync(actionId, {
      $set: {
        status: nextRecord.status,
        computedValue: nextRecord.summary || nextRecord.status,
        displayValue: nextRecord.summary || nextRecord.status,
        reportFinalizedAt: nextRecord.endedAt,
        record: {
          ...nextRecord,
          eventsViewUrl: eventDoc && eventDoc._id ? `/channel-events/${eventDoc._id}` : nextRecord.eventsViewUrl,
        },
      },
    });
  }
  return nextRecord;
}

async function handleOpenAIRealtimeEvent({ channel, actionId, monitorState, event }) {
  const type = normalizeText(event && event.type);
  if (!type) return;

  if (type === 'conversation.item.input_audio_transcription.completed') {
    const entry = normalizeTranscriptEntry({
      role: 'callee',
      text: event.transcript,
      itemId: event.item_id,
    });
    if (entry) monitorState.transcript.push(entry);
  } else if (type === 'conversation.item.input_audio_transcription.segment') {
    const entry = normalizeTranscriptEntry({
      role: event.speaker || 'callee',
      text: event.text,
      itemId: event.item_id,
    });
    if (entry) monitorState.transcript.push(entry);
  } else if (type === 'response.output_audio_transcript.done') {
    const entry = normalizeTranscriptEntry({
      role: 'assistant',
      text: event.transcript,
      itemId: event.item_id,
      responseId: event.response_id,
    });
    if (entry) monitorState.transcript.push(entry);
  } else if (type === 'response.done') {
    extractAssistantTranscriptFromResponseDone(event).forEach((item) => {
      const entry = normalizeTranscriptEntry(item);
      if (entry) monitorState.transcript.push(entry);
    });
    const response = asPlainObject(event.response);
    monitorState.usage = asPlainObject(response.usage);
    const report = extractSubmitCallReport(event);
    if (report) monitorState.report = report;
  } else if (type === 'error') {
    monitorState.errors.push(asPlainObject(event.error || event));
  }

  if (
    type.endsWith('.done') ||
    type === 'response.done' ||
    type === 'error'
  ) {
    await insertVoiceEvent(channel, {
      event: `voice.openai.${type}`,
      messageId: normalizeText(monitorState.callId),
      threadId: normalizeText(monitorState.callId),
      status: normalizeText(type),
      text: normalizeText(event.transcript || event.delta),
      data: {
        actionId,
        callId: normalizeText(monitorState.callId),
        eventType: type,
        responseStatus: normalizeText(event && event.response && event.response.status),
      },
    });
  }

  await updateVoiceCallMonitorState(actionId, {
    openaiMonitorStatus: 'running',
    record: {
      transcript: monitorState.transcript,
      report: monitorState.report || null,
      usage: asPlainObject(monitorState.usage),
    },
  });
}

export function startOpenAICallMonitor({
  channel,
  settings,
  callId,
  actionId,
  WebSocketClass = WebSocket,
} = {}) {
  const normalizedCallId = normalizeText(callId);
  const normalizedActionId = normalizeText(actionId);
  if (!normalizedCallId || !settings || !settings.openaiApiKey) return null;
  if (ACTIVE_OPENAI_CALL_MONITORS.has(normalizedCallId)) {
    return ACTIVE_OPENAI_CALL_MONITORS.get(normalizedCallId);
  }

  const monitorState = {
    callId: normalizedCallId,
    transcript: [],
    errors: [],
    report: null,
    usage: {},
    closed: false,
    pending: Promise.resolve(),
  };
  const ws = new WebSocketClass(
    `wss://api.openai.com/v1/realtime?call_id=${encodeURIComponent(normalizedCallId)}`,
    {
      headers: {
        Authorization: `Bearer ${settings.openaiApiKey}`,
      },
    },
  );
  const monitor = { ws, state: monitorState };
  ACTIVE_OPENAI_CALL_MONITORS.set(normalizedCallId, monitor);

  const closeTimer = setTimeout(() => {
    try {
      if (ws && typeof ws.close === 'function') ws.close();
    } catch (_error) {
      // ignore close errors
    }
  }, OPENAI_MONITOR_CLOSE_MS);
  if (typeof closeTimer.unref === 'function') closeTimer.unref();

  const finalize = async (status) => {
    if (monitorState.closed) return;
    monitorState.closed = true;
    await monitorState.pending.catch(() => {});
    const finalStatus = normalizeText(status) || (monitorState.report ? 'completed' : 'hung_up');
    clearTimeout(closeTimer);
    ACTIVE_OPENAI_CALL_MONITORS.delete(normalizedCallId);
    await finalizeOpenAICallMonitor({
      channel,
      actionId: normalizedActionId,
      monitorState,
      status: finalStatus,
    });
  };

  ws.on('open', () => {
    ws.send(JSON.stringify({
      type: 'response.create',
      response: {
        instructions:
          'Start the call politely. Complete the task, then call submit_call_report before ending.',
      },
    }));
  });

  ws.on('message', (data) => {
    const event = safeJsonParse(Buffer.isBuffer(data) ? data.toString('utf8') : data);
    if (!event) return;
    monitorState.pending = monitorState.pending
      .then(() => handleOpenAIRealtimeEvent({
        channel,
        actionId: normalizedActionId,
        monitorState,
        event,
      }))
      .catch((error) => {
        monitorState.errors.push({ message: formatNestedError(error) });
      });
  });

  ws.on('error', (error) => {
    monitorState.errors.push({ message: formatNestedError(error) });
  });

  ws.on('close', () => {
    finalize('').catch(() => {});
  });

  return monitor;
}

function getRawBodyText(req) {
  if (req && Buffer.isBuffer(req.rawBody)) return req.rawBody.toString('utf8');
  if (req && Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  return JSON.stringify(getRequestPayload(req));
}

function getStandardWebhookSecretBytes(secret) {
  const text = normalizeText(secret);
  if (text.startsWith('whsec_')) {
    try {
      return Buffer.from(text.slice(6), 'base64');
    } catch (_error) {
      return Buffer.from(text);
    }
  }
  return Buffer.from(text);
}

export function validateOpenAIWebhookSignature({ rawBody, headers, secret }) {
  const webhookSecret = normalizeText(secret);
  if (!webhookSecret) return false;
  const sourceHeaders = headers && typeof headers === 'object' ? headers : {};
  const webhookId = normalizeText(sourceHeaders['webhook-id'] || sourceHeaders.webhookId);
  const timestamp = normalizeText(
    sourceHeaders['webhook-timestamp'] || sourceHeaders.webhookTimestamp,
  );
  const signatureHeader = normalizeText(
    sourceHeaders['webhook-signature'] || sourceHeaders.webhookSignature,
  );
  if (!webhookId || !timestamp || !signatureHeader) return false;
  const payload = `${webhookId}.${timestamp}.${String(rawBody || '')}`;
  const expected = crypto
    .createHmac('sha256', getStandardWebhookSecretBytes(webhookSecret))
    .update(payload)
    .digest('base64');
  return signatureHeader
    .split(/\s+/)
    .flatMap((part) => part.split(','))
    .map((part) => normalizeText(part).replace(/^v1,?/, ''))
    .filter(Boolean)
    .some((candidate) => {
      const expectedBuffer = Buffer.from(expected);
      const candidateBuffer = Buffer.from(candidate);
      return (
        expectedBuffer.length === candidateBuffer.length &&
        crypto.timingSafeEqual(expectedBuffer, candidateBuffer)
      );
    });
}

function decodedSipActionTokenValue(payload) {
  return decodeSipActionToken(getSipHeaderValue(payload, 'x-metacells-action-token'));
}

function getSipHeaderValue(eventPayload, headerName) {
  const target = normalizeText(headerName).toLowerCase();
  const headers = Array.isArray(eventPayload && eventPayload.data && eventPayload.data.sip_headers)
    ? eventPayload.data.sip_headers
    : [];
  const found = headers.find(
    (item) => normalizeText(item && item.name).toLowerCase() === target,
  );
  return normalizeText(found && found.value);
}

async function findVoiceFormulaStateByJobId(jobId) {
  const normalizedJobId = normalizeText(jobId);
  if (!normalizedJobId) return null;
  return VoiceFormulaState.findOneAsync({ 'record.jobId': normalizedJobId });
}

async function findPendingZadarmaOpenAICallState() {
  const candidates = await VoiceFormulaState.find(
    {
      status: { $in: ['calling', 'queued', 'starting'] },
      'record.provider': 'zadarma',
    },
    { sort: { updatedAt: -1 }, limit: 5 },
  ).fetchAsync();
  const now = Date.now();
  const fresh = candidates.filter((state) => {
    const record = asPlainObject(state && state.record);
    const startedAt = new Date(normalizeText(record.startedAt));
    return (
      normalizeText(record.jobId) &&
      !normalizeText(record.openaiCallId) &&
      Number.isFinite(startedAt.getTime()) &&
      now - startedAt.getTime() <= 30 * 60 * 1000
    );
  });
  return fresh.length === 1 ? fresh[0] : null;
}

async function callOpenAIRealtimeCallApi(settings, callId, action, body = {}) {
  if (!settings.openaiApiKey) throw new Error('OpenAI API key is required');
  const response = await fetch(
    `https://api.openai.com/v1/realtime/calls/${encodeURIComponent(callId)}/${action}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${settings.openaiApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    },
  );
  const text = await response.text();
  if (!response.ok) {
    let message = text;
    try {
      const parsed = text ? JSON.parse(text) : {};
      message = normalizeText(parsed && parsed.error && parsed.error.message) || message;
    } catch (_error) {
      // keep raw response text
    }
    throw new Error(`OpenAI realtime call ${action} failed: ${message || response.status}`);
  }
  return text ? JSON.parse(text) : {};
}

export async function processOpenAISipWebhook(req) {
  const rawBody = getRawBodyText(req);
  const payload = req && req.body && typeof req.body === 'object'
    ? req.body
    : JSON.parse(rawBody || '{}');
  const decodedTokenValue = decodedSipActionTokenValue(payload);
  const decodedSessionValue = decodeSipActionToken(getSipHeaderValue(payload, 'x-sessionid'));
  const headerJobId = firstNonEmpty(
    getSipHeaderValue(payload, 'x-metacells-job-id'),
    normalizeText(decodedTokenValue).startsWith('voice-job-') ? decodedTokenValue : '',
    normalizeText(decodedSessionValue).startsWith('voice-job-') ? decodedSessionValue : '',
    getSipHeaderValue(payload, 'x-sessionid'),
  );
  const headerActionId = firstNonEmpty(
    getSipHeaderValue(payload, 'x-metacells-action-id'),
    normalizeText(decodedTokenValue).startsWith('voice:') ? decodedTokenValue : '',
  );
  if (normalizeText(payload.type) !== 'realtime.call.incoming') {
    return { ok: true, ignored: true };
  }

  const existingState = (
    (headerJobId ? await findVoiceFormulaStateByJobId(headerJobId) : null) ||
    (headerActionId ? await VoiceFormulaState.findOneAsync(headerActionId) : null) ||
    (await findPendingZadarmaOpenAICallState())
  );
  const existingRecord = asPlainObject(existingState && existingState.record);
  const actionId = normalizeText(existingState && existingState._id) || headerActionId;
  const jobId = firstNonEmpty(headerJobId, existingRecord.jobId);

  if (!actionId) {
    const sampleCallId = normalizeText(payload && payload.data && payload.data.call_id);
    return {
      ok: true,
      ignored: true,
      reason: 'missing_action_id',
      ...(sampleCallId ? { callId: sampleCallId } : {}),
    };
  }

  const callId = normalizeText(payload && payload.data && payload.data.call_id);
  if (!callId) throw new Error('OpenAI SIP webhook is missing call_id');

  const channelId = normalizeText(existingState && existingState.channelId);
  const channel =
    (channelId ? await findConfiguredChannelById(channelId) : null) ||
    (await findConfiguredOrSystemVoiceChannel({
      includeDisabled: false,
    }));
  if (!channel) throw new Error('Voice communication channel is not configured');
  const settings = buildVoiceRuntimeSettings(asPlainObject(channel.settings));
  if (
    settings.openaiWebhookSecret &&
    !validateOpenAIWebhookSignature({
      rawBody,
      headers: {
        'webhook-id': req.get('webhook-id'),
        'webhook-timestamp': req.get('webhook-timestamp'),
        'webhook-signature': req.get('webhook-signature'),
      },
      secret: settings.openaiWebhookSecret,
    })
  ) {
    const error = new Error('Invalid OpenAI webhook signature');
    error.statusCode = 401;
    throw error;
  }

  await callOpenAIRealtimeCallApi(
    settings,
    callId,
    'accept',
    buildOpenAIAcceptPayload(settings, existingRecord),
  );

  const eventDoc = await insertVoiceEvent(channel, {
    event: 'voice.call.openai_accepted',
    messageId: callId,
    threadId: callId,
    status: 'accepted',
    data: {
      actionId,
      jobId,
      callId,
      openaiEventId: normalizeText(payload.id),
    },
  });

  if (existingState && actionId) {
    await VoiceFormulaState.updateAsync(actionId, {
      $set: {
        status: 'accepted',
        computedValue: 'accepted',
        displayValue: 'accepted',
        openaiCallId: callId,
        openaiMonitorStatus: 'starting',
        record: {
          ...existingRecord,
          jobId: jobId || existingRecord.jobId,
          openaiCallId: callId,
          status: 'accepted',
          outcome: 'accepted',
          summary: 'OpenAI call accepted',
          eventsViewUrl: eventDoc && eventDoc._id ? `/channel-events/${eventDoc._id}` : existingRecord.eventsViewUrl,
        },
      },
    });
  }

  startOpenAICallMonitor({
    channel,
    settings,
    callId,
    actionId,
  });

  return { ok: true, callId, ...(jobId ? { jobId } : {}) };
}

async function resolveVoiceFormulaInvocation(source) {
  const input = asPlainObject(source);
  const kind = normalizeText(input.kind).toLowerCase();
  const channelLabel = normalizeText(input.channelLabel || 'voice');

  if (!kind) {
    return {
      pending: false,
      state: 'error',
      error: 'Voice formula invocation is missing kind',
      computedValue: '#ERROR',
      displayValue: '#ERROR',
    };
  }

  try {
    const settingsContext = await getChannelSettingsContextFromSource(input);
    const { channel, settings } = await resolveVoiceChannelContext(
      channelLabel,
      settingsContext,
    );
    const runtimeSettings = buildVoiceRuntimeSettings(settings);
    const _id = buildStateId(input);
    const requestSignature = buildVoiceFormulaRequestSignature({
      ...input,
      channelId: normalizeText(channel && channel.id),
    });

    return await withVoiceFormulaActionLock(_id, async () => {
      const state = asPlainObject(await VoiceFormulaState.findOneAsync(_id));

    if (
      normalizeText(state.requestSignature) === requestSignature &&
      normalizeText(state.status)
    ) {
      const refreshedState = normalizeProvider(runtimeSettings.provider) === 'zadarma'
        ? await refreshZadarmaCallingState({
            channel,
            settings: runtimeSettings,
            actionId: _id,
            state,
          })
        : state;
      const resolvedState = refreshedState || state;
      return {
        pending: false,
        state: 'resolved',
        error: '',
        computedValue: normalizeText(resolvedState.computedValue || resolvedState.status),
        displayValue: normalizeText(resolvedState.displayValue || resolvedState.status),
        record: asPlainObject(resolvedState.record),
      };
    }

    if (kind === 'sms') {
      const { payload, eventDoc } = await sendSms({
        channel,
        settings: runtimeSettings,
        to: input.phone || input.to,
        text: input.text || input.body,
        actionId: _id,
      });
      const result = buildResolvedSmsResult(channel, runtimeSettings, input, payload, eventDoc);
      await saveVoiceFormulaState(_id, {
        kind,
        channelId: normalizeText(channel && channel.id),
        channelLabel: normalizeText(channel && channel.label),
        requestSignature,
        status: normalizeText(result.displayValue),
        computedValue: result.computedValue,
        displayValue: result.displayValue,
        record: result.record,
      });
      return result;
    }

    if (kind === 'call') {
      const { payload, eventDoc } = await startCall({
        channel,
        settings: runtimeSettings,
        to: input.phone || input.to,
        task: input.task,
        actionId: _id,
      });
      const result = buildResolvedCallResult(channel, runtimeSettings, input, payload, eventDoc);
      await saveVoiceFormulaState(_id, {
        kind,
        channelId: normalizeText(channel && channel.id),
        channelLabel: normalizeText(channel && channel.label),
        requestSignature,
        status: normalizeText(result.displayValue),
        computedValue: result.computedValue,
        displayValue: result.displayValue,
        record: result.record,
      });
      return result;
    }

    throw new Error(`Unsupported voice formula kind: ${kind}`);
    });
  } catch (error) {
    return {
      pending: false,
      state: 'error',
      error: formatNestedError(error) || 'Voice formula failed',
      computedValue: '#ERROR',
      displayValue: '#ERROR',
    };
  }
}

function getRequestPayload(req) {
  if (req && req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  return {};
}

function buildWebhookValidationUrl(req, settings) {
  const originalUrl = normalizeText(req && req.originalUrl);
  if (settings.publicBaseUrl && originalUrl) {
    return `${settings.publicBaseUrl}${originalUrl}`;
  }
  const proto = normalizeText(req && req.protocol) || 'https';
  const host = normalizeText(req && req.get && req.get('host'));
  return host && originalUrl ? `${proto}://${host}${originalUrl}` : '';
}

export function validateTwilioWebhookSignature({ url, params, signature, authToken }) {
  const token = normalizeText(authToken);
  const targetUrl = normalizeText(url);
  const provided = normalizeText(signature);
  if (!token || !targetUrl || !provided) return false;
  const source = asPlainObject(params);
  const signed = Object.keys(source)
    .sort()
    .reduce((result, key) => `${result}${key}${source[key] == null ? '' : source[key]}`, targetUrl);
  const expected = crypto.createHmac('sha1', token).update(signed).digest('base64');
  const expectedBuffer = Buffer.from(expected);
  const providedBuffer = Buffer.from(provided);
  return (
    expectedBuffer.length === providedBuffer.length &&
    crypto.timingSafeEqual(expectedBuffer, providedBuffer)
  );
}

function getZadarmaWebhookSignatureBase(params = {}) {
  const source = asPlainObject(params);
  const event = normalizeText(source.event).toUpperCase();
  if (event === 'NOTIFY_OUT_START' || event === 'NOTIFY_OUT_END') {
    return `${normalizeText(source.internal)}${normalizeText(source.destination)}${normalizeText(source.call_start)}`;
  }
  if (event === 'NOTIFY_ANSWER') {
    return `${normalizeText(source.caller_id)}${normalizeText(source.destination)}${normalizeText(source.call_start)}`;
  }
  if (event === 'NUMBER_LOOKUP' || event === 'SMS' || event === 'SPEECH_RECOGNITION') {
    return normalizeText(source.result);
  }
  return `${normalizeText(source.caller_id)}${normalizeText(source.called_did)}${normalizeText(source.call_start)}`;
}

export function validateZadarmaWebhookSignature({ params, signature, apiSecret }) {
  const secret = normalizeText(apiSecret);
  const provided = normalizeText(signature);
  if (!secret || !provided) return false;
  const hexDigest = crypto
    .createHmac('sha1', secret)
    .update(getZadarmaWebhookSignatureBase(params))
    .digest('hex');
  const expected = Buffer.from(hexDigest).toString('base64');
  const expectedBuffer = Buffer.from(expected);
  const providedBuffer = Buffer.from(provided);
  return (
    expectedBuffer.length === providedBuffer.length &&
    crypto.timingSafeEqual(expectedBuffer, providedBuffer)
  );
}

function normalizeZadarmaCallStatus(payload = {}) {
  const source = asPlainObject(payload);
  const event = normalizeText(source.event).toUpperCase();
  const disposition = normalizeText(source.disposition).toLowerCase().replace(/\s+/g, '_');
  if (disposition) {
    if (disposition === 'answered') return 'completed';
    if (disposition === 'no_answer') return 'no_answer';
    if (disposition === 'call_failed') return 'failed';
    return disposition;
  }
  if (event === 'NOTIFY_OUT_START') return 'ringing';
  if (event === 'NOTIFY_ANSWER') return 'answered';
  if (event === 'NOTIFY_OUT_END') return 'completed';
  return normalizeText(source.status) || 'status';
}

function formatZadarmaStatisticsDate(date) {
  const source = date instanceof Date ? date : new Date(date);
  if (!Number.isFinite(source.getTime())) return '';
  const timeZone = normalizeText(process.env.ZADARMA_STATISTICS_TIMEZONE) || 'Europe/Helsinki';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(source);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}:${values.second}`;
}

async function findRecentZadarmaCallStat(settings, phone, startedAt) {
  const started = new Date(startedAt);
  const start = new Date(started.getTime() - 60 * 1000);
  // Zadarma statistics can report callstart slightly ahead of our UTC server
  // clock/account window. Keep the lookup bounded but tolerant of that skew.
  const end = new Date(Date.now() + ZADARMA_STATISTICS_LOOKAHEAD_MS);
  const payload = await callZadarmaApi(settings, 'GET', '/v1/statistics/', {
    start: formatZadarmaStatisticsDate(start),
    end: formatZadarmaStatisticsDate(end),
    limit: 100,
  });
  const targetTo = normalizePhoneNumber(phone).replace(/\D/g, '');
  const targetFrom = normalizePhoneNumber(settings.fromNumber).replace(/\D/g, '');
  const stats = Array.isArray(payload && payload.stats) ? payload.stats : [];
  return stats
    .filter((item) => {
      const row = asPlainObject(item);
      const to = normalizeText(row.to).replace(/\D/g, '');
      const from = normalizeText(row.from).replace(/\D/g, '');
      const callStart = new Date(`${normalizeText(row.callstart).replace(' ', 'T')}Z`);
      const targetPhoneMatched = to === targetTo || from === targetTo;
      const channelPhoneMatched = !targetFrom || to === targetFrom || from === targetFrom;
      return (
        targetPhoneMatched &&
        channelPhoneMatched &&
        Number.isFinite(callStart.getTime()) &&
        callStart.getTime() >= start.getTime()
      );
    })
    .sort((left, right) => normalizeText(right.callstart).localeCompare(normalizeText(left.callstart)))[0] || null;
}

async function updateZadarmaCallStateFromStat({
  channel,
  actionId,
  callId,
  existing,
  phone,
  settings,
  stat,
}) {
  const normalizedActionId = normalizeText(actionId);
  if (!existing || !stat || !normalizedActionId) return null;
  const status = normalizeZadarmaCallStatus(stat);
  const eventDoc = await insertVoiceEvent(channel, {
    event: `voice.call.zadarma.statistics_${status}`,
    messageId: normalizeText(stat.id) || callId,
    threadId: callId,
    from: normalizeText(stat.from) || settings.fromNumber,
    to: normalizeText(stat.to) || phone,
    status,
    direction: 'outbound',
    provider: 'zadarma',
    data: {
      actionId: normalizedActionId,
      callId,
      zadarmaStatId: normalizeText(stat.id),
      disposition: normalizeText(stat.disposition),
      hangupcause: normalizeText(stat.hangupcause),
      billseconds: normalizeText(stat.billseconds),
      callstart: normalizeText(stat.callstart),
    },
  });
  const record = asPlainObject(existing.record);
  await VoiceFormulaState.updateAsync(normalizedActionId, {
    $set: {
      status,
      computedValue: status,
      displayValue: status,
      record: {
        ...record,
        status,
        outcome: status,
        summary: status === 'completed' ? 'Call completed' : `Call ${status}`,
        endedAt: new Date().toISOString(),
        durationSeconds: Number(stat.billseconds) || record.durationSeconds || 0,
        zadarmaStatId: normalizeText(stat.id),
        eventsViewUrl: eventDoc && eventDoc._id ? `/channel-events/${eventDoc._id}` : record.eventsViewUrl,
      },
    },
  });
  return VoiceFormulaState.findOneAsync(normalizedActionId);
}

async function markZadarmaCallStatusUnknown({ actionId, existing }) {
  const normalizedActionId = normalizeText(actionId);
  if (!existing || !normalizedActionId) return null;
  const record = asPlainObject(existing.record);
  await VoiceFormulaState.updateAsync(normalizedActionId, {
    $set: {
      status: 'status_unknown',
      computedValue: 'status_unknown',
      displayValue: 'status_unknown',
      record: {
        ...record,
        status: 'status_unknown',
        outcome: 'status_unknown',
        summary: 'Call status unknown',
        endedAt: new Date().toISOString(),
      },
    },
  });
  return VoiceFormulaState.findOneAsync(normalizedActionId);
}

async function refreshZadarmaCallingState({ channel, settings, actionId, state }) {
  const currentStatus = normalizeText(state && state.status);
  if (!['calling', 'queued', 'accepted', 'starting'].includes(currentStatus)) return state;
  const record = asPlainObject(state.record);
  const startedAt = normalizeText(record.startedAt);
  const phone = normalizeText(record.to);
  if (!startedAt || !phone) return state;
  const started = new Date(startedAt);
  const startedMs = started.getTime();
  const ageMs = Number.isFinite(startedMs) ? Date.now() - startedMs : 0;
  if (ageMs < ZADARMA_STATISTICS_MIN_REFRESH_AGE_MS) return state;
  let stat = null;
  try {
    stat = await findRecentZadarmaCallStat(settings, phone, startedAt);
  } catch (error) {
    console.warn('[voice.zadarma.refresh] statistics lookup failed', {
      actionId,
      message: formatNestedError(error),
    });
    return state;
  }
  if (stat) {
    return updateZadarmaCallStateFromStat({
      channel,
      settings,
      actionId,
      callId: normalizeText(record.callId),
      existing: state,
      phone,
      stat,
    });
  }
  if (Number.isFinite(startedMs) && ageMs > 6 * 60 * 1000) {
    return markZadarmaCallStatusUnknown({ actionId, existing: state });
  }
  return state;
}

function startZadarmaCallStatusPoll({
  channel,
  settings,
  actionId,
  callId,
  phone,
  startedAt,
  attempt = 0,
}) {
  const normalizedActionId = normalizeText(actionId);
  if (!normalizedActionId || ACTIVE_ZADARMA_CALL_POLLS.has(normalizedActionId)) return null;
  const delayMs = ZADARMA_CALL_POLL_DELAYS_MS[attempt] || 0;
  if (!delayMs) return null;
  const timer = setTimeout(async () => {
    ACTIVE_ZADARMA_CALL_POLLS.delete(normalizedActionId);
    try {
      const existing = await VoiceFormulaState.findOneAsync(normalizedActionId);
      const currentStatus = normalizeText(existing && existing.status);
      if (!existing || !['calling', 'queued', 'accepted', 'starting'].includes(currentStatus)) return;
      let stat = null;
      try {
        stat = await findRecentZadarmaCallStat(settings, phone, startedAt);
      } catch (error) {
        console.warn('[voice.zadarma.poll] statistics lookup failed', {
          actionId: normalizedActionId,
          message: formatNestedError(error),
        });
        startZadarmaCallStatusPoll({
          channel,
          settings,
          actionId: normalizedActionId,
          callId,
          phone,
          startedAt,
          attempt: attempt + 1,
        });
        return;
      }
      if (!stat) {
        const nextPoll = startZadarmaCallStatusPoll({
          channel,
          settings,
          actionId: normalizedActionId,
          callId,
          phone,
          startedAt,
          attempt: attempt + 1,
        });
        if (!nextPoll) {
          await markZadarmaCallStatusUnknown({ actionId: normalizedActionId, existing });
        }
        return;
      }
      await updateZadarmaCallStateFromStat({
        channel,
        settings,
        actionId: normalizedActionId,
        callId,
        existing,
        phone,
        stat,
      });
    } catch (error) {
      console.warn('[voice.zadarma.poll] failed', {
        actionId: normalizedActionId,
        message: formatNestedError(error),
      });
    }
  }, delayMs);
  if (typeof timer.unref === 'function') timer.unref();
  ACTIVE_ZADARMA_CALL_POLLS.set(normalizedActionId, timer);
  return timer;
}

async function processZadarmaStatusWebhook(req) {
  if (req && req.query && Object.prototype.hasOwnProperty.call(req.query, 'zd_echo')) {
    return { echo: normalizeText(req.query.zd_echo) };
  }

  const payload = getRequestPayload(req);
  const actionId = normalizeText(req && req.query && req.query.actionId);
  const existingState = actionId ? await VoiceFormulaState.findOneAsync(actionId) : null;
  const channelId = normalizeText(existingState && existingState.channelId);
  const channel =
    (channelId ? await findConfiguredChannelById(channelId) : null) ||
    (await findConfiguredOrSystemVoiceChannel({
      includeDisabled: false,
      preferChannel: (candidate) => normalizeProvider(candidate && candidate.settings && candidate.settings.provider) === 'zadarma',
    }));
  if (!channel) throw new Error('Voice communication channel is not configured');
  const settings = buildVoiceRuntimeSettings(asPlainObject(channel.settings));
  const signature = firstNonEmpty(
    req && req.get && req.get('signature'),
    req && req.get && req.get('x-zadarma-signature'),
  );
  if (
    settings.zadarmaApiSecret &&
    !validateZadarmaWebhookSignature({
      params: payload,
      signature,
      apiSecret: settings.zadarmaApiSecret,
    })
  ) {
    const error = new Error('Invalid Zadarma webhook signature');
    error.statusCode = 401;
    throw error;
  }

  const callId = firstNonEmpty(payload.pbx_call_id, payload.call_id, payload.call_id_with_rec);
  const status = normalizeZadarmaCallStatus(payload);
  const eventName = normalizeText(payload.event).toLowerCase() || status;
  const eventDoc = await insertVoiceEvent(channel, {
    event: `voice.call.zadarma.${eventName}`,
    messageId: callId,
    threadId: callId,
    from: firstNonEmpty(payload.caller_id, settings.fromNumber),
    to: firstNonEmpty(payload.destination, payload.called_did),
    status,
    direction: 'outbound',
    provider: 'zadarma',
    data: {
      actionId,
      callId,
      duration: payload.duration || '',
      disposition: payload.disposition || '',
      internal: payload.internal || '',
      statusCode: payload.status_code || '',
      isRecorded: payload.is_recorded || '',
    },
  });

  if (actionId) {
    const existing = existingState || await VoiceFormulaState.findOneAsync(actionId);
    if (existing) {
      const record = asPlainObject(existing.record);
      const isEnded =
        normalizeText(payload.event).toUpperCase() === 'NOTIFY_OUT_END' ||
        ['completed', 'busy', 'cancel', 'no_answer', 'failed'].includes(status);
      await VoiceFormulaState.updateAsync(actionId, {
        $set: {
          status,
          computedValue: status || existing.computedValue,
          displayValue: status || existing.displayValue,
          record: {
            ...record,
            callId: callId || record.callId,
            status: status || record.status,
            outcome: status || record.outcome,
            endedAt: isEnded ? new Date().toISOString() : record.endedAt || '',
            durationSeconds: Number(payload.duration) || record.durationSeconds || 0,
            eventsViewUrl: eventDoc && eventDoc._id ? `/channel-events/${eventDoc._id}` : record.eventsViewUrl,
          },
        },
      });
    }
  }

  return { ok: true, eventId: normalizeText(eventDoc && eventDoc._id) };
}

async function processTwilioStatusWebhook(req) {
  const payload = getRequestPayload(req);
  const actionId = normalizeText(req && req.query && req.query.actionId);
  const existingState = actionId ? await VoiceFormulaState.findOneAsync(actionId) : null;
  const channelId = firstNonEmpty(
    payload.ChannelId,
    payload.channelId,
    existingState && existingState.channelId,
  );
  const channel =
    (channelId ? await findConfiguredChannelById(channelId) : null) ||
    (await findConfiguredChannelByConnectorId(VOICE_CONNECTOR_ID, {
      includeDisabled: false,
    }));
  if (!channel) throw new Error('Voice communication channel is not configured');
  const settings = buildVoiceRuntimeSettings(asPlainObject(channel.settings));
  const signature = normalizeText(req && req.get && req.get('x-twilio-signature'));
  const url = buildWebhookValidationUrl(req, settings);
  if (
    settings.webhookAuthToken &&
    !validateTwilioWebhookSignature({
      url,
      params: payload,
      signature,
      authToken: settings.webhookAuthToken,
    })
  ) {
    const error = new Error('Invalid Twilio webhook signature');
    error.statusCode = 401;
    throw error;
  }

  const callSid = normalizeText(payload.CallSid);
  const messageSid = normalizeText(payload.MessageSid || payload.SmsSid);
  const status = normalizeText(
    payload.CallStatus || payload.MessageStatus || payload.SmsStatus || payload.MessageStatus,
  );
  const isCall = !!callSid;
  const eventDoc = await insertVoiceEvent(channel, {
    event: isCall ? `voice.call.${status || 'status'}` : `voice.sms.${status || 'status'}`,
    messageId: callSid || messageSid,
    threadId: callSid || messageSid,
    from: payload.From,
    to: payload.To,
    status,
    direction: normalizeText(payload.Direction),
    data: {
      actionId,
      callId: callSid,
      messageId: messageSid,
      duration: payload.CallDuration || '',
      errorCode: payload.ErrorCode || '',
      errorMessage: payload.ErrorMessage || '',
    },
  });

  if (actionId) {
    const existing = existingState || await VoiceFormulaState.findOneAsync(actionId);
    if (existing) {
      const record = asPlainObject(existing.record);
      await VoiceFormulaState.updateAsync(actionId, {
        $set: {
          status,
          computedValue: status || existing.computedValue,
          displayValue: status || existing.displayValue,
          record: {
            ...record,
            status: status || record.status,
            outcome: isCall ? status || record.outcome : record.outcome,
            deliveredAt:
              !isCall && status === 'delivered'
                ? new Date().toISOString()
                : record.deliveredAt || '',
            endedAt:
              isCall && status === 'completed'
                ? new Date().toISOString()
                : record.endedAt || '',
            durationSeconds: Number(payload.CallDuration) || record.durationSeconds || 0,
            eventsViewUrl: eventDoc && eventDoc._id ? `/channel-events/${eventDoc._id}` : record.eventsViewUrl,
          },
        },
      });
    }
  }

  return { ok: true, eventId: normalizeText(eventDoc && eventDoc._id) };
}

function createVoiceMiddleware() {
  const router = express.Router();

  router.get('/channels/voice/zadarma/status', async (req, res) => {
    if (req && req.query && Object.prototype.hasOwnProperty.call(req.query, 'zd_echo')) {
      res.type('text/plain').send(normalizeText(req.query.zd_echo));
      return;
    }
    res.status(405).json({ ok: false, error: 'Zadarma status webhook expects POST' });
  });

  router.post('/channels/voice/zadarma/status', async (req, res) => {
    try {
      const result = await processZadarmaStatusWebhook(req);
      if (Object.prototype.hasOwnProperty.call(result, 'echo')) {
        res.type('text/plain').send(result.echo);
        return;
      }
      res.json(result);
    } catch (error) {
      res.status(error.statusCode || 400).json({
        ok: false,
        error: formatNestedError(error) || 'Zadarma status webhook failed',
      });
    }
  });

  router.post('/channels/voice/twilio/status', async (req, res) => {
    try {
      const result = await processTwilioStatusWebhook(req);
      res.json(result);
    } catch (error) {
      res.status(error.statusCode || 400).json({
        ok: false,
        error: formatNestedError(error) || 'Twilio status webhook failed',
      });
    }
  });

  router.post('/channels/voice/openai/webhook', async (req, res) => {
    try {
      if (VOICE_WEBHOOK_DEBUG_ENABLED) {
        console.warn('[voice.openai.webhook] received', {
          type: req && req.body && req.body.type,
          callId: req && req.body && req.body.data && req.body.data.call_id,
          hasWebhookId: Boolean(req.get('webhook-id')),
          hasWebhookSignature: Boolean(req.get('webhook-signature')),
        });
      }
      const result = await processOpenAISipWebhook(req);
      if (VOICE_WEBHOOK_DEBUG_ENABLED) {
        console.warn('[voice.openai.webhook] processed', result);
      }
      res.json(result);
    } catch (error) {
      if (VOICE_WEBHOOK_DEBUG_ENABLED) {
        console.warn('[voice.openai.webhook] failed', {
          statusCode: error && error.statusCode,
          message: formatNestedError(error) || 'OpenAI SIP webhook failed',
        });
      }
      res.status(error.statusCode || 400).json({
        ok: false,
        error: formatNestedError(error) || 'OpenAI SIP webhook failed',
      });
    }
  });

  return router;
}

const voiceHandler = defineChannelHandler({
  id: VOICE_CONNECTOR_ID,
  name: 'Voice',
  summary: 'Telephony-backed voice channel for SMS and outbound call MVP.',
  docs: ['apps/app/docs/voice-channel-rfc.md', 'apps/app/docs/voice-channel-setup.md'],
  capabilities: {
    test: true,
    send: true,
    receive: true,
    normalizeEvent: true,
    actions: ['sms', 'call'],
    entities: ['phone_number', 'sms', 'call'],
  },
  testConnection: async ({ settings }) => {
    buildVoiceRuntimeSettings(settings);
    return { ok: true };
  },
  send: async ({ channel, settings, payload }) => {
    const runtimeSettings = buildVoiceRuntimeSettings(settings);
    const source = asPlainObject(payload);
    if (normalizeText(source.kind || source.action).toLowerCase() === 'call') {
      return startCall({
        channel,
        settings: runtimeSettings,
        to: source.to || source.phone,
        task: source.task || source.body,
      });
    }
    return sendSms({
      channel,
      settings: runtimeSettings,
      to: source.to || source.phone,
      text: source.text || source.body,
    });
  },
  normalizeEvent: async ({ channel, payload }) => ({
    event: normalizeText(payload && payload.event),
    message: {
      channelId: normalizeText(channel && channel.id),
      connectorId: VOICE_CONNECTOR_ID,
      status: normalizeText(payload && payload.status),
    },
  }),
  resolveFormulaInvocation: async (input) => resolveVoiceFormulaInvocation(input),
  createMiddleware: createVoiceMiddleware,
});

export default voiceHandler;
