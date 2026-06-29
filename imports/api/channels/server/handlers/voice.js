import crypto from 'node:crypto';
import express from 'express';
import WebSocket, { WebSocketServer } from 'ws';
import { defineModel } from '../../../../../lib/orm.js';
import { logOperationalEvent } from '../../../../../lib/operational-log.js';
import { AppUsers } from '../../../auth/index.js';
import { defineChannelHandler } from '../handler-definition.js';
import { insertChannelEvent } from '../../events.js';
import {
  findConfiguredChannelByConnectorId,
  findConfiguredChannelById,
  getChannelSettingsContextFromSource,
} from '../../configured-channels.js';
import {
  getVoiceCallFeatureDisabledMessage,
  isVoiceCallFeatureEnabled,
} from '../../voice-config.js';
import { updateSheetRuntimeCellDisplayValue } from '../../../sheets/sheet-update-helpers.js';
import {
  CELL_STATUSES,
  CHANNEL_AUTH_STATES,
  CHANNEL_DELIVERY_STATUSES,
  CHANNEL_STATUSES,
  CONNECTOR_IDS,
  PROVIDER_API_RESULT_STATUSES,
  VOICE_CALL_STATUSES,
  VOICE_OUTCOMES,
  VOICE_PROVIDER_CONTROL_STATUSES,
  VOICE_PROVIDER_IDS,
  VOICE_SMS_STATUSES,
  VOICE_TOOL_STATUSES,
  getCellStatusName,
} from '../../../../lib/cell-state.js';
import {
  buildFailedFormulaResult,
  buildResolvedFormulaResult,
} from '../../../../lib/runtime-results.js';

const VOICE_CONNECTOR_ID = CONNECTOR_IDS.VOICE;
const DEFAULT_TWILIO_API_BASE_URL = 'https://api.twilio.com/2010-04-01';
const DEFAULT_ZADARMA_API_BASE_URL = 'https://api.zadarma.com';
const DEFAULT_TELNYX_API_BASE_URL = 'https://api.telnyx.com/v2';
const OPENAI_MONITOR_CLOSE_MS = 75 * 60 * 1000;
const VOICE_ACTIVE_CALL_MAX_AGE_MS = 30 * 60 * 1000;
const OPENAI_REALTIME_EVENT_TYPES = Object.freeze({
  RESPONSE_DONE: 'response.done',
  ERROR: 'error',
});
const VOICE_ACTIVE_CALL_STATUSES = [
  VOICE_CALL_STATUSES.STARTING,
  VOICE_CALL_STATUSES.CALLING,
  VOICE_CALL_STATUSES.QUEUED,
  VOICE_CALL_STATUSES.ACCEPTED,
  VOICE_CALL_STATUSES.ANSWERED,
  VOICE_CALL_STATUSES.BRIDGING,
];
const VOICE_TERMINAL_CALL_STATUSES = [
  VOICE_CALL_STATUSES.COMPLETED,
  VOICE_CALL_STATUSES.FAILED,
  VOICE_CALL_STATUSES.BUSY,
  VOICE_CALL_STATUSES.NO_ANSWER,
  VOICE_CALL_STATUSES.STATUS_UNKNOWN,
  VOICE_CALL_STATUSES.BRIDGE_FAILED,
  VOICE_CALL_STATUSES.BLOCKED_BY_ACTIVE_CALL,
  VOICE_CALL_STATUSES.TRANSFERRED,
  VOICE_CALL_STATUSES.HUNG_UP,
  VOICE_CALL_STATUSES.CANCEL,
  VOICE_CALL_STATUSES.CANCELED,
];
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
const OPENAI_CALL_SPEECH_INTERRUPT_GRACE_MS = Math.max(
  250,
  Number.parseInt(process.env.METACELLS_OPENAI_CALL_SPEECH_INTERRUPT_GRACE_MS || '2000', 10) || 2000,
);
const OPENAI_CALL_FILLER_RESUME_WINDOW_MS = Math.max(
  1000,
  Number.parseInt(process.env.METACELLS_OPENAI_CALL_FILLER_RESUME_WINDOW_MS || '6000', 10) || 6000,
);
const OPENAI_CALL_INTERRUPTED_NO_TRANSCRIPT_RESUME_MS = Math.max(
  0,
  Number.parseInt(process.env.METACELLS_OPENAI_CALL_INTERRUPTED_NO_TRANSCRIPT_RESUME_MS || '0', 10) || 0,
);
const OPENAI_CALL_TURN_CLASSIFIER_ENABLED =
  process.env.METACELLS_OPENAI_CALL_TURN_CLASSIFIER_ENABLED !== '0';
const OPENAI_CALL_TURN_CLASSIFIER_MODEL =
  process.env.METACELLS_OPENAI_CALL_TURN_CLASSIFIER_MODEL || 'gpt-4.1-nano';
const OPENAI_CALL_TURN_CLASSIFIER_TIMEOUT_MS = Math.max(
  250,
  Number.parseInt(process.env.METACELLS_OPENAI_CALL_TURN_CLASSIFIER_TIMEOUT_MS || '900', 10) || 900,
);
const TRANSFER_TOOL_NAME = 'transfer_to_user';
const END_CALL_TOOL_NAME = 'end_call';

export const VoiceFormulaState = defineModel('voice_formula_state');
const ACTIVE_OPENAI_CALL_MONITORS = new Map();
const ACTIVE_CALLER_LIVE_CLIENTS = new Map();
const ACTIVE_CALLER_OPERATOR_TRANSCRIBERS = new Map();
const ACTIVE_CALLER_TRANSLATORS = new Map();
const ACTIVE_ZADARMA_CALL_POLLS = new Map();
const ACTIVE_VOICE_FORMULA_ACTIONS = new Map();
const SYSTEM_ZADARMA_CHANNEL_ID = 'voice-zadarma-system';
const SYSTEM_TELNYX_CHANNEL_ID = 'voice-telnyx-system';
const CALLER_API_STATE_PREFIX = `${VOICE_CONNECTOR_ID}:caller:caller:`;
let activeZadarmaPbxForwardingLaunch = Promise.resolve();

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function truncateForVoiceLog(value, maxLength = 220) {
  const text = normalizeText(value);
  if (!text || text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}...`;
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
  const provider = normalizeText(value || VOICE_PROVIDER_IDS.TWILIO).toLowerCase();
  if (provider === 'telenyx') return VOICE_PROVIDER_IDS.TELNYX;
  return provider;
}

function getSystemVoiceProvider() {
  return normalizeText(
    process.env.METACELLS_SYSTEM_VOICE_PROVIDER ||
      process.env.METACELLS_VOICE_PROVIDER,
  ).toLowerCase();
}

function isSystemZadarmaVoiceProviderEnabled() {
  return isVoiceCallFeatureEnabled() && getSystemVoiceProvider() === VOICE_PROVIDER_IDS.ZADARMA;
}

function isSystemTelnyxVoiceProviderEnabled() {
  return isVoiceCallFeatureEnabled() && getSystemVoiceProvider() === VOICE_PROVIDER_IDS.TELNYX;
}

function buildCommonSystemVoiceSettings() {
  return {
    systemLevel: true,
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
  };
}

function buildSystemTelnyxVoiceChannel() {
  if (!isSystemTelnyxVoiceProviderEnabled()) return null;
  return {
    id: SYSTEM_TELNYX_CHANNEL_ID,
    connectorId: VOICE_CONNECTOR_ID,
    type: CONNECTOR_IDS.VOICE,
    label: CONNECTOR_IDS.VOICE,
    enabled: true,
    status: CHANNEL_STATUSES.CONNECTED,
    authState: CHANNEL_AUTH_STATES.CONNECTED,
    systemLevel: true,
    settings: {
      ...buildCommonSystemVoiceSettings(),
      provider: VOICE_PROVIDER_IDS.TELNYX,
      fromNumber: process.env.TELNYX_FROM_NUMBER || '',
      smsFromNumber: process.env.TELNYX_SMS_FROM_NUMBER || process.env.TELNYX_FROM_NUMBER || '',
      telnyxApiKeyRef: 'TELNYX_API_KEY',
      telnyxConnectionId: process.env.TELNYX_CONNECTION_ID || '',
      telnyxPublicKeyRef: 'TELNYX_PUBLIC_KEY',
    },
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function buildSystemZadarmaVoiceChannel() {
  if (!isSystemZadarmaVoiceProviderEnabled()) return null;
  return {
    id: SYSTEM_ZADARMA_CHANNEL_ID,
    connectorId: VOICE_CONNECTOR_ID,
    type: CONNECTOR_IDS.VOICE,
    label: CONNECTOR_IDS.VOICE,
    enabled: true,
    status: CHANNEL_STATUSES.CONNECTED,
    authState: CHANNEL_AUTH_STATES.CONNECTED,
    systemLevel: true,
    settings: {
      ...buildCommonSystemVoiceSettings(),
      provider: VOICE_PROVIDER_IDS.ZADARMA,
      fromNumber: process.env.ZADARMA_FROM_NUMBER || '',
      zadarmaApiKeyRef: 'ZADARMA_API_KEY',
      zadarmaApiSecretRef: 'ZADARMA_API_SECRET',
      zadarmaSipId: process.env.ZADARMA_SIP_ID || '',
      zadarmaCallbackFrom: process.env.ZADARMA_CALLBACK_FROM || '',
    },
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

async function findConfiguredOrSystemVoiceChannel(options = {}) {
  const systemChannel = buildSystemZadarmaVoiceChannel() || buildSystemTelnyxVoiceChannel();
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
      provider === VOICE_PROVIDER_IDS.ZADARMA ? process.env.ZADARMA_FROM_NUMBER : '',
      provider === VOICE_PROVIDER_IDS.TELNYX ? process.env.TELNYX_FROM_NUMBER : '',
      process.env.TWILIO_FROM_NUMBER,
    ),
  );
  const smsFromNumber = normalizePhoneNumber(
    firstNonEmpty(
      settings.smsFromNumber,
      settings.telnyxSmsFromNumber,
      provider === VOICE_PROVIDER_IDS.TELNYX ? process.env.TELNYX_SMS_FROM_NUMBER : '',
      fromNumber,
    ),
  );
  const apiBaseUrl =
    normalizeText(
      provider === VOICE_PROVIDER_IDS.ZADARMA
        ? settings.zadarmaApiBaseUrl || settings.apiBaseUrl
        : provider === VOICE_PROVIDER_IDS.TELNYX
          ? settings.telnyxApiBaseUrl || settings.apiBaseUrl
          : settings.twilioApiBaseUrl || settings.apiBaseUrl,
    ) ||
    (provider === VOICE_PROVIDER_IDS.ZADARMA
      ? DEFAULT_ZADARMA_API_BASE_URL
      : provider === VOICE_PROVIDER_IDS.TELNYX
        ? DEFAULT_TELNYX_API_BASE_URL
        : DEFAULT_TWILIO_API_BASE_URL);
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
  const telnyxApiKey = resolveSettingSecret(settings, 'telnyxApiKey', 'TELNYX_API_KEY');
  const telnyxConnectionId = firstNonEmpty(
    settings.telnyxConnectionId,
    process.env.TELNYX_CONNECTION_ID,
  );
  const telnyxPublicKey = resolveSettingSecret(settings, 'telnyxPublicKey', 'TELNYX_PUBLIC_KEY');

  if (
    provider !== VOICE_PROVIDER_IDS.TWILIO &&
    provider !== VOICE_PROVIDER_IDS.ZADARMA &&
    provider !== VOICE_PROVIDER_IDS.TELNYX
  ) {
    throw new Error(`Unsupported voice provider: ${provider}`);
  }
  if (provider === VOICE_PROVIDER_IDS.TWILIO && !accountSid) throw new Error('Twilio account SID is required');
  if (provider === VOICE_PROVIDER_IDS.TWILIO && !authToken) throw new Error('Twilio auth token is required');
  if (provider === VOICE_PROVIDER_IDS.ZADARMA && !zadarmaApiKey) throw new Error('Zadarma API key is required');
  if (provider === VOICE_PROVIDER_IDS.ZADARMA && !zadarmaApiSecret) throw new Error('Zadarma API secret is required');
  if (provider === VOICE_PROVIDER_IDS.ZADARMA && !zadarmaCallbackFrom) {
    throw new Error('Zadarma callback from value is required');
  }
  if (provider === VOICE_PROVIDER_IDS.TELNYX && !telnyxApiKey) throw new Error('Telnyx API key is required');
  if (provider === VOICE_PROVIDER_IDS.TELNYX && !telnyxConnectionId) {
    throw new Error('Telnyx connection ID is required');
  }
  if (provider === VOICE_PROVIDER_IDS.TELNYX && !sipDestinationUri) {
    throw new Error('OpenAI SIP URI is required for Telnyx calls');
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
    smsFromNumber,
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
    telnyxApiKey,
    telnyxConnectionId,
    telnyxPublicKey,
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

function safeTokenEqual(left, right) {
  const leftBuffer = Buffer.from(String(left || ''));
  const rightBuffer = Buffer.from(String(right || ''));
  if (!leftBuffer.length || leftBuffer.length !== rightBuffer.length) return false;
  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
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

function buildVoiceCallLaunchLockId(input = {}) {
  const source = asPlainObject(input);
  return [
    VOICE_CONNECTOR_ID,
    'call-launch',
    normalizeText(source.sheetDocumentId) || 'no-doc',
  ].join(':');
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

function parseVoiceFormulaActionId(actionId) {
  const parts = normalizeText(actionId).split(':');
  if (parts.length < 5 || parts[0] !== VOICE_CONNECTOR_ID) return null;
  return {
    sheetDocumentId: parts[1],
    activeSheetId: parts[2],
    rootCellId: normalizeText(parts[3]).toUpperCase(),
    kind: parts.slice(4).join(':'),
  };
}

async function updateVoiceFormulaRuntimeCell(actionId, result = {}) {
  const target = parseVoiceFormulaActionId(actionId);
  if (!target || !target.sheetDocumentId || !target.activeSheetId || !target.rootCellId) return;
  const displayValue = normalizeText(result.displayValue || result.computedValue || result.status);
  if (!displayValue) return;
  const recordingUrl = normalizeText(result.recordingUrl || result.callRecordingUrl);
  await updateSheetRuntimeCellDisplayValue(
    target.sheetDocumentId,
    target.activeSheetId,
    target.rootCellId,
    {
      state: result.error
        ? getCellStatusName(CELL_STATUSES.FAILED)
        : getCellStatusName(CELL_STATUSES.RESOLVED),
      displayValue,
      error: normalizeText(result.error),
      ...(recordingUrl
        ? {
            meta: {
              voice: {
                callRecordingUrl: recordingUrl,
              },
            },
          }
        : {}),
    },
  );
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

function isActiveVoiceCallState(state, now = Date.now()) {
  const source = asPlainObject(state);
  const record = asPlainObject(source.record);
  const status = normalizeText(source.status || record.status).toLowerCase();
  if (!VOICE_ACTIVE_CALL_STATUSES.includes(status)) return false;
  const kind = normalizeText(source.kind).toLowerCase();
  const recordType = normalizeText(record.type).toLowerCase();
  if (kind && kind !== 'call') return false;
  if (!kind && recordType && recordType !== 'voice.call_result') return false;
  const endedAt = normalizeText(record.endedAt || record.completedAt || record.finishedAt);
  if (endedAt) return false;
  const startedAt = new Date(firstNonEmpty(record.startedAt, source.updatedAt, source.createdAt));
  return Number.isFinite(startedAt.getTime()) && now - startedAt.getTime() <= VOICE_ACTIVE_CALL_MAX_AGE_MS;
}

async function findActiveVoiceCallState(input = {}, excludeActionId = '') {
  const sheetDocumentId = normalizeText(input.sheetDocumentId) || 'no-doc';
  const statePrefix = `${VOICE_CONNECTOR_ID}:${sheetDocumentId}:`;
  const candidates = await VoiceFormulaState.find(
    { status: { $in: VOICE_ACTIVE_CALL_STATUSES } },
    { sort: { updatedAt: -1 }, limit: 50 },
  ).fetchAsync();
  const now = Date.now();
  return candidates.find((candidate) => {
    const id = normalizeText(candidate && candidate._id);
    return (
      id &&
      id !== normalizeText(excludeActionId) &&
      id.startsWith(statePrefix) &&
      isActiveVoiceCallState(candidate, now)
    );
  }) || null;
}

function buildBlockedByActiveCallResult(activeState) {
  const activeRecord = asPlainObject(activeState && activeState.record);
  return {
    pending: false,
    state: getCellStatusName(CELL_STATUSES.RESOLVED),
    error: '',
    computedValue: VOICE_CALL_STATUSES.BLOCKED_BY_ACTIVE_CALL,
    displayValue: VOICE_CALL_STATUSES.BLOCKED_BY_ACTIVE_CALL,
    record: {
      type: 'voice.call_result',
      status: VOICE_CALL_STATUSES.BLOCKED_BY_ACTIVE_CALL,
      outcome: VOICE_CALL_STATUSES.BLOCKED_BY_ACTIVE_CALL,
      summary: 'Another voice call is already active in this workbook.',
      activeActionId: normalizeText(activeState && activeState._id),
      activeJobId: normalizeText(activeRecord.jobId),
      activeCallId: normalizeText(activeRecord.callId),
      activeStatus: normalizeText(activeState && activeState.status),
      provider: normalizeProvider(activeRecord.provider),
      startedAt: normalizeText(activeRecord.startedAt),
    },
  };
}

function buildVoiceCallsDisabledResult() {
  const message = getVoiceCallFeatureDisabledMessage();
  return {
    pending: false,
    state: getCellStatusName(CELL_STATUSES.RESOLVED),
    error: message,
    computedValue: VOICE_CALL_STATUSES.VOICE_CALLS_DISABLED,
    displayValue: VOICE_CALL_STATUSES.VOICE_CALLS_DISABLED,
    record: {
      type: 'voice.call_result',
      status: VOICE_CALL_STATUSES.VOICE_CALLS_DISABLED,
      outcome: VOICE_CALL_STATUSES.VOICE_CALLS_DISABLED,
      summary: message,
      result: {},
      transcript: [],
      providerStatus: 'disabled',
      endedAt: new Date().toISOString(),
      error: message,
    },
  };
}

function buildStartingCallResult(channel, settings, input, jobId) {
  const now = new Date().toISOString();
  return {
    pending: false,
    state: getCellStatusName(CELL_STATUSES.RESOLVED),
    error: '',
    computedValue: VOICE_CALL_STATUSES.STARTING,
    displayValue: VOICE_CALL_STATUSES.STARTING,
    record: {
      type: 'voice.call_result',
      callId: '',
      jobId,
      status: VOICE_CALL_STATUSES.STARTING,
      outcome: VOICE_CALL_STATUSES.STARTING,
      summary: 'Call starting',
      result: {},
      transcript: [],
      ownerUserId: normalizeText(input.ownerUserId || input.userId),
      task: normalizeText(input.task),
      to: normalizePhoneNumber(input.phone || input.to),
      from: settings.fromNumber,
      provider: settings.provider,
      providerStatus: VOICE_CALL_STATUSES.STARTING,
      channelId: normalizeText(channel && channel.id),
      eventsViewUrl: '',
      startedAt: now,
    },
  };
}

function buildFailedCallResult(channel, settings, input, jobId, error) {
  const message = formatNestedError(error) || 'Call failed';
  return {
    pending: false,
    state: getCellStatusName(CELL_STATUSES.RESOLVED),
    error: message,
    computedValue: CHANNEL_DELIVERY_STATUSES.FAILED,
    displayValue: CHANNEL_DELIVERY_STATUSES.FAILED,
    record: {
      type: 'voice.call_result',
      callId: '',
      jobId,
      status: CHANNEL_DELIVERY_STATUSES.FAILED,
      outcome: VOICE_OUTCOMES.FAILED,
      summary: message,
      result: {},
      transcript: [],
      ownerUserId: normalizeText(input.ownerUserId || input.userId),
      task: normalizeText(input.task),
      to: normalizePhoneNumber(input.phone || input.to),
      from: settings.fromNumber,
      provider: settings.provider,
      providerStatus: CHANNEL_DELIVERY_STATUSES.FAILED,
      channelId: normalizeText(channel && channel.id),
      eventsViewUrl: '',
      startedAt: new Date().toISOString(),
      error: message,
    },
  };
}

function buildFailedSmsResult(channel, settings, input, error) {
  const message = formatNestedError(error) || 'SMS failed';
  const fromNumber =
    settings.provider === VOICE_PROVIDER_IDS.TELNYX
      ? normalizePhoneNumber(settings.smsFromNumber || settings.fromNumber)
      : settings.fromNumber;
  return {
    pending: false,
    state: getCellStatusName(CELL_STATUSES.RESOLVED),
    error: message,
    computedValue: CHANNEL_DELIVERY_STATUSES.FAILED,
    displayValue: CHANNEL_DELIVERY_STATUSES.FAILED,
    record: {
      type: 'voice.sms_result',
      messageId: '',
      status: CHANNEL_DELIVERY_STATUSES.FAILED,
      to: normalizePhoneNumber(input.phone || input.to),
      from: fromNumber,
      text: normalizeText(input.text || input.body),
      provider: settings.provider,
      channelId: normalizeText(channel && channel.id),
      eventsViewUrl: '',
      createdAt: new Date().toISOString(),
      failedAt: new Date().toISOString(),
      error: message,
    },
  };
}

function isSameVoiceCallInvocationState(state, input = {}) {
  const source = asPlainObject(state);
  const record = asPlainObject(source.record);
  if (normalizeText(source.kind).toLowerCase() && normalizeText(source.kind).toLowerCase() !== 'call') {
    return false;
  }
  if (normalizeText(record.type).toLowerCase() && normalizeText(record.type).toLowerCase() !== 'voice.call_result') {
    return false;
  }
  const requestedPhone = normalizePhoneNumber(input.phone || input.to);
  const requestedTask = normalizeText(input.task);
  return (
    requestedPhone &&
    requestedTask &&
    normalizePhoneNumber(record.to) === requestedPhone &&
    normalizeText(record.task) === requestedTask
  );
}

function isTerminalVoiceCallState(state) {
  const source = asPlainObject(state);
  const record = asPlainObject(source.record);
  const status = normalizeText(source.status || record.status).toLowerCase();
  if (!VOICE_TERMINAL_CALL_STATUSES.includes(status)) return false;
  const kind = normalizeText(source.kind).toLowerCase();
  const recordType = normalizeText(record.type).toLowerCase();
  if (kind && kind !== 'call') return false;
  if (recordType && recordType !== 'voice.call_result') return false;
  return true;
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

  if (
    !response.ok ||
    normalizeText(payload && payload.status).toLowerCase() ===
      VOICE_PROVIDER_CONTROL_STATUSES.ERROR
  ) {
    const message =
      normalizeText(payload && (payload.message || payload.error_message)) ||
      `${response.status} ${response.statusText}`;
    throw new Error(`Zadarma API request failed: ${message}`);
  }

  return payload;
}

async function callTelnyxApi(settings, path, bodyParams = {}) {
  const url = new URL(normalizeText(path).replace(/^\/+/, ''), `${settings.apiBaseUrl}/`);
  const response = await fetch(url.toString(), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${settings.telnyxApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(asPlainObject(bodyParams)),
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
      formatTelnyxApiErrorPayload(payload) ||
      `${response.status} ${response.statusText}`;
    throw new Error(`Telnyx API request failed: ${message}`);
  }

  return payload;
}

async function fetchTelnyxApi(settings, path, params = {}) {
  const url = new URL(normalizeText(path).replace(/^\/+/, ''), `${settings.apiBaseUrl}/`);
  Object.entries(asPlainObject(params)).forEach(([key, value]) => {
    if (value == null || value === '') return;
    url.searchParams.set(key, String(value));
  });
  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${settings.telnyxApiKey}`,
    },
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
      formatTelnyxApiErrorPayload(payload) ||
      `${response.status} ${response.statusText}`;
    throw new Error(`Telnyx API request failed: ${message}`);
  }

  return payload;
}

function pickTelnyxRecordingUrl(urls = {}) {
  const source = asPlainObject(urls);
  return firstNonEmpty(
    source.mp3,
    source.wav,
    ...Object.values(source).map((value) => normalizeText(value)),
  );
}

function normalizeTelnyxRecording(payload = {}) {
  const source = asPlainObject(payload);
  const downloadUrls = asPlainObject(source.download_urls || source.recording_urls);
  const publicRecordingUrls = asPlainObject(source.public_recording_urls);
  return {
    id: normalizeText(source.id || source.recording_id),
    status: normalizeText(source.status),
    callControlId: normalizeText(source.call_control_id),
    callLegId: normalizeText(source.call_leg_id),
    callSessionId: normalizeText(source.call_session_id),
    source: normalizeText(source.source),
    format: normalizeText(source.format),
    channels: normalizeText(source.channels),
    createdAt: normalizeText(source.created_at || source.occurred_at),
    startedAt: normalizeText(source.recording_started_at || source.start_time),
    endedAt: normalizeText(source.recording_ended_at || source.end_time),
    durationMillis: Number(source.duration_millis) || 0,
    downloadUrls,
    publicRecordingUrls,
    downloadUrl:
      pickTelnyxRecordingUrl(downloadUrls) ||
      pickTelnyxRecordingUrl(publicRecordingUrls),
  };
}

function compactTelnyxRecording(recording = {}) {
  const source = asPlainObject(recording);
  return Object.fromEntries(
    Object.entries(source).filter(([, value]) => {
      if (value == null || value === '') return false;
      if (typeof value === 'number') return Number.isFinite(value) && value !== 0;
      if (typeof value === 'object') return Object.keys(value).length > 0;
      return true;
    }),
  );
}

function buildVoiceRecordingAccessToken() {
  return crypto.randomBytes(24).toString('base64url');
}

function getVoiceRecordingAccessToken(record = {}) {
  return normalizeText(record && record.recordingAccessToken);
}

function withVoiceRecordingAccessToken(record = {}) {
  const source = asPlainObject(record);
  if (!normalizeText(source.recordingId) && !normalizeText(source.recordingUrl)) return source;
  if (getVoiceRecordingAccessToken(source)) return source;
  return {
    ...source,
    recordingAccessToken: buildVoiceRecordingAccessToken(),
  };
}

function buildVoiceRecordingRouteUrl(settings, record = {}) {
  const token = getVoiceRecordingAccessToken(record);
  if (!token) return '';
  const base = normalizeText(settings && settings.publicBaseUrl).replace(/\/+$/, '');
  const path = `/channels/voice/recording/${encodeURIComponent(token)}`;
  return base ? `${base}${path}` : path;
}

function buildVoiceCallDisplayValue(settings, record = {}) {
  const summary =
    normalizeText(record && record.summary) ||
    normalizeText(record && record.status) ||
    'Call completed';
  const recordingUrl = buildVoiceRecordingRouteUrl(settings, record);
  if (!recordingUrl) return summary;
  return `${summary}\n\n[Audio recording](${recordingUrl})`;
}

function buildResolvedVoiceCallStateResult(settings, state = {}) {
  const source = asPlainObject(state);
  const record = asPlainObject(source.record);
  const displayValue =
    buildVoiceCallDisplayValue(settings, record) ||
    normalizeText(source.displayValue || source.computedValue || source.status);
  return {
    pending: false,
    state: getCellStatusName(CELL_STATUSES.RESOLVED),
    error: normalizeText(source.error),
    computedValue: displayValue,
    displayValue,
    record,
    recordingUrl: buildVoiceRecordingRouteUrl(settings, record),
  };
}

function mergeTelnyxRecordingIntoVoiceRecord(record = {}, recording = {}) {
  const existing = asPlainObject(record);
  const normalized = compactTelnyxRecording(recording);
  if (!Object.keys(normalized).length) return existing;
  const recordings = Array.isArray(existing.recordings)
    ? existing.recordings.map((item) => compactTelnyxRecording(item))
    : [];
  const recordingId = normalizeText(normalized.id);
  const callLegId = normalizeText(normalized.callLegId);
  const duplicateIndex = recordings.findIndex((item) => {
    const existingId = normalizeText(item && item.id);
    const existingLeg = normalizeText(item && item.callLegId);
    return (
      (recordingId && existingId === recordingId) ||
      (callLegId && existingLeg === callLegId)
    );
  });
  if (duplicateIndex >= 0) {
    recordings[duplicateIndex] = {
      ...recordings[duplicateIndex],
      ...normalized,
    };
  } else {
    recordings.push(normalized);
  }
  const preferred =
    recordings.find((item) => normalizeText(item.callLegId) === normalizeText(existing.callId)) ||
    recordings[0] ||
    normalized;
  return withVoiceRecordingAccessToken({
    ...existing,
    recording: preferred,
    recordingId: normalizeText(preferred.id) || normalizeText(existing.recordingId),
    recordingUrl: normalizeText(preferred.downloadUrl) || normalizeText(existing.recordingUrl),
    recordingDownloadUrl:
      normalizeText(preferred.downloadUrl) ||
      normalizeText(existing.recordingDownloadUrl),
    recordings,
  });
}

async function fetchTelnyxRecordingsForVoiceRecord(settings, record = {}) {
  if (
    normalizeProvider(settings && settings.provider) !== VOICE_PROVIDER_IDS.TELNYX ||
    !normalizeText(settings && settings.telnyxApiKey)
  ) {
    return [];
  }
  const wantedLegIds = new Set(
    [
      record.callId,
      record.telnyxCallLegId,
      record.telnyxOpenAiCallLegId,
    ]
      .map((value) => normalizeText(value))
      .filter(Boolean),
  );
  if (!wantedLegIds.size) return [];
  const payload = await fetchTelnyxApi(settings, '/recordings', {
    'page[size]': 25,
  });
  const rows = Array.isArray(payload && payload.data) ? payload.data : [];
  return rows
    .map((item) => normalizeTelnyxRecording(item))
    .filter((item) => wantedLegIds.has(normalizeText(item.callLegId)));
}

async function fetchTelnyxRecordingById(settings, recordingId) {
  const normalizedRecordingId = normalizeText(recordingId);
  if (!normalizedRecordingId) return null;
  if (
    normalizeProvider(settings && settings.provider) !== VOICE_PROVIDER_IDS.TELNYX ||
    !normalizeText(settings && settings.telnyxApiKey)
  ) {
    return null;
  }
  const payload = await fetchTelnyxApi(
    settings,
    `/recordings/${encodeURIComponent(normalizedRecordingId)}`,
  );
  return normalizeTelnyxRecording(payload && (payload.data || payload));
}

function buildStatusCallbackUrl(settings, actionId = '') {
  if (!settings.publicBaseUrl) return '';
  const providerPath = settings.provider === VOICE_PROVIDER_IDS.ZADARMA
    ? '/channels/voice/zadarma/status'
    : settings.provider === VOICE_PROVIDER_IDS.TELNYX
      ? '/channels/voice/telnyx/status'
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
    status: VOICE_PROVIDER_CONTROL_STATUSES.ON,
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
      provider: normalizeText(source.provider) || VOICE_PROVIDER_IDS.TWILIO,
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
  if (settings.provider === VOICE_PROVIDER_IDS.TELNYX) {
    const fromNumber = normalizePhoneNumber(settings.smsFromNumber || settings.fromNumber);
    if (!isValidE164(fromNumber)) {
      throw new Error('Telnyx SMS from number must be E.164');
    }
    const callbackUrl = buildStatusCallbackUrl(settings, actionId);
    const requestPayload = {
      from: fromNumber,
      to: phone,
      text: body,
    };
    if (callbackUrl) requestPayload.webhook_url = callbackUrl;
    const payload = await callTelnyxApi(settings, '/messages', requestPayload);
    const data = asPlainObject(payload.data || payload);
    const messageId = normalizeText(data.id || payload.id);
    const status = normalizeText(data.to && data.to[0] && data.to[0].status) ||
      normalizeText(data.status) ||
      VOICE_SMS_STATUSES.QUEUED;
    const eventDoc = await insertVoiceEvent(channel, {
      event: 'voice.sms.queued',
      messageId,
      from: fromNumber,
      to: phone,
      text: body,
      status,
      direction: 'outbound',
      provider: settings.provider,
      data: {
        provider: settings.provider,
        actionId,
        messageId,
      },
    });
    return { payload, eventDoc };
  }

  if (settings.provider !== VOICE_PROVIDER_IDS.TWILIO) {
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
  const status = normalizeText(payload.status) || VOICE_SMS_STATUSES.QUEUED;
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
  const status = normalizeText(payload.status) || VOICE_CALL_STATUSES.QUEUED;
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
  const status = providerStatus === PROVIDER_API_RESULT_STATUSES.SUCCESS
    ? VOICE_CALL_STATUSES.CALLING
    : providerStatus || VOICE_CALL_STATUSES.QUEUED;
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

function buildTelnyxClientState(actionId, jobId) {
  const state = JSON.stringify({
    actionId: normalizeText(actionId),
    jobId: normalizeText(jobId),
  });
  return Buffer.from(state).toString('base64');
}

function formatTelnyxApiErrorPayload(payload) {
  const source = asPlainObject(payload);
  if (Array.isArray(source.errors) && source.errors.length) {
    const first = asPlainObject(source.errors[0]);
    return firstNonEmpty(
      first.detail,
      first.title,
      first.code,
      JSON.stringify(first),
    );
  }
  return firstNonEmpty(source.message, source.error);
}

async function startTelnyxCall({
  channel,
  settings,
  phone,
  callTask,
  actionId = '',
  jobId = '',
  mediaStream = null,
}) {
  const webhookUrl = buildStatusCallbackUrl(settings, actionId);
  const clientState = buildTelnyxClientState(actionId, jobId);
  const stream = asPlainObject(mediaStream);
  const streamUrl = normalizeText(stream.streamUrl);
  const streamAuthToken = normalizeText(stream.authToken);
  const phonePayload = await callTelnyxApi(settings, '/calls', {
    connection_id: settings.telnyxConnectionId,
    to: phone,
    from: settings.fromNumber,
    client_state: clientState,
    command_id: `${jobId || actionId}-phone`,
    webhook_url: webhookUrl,
    ...(streamUrl
      ? {
          stream_url: streamUrl,
          stream_track: normalizeText(stream.track) || 'both_tracks',
          stream_codec: normalizeText(stream.codec) || 'PCMU',
          ...(streamAuthToken ? { stream_auth_token: streamAuthToken } : {}),
        }
      : {}),
  });
  const phoneData = asPlainObject(phonePayload.data || phonePayload);
  const callId = firstNonEmpty(
    phoneData.call_leg_id,
    phoneData.call_control_id,
    phoneData.call_session_id,
  );
  const status = normalizeText(phoneData.status) || normalizeText(phoneData.state) || VOICE_CALL_STATUSES.CALLING;
  const eventDoc = await insertVoiceEvent(channel, {
    event: 'voice.call.started',
    messageId: callId,
    threadId: firstNonEmpty(phoneData.call_session_id, callId),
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
      telnyxCallControlId: normalizeText(phoneData.call_control_id),
      sipDestinationUri: 'configured',
      callerMediaStream: streamUrl ? 'enabled' : '',
    },
  });
  return {
    payload: {
      ...phoneData,
      sid: callId,
      jobId,
      status,
      providerStatus: status,
      callerMediaStreamEnabled: Boolean(streamUrl),
      callerMediaStreamUrl: streamUrl,
      callerMediaStreamToken: streamAuthToken,
      callerMediaStreamTrack: normalizeText(stream.track) || '',
      callerMediaStreamCodec: normalizeText(stream.codec) || '',
    },
    eventDoc,
  };
}

async function startTelnyxOpenAiBridge({ channel, settings, existingState, actionId, eventPayload }) {
  const record = asPlainObject(existingState && existingState.record);
  if (normalizeText(record.telnyxOpenAiCallControlId)) return null;
  const phoneCallControlId = normalizeText(eventPayload.call_control_id || record.telnyxCallControlId);
  if (!phoneCallControlId) return null;
  const jobId = firstNonEmpty(record.jobId, decodeTelnyxClientState(eventPayload.client_state).jobId);
  const webhookUrl = buildStatusCallbackUrl(settings, actionId);
  const clientState = buildTelnyxClientState(actionId, jobId);
  const bridgePayload = await callTelnyxApi(settings, '/calls', {
    connection_id: settings.telnyxConnectionId,
    to: settings.sipDestinationUri,
    from: settings.fromNumber,
    client_state: clientState,
    command_id: `${jobId || actionId}-openai`,
    webhook_url: webhookUrl,
    link_to: phoneCallControlId,
    bridge_intent: true,
    bridge_on_answer: true,
    sip_transport_protocol: /transport=tls/i.test(settings.sipDestinationUri) ? 'TLS' : undefined,
    sip_headers: [
      { name: 'User-to-User', value: encodeSipActionToken(jobId || actionId) },
    ],
  });
  const bridgeData = asPlainObject(bridgePayload.data || bridgePayload);
  const openAiCallControlId = normalizeText(bridgeData.call_control_id);
  const eventDoc = await insertVoiceEvent(channel, {
    event: 'voice.call.telnyx.openai_bridge_started',
    messageId: firstNonEmpty(bridgeData.call_leg_id, openAiCallControlId),
    threadId: firstNonEmpty(bridgeData.call_session_id, record.callId),
    from: settings.fromNumber,
    to: settings.sipDestinationUri,
    status: VOICE_CALL_STATUSES.BRIDGING,
    direction: 'outbound',
    provider: VOICE_PROVIDER_IDS.TELNYX,
    data: {
      actionId,
      jobId,
      callId: normalizeText(record.callId),
      telnyxCallControlId: phoneCallControlId,
      telnyxOpenAiCallControlId: openAiCallControlId,
      telnyxOpenAiCallLegId: normalizeText(bridgeData.call_leg_id),
      sipDestinationUri: 'configured',
    },
  });
  await VoiceFormulaState.updateAsync(actionId, {
    $set: {
      status: VOICE_CALL_STATUSES.BRIDGING,
      computedValue: VOICE_CALL_STATUSES.BRIDGING,
      displayValue: VOICE_CALL_STATUSES.BRIDGING,
      record: {
        ...record,
        status: VOICE_CALL_STATUSES.BRIDGING,
        outcome: VOICE_CALL_STATUSES.BRIDGING,
        telnyxCallControlId: phoneCallControlId,
        telnyxOpenAiCallControlId: openAiCallControlId,
        telnyxOpenAiCallLegId: normalizeText(bridgeData.call_leg_id),
        eventsViewUrl: eventDoc && eventDoc._id ? `/channel-events/${eventDoc._id}` : record.eventsViewUrl,
      },
    },
  });
  return bridgeData;
}

async function startCall({ channel, settings, to, task, actionId = '', jobId = '', callerLive = false }) {
  const phone = normalizePhoneNumber(to);
  const callTask = normalizeText(task);
  if (!isValidE164(phone)) throw new Error('Call phone number must be E.164');
  if (!callTask) throw new Error('Call task is required');
  const resolvedJobId = normalizeText(jobId) || buildVoiceCallJobId();

  if (settings.provider === VOICE_PROVIDER_IDS.ZADARMA) {
    return startZadarmaCall({ channel, settings, phone, callTask, actionId, jobId: resolvedJobId });
  }
  if (settings.provider === VOICE_PROVIDER_IDS.TELNYX) {
    let mediaStream = null;
    if (callerLive === true && normalizeText(actionId).startsWith(CALLER_API_STATE_PREFIX)) {
      const authToken = buildCallerMediaStreamToken();
      const streamUrl = buildCallerMediaStreamWebSocketUrl(actionId, settings, authToken);
      if (streamUrl) {
        mediaStream = {
          streamUrl,
          authToken,
          track: 'both_tracks',
          codec: 'PCMU',
        };
      }
    }
    return startTelnyxCall({
      channel,
      settings,
      phone,
      callTask,
      actionId,
      jobId: resolvedJobId,
      mediaStream,
    });
  }
  return startTwilioCall({ channel, settings, phone, callTask, actionId });
}

function buildResolvedSmsResult(channel, settings, input, payload, eventDoc) {
  const data = asPlainObject(payload && (payload.data || payload));
  const recipient = Array.isArray(data.to) && data.to.length ? asPlainObject(data.to[0]) : {};
  const status =
    normalizeText(data.status) ||
    normalizeText(recipient.status) ||
    normalizeText(payload && payload.status) ||
    VOICE_SMS_STATUSES.QUEUED;
  const messageId = normalizeText(data.id || payload.sid);
  const fromNumber =
    settings.provider === VOICE_PROVIDER_IDS.TELNYX
      ? normalizePhoneNumber(settings.smsFromNumber || settings.fromNumber)
      : settings.fromNumber;
  return {
    pending: false,
    state: getCellStatusName(CELL_STATUSES.RESOLVED),
    error: '',
    computedValue: status,
    displayValue: status,
    record: {
      type: 'voice.sms_result',
      messageId,
      status,
      to: normalizePhoneNumber(input.phone || input.to),
      from: fromNumber,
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
  const status = providerStatus === PROVIDER_API_RESULT_STATUSES.SUCCESS
    ? VOICE_CALL_STATUSES.CALLING
    : providerStatus || VOICE_CALL_STATUSES.QUEUED;
  const callId = normalizeText(payload.sid);
  return {
    pending: false,
    state: getCellStatusName(CELL_STATUSES.RESOLVED),
    error: '',
    computedValue: status,
    displayValue: status,
    record: {
      type: 'voice.call_result',
      callId,
      jobId: normalizeText(payload.jobId),
      status,
      outcome: status,
      summary: status === VOICE_CALL_STATUSES.CALLING ? 'Call started' : `Call ${status}`,
      result: {},
      transcript: [],
      ownerUserId: normalizeText(input.ownerUserId || input.userId),
      task: normalizeText(input.task),
      to: normalizePhoneNumber(input.phone || input.to),
      from: settings.fromNumber,
      provider: settings.provider,
      providerStatus,
      channelId: normalizeText(channel && channel.id),
      telnyxCallControlId: normalizeText(payload.call_control_id),
      telnyxCallLegId: normalizeText(payload.call_leg_id),
      callerMediaStreamEnabled: payload.callerMediaStreamEnabled === true,
      callerMediaStreamToken: normalizeText(payload.callerMediaStreamToken),
      callerMediaStreamUrl: normalizeText(payload.callerMediaStreamUrl),
      callerMediaStreamTrack: normalizeText(payload.callerMediaStreamTrack),
      callerMediaStreamCodec: normalizeText(payload.callerMediaStreamCodec),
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
  const outcome = normalizeText(source.outcome) || VOICE_OUTCOMES.NEEDS_FOLLOWUP;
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

function buildVoiceCallSystemEvent(type, summary, data = {}) {
  return {
    type: normalizeText(type) || 'system',
    summary: normalizeText(summary),
    at: new Date().toISOString(),
    data: asPlainObject(data),
  };
}

function appendVoiceCallSystemEventToRecord(record, event) {
  const sourceRecord = asPlainObject(record);
  const sourceEvents = Array.isArray(sourceRecord.systemEvents)
    ? sourceRecord.systemEvents
    : [];
  const nextEvent = asPlainObject(event);
  if (!normalizeText(nextEvent.type)) return sourceRecord;
  return {
    ...sourceRecord,
    systemEvents: sourceEvents.concat([nextEvent]).slice(-100),
  };
}

async function appendVoiceCallSystemEvent(actionId, event) {
  const normalizedActionId = normalizeText(actionId);
  if (!normalizedActionId) return null;
  const existing = await VoiceFormulaState.findOneAsync(normalizedActionId);
  if (!existing) return null;
  const record = appendVoiceCallSystemEventToRecord(existing.record, event);
  await VoiceFormulaState.updateAsync(normalizedActionId, {
    $set: { record },
  });
  return record;
}

function summarizeRecentTranscriptLines(lines, maxLines = 3) {
  const source = Array.isArray(lines) ? lines : [];
  const seen = new Set();
  const normalized = [];
  for (let index = source.length - 1; index >= 0; index -= 1) {
    const text = normalizeText(source[index] && source[index].text);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    normalized.unshift(text);
    if (normalized.length >= maxLines) break;
  }
  return normalized.join(' ');
}

function buildFallbackCallReport(record, monitorState, finalStatus = '') {
  const transcript = Array.isArray(monitorState && monitorState.transcript)
    ? monitorState.transcript
    : [];
  const userLines = transcript.filter((item) => item.role === 'callee' || item.role === 'user');
  const assistantLines = transcript.filter((item) => item.role === 'assistant');
  const status = normalizeText(finalStatus || record.status);
  const answered = userLines.length > 0;
  const userSummary = summarizeRecentTranscriptLines(userLines);
  const assistantSummary = summarizeRecentTranscriptLines(assistantLines);
  const summary = answered
    ? userSummary
    : assistantSummary
      ? `Call ended with status ${status || 'hung_up'}. Assistant said: ${assistantSummary}`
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

function buildTransferToUserTool() {
  return {
    type: 'function',
    name: TRANSFER_TOOL_NAME,
    description:
      'Transfer this live call to the verified human user when the callee asks for a person or the task requires human approval.',
    parameters: {
      type: 'object',
      properties: {
        reason: {
          type: 'string',
          description: 'Why a human transfer is required.',
        },
        priority: {
          type: 'string',
          enum: ['normal', 'urgent'],
          description: 'Transfer urgency.',
        },
      },
      required: ['reason'],
      additionalProperties: false,
    },
  };
}

function buildEndCallTool() {
  return {
    type: 'function',
    name: END_CALL_TOOL_NAME,
    description:
      'End the live phone call after the task is complete, the callee asks to stop, or the prompt-specific end condition is satisfied.',
    parameters: {
      type: 'object',
      properties: {
        reason: {
          type: 'string',
          description: 'Why the call should end now.',
        },
        outcome: {
          type: 'string',
          description: 'Final outcome label, for example confirmed, declined, no_answer, hung_up, or completed.',
        },
      },
      required: ['reason'],
      additionalProperties: false,
    },
  };
}

function buildOpenAICallInstructions(settings, record) {
  const task = normalizeText(record && record.task);
  return [
    settings.defaultInstructions,
    task ? `Call task: ${task}` : '',
    'Greet or identify yourself at most once near the beginning of the call. After the call is already underway, do not restart with "hello", "hi", "Привет", "Здравствуйте", or the callee name as a greeting unless the callee specifically asks who is calling.',
    'After each callee turn, continue from the current conversation context. Do not repeat the opening introduction or restate the whole call task before every answer.',
    'Keep the call concise. If the task is complete or the prompt-specific end condition is satisfied, briefly confirm the result, call submit_call_report, then call end_call.',
    'If the callee asks to stop, acknowledge the request, call submit_call_report, then call end_call.',
    'If the callee asks for a human, asks for a manager, becomes frustrated, asks about approval-sensitive details, or the task cannot be completed autonomously, call transfer_to_user with the reason. Do not promise that transfer happened unless the tool succeeds.',
    'Before calling end_call, call submit_call_report with the final structured result.',
    'If the call ends early, the system will infer a fallback report from the transcript.',
  ].filter(Boolean).join('\n\n');
}

function buildOpenAICallStartupInstructions(_settings, record) {
  const task = normalizeText(record && record.task);
  return [
    'Start speaking now, but only with content needed for the call task.',
    task ? `Call task: ${task}` : '',
    'Do not invent an unrelated greeting, role, company, destination, bank, product, or small talk.',
    'The first spoken sentence must directly execute the call task. If the task includes exact words to say, say those words exactly.',
    'This opening is one-time only. Do not repeat the opening greeting, the callee name as a greeting, or the full call-task introduction later in the call.',
    'Do not stop your current sentence for short acknowledgements, filler sounds, breathing, or non-meaningful backchannels such as "uh huh", "mm", "yeah", "okay", or "hmm".',
    'When the callee begins a substantive sentence, question, objection, correction, or request, stop speaking and wait until they finish before answering.',
    'After the task is complete, call submit_call_report before ending the call.',
  ].filter(Boolean).join('\n\n');
}

function buildOpenAICallTurnDetection() {
  return {
    type: 'server_vad',
    threshold: 0.6,
    prefix_padding_ms: 300,
    silence_duration_ms: 650,
    create_response: false,
    interrupt_response: false,
  };
}

function buildOpenAIAcceptPayload(settings, record) {
  return {
    type: 'realtime',
    model: settings.defaultModel,
    instructions: buildOpenAICallInstructions(settings, record),
    tools: [buildSubmitCallReportTool(), buildTransferToUserTool(), buildEndCallTool()],
    tool_choice: 'auto',
    audio: {
      input: {
        transcription: {
          model: 'gpt-4o-transcribe',
        },
        turn_detection: buildOpenAICallTurnDetection(),
      },
    },
  };
}

function hasOpenAIAssistantTranscript(monitorState) {
  return Array.isArray(monitorState && monitorState.transcript) &&
    monitorState.transcript.some((entry) => normalizeText(entry && entry.role) === 'assistant');
}

function buildOpenAICallContinuationInstructions(monitorState, calleeEntry) {
  const record = asPlainObject(monitorState && monitorState.record);
  const task = normalizeText(record.task);
  const latestCalleeText = normalizeText(calleeEntry && calleeEntry.text);
  const openingAlreadyHappened = hasOpenAIAssistantTranscript(monitorState);
  return [
    'Continue the live phone call now.',
    task ? `Call task: ${task}` : '',
    latestCalleeText ? `Latest callee transcript: ${latestCalleeText}` : '',
    openingAlreadyHappened
      ? 'The opening greeting and introduction have already happened. Do not greet again, do not say "Привет", "Здравствуйте", "hello", or "hi", and do not repeat the full call-task introduction.'
      : 'If this is the first assistant response, execute the call task directly and keep the opening concise.',
    'If the latest callee utterance is a short greeting, filler, unclear word, non-answer, or foreign-language aside, do not greet back and do not restart the conversation. Continue with the current task or ask the next concise task question.',
    'If the callee asks who is calling, answer the identity question briefly once, then immediately continue the task with a concise question. Do not prepend a greeting.',
    'If the callee answered a task question, evaluate or acknowledge that answer briefly and ask the next relevant question.',
    'Private operator instructions are not spoken content. Do not acknowledge them to the callee and do not say "Понял", "understood", "got it", or similar because of private guidance.',
  ].filter(Boolean).join('\n\n');
}

function normalizeOpenAICalleeUtteranceText(text) {
  return normalizeText(text)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[’'`´]/g, '')
    .replace(/[.,!?;:()[\]{}"“”«»…。、¿¡]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeOpenAICallTurnDecision(value) {
  const decision = normalizeText(value).toLowerCase();
  if (decision === 'filler' || decision === 'noise') return 'filler';
  if (decision === 'substantive') return 'substantive';
  if (decision === 'unclear') return 'unclear';
  return '';
}

function getOpenAICalleeTurnSignalClassification(text) {
  const normalized = normalizeOpenAICalleeUtteranceText(text);
  if (!normalized) {
    return { decision: 'filler', confidence: 1, source: 'signals:empty' };
  }
  if (/[?？]/.test(String(text || ''))) {
    return { decision: 'substantive', confidence: 0.95, source: 'signals:question_mark' };
  }
  if (/\d/.test(normalized)) {
    return { decision: 'substantive', confidence: 0.95, source: 'signals:number' };
  }
  const compact = normalized.replace(/\s+/g, '');
  if (compact.length <= 1) {
    return { decision: 'filler', confidence: 0.95, source: 'signals:one_char' };
  }
  const tokens = normalized.split(' ').filter(Boolean);
  if (tokens.length >= 3) {
    return { decision: 'substantive', confidence: 0.9, source: 'signals:word_count' };
  }
  const letterMatches = normalized.match(/\p{L}/gu) || [];
  if (!letterMatches.length) {
    return { decision: 'filler', confidence: 0.95, source: 'signals:no_letters' };
  }
  if (normalized.length >= 28 || (tokens.length === 2 && normalized.length >= 18)) {
    return { decision: 'substantive', confidence: 0.85, source: 'signals:length' };
  }
  return { decision: 'unclear', confidence: 0.5, source: 'signals:ambiguous_short' };
}

function parseOpenAICallTurnClassifierResponse(payload) {
  const source = asPlainObject(payload);
  const outputText = normalizeText(source.output_text);
  if (outputText) return safeJsonParse(outputText);
  const choices = Array.isArray(source.choices) ? source.choices : [];
  for (let index = 0; index < choices.length; index += 1) {
    const message = asPlainObject(choices[index].message);
    const content = message.content;
    if (typeof content === 'string') {
      const parsed = safeJsonParse(content);
      if (parsed) return parsed;
    }
    if (Array.isArray(content)) {
      const text = content
        .map((part) => normalizeText(asPlainObject(part).text))
        .filter(Boolean)
        .join('');
      const parsed = safeJsonParse(text);
      if (parsed) return parsed;
    }
  }
  return null;
}

function getOpenAICallCurrentSpeechDurationMs(monitorState) {
  const explicitDuration = Number(monitorState && monitorState.lastSpeechDurationMs) || 0;
  if (explicitDuration > 0) return explicitDuration;
  const startedAt = Number(monitorState && monitorState.lastSpeechStartedAt) || 0;
  if (startedAt > 0) return Math.max(0, Date.now() - startedAt);
  return 0;
}

function getOpenAICallAmbiguousFallbackDecision(monitorState) {
  const durationMs = getOpenAICallCurrentSpeechDurationMs(monitorState);
  if (durationMs >= OPENAI_CALL_SPEECH_INTERRUPT_GRACE_MS) return 'substantive';
  return 'filler';
}

async function classifyOpenAICalleeTurnWithModel({ monitorState, entry } = {}) {
  const settings = asPlainObject(monitorState && monitorState.settings);
  const transcript = normalizeText(entry && entry.text);
  if (!OPENAI_CALL_TURN_CLASSIFIER_ENABLED || !settings.openaiApiKey || !transcript) {
    return {
      decision: getOpenAICallAmbiguousFallbackDecision(monitorState),
      confidence: 0.35,
      source: OPENAI_CALL_TURN_CLASSIFIER_ENABLED ? 'fallback:no_api_key' : 'fallback:disabled',
    };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OPENAI_CALL_TURN_CLASSIFIER_TIMEOUT_MS);
  if (typeof timer.unref === 'function') timer.unref();
  try {
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.openaiApiKey}`,
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: OPENAI_CALL_TURN_CLASSIFIER_MODEL,
        temperature: 0,
        max_tokens: 20,
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'callee_turn_classification',
            strict: true,
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: {
                decision: { type: 'string', enum: ['filler', 'substantive', 'unclear'] },
              },
              required: ['decision'],
            },
          },
        },
        messages: [
          {
            role: 'system',
            content: [
              'Classify a phone-call callee transcript.',
              'Return JSON only.',
              'filler means hesitation, backchannel, greeting fragment, breathing/noise, STT garbage, or non-answer.',
              'substantive means answer, question, objection, request, correction, or useful information.',
              'unclear means too ambiguous to decide.',
            ].join(' '),
          },
          {
            role: 'user',
            content: `Transcript: ${JSON.stringify(transcript)}`,
          },
        ],
      }),
    });
    const payload = safeJsonParse(await response.text()) || {};
    if (!response.ok) {
      return {
        decision: getOpenAICallAmbiguousFallbackDecision(monitorState),
        confidence: 0.35,
        source: `fallback:model_http_${response.status}`,
      };
    }
    const parsed = parseOpenAICallTurnClassifierResponse(payload);
    const decision = normalizeOpenAICallTurnDecision(parsed && parsed.decision);
    if (decision && decision !== 'unclear') {
      return { decision, confidence: 0.8, source: 'model' };
    }
    return {
      decision: getOpenAICallAmbiguousFallbackDecision(monitorState),
      confidence: 0.45,
      source: decision === 'unclear' ? 'fallback:model_unclear' : 'fallback:model_invalid',
    };
  } catch (error) {
    return {
      decision: getOpenAICallAmbiguousFallbackDecision(monitorState),
      confidence: 0.35,
      source: error && error.name === 'AbortError' ? 'fallback:model_timeout' : 'fallback:model_error',
    };
  } finally {
    clearTimeout(timer);
  }
}

async function classifyOpenAICalleeTurn({ monitorState, entry } = {}) {
  const signalClassification = getOpenAICalleeTurnSignalClassification(entry && entry.text);
  if (signalClassification.decision !== 'unclear') return signalClassification;
  return classifyOpenAICalleeTurnWithModel({ monitorState, entry });
}

function wasOpenAICallRecentlyInterrupted(monitorState) {
  const interruptedAt = Number(monitorState && monitorState.lastSpeechInterruptAt) || 0;
  return interruptedAt > 0 &&
    normalizeText(monitorState && monitorState.lastSpeechInterruptReason) === 'timer' &&
    Date.now() - interruptedAt <= OPENAI_CALL_FILLER_RESUME_WINDOW_MS;
}

function wasOpenAICallOutputRecentlyCleared(monitorState) {
  const clearedAt = Number(monitorState && monitorState.lastOutputAudioClearedAt) || 0;
  return clearedAt > 0 && Date.now() - clearedAt <= OPENAI_CALL_FILLER_RESUME_WINDOW_MS;
}

function shouldResumeOpenAICallAfterFiller(monitorState) {
  return wasOpenAICallRecentlyInterrupted(monitorState);
}

function getOpenAICallFillerResumeReason(monitorState) {
  if (wasOpenAICallRecentlyInterrupted(monitorState)) return 'backend_cancel';
  return '';
}

function getLatestOpenAIAssistantTranscriptText(monitorState) {
  const transcript = Array.isArray(monitorState && monitorState.transcript)
    ? monitorState.transcript
    : [];
  for (let index = transcript.length - 1; index >= 0; index -= 1) {
    const entry = transcript[index];
    if (normalizeText(entry && entry.role) === 'assistant') {
      const text = normalizeText(entry && entry.text);
      if (text) return text;
    }
  }
  return '';
}

function getOpenAIRealtimeTracePayload({ actionId, monitorState, type, event, decision = '', text = '' } = {}) {
  const response = asPlainObject(event && event.response);
  return {
    actionId: normalizeText(actionId || (monitorState && monitorState.actionId)),
    callId: normalizeText(monitorState && monitorState.callId),
    realtimeEventType: normalizeText(type || (event && event.type)),
    decision: normalizeText(decision),
    itemId: normalizeText((event && (event.item_id || event.itemId)) || ''),
    responseId: normalizeText((event && (event.response_id || event.responseId)) || response.id || ''),
    responseStatus: normalizeText(response.status || ''),
    transcript: truncateForVoiceLog(text || (event && event.transcript), 260),
    speechInterruptCount: Number(monitorState && monitorState.speechInterruptCount) || 0,
    lastSpeechInterruptReason: normalizeText(monitorState && monitorState.lastSpeechInterruptReason),
    hasSpeechInterruptTimer: Boolean(monitorState && monitorState.speechInterruptTimer),
    hasNoTranscriptResumeTimer: Boolean(monitorState && monitorState.noTranscriptResumeTimer),
    lastSpeechStartedAgoMs: Number(monitorState && monitorState.lastSpeechStartedAt)
      ? Date.now() - Number(monitorState.lastSpeechStartedAt)
      : null,
    lastSpeechStoppedAgoMs: Number(monitorState && monitorState.lastSpeechStoppedAt)
      ? Date.now() - Number(monitorState.lastSpeechStoppedAt)
      : null,
    lastSpeechInterruptAgoMs: Number(monitorState && monitorState.lastSpeechInterruptAt)
      ? Date.now() - Number(monitorState.lastSpeechInterruptAt)
      : null,
    lastOutputAudioClearedAgoMs: Number(monitorState && monitorState.lastOutputAudioClearedAt)
      ? Date.now() - Number(monitorState.lastOutputAudioClearedAt)
      : null,
  };
}

function logOpenAIRealtimeTrace(payload = {}) {
  logOperationalEvent('info', 'voice.openai.realtime', 'turn_trace', payload);
}

function isOpenAIRealtimeTraceEvent(type) {
  return [
    'input_audio_buffer.speech_started',
    'input_audio_buffer.speech_stopped',
    'conversation.item.input_audio_transcription.completed',
    'conversation.item.input_audio_transcription.segment',
    'output_audio_buffer.cleared',
    'response.created',
    'response.done',
    'response.audio.done',
    'response.output_audio.done',
    'response.output_audio_transcript.done',
    'response.cancelled',
    'error',
  ].includes(normalizeText(type));
}

async function insertOpenAIRealtimeTraceEvent(channel, payload = {}) {
  const type = normalizeText(payload.realtimeEventType);
  if (!type) return;
  await insertVoiceEvent(channel, {
    event: `voice.openai.trace.${type}`,
    messageId: normalizeText(payload.callId),
    threadId: normalizeText(payload.callId),
    status: normalizeText(payload.decision || type),
    text: truncateForVoiceLog(payload.transcript, 260),
    data: payload,
  });
}

function buildOpenAICallFillerResumeInstructions(monitorState, calleeEntry) {
  const record = asPlainObject(monitorState && monitorState.record);
  const task = normalizeText(record.task);
  const latestCalleeText = normalizeText(calleeEntry && calleeEntry.text);
  const latestAssistantText = getLatestOpenAIAssistantTranscriptText(monitorState);
  return [
    'The latest callee audio was a non-meaningful filler, backchannel, hesitation, or parasite word.',
    latestCalleeText ? `Latest callee transcript: ${latestCalleeText}` : '',
    latestAssistantText ? `Most recent assistant transcript before the interruption: ${latestAssistantText}` : '',
    task ? `Call task: ${task}` : '',
    'Do not answer or acknowledge that filler utterance.',
    'Do not greet again and do not restart the call introduction.',
    'If the prior assistant audio was cut off, continue from the next natural word or sentence after the interrupted assistant text.',
    'Do not move to the next question only because of the filler. Continue only the cut-off assistant audio.',
  ].filter(Boolean).join('\n\n');
}

function requestOpenAICallFillerResume({ channel, actionId, monitorState, entry } = {}) {
  if (!monitorState || monitorState.closed) return;
  const resumeReason = getOpenAICallFillerResumeReason(monitorState);
  if (!shouldResumeOpenAICallAfterFiller(monitorState)) {
    logOpenAIRealtimeTrace(getOpenAIRealtimeTracePayload({
      actionId,
      monitorState,
      type: 'backend.filler_resume.skipped',
      decision: 'filler_resume_skipped',
      text: entry && entry.text,
    }));
    return;
  }
  const ws = monitorState.ws;
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    logOpenAIRealtimeTrace(getOpenAIRealtimeTracePayload({
      actionId,
      monitorState,
      type: 'backend.response_create',
      decision: `filler_resume:${resumeReason}`,
      text: entry && entry.text,
    }));
    void insertOpenAIRealtimeTraceEvent(channel, getOpenAIRealtimeTracePayload({
      actionId,
      monitorState,
      type: 'backend.response_create',
      decision: `filler_resume:${resumeReason}`,
      text: entry && entry.text,
    }));
    ws.send(JSON.stringify({
      type: 'response.create',
      response: {
        instructions: buildOpenAICallFillerResumeInstructions(monitorState, entry),
      },
    }));
    broadcastCallerLiveEvent(actionId, {
      type: 'callee.filler.resume.requested',
      role: 'assistant',
      status: VOICE_CALL_STATUSES.ANSWERED,
    });
  } catch (_error) {
    // The realtime session may close between filler classification and response creation.
  }
}

async function requestOpenAICallResponseAfterCalleeTurn({ channel, actionId, monitorState, entry } = {}) {
  if (!entry || !monitorState || monitorState.closed) return;
  clearOpenAICallSpeechInterruptTimer(monitorState);
  clearOpenAICallNoTranscriptResumeTimer(monitorState);
  const classification = await classifyOpenAICalleeTurn({ monitorState, entry });
  if (monitorState.closed) return;
  const classificationTraceText = [
    entry.text,
    classification.source ? `[turn_source=${classification.source}]` : '',
    Number.isFinite(classification.confidence) ? `[turn_confidence=${classification.confidence}]` : '',
  ].filter(Boolean).join(' ');
  if (classification.decision !== 'substantive') {
    logOpenAIRealtimeTrace(getOpenAIRealtimeTracePayload({
      actionId,
      monitorState,
      type: 'backend.transcript_classified',
      decision: 'filler',
      text: classificationTraceText,
    }));
    void insertOpenAIRealtimeTraceEvent(channel, getOpenAIRealtimeTracePayload({
      actionId,
      monitorState,
      type: 'backend.transcript_classified',
      decision: 'filler',
      text: classificationTraceText,
    }));
    requestOpenAICallFillerResume({ channel, actionId, monitorState, entry });
    broadcastCallerLiveEvent(actionId, {
      type: 'callee.filler.ignored',
      role: 'callee',
      text: normalizeText(entry.text),
      status: VOICE_CALL_STATUSES.ANSWERED,
    });
    return;
  }
  const ws = monitorState.ws;
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    logOpenAIRealtimeTrace(getOpenAIRealtimeTracePayload({
      actionId,
      monitorState,
      type: 'backend.transcript_classified',
      decision: 'substantive',
      text: classificationTraceText,
    }));
    void insertOpenAIRealtimeTraceEvent(channel, getOpenAIRealtimeTracePayload({
      actionId,
      monitorState,
      type: 'backend.transcript_classified',
      decision: 'substantive',
      text: classificationTraceText,
    }));
    try {
      logOpenAIRealtimeTrace(getOpenAIRealtimeTracePayload({
        actionId,
        monitorState,
        type: 'backend.response_cancel',
        decision: 'substantive_transcript',
        text: entry.text,
      }));
      ws.send(JSON.stringify({ type: 'response.cancel' }));
      monitorState.speechInterruptCount = (Number(monitorState.speechInterruptCount) || 0) + 1;
      monitorState.lastSpeechInterruptAt = Date.now();
      monitorState.lastSpeechInterruptReason = 'substantive';
    } catch (_cancelError) {
      // No active assistant response may exist by the time transcription completes.
    }
    ws.send(JSON.stringify({
      type: 'response.create',
      response: {
        instructions: buildOpenAICallContinuationInstructions(monitorState, entry),
      },
    }));
    logOpenAIRealtimeTrace(getOpenAIRealtimeTracePayload({
      actionId,
      monitorState,
      type: 'backend.response_create',
      decision: 'substantive_continuation',
      text: entry.text,
    }));
    broadcastCallerLiveEvent(actionId, {
      type: 'callee.response.requested',
      role: 'assistant',
      status: VOICE_CALL_STATUSES.ANSWERED,
    });
  } catch (_error) {
    // The realtime session may close between transcription completion and response creation.
  }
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

function extractOpenAIFunctionCalls(event, toolName = '') {
  const targetName = normalizeText(toolName);
  const response = asPlainObject(event && event.response);
  const output = Array.isArray(response.output) ? response.output : [];
  return output
    .map((item) => asPlainObject(item))
    .filter((item) =>
      normalizeText(item.type) === 'function_call' &&
      (!targetName || normalizeText(item.name) === targetName),
    )
    .map((item) => ({
      callId: normalizeText(item.call_id || item.callId || item.id),
      name: normalizeText(item.name),
      arguments: safeJsonParse(item.arguments) || {},
    }))
    .filter((item) => item.callId && item.name);
}

function maskPhoneLast4(phoneNumber) {
  const normalized = normalizePhoneNumber(phoneNumber);
  return normalized ? normalized.slice(-4) : '';
}

async function getVerifiedHandoffPhoneForUser(userId) {
  const normalizedUserId = normalizeText(userId);
  if (!normalizedUserId) return null;
  const user = await AppUsers.findOneAsync({ _id: normalizedUserId });
  const handoff = asPlainObject(user && user.handoffPhone);
  const phoneNumber = normalizePhoneNumber(handoff.phoneNumber);
  if (!phoneNumber || handoff.verified !== true || !isValidE164(phoneNumber)) return null;
  return {
    userId: normalizedUserId,
    phoneNumber,
    last4: maskPhoneLast4(phoneNumber),
  };
}

async function transferTelnyxCallToUser({
  channel,
  settings,
  actionId,
  record,
  reason,
  priority,
} = {}) {
  const sourceRecord = asPlainObject(record);
  const ownerUserId = normalizeText(sourceRecord.ownerUserId || sourceRecord.userId);
  const handoffPhone = await getVerifiedHandoffPhoneForUser(ownerUserId);
  if (!handoffPhone) {
    throw new Error('Verified handoff phone is not configured');
  }
  if (normalizeProvider(settings && settings.provider) !== VOICE_PROVIDER_IDS.TELNYX) {
    throw new Error('Human transfer is currently supported only for Telnyx calls');
  }
  const callControlId = normalizeText(sourceRecord.telnyxCallControlId);
  if (!callControlId) {
    throw new Error('Telnyx call control id is missing');
  }

  const commandId = `${normalizeText(sourceRecord.jobId || actionId) || 'voice-transfer'}-handoff`;
  const payload = await callTelnyxApi(
    settings,
    `/calls/${encodeURIComponent(callControlId)}/actions/transfer`,
    {
      to: handoffPhone.phoneNumber,
      from: settings.fromNumber,
      command_id: commandId,
      client_state: buildTelnyxClientState(actionId, sourceRecord.jobId),
      webhook_url: buildStatusCallbackUrl(settings, actionId),
    },
  );
  const eventDoc = await insertVoiceEvent(channel, {
    event: 'voice.call.transferred',
    messageId: normalizeText(sourceRecord.callId || callControlId),
    threadId: normalizeText(sourceRecord.callId || callControlId),
    status: VOICE_CALL_STATUSES.TRANSFERRED,
    summary: reason,
    provider: VOICE_PROVIDER_IDS.TELNYX,
    data: {
      actionId,
      jobId: normalizeText(sourceRecord.jobId),
      reason: normalizeText(reason),
      priority: normalizeText(priority) || 'normal',
      targetUserId: handoffPhone.userId,
      targetPhoneLast4: handoffPhone.last4,
      telnyxCallControlId: callControlId,
      payload: asPlainObject(payload && payload.data ? payload.data : payload),
    },
  });
  const handoff = {
    requested: true,
    reason: normalizeText(reason),
    priority: normalizeText(priority) || 'normal',
    targetUserId: handoffPhone.userId,
    targetPhoneLast4: handoffPhone.last4,
    transferredAt: new Date().toISOString(),
  };
  const systemEvent = buildVoiceCallSystemEvent(
    'transfer_to_user',
    normalizeText(reason) || 'Call transferred to a verified user phone.',
    {
      priority: handoff.priority,
      targetUserId: handoff.targetUserId,
      targetPhoneLast4: handoff.targetPhoneLast4,
    },
  );
  if (actionId) {
    await VoiceFormulaState.updateAsync(actionId, {
      $set: {
        status: VOICE_CALL_STATUSES.TRANSFERRED,
        computedValue: VOICE_CALL_STATUSES.TRANSFERRED,
        displayValue: VOICE_CALL_STATUSES.TRANSFERRED,
        record: appendVoiceCallSystemEventToRecord({
          ...sourceRecord,
          status: VOICE_CALL_STATUSES.TRANSFERRED,
          outcome: VOICE_OUTCOMES.TRANSFERRED_TO_USER,
          summary: normalizeText(reason) || 'Call transferred to a verified user phone.',
          handoff,
          eventsViewUrl: eventDoc && eventDoc._id ? `/channel-events/${eventDoc._id}` : sourceRecord.eventsViewUrl,
        }, systemEvent),
      },
    });
  }
  return {
    ok: true,
    status: VOICE_CALL_STATUSES.TRANSFERRED,
    handoff,
  };
}

async function endTelnyxCallFromOpenAI({
  channel,
  settings,
  actionId,
  record,
  reason,
  outcome,
} = {}) {
  const sourceRecord = asPlainObject(record);
  if (normalizeProvider(settings && settings.provider) !== VOICE_PROVIDER_IDS.TELNYX) {
    throw new Error('OpenAI-controlled call ending is currently supported only for Telnyx calls');
  }
  const phoneCallControlId = normalizeText(sourceRecord.telnyxCallControlId);
  if (!phoneCallControlId) {
    throw new Error('Telnyx call control id is missing');
  }
  const jobId = normalizeText(sourceRecord.jobId || actionId);
  const commandId = `${jobId || 'voice-end'}-end`;
  const hangupPayload = await callTelnyxApi(
    settings,
    `/calls/${encodeURIComponent(phoneCallControlId)}/actions/hangup`,
    {
      command_id: commandId,
      client_state: buildTelnyxClientState(actionId, sourceRecord.jobId),
    },
  );
  const openAiCallControlId = normalizeText(sourceRecord.telnyxOpenAiCallControlId);
  let openAiHangupPayload = null;
  if (openAiCallControlId && openAiCallControlId !== phoneCallControlId) {
    try {
      openAiHangupPayload = await callTelnyxApi(
        settings,
        `/calls/${encodeURIComponent(openAiCallControlId)}/actions/hangup`,
        {
          command_id: `${commandId}-openai`,
          client_state: buildTelnyxClientState(actionId, sourceRecord.jobId),
        },
      );
    } catch (error) {
      openAiHangupPayload = { error: formatNestedError(error) };
    }
  }
  const normalizedOutcome = normalizeText(outcome) || normalizeText(sourceRecord.outcome) || VOICE_OUTCOMES.COMPLETED;
  const endedAt = new Date().toISOString();
  const eventDoc = await insertVoiceEvent(channel, {
    event: 'voice.call.ended_by_openai',
    messageId: normalizeText(sourceRecord.callId || phoneCallControlId),
    threadId: normalizeText(sourceRecord.callId || phoneCallControlId),
    status: CHANNEL_DELIVERY_STATUSES.COMPLETED,
    summary: reason,
    provider: VOICE_PROVIDER_IDS.TELNYX,
    data: {
      actionId,
      jobId,
      reason: normalizeText(reason),
      outcome: normalizedOutcome,
      telnyxCallControlId: phoneCallControlId,
      telnyxOpenAiCallControlId: openAiCallControlId,
      payload: asPlainObject(hangupPayload && hangupPayload.data ? hangupPayload.data : hangupPayload),
      openAiPayload: asPlainObject(openAiHangupPayload && openAiHangupPayload.data
        ? openAiHangupPayload.data
        : openAiHangupPayload),
    },
  });
  const endCall = {
    requested: true,
    reason: normalizeText(reason),
    outcome: normalizedOutcome,
    endedAt,
    provider: VOICE_PROVIDER_IDS.TELNYX,
  };
  const systemEvent = buildVoiceCallSystemEvent(
    'end_call',
    normalizeText(reason) || 'Call ended by OpenAI tool.',
    {
      outcome: normalizedOutcome,
      provider: VOICE_PROVIDER_IDS.TELNYX,
    },
  );
  if (actionId) {
    await VoiceFormulaState.updateAsync(actionId, {
      $set: {
        status: CHANNEL_DELIVERY_STATUSES.COMPLETED,
        computedValue: normalizeText(reason) || 'Call completed',
        displayValue: normalizeText(reason) || 'Call completed',
        record: appendVoiceCallSystemEventToRecord({
          ...sourceRecord,
          status: CHANNEL_DELIVERY_STATUSES.COMPLETED,
          outcome: normalizedOutcome,
          summary: normalizeText(reason) || sourceRecord.summary || 'Call completed.',
          endCall,
          endedAt,
          eventsViewUrl: eventDoc && eventDoc._id ? `/channel-events/${eventDoc._id}` : sourceRecord.eventsViewUrl,
        }, systemEvent),
      },
    });
  }
  return {
    ok: true,
    status: CHANNEL_DELIVERY_STATUSES.COMPLETED,
    endCall,
  };
}

async function executeEndCallTool({ channel, settings, actionId, monitorState, args }) {
  const existing = actionId ? await VoiceFormulaState.findOneAsync(actionId) : null;
  const record = asPlainObject(existing && existing.record);
  const transfer = asPlainObject(monitorState && monitorState.transfer);
  if (transfer.ok === true && transfer.status === VOICE_CALL_STATUSES.TRANSFERRED) {
    return {
      ok: false,
      status: VOICE_TOOL_STATUSES.ALREADY_TRANSFERRED,
      error: 'Call was already transferred to a user',
    };
  }
  const reason = normalizeText(args && args.reason) || 'Call task completed.';
  const outcome = normalizeText(args && args.outcome) || normalizeText(monitorState.report && monitorState.report.outcome) || VOICE_OUTCOMES.COMPLETED;
  try {
    const result = await endTelnyxCallFromOpenAI({
      channel,
      settings,
      actionId,
      record,
      reason,
      outcome,
    });
    monitorState.endCall = result;
    return result;
  } catch (error) {
    const message = formatNestedError(error) || 'End call failed';
    monitorState.endCall = {
      ok: false,
      status: VOICE_TOOL_STATUSES.END_CALL_FAILED,
      error: message,
      reason,
      outcome,
    };
    const systemEvent = buildVoiceCallSystemEvent(VOICE_TOOL_STATUSES.END_CALL_FAILED, message, {
      reason,
      outcome,
    });
    await insertVoiceEvent(channel, {
      event: 'voice.call.end_failed',
      messageId: normalizeText(monitorState.callId),
      threadId: normalizeText(monitorState.callId),
      status: VOICE_TOOL_STATUSES.END_CALL_FAILED,
      summary: message,
      data: {
        actionId,
        callId: normalizeText(monitorState.callId),
        reason,
        outcome,
        error: message,
      },
    });
    await appendVoiceCallSystemEvent(actionId, systemEvent);
    return monitorState.endCall;
  }
}

async function executeTransferToUserTool({ channel, settings, actionId, monitorState, args }) {
  const existing = actionId ? await VoiceFormulaState.findOneAsync(actionId) : null;
  const record = asPlainObject(existing && existing.record);
  const reason = normalizeText(args && args.reason) || 'Human handoff requested.';
  const priority = normalizeText(args && args.priority) || 'normal';
  try {
    const result = await transferTelnyxCallToUser({
      channel,
      settings,
      actionId,
      record,
      reason,
      priority,
    });
    monitorState.transfer = result;
    return result;
  } catch (error) {
    const message = formatNestedError(error) || 'Transfer failed';
    monitorState.transfer = {
      ok: false,
      status: VOICE_TOOL_STATUSES.TRANSFER_FAILED,
      error: message,
      reason,
      priority,
    };
    await insertVoiceEvent(channel, {
      event: 'voice.call.transfer_failed',
      messageId: normalizeText(monitorState.callId),
      threadId: normalizeText(monitorState.callId),
      status: VOICE_TOOL_STATUSES.TRANSFER_FAILED,
      summary: message,
      data: {
        actionId,
        callId: normalizeText(monitorState.callId),
        reason,
        priority,
        error: message,
      },
    });
    return monitorState.transfer;
  }
}

function sendOpenAIToolResult(ws, toolCall, result) {
  if (!ws || typeof ws.send !== 'function' || !toolCall || !toolCall.callId) return;
  ws.send(JSON.stringify({
    type: 'conversation.item.create',
    item: {
      type: 'function_call_output',
      call_id: toolCall.callId,
      output: JSON.stringify(result || {}),
    },
  }));
  ws.send(JSON.stringify({
    type: 'response.create',
  }));
}

function buildVoiceCallRecordPatch(record, monitorState, report, finalStatus = '') {
  const normalizedReport = normalizeCallReport(report);
  const status = normalizeText(finalStatus) || normalizeText(record.status) || VOICE_CALL_STATUSES.COMPLETED;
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

async function finalizeOpenAICallMonitor({ channel, settings, actionId, monitorState, status = '' }) {
  const existing = actionId ? await VoiceFormulaState.findOneAsync(actionId) : null;
  const record = asPlainObject(existing && existing.record);
  const runtimeSettings =
    settings && typeof settings === 'object'
      ? settings
      : normalizeText(channel && channel.settings && channel.settings.provider)
        ? buildVoiceRuntimeSettings(asPlainObject(channel && channel.settings))
        : {};
  const transfer = asPlainObject(monitorState && monitorState.transfer);
  const transferHandoff = asPlainObject(transfer && transfer.handoff);
  const transferSucceeded = transfer.ok === true && transfer.status === VOICE_CALL_STATUSES.TRANSFERRED;
  const endCall = asPlainObject(monitorState && monitorState.endCall);
  const endCallResult = asPlainObject(endCall && endCall.endCall);
  const endCallSucceeded = endCall.ok === true && endCall.status === CHANNEL_DELIVERY_STATUSES.COMPLETED;
  const report =
    monitorState.report ||
    (transferSucceeded
      ? normalizeCallReport({
          outcome: VOICE_OUTCOMES.TRANSFERRED_TO_USER,
          summary: normalizeText(transferHandoff.reason) || 'Call transferred to a verified user phone.',
          answered: true,
          needsFollowup: true,
          result: {
            handoff: transferHandoff,
          },
        })
      : null) ||
    (endCallSucceeded
      ? normalizeCallReport({
          outcome: normalizeText(endCallResult.outcome) || VOICE_OUTCOMES.COMPLETED,
          summary: normalizeText(endCallResult.reason) || 'Call ended by OpenAI tool.',
          answered: true,
          needsFollowup: false,
          result: {
            endCall: endCallResult,
          },
        })
      : null) ||
    buildFallbackCallReport(record, monitorState, status || VOICE_CALL_STATUSES.COMPLETED);
  const nextStatus = normalizeText(status) ||
    (transferSucceeded ? VOICE_CALL_STATUSES.TRANSFERRED : VOICE_CALL_STATUSES.COMPLETED);
  let nextRecord = buildVoiceCallRecordPatch(record, monitorState, report, nextStatus);
  try {
    const recordings = await fetchTelnyxRecordingsForVoiceRecord(runtimeSettings, nextRecord);
    recordings.forEach((recording) => {
      nextRecord = mergeTelnyxRecordingIntoVoiceRecord(nextRecord, recording);
    });
  } catch (recordingError) {
    nextRecord = {
      ...nextRecord,
      recordingLookupError: formatNestedError(recordingError),
    };
  }
  nextRecord = withVoiceRecordingAccessToken(nextRecord);
  const displayValue = buildVoiceCallDisplayValue(runtimeSettings, nextRecord);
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
        computedValue: displayValue,
        displayValue,
        reportFinalizedAt: nextRecord.endedAt,
        record: {
          ...nextRecord,
          eventsViewUrl: eventDoc && eventDoc._id ? `/channel-events/${eventDoc._id}` : nextRecord.eventsViewUrl,
        },
      },
    });
    await updateVoiceFormulaRuntimeCell(actionId, {
      status: nextRecord.status,
      computedValue: displayValue,
      displayValue,
      recordingUrl: buildVoiceRecordingRouteUrl(runtimeSettings, nextRecord),
    });
  }
  return nextRecord;
}

async function handleOpenAIRealtimeEvent({ channel, actionId, monitorState, event }) {
  const type = normalizeText(event && event.type);
  if (!type) return;
  if (isOpenAIRealtimeTraceEvent(type)) {
    const tracePayload = getOpenAIRealtimeTracePayload({
      actionId,
      monitorState,
      type,
      event,
      decision: 'received',
    });
    logOpenAIRealtimeTrace(tracePayload);
    await insertOpenAIRealtimeTraceEvent(channel, tracePayload);
  }

  if (type === 'input_audio_buffer.speech_started') {
    monitorState.lastSpeechStartedAt = Date.now();
    monitorState.lastSpeechDurationMs = 0;
    scheduleOpenAICallSpeechInterrupt({ channel, actionId, monitorState });
  } else if (type === 'input_audio_buffer.speech_stopped') {
    monitorState.lastSpeechStoppedAt = Date.now();
    monitorState.lastSpeechDurationMs = Number(monitorState.lastSpeechStartedAt)
      ? Math.max(0, monitorState.lastSpeechStoppedAt - Number(monitorState.lastSpeechStartedAt))
      : 0;
    clearOpenAICallSpeechInterruptTimer(monitorState);
  } else if (type === 'conversation.item.input_audio_transcription.completed') {
    clearOpenAICallSpeechInterruptTimer(monitorState);
    clearOpenAICallNoTranscriptResumeTimer(monitorState);
    const entry = normalizeTranscriptEntry({
      role: 'callee',
      text: event.transcript,
      itemId: event.item_id,
    });
    if (entry) monitorState.transcript.push(entry);
    if (entry) {
      broadcastCallerLiveEvent(actionId, {
        type: 'transcript',
        role: 'callee',
        text: entry.text,
        status: VOICE_CALL_STATUSES.ANSWERED,
      });
      await requestOpenAICallResponseAfterCalleeTurn({ channel, actionId, monitorState, entry });
    }
  } else if (type === 'conversation.item.input_audio_transcription.segment') {
    const entry = normalizeTranscriptEntry({
      role: event.speaker || 'callee',
      text: event.text,
      itemId: event.item_id,
    });
    if (entry) monitorState.transcript.push(entry);
    if (entry) {
      broadcastCallerLiveEvent(actionId, {
        type: 'transcript',
        role: entry.role || 'callee',
        text: entry.text,
        status: VOICE_CALL_STATUSES.ANSWERED,
      });
    }
  } else if (type === 'response.output_audio_transcript.done') {
    const entry = normalizeTranscriptEntry({
      role: 'assistant',
      text: event.transcript,
      itemId: event.item_id,
      responseId: event.response_id,
    });
    if (entry) monitorState.transcript.push(entry);
    if (entry) {
      broadcastCallerLiveEvent(actionId, {
        type: 'transcript',
        role: 'assistant',
        text: entry.text,
        status: VOICE_CALL_STATUSES.ANSWERED,
      });
    }
  } else if (type === 'output_audio_buffer.cleared') {
    monitorState.lastOutputAudioClearedAt = Date.now();
  } else if (
    type === 'response.audio.delta' ||
    type === 'response.output_audio.delta'
  ) {
    const audio = normalizeText(event.delta || event.audio);
    if (audio) {
      broadcastCallerLiveEvent(actionId, {
        type: 'audio.delta',
        role: 'assistant',
        audio,
        format: normalizeText(event.format) || 'pcm16',
        sampleRate: Number(event.sample_rate || event.sampleRate || 24000),
      });
    }
  } else if (type === OPENAI_REALTIME_EVENT_TYPES.RESPONSE_DONE) {
    extractAssistantTranscriptFromResponseDone(event).forEach((item) => {
      const entry = normalizeTranscriptEntry(item);
      if (entry) monitorState.transcript.push(entry);
    });
    const response = asPlainObject(event.response);
    monitorState.usage = asPlainObject(response.usage);
    const report = extractSubmitCallReport(event);
    if (report) monitorState.report = report;
    const transferCalls = extractOpenAIFunctionCalls(event, TRANSFER_TOOL_NAME);
    for (let index = 0; index < transferCalls.length; index += 1) {
      const toolResult = await executeTransferToUserTool({
        channel,
        settings: monitorState.settings,
        actionId,
        monitorState,
        args: transferCalls[index].arguments,
      });
      sendOpenAIToolResult(monitorState.ws, transferCalls[index], toolResult);
    }
    const endCalls = extractOpenAIFunctionCalls(event, END_CALL_TOOL_NAME);
    for (let index = 0; index < endCalls.length; index += 1) {
      const toolResult = await executeEndCallTool({
        channel,
        settings: monitorState.settings,
        actionId,
        monitorState,
        args: endCalls[index].arguments,
      });
      sendOpenAIToolResult(monitorState.ws, endCalls[index], toolResult);
    }
  } else if (type === OPENAI_REALTIME_EVENT_TYPES.ERROR) {
    monitorState.errors.push(asPlainObject(event.error || event));
    broadcastCallerLiveEvent(actionId, {
      type: 'error',
      text: normalizeText(event && event.error && event.error.message) || 'OpenAI realtime error',
      status: VOICE_CALL_STATUSES.FAILED,
    });
  }

  if (
    type.endsWith('.done') ||
    type === OPENAI_REALTIME_EVENT_TYPES.RESPONSE_DONE ||
    type === OPENAI_REALTIME_EVENT_TYPES.ERROR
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

function clearOpenAICallSpeechInterruptTimer(monitorState) {
  if (!monitorState || !monitorState.speechInterruptTimer) return;
  clearTimeout(monitorState.speechInterruptTimer);
  monitorState.speechInterruptTimer = null;
  logOpenAIRealtimeTrace(getOpenAIRealtimeTracePayload({
    monitorState,
    type: 'backend.speech_interrupt_timer.cleared',
    decision: 'cleared',
  }));
}

function clearOpenAICallNoTranscriptResumeTimer(monitorState) {
  if (!monitorState || !monitorState.noTranscriptResumeTimer) return;
  clearTimeout(monitorState.noTranscriptResumeTimer);
  monitorState.noTranscriptResumeTimer = null;
  logOpenAIRealtimeTrace(getOpenAIRealtimeTracePayload({
    monitorState,
    type: 'backend.no_transcript_resume_timer.cleared',
    decision: 'cleared',
  }));
}

function scheduleOpenAICallNoTranscriptResume({ channel, actionId, monitorState } = {}) {
  if (!monitorState || monitorState.closed) return;
  if (OPENAI_CALL_INTERRUPTED_NO_TRANSCRIPT_RESUME_MS <= 0) return;
  clearOpenAICallNoTranscriptResumeTimer(monitorState);
  monitorState.noTranscriptResumeTimer = setTimeout(() => {
    monitorState.noTranscriptResumeTimer = null;
    if (monitorState.closed) return;
    logOpenAIRealtimeTrace(getOpenAIRealtimeTracePayload({
      actionId,
      monitorState,
      type: 'backend.no_transcript_resume_timer.fired',
      decision: 'filler_resume_fallback',
    }));
    requestOpenAICallFillerResume({
      channel,
      actionId,
      monitorState,
      entry: { role: 'callee', text: '' },
    });
  }, OPENAI_CALL_INTERRUPTED_NO_TRANSCRIPT_RESUME_MS);
  if (typeof monitorState.noTranscriptResumeTimer.unref === 'function') {
    monitorState.noTranscriptResumeTimer.unref();
  }
}

function scheduleOpenAICallSpeechInterrupt({ channel, actionId, monitorState } = {}) {
  if (!monitorState || monitorState.closed) return;
  clearOpenAICallSpeechInterruptTimer(monitorState);
  logOpenAIRealtimeTrace(getOpenAIRealtimeTracePayload({
    actionId,
    monitorState,
    type: 'backend.speech_interrupt_timer.scheduled',
    decision: `wait_${OPENAI_CALL_SPEECH_INTERRUPT_GRACE_MS}ms`,
  }));
  monitorState.speechInterruptTimer = setTimeout(() => {
    monitorState.speechInterruptTimer = null;
    if (monitorState.closed) return;
    const ws = monitorState.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      logOpenAIRealtimeTrace(getOpenAIRealtimeTracePayload({
        actionId,
        monitorState,
        type: 'backend.response_cancel',
        decision: 'speech_interrupt_timer',
      }));
      void insertOpenAIRealtimeTraceEvent(channel, getOpenAIRealtimeTracePayload({
        actionId,
        monitorState,
        type: 'backend.response_cancel',
        decision: 'speech_interrupt_timer',
      }));
      ws.send(JSON.stringify({ type: 'response.cancel' }));
      monitorState.speechInterruptCount = (Number(monitorState.speechInterruptCount) || 0) + 1;
      monitorState.lastSpeechInterruptAt = Date.now();
      monitorState.lastSpeechInterruptReason = 'timer';
      scheduleOpenAICallNoTranscriptResume({ channel, actionId, monitorState });
      broadcastCallerLiveEvent(actionId, {
        type: 'callee.speech.interrupt',
        role: 'callee',
        status: VOICE_CALL_STATUSES.ANSWERED,
        text: 'Callee speech detected; assistant paused.',
      });
    } catch (_error) {
      // The realtime session may not have an active response.
    }
  }, OPENAI_CALL_SPEECH_INTERRUPT_GRACE_MS);
  if (typeof monitorState.speechInterruptTimer.unref === 'function') {
    monitorState.speechInterruptTimer.unref();
  }
}

export function startOpenAICallMonitor({
  channel,
  settings,
  callId,
  actionId,
  record,
  WebSocketClass = WebSocket,
} = {}) {
  const normalizedCallId = normalizeText(callId);
  const normalizedActionId = normalizeText(actionId);
  if (!isVoiceCallFeatureEnabled()) return null;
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
    transfer: null,
    endCall: null,
    record: asPlainObject(record),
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
  monitorState.ws = ws;
  monitorState.settings = settings;
  monitorState.actionId = normalizedActionId;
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
    clearOpenAICallSpeechInterruptTimer(monitorState);
    clearOpenAICallNoTranscriptResumeTimer(monitorState);
    await monitorState.pending.catch(() => {});
    const transfer = asPlainObject(monitorState.transfer);
    const endCall = asPlainObject(monitorState.endCall);
    const finalStatus =
      normalizeText(status) ||
      (transfer.ok === true && transfer.status === VOICE_CALL_STATUSES.TRANSFERRED
        ? VOICE_CALL_STATUSES.TRANSFERRED
        : endCall.ok === true && endCall.status === CHANNEL_DELIVERY_STATUSES.COMPLETED
          ? VOICE_CALL_STATUSES.COMPLETED
          : monitorState.report
          ? VOICE_CALL_STATUSES.COMPLETED
          : VOICE_CALL_STATUSES.HUNG_UP);
    clearTimeout(closeTimer);
    ACTIVE_OPENAI_CALL_MONITORS.delete(normalizedCallId);
    await finalizeOpenAICallMonitor({
      channel,
      settings,
      actionId: normalizedActionId,
      monitorState,
      status: finalStatus,
    });
  };

  ws.on('open', () => {
    broadcastCallerLiveEvent(normalizedActionId, {
      type: 'live.ready',
      status: VOICE_CALL_STATUSES.ANSWERED,
      text: 'OpenAI realtime monitor connected.',
    });
    ws.send(JSON.stringify({
      type: 'session.update',
      session: {
        type: 'realtime',
        audio: {
          input: {
            turn_detection: buildOpenAICallTurnDetection(),
          },
        },
      },
    }));
    ws.send(JSON.stringify({
      type: 'response.create',
      response: {
        instructions: buildOpenAICallStartupInstructions(settings, monitorState.record),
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
    broadcastCallerLiveEvent(normalizedActionId, {
      type: 'live.closed',
      status: VOICE_CALL_STATUSES.HUNG_UP,
      text: 'OpenAI realtime monitor closed.',
    });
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

async function findPendingOpenAICallState(provider = '') {
  const normalizedProvider = normalizeProvider(provider);
  const candidates = await VoiceFormulaState.find(
    {
      status: { $in: [VOICE_CALL_STATUSES.CALLING, VOICE_CALL_STATUSES.QUEUED, VOICE_CALL_STATUSES.STARTING] },
      ...(normalizedProvider ? { 'record.provider': normalizedProvider } : {}),
    },
    { sort: { updatedAt: -1 }, limit: 5 },
  ).fetchAsync();
  const now = Date.now();
  const fresh = candidates.filter((state) => {
    const record = asPlainObject(state && state.record);
    const startedAt = new Date(normalizeText(record.startedAt));
    return (
      [VOICE_PROVIDER_IDS.ZADARMA, VOICE_PROVIDER_IDS.TELNYX].includes(normalizeProvider(record.provider)) &&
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
  const decodedUserToUserValue = decodeSipActionToken(getSipHeaderValue(payload, 'User-to-User'));
  const decodedSessionValue = decodeSipActionToken(getSipHeaderValue(payload, 'x-sessionid'));
  const headerJobId = firstNonEmpty(
    getSipHeaderValue(payload, 'x-metacells-job-id'),
    normalizeText(decodedTokenValue).startsWith('voice-job-') ? decodedTokenValue : '',
    normalizeText(decodedUserToUserValue).startsWith('voice-job-') ? decodedUserToUserValue : '',
    normalizeText(decodedSessionValue).startsWith('voice-job-') ? decodedSessionValue : '',
    getSipHeaderValue(payload, 'x-sessionid'),
  );
  const headerActionId = firstNonEmpty(
    getSipHeaderValue(payload, 'x-metacells-action-id'),
    normalizeText(decodedTokenValue).startsWith('voice:') ? decodedTokenValue : '',
    normalizeText(decodedUserToUserValue).startsWith('voice:') ? decodedUserToUserValue : '',
  );
  if (normalizeText(payload.type) !== 'realtime.call.incoming') {
    return { ok: true, ignored: true };
  }
  if (!isVoiceCallFeatureEnabled()) {
    return { ok: true, ignored: true, reason: 'voice_calls_disabled' };
  }

  const existingState = (
    (headerJobId ? await findVoiceFormulaStateByJobId(headerJobId) : null) ||
    (headerActionId ? await VoiceFormulaState.findOneAsync(headerActionId) : null) ||
    (await findPendingOpenAICallState())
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
    status: VOICE_CALL_STATUSES.ACCEPTED,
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
        status: VOICE_CALL_STATUSES.ACCEPTED,
        computedValue: VOICE_CALL_STATUSES.ACCEPTED,
        displayValue: VOICE_CALL_STATUSES.ACCEPTED,
        openaiCallId: callId,
        openaiMonitorStatus: VOICE_CALL_STATUSES.STARTING,
        record: {
          ...existingRecord,
          jobId: jobId || existingRecord.jobId,
          openaiCallId: callId,
          status: VOICE_CALL_STATUSES.ACCEPTED,
          outcome: VOICE_CALL_STATUSES.ACCEPTED,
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
    record: {
      ...existingRecord,
      jobId: jobId || existingRecord.jobId,
      openaiCallId: callId,
      task: existingRecord.task,
    },
  });

  return { ok: true, callId, ...(jobId ? { jobId } : {}) };
}

async function resolveVoiceFormulaInvocation(source) {
  const input = asPlainObject(source);
  const kind = normalizeText(input.kind).toLowerCase();
  const channelLabel = normalizeText(input.channelLabel || CONNECTOR_IDS.VOICE);
  const _id = buildStateId(input);

  if (!kind) {
    return buildFailedFormulaResult({
      error: 'Voice formula invocation is missing kind',
    });
  }

  try {
    const preflightState =
      kind === 'call' ? asPlainObject(await VoiceFormulaState.findOneAsync(_id)) : {};
    if (kind === 'call') {
      if (!isTerminalVoiceCallState(preflightState) && !isVoiceCallFeatureEnabled()) {
        const disabledResult = buildVoiceCallsDisabledResult();
        await saveVoiceFormulaState(_id, {
          kind,
          channelId: '',
          channelLabel,
          requestSignature: '',
          status: disabledResult.displayValue,
          computedValue: disabledResult.computedValue,
          displayValue: disabledResult.displayValue,
          error: disabledResult.error,
          record: disabledResult.record,
        });
        return disabledResult;
      }
    }

    const settingsContext = await getChannelSettingsContextFromSource(input);
    const ownerUserId = normalizeText(settingsContext && settingsContext.userId);
    const callInput = ownerUserId ? { ...input, ownerUserId } : input;
    const { channel, settings } = await resolveVoiceChannelContext(
      channelLabel,
      settingsContext,
    );
    const runtimeSettings = buildVoiceRuntimeSettings(settings);
    const requestSignature = buildVoiceFormulaRequestSignature({
      ...input,
      channelId: normalizeText(channel && channel.id),
    });

    return await withVoiceFormulaActionLock(_id, async () => {
      const state = asPlainObject(await VoiceFormulaState.findOneAsync(_id));
      if (kind === 'call' && isTerminalVoiceCallState(state)) {
        return buildResolvedVoiceCallStateResult(runtimeSettings, state);
      }

    if (
      normalizeText(state.status) &&
      (
        normalizeText(state.requestSignature) === requestSignature ||
        isSameVoiceCallInvocationState(state, input)
      )
    ) {
      if (normalizeText(state.status) === 'blocked_by_active_call') {
        const activeState = await findActiveVoiceCallState(input, _id);
        if (activeState) {
          const blockedResult = buildBlockedByActiveCallResult(activeState);
          await saveVoiceFormulaState(_id, {
            kind,
            channelId: normalizeText(channel && channel.id),
            channelLabel: normalizeText(channel && channel.label),
            requestSignature,
            status: blockedResult.displayValue,
            computedValue: blockedResult.computedValue,
            displayValue: blockedResult.displayValue,
            record: blockedResult.record,
          });
          return blockedResult;
        }
      } else {
        const refreshedState = normalizeProvider(runtimeSettings.provider) === VOICE_PROVIDER_IDS.ZADARMA
        ? await refreshZadarmaCallingState({
            channel,
            settings: runtimeSettings,
            actionId: _id,
            state,
          })
        : state;
        const resolvedState = refreshedState || state;
        return buildResolvedFormulaResult({
          computedValue: normalizeText(resolvedState.computedValue || resolvedState.status),
          displayValue: normalizeText(resolvedState.displayValue || resolvedState.status),
          record: asPlainObject(resolvedState.record),
        });
      }
    }

    if (kind === 'sms') {
      try {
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
          error: '',
          record: result.record,
        });
        return result;
      } catch (error) {
        const failedResult = buildFailedSmsResult(channel, runtimeSettings, input, error);
        await saveVoiceFormulaState(_id, {
          kind,
          channelId: normalizeText(channel && channel.id),
          channelLabel: normalizeText(channel && channel.label),
          requestSignature,
          status: failedResult.displayValue,
          computedValue: failedResult.computedValue,
          displayValue: failedResult.displayValue,
          error: failedResult.error,
          record: failedResult.record,
        });
        return failedResult;
      }
    }

    if (kind === 'call') {
      return await withVoiceFormulaActionLock(buildVoiceCallLaunchLockId(input), async () => {
        const activeState = await findActiveVoiceCallState(input, _id);
        if (activeState) {
          const blockedResult = buildBlockedByActiveCallResult(activeState);
          await saveVoiceFormulaState(_id, {
            kind,
            channelId: normalizeText(channel && channel.id),
            channelLabel: normalizeText(channel && channel.label),
            requestSignature,
            status: blockedResult.displayValue,
            computedValue: blockedResult.computedValue,
            displayValue: blockedResult.displayValue,
            record: blockedResult.record,
          });
          return blockedResult;
        }

        const jobId = buildVoiceCallJobId();
        const startingResult = buildStartingCallResult(channel, runtimeSettings, callInput, jobId);
        await saveVoiceFormulaState(_id, {
          kind,
          channelId: normalizeText(channel && channel.id),
          channelLabel: normalizeText(channel && channel.label),
          requestSignature,
          status: startingResult.displayValue,
          computedValue: startingResult.computedValue,
          displayValue: startingResult.displayValue,
          record: startingResult.record,
        });

        try {
          const { payload, eventDoc } = await startCall({
            channel,
            settings: runtimeSettings,
            to: callInput.phone || callInput.to,
            task: callInput.task,
            actionId: _id,
            jobId,
            callerLive: callInput.callerLive === true || callInput.joinLive === true,
          });
          const result = buildResolvedCallResult(channel, runtimeSettings, callInput, payload, eventDoc);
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
        } catch (error) {
          const failedResult = buildFailedCallResult(channel, runtimeSettings, callInput, jobId, error);
          await saveVoiceFormulaState(_id, {
            kind,
            channelId: normalizeText(channel && channel.id),
            channelLabel: normalizeText(channel && channel.label),
            requestSignature,
            status: failedResult.displayValue,
            computedValue: failedResult.computedValue,
            displayValue: failedResult.displayValue,
            error: failedResult.error,
            record: failedResult.record,
          });
          return failedResult;
        }
      });
    }

    throw new Error(`Unsupported voice formula kind: ${kind}`);
    });
  } catch (error) {
    return buildFailedFormulaResult({
      error: formatNestedError(error) || 'Voice formula failed',
    });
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

function buildEd25519PublicKey(publicKey) {
  const text = normalizeText(publicKey);
  if (!text) return null;
  if (text.includes('BEGIN PUBLIC KEY')) {
    return crypto.createPublicKey(text);
  }
  const raw = Buffer.from(text, 'base64');
  if (raw.length === 32) {
    const spkiPrefix = Buffer.from('302a300506032b6570032100', 'hex');
    return crypto.createPublicKey({
      key: Buffer.concat([spkiPrefix, raw]),
      format: 'der',
      type: 'spki',
    });
  }
  return crypto.createPublicKey({
    key: raw,
    format: 'der',
    type: 'spki',
  });
}

export function validateTelnyxWebhookSignature({
  rawBody,
  signature,
  timestamp,
  publicKey,
  toleranceSeconds = 300,
}) {
  const provided = normalizeText(signature);
  const signedAt = Number.parseInt(timestamp, 10);
  if (!provided || !Number.isFinite(signedAt) || !normalizeText(publicKey)) return false;
  if (
    toleranceSeconds > 0 &&
    Math.abs((Date.now() / 1000) - signedAt) > toleranceSeconds
  ) {
    return false;
  }
  try {
    return crypto.verify(
      null,
      Buffer.from(`${signedAt}|${String(rawBody || '')}`),
      buildEd25519PublicKey(publicKey),
      Buffer.from(provided, 'base64'),
    );
  } catch (_error) {
    return false;
  }
}

function normalizeZadarmaCallStatus(payload = {}) {
  const source = asPlainObject(payload);
  const event = normalizeText(source.event).toUpperCase();
  const disposition = normalizeText(source.disposition).toLowerCase().replace(/\s+/g, '_');
  if (disposition) {
    if (disposition === VOICE_CALL_STATUSES.ANSWERED) return VOICE_CALL_STATUSES.COMPLETED;
    if (disposition === VOICE_CALL_STATUSES.NO_ANSWER) return VOICE_CALL_STATUSES.NO_ANSWER;
    if (disposition === 'call_failed') return VOICE_CALL_STATUSES.FAILED;
    return disposition;
  }
  if (event === 'NOTIFY_OUT_START') return VOICE_CALL_STATUSES.RINGING;
  if (event === 'NOTIFY_ANSWER') return VOICE_CALL_STATUSES.ANSWERED;
  if (event === 'NOTIFY_OUT_END') return VOICE_CALL_STATUSES.COMPLETED;
  return normalizeText(source.status) || VOICE_CALL_STATUSES.STATUS;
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
    provider: VOICE_PROVIDER_IDS.ZADARMA,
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
        summary: status === VOICE_CALL_STATUSES.COMPLETED ? 'Call completed' : `Call ${status}`,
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
      status: VOICE_CALL_STATUSES.STATUS_UNKNOWN,
      computedValue: VOICE_CALL_STATUSES.STATUS_UNKNOWN,
      displayValue: VOICE_CALL_STATUSES.STATUS_UNKNOWN,
      record: {
        ...record,
        status: VOICE_CALL_STATUSES.STATUS_UNKNOWN,
        outcome: VOICE_CALL_STATUSES.STATUS_UNKNOWN,
        summary: 'Call status unknown',
        endedAt: new Date().toISOString(),
      },
    },
  });
  return VoiceFormulaState.findOneAsync(normalizedActionId);
}

async function refreshZadarmaCallingState({ channel, settings, actionId, state }) {
  const currentStatus = normalizeText(state && state.status);
  if (!VOICE_ACTIVE_CALL_STATUSES.includes(currentStatus)) return state;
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
      if (!existing || !VOICE_ACTIVE_CALL_STATUSES.includes(currentStatus)) return;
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
      preferChannel: (candidate) => normalizeProvider(candidate && candidate.settings && candidate.settings.provider) === VOICE_PROVIDER_IDS.ZADARMA,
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
    provider: VOICE_PROVIDER_IDS.ZADARMA,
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
        [
          VOICE_CALL_STATUSES.COMPLETED,
          VOICE_CALL_STATUSES.BUSY,
          VOICE_CALL_STATUSES.CANCEL,
          VOICE_CALL_STATUSES.NO_ANSWER,
          VOICE_CALL_STATUSES.FAILED,
        ].includes(status);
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

function decodeTelnyxClientState(value) {
  const text = normalizeText(value);
  if (!text) return {};
  try {
    return asPlainObject(JSON.parse(Buffer.from(text, 'base64').toString('utf8')));
  } catch (_error) {
    return {};
  }
}

function normalizeTelnyxCallStatus(eventType, payload = {}) {
  const event = normalizeText(eventType).toLowerCase();
  const state = normalizeText(payload.state).toLowerCase();
  if (event === 'call.answered') return VOICE_CALL_STATUSES.ANSWERED;
  if (event === 'call.hangup') {
    const cause = normalizeText(payload.hangup_cause).toLowerCase();
    if (cause.includes(VOICE_CALL_STATUSES.NO_ANSWER)) return VOICE_CALL_STATUSES.NO_ANSWER;
    if (cause.includes(VOICE_CALL_STATUSES.BUSY)) return VOICE_CALL_STATUSES.BUSY;
    if (cause.includes(VOICE_CALL_STATUSES.FAILED)) return VOICE_CALL_STATUSES.FAILED;
    return VOICE_CALL_STATUSES.COMPLETED;
  }
  if (event === 'call.initiated') return state || VOICE_CALL_STATUSES.INITIATED;
  if (event === 'call.bridged') return VOICE_CALL_STATUSES.BRIDGED;
  return state || event.replace(/^call\./, '') || VOICE_CALL_STATUSES.STATUS;
}

function normalizeTelnyxMessageStatus(eventType, payload = {}) {
  const event = normalizeText(eventType).toLowerCase();
  const recipients = Array.isArray(payload.to) ? payload.to : [];
  const recipient = recipients.length ? asPlainObject(recipients[0]) : {};
  const providerStatus = normalizeText(recipient.status || payload.status).toLowerCase();
  if (providerStatus) return providerStatus;
  if (event === 'message.delivered') return VOICE_SMS_STATUSES.DELIVERED;
  if (event === 'message.sent') return VOICE_SMS_STATUSES.SENT;
  if (event === 'message.delivery_failed' || event === 'message.failed') return VOICE_SMS_STATUSES.FAILED;
  return event.replace(/^message\./, '') || VOICE_SMS_STATUSES.STATUS;
}

function normalizeTelnyxMessageAddress(value) {
  if (Array.isArray(value)) {
    const first = value.length ? asPlainObject(value[0]) : {};
    return normalizePhoneNumber(first.phone_number || first.phoneNumber || first.address || first);
  }
  const source = asPlainObject(value);
  return normalizePhoneNumber(source.phone_number || source.phoneNumber || source.address || value);
}

export async function processTelnyxStatusWebhook(req) {
  if (!isVoiceCallFeatureEnabled()) {
    return { ok: true, ignored: true, reason: 'voice_calls_disabled' };
  }
  const rawBody = getRawBodyText(req);
  const payload = getRequestPayload(req);
  const data = asPlainObject(payload.data);
  const eventPayload = asPlainObject(data.payload);
  const eventType = normalizeText(data.event_type);
  const eventTypeLower = eventType.toLowerCase();
  const isMessageEvent = eventType.toLowerCase().startsWith('message.');
  const messageId = normalizeText(eventPayload.id || eventPayload.message_id || eventPayload.messageId);
  const clientState = decodeTelnyxClientState(eventPayload.client_state);
  let actionId = firstNonEmpty(
    req && req.query && req.query.actionId,
    clientState.actionId,
  );
  let existingState = actionId ? await VoiceFormulaState.findOneAsync(actionId) : null;
  if (!existingState && isMessageEvent && messageId) {
    existingState = await VoiceFormulaState.findOneAsync({ 'record.messageId': messageId });
    actionId = normalizeText(existingState && existingState._id) || actionId;
  }
  const callId = firstNonEmpty(
    eventPayload.call_leg_id,
    eventPayload.call_control_id,
    eventPayload.call_session_id,
  );
  if (!existingState && callId) {
    existingState =
      (await VoiceFormulaState.findOneAsync({ 'record.callId': callId })) ||
      (await VoiceFormulaState.findOneAsync({ 'record.telnyxCallLegId': callId })) ||
      (await VoiceFormulaState.findOneAsync({ 'record.telnyxOpenAiCallLegId': callId }));
    actionId = normalizeText(existingState && existingState._id) || actionId;
  }
  const channelId = normalizeText(existingState && existingState.channelId);
  const channel =
    (channelId ? await findConfiguredChannelById(channelId) : null) ||
    (await findConfiguredOrSystemVoiceChannel({
      includeDisabled: false,
      preferChannel: (candidate) => normalizeProvider(candidate && candidate.settings && candidate.settings.provider) === VOICE_PROVIDER_IDS.TELNYX,
    }));
  if (!channel) throw new Error('Voice communication channel is not configured');
  const settings = buildVoiceRuntimeSettings(asPlainObject(channel.settings));
  if (
    settings.telnyxPublicKey &&
    !validateTelnyxWebhookSignature({
      rawBody,
      signature: req && req.get && req.get('telnyx-signature-ed25519'),
      timestamp: req && req.get && req.get('telnyx-timestamp'),
      publicKey: settings.telnyxPublicKey,
    })
  ) {
    const error = new Error('Invalid Telnyx webhook signature');
    error.statusCode = 401;
    throw error;
  }

  if (isMessageEvent) {
    const status = normalizeTelnyxMessageStatus(eventType, eventPayload);
    const fromNumber = normalizeTelnyxMessageAddress(eventPayload.from) || settings.smsFromNumber || settings.fromNumber;
    const toNumber = normalizeTelnyxMessageAddress(eventPayload.to);
    const eventDoc = await insertVoiceEvent(channel, {
      event: `voice.sms.telnyx.${eventType.replace(/^message\./, '') || status}`,
      messageId,
      threadId: messageId,
      from: fromNumber,
      to: toNumber,
      text: eventPayload.text,
      status,
      direction: firstNonEmpty(eventPayload.direction, 'outbound'),
      provider: VOICE_PROVIDER_IDS.TELNYX,
      data: {
        actionId,
        messageId,
        eventId: normalizeText(data.id),
        eventType,
        errors: eventPayload.errors || [],
      },
    });

    if (existingState && actionId) {
      const record = asPlainObject(existingState.record);
      const now = new Date().toISOString();
      await VoiceFormulaState.updateAsync(actionId, {
        $set: {
          status,
          computedValue: status || existingState.computedValue,
          displayValue: status || existingState.displayValue,
          record: {
            ...record,
            messageId: record.messageId || messageId,
            status: status || record.status,
            sentAt: status === VOICE_SMS_STATUSES.SENT
              ? now
              : record.sentAt || '',
            deliveredAt: status === VOICE_SMS_STATUSES.DELIVERED ? now : record.deliveredAt || '',
            failedAt: status === VOICE_SMS_STATUSES.FAILED ? now : record.failedAt || '',
            eventsViewUrl: eventDoc && eventDoc._id ? `/channel-events/${eventDoc._id}` : record.eventsViewUrl,
          },
        },
      });
      await updateVoiceFormulaRuntimeCell(actionId, {
        status,
        computedValue: status,
        displayValue: status,
      });
    }

    return { ok: true, eventId: normalizeText(eventDoc && eventDoc._id) };
  }

  const isRecordingSavedEvent =
    eventTypeLower === 'call.recording.saved' ||
    eventTypeLower === 'recording.saved' ||
    eventTypeLower === 'recording_saved';
  if (isRecordingSavedEvent) {
    const recording = normalizeTelnyxRecording(eventPayload);
    const eventDoc = await insertVoiceEvent(channel, {
      event: 'voice.call.telnyx.recording_saved',
      messageId: recording.id || callId,
      threadId: firstNonEmpty(eventPayload.call_session_id, callId, recording.id),
      from: firstNonEmpty(eventPayload.from, settings.fromNumber),
      to: eventPayload.to,
      status: VOICE_CALL_STATUSES.RECORDING_SAVED,
      direction: firstNonEmpty(eventPayload.direction, 'outbound'),
      provider: VOICE_PROVIDER_IDS.TELNYX,
      data: {
        actionId,
        jobId: firstNonEmpty(clientState.jobId),
        callId,
        eventId: normalizeText(data.id),
        eventType,
        recordingId: recording.id,
        callControlId: recording.callControlId,
        callLegId: recording.callLegId,
        hasDownloadUrl: !!recording.downloadUrl,
      },
    });
    if (existingState && actionId) {
      const record = withVoiceRecordingAccessToken(mergeTelnyxRecordingIntoVoiceRecord(
        asPlainObject(existingState.record),
        recording,
      ));
      const displayValue = buildVoiceCallDisplayValue(settings, record);
      await VoiceFormulaState.updateAsync(actionId, {
        $set: {
          status: normalizeText(existingState.status) || 'recording_saved',
          computedValue: displayValue,
          displayValue,
          record: {
            ...record,
            eventsViewUrl: eventDoc && eventDoc._id
              ? `/channel-events/${eventDoc._id}`
              : record.eventsViewUrl,
          },
        },
      });
      if (isTerminalVoiceCallState(existingState)) {
        await updateVoiceFormulaRuntimeCell(actionId, {
          status: normalizeText(existingState.status),
          computedValue: displayValue,
          displayValue,
          recordingUrl: buildVoiceRecordingRouteUrl(settings, record),
        });
      }
    }
    return { ok: true, eventId: normalizeText(eventDoc && eventDoc._id) };
  }

  const status = normalizeTelnyxCallStatus(eventType, eventPayload);
  const eventDoc = await insertVoiceEvent(channel, {
    event: `voice.call.telnyx.${eventType.replace(/^call\./, '') || status}`,
    messageId: callId,
    threadId: firstNonEmpty(eventPayload.call_session_id, callId),
    from: firstNonEmpty(eventPayload.from, settings.fromNumber),
    to: eventPayload.to,
    status,
    direction: firstNonEmpty(eventPayload.direction, 'outbound'),
    provider: VOICE_PROVIDER_IDS.TELNYX,
    data: {
      actionId,
      jobId: firstNonEmpty(clientState.jobId),
      callId,
      eventId: normalizeText(data.id),
      eventType,
      callControlId: normalizeText(eventPayload.call_control_id),
      hangupCause: normalizeText(eventPayload.hangup_cause),
      hangupSource: normalizeText(eventPayload.hangup_source),
    },
  });

  if (existingState && actionId) {
    const record = asPlainObject(existingState.record);
    const isEnded = eventType === 'call.hangup' ||
      [
        VOICE_CALL_STATUSES.COMPLETED,
        VOICE_CALL_STATUSES.BUSY,
        VOICE_CALL_STATUSES.NO_ANSWER,
        VOICE_CALL_STATUSES.FAILED,
      ].includes(status);
    const preserveTerminalResult = isTerminalVoiceCallState(existingState);
    const nextComputedValue = preserveTerminalResult
      ? normalizeText(existingState.computedValue || existingState.displayValue || record.summary || existingState.status)
      : status || existingState.computedValue;
    const nextDisplayValue = preserveTerminalResult
      ? normalizeText(existingState.displayValue || existingState.computedValue || record.summary || existingState.status)
      : status || existingState.displayValue;
    await VoiceFormulaState.updateAsync(actionId, {
      $set: {
        status: preserveTerminalResult ? normalizeText(existingState.status) : status,
        computedValue: nextComputedValue,
        displayValue: nextDisplayValue,
        record: {
          ...record,
          callId: record.callId || callId,
          status: preserveTerminalResult ? normalizeText(record.status || existingState.status) : status || record.status,
          outcome: preserveTerminalResult ? normalizeText(record.outcome || existingState.status) : status || record.outcome,
          endedAt: isEnded ? new Date().toISOString() : record.endedAt || '',
          durationSeconds: Number(eventPayload.call_duration) || record.durationSeconds || 0,
          telnyxCallControlId: normalizeText(eventPayload.call_control_id) || record.telnyxCallControlId,
          eventsViewUrl: eventDoc && eventDoc._id ? `/channel-events/${eventDoc._id}` : record.eventsViewUrl,
        },
      },
    });
    if (
      eventType === 'call.answered' &&
      settings.sipDestinationUri &&
      !normalizeText(record.telnyxOpenAiCallControlId)
    ) {
      try {
        await startTelnyxOpenAiBridge({
          channel,
          settings,
          existingState: await VoiceFormulaState.findOneAsync(actionId),
          actionId,
          eventPayload,
        });
      } catch (error) {
        const bridgeError = formatNestedError(error);
        const latest = await VoiceFormulaState.findOneAsync(actionId);
        const latestRecord = asPlainObject(latest && latest.record);
        const bridgeEventDoc = await insertVoiceEvent(channel, {
          event: 'voice.call.telnyx.openai_bridge_failed',
          messageId: callId,
          threadId: firstNonEmpty(eventPayload.call_session_id, callId),
          from: firstNonEmpty(eventPayload.from, settings.fromNumber),
          to: settings.sipDestinationUri,
          status: VOICE_CALL_STATUSES.BRIDGE_FAILED,
          direction: 'outbound',
          provider: VOICE_PROVIDER_IDS.TELNYX,
          summary: bridgeError,
          data: {
            actionId,
            jobId: firstNonEmpty(clientState.jobId, latestRecord.jobId),
            callId,
            error: bridgeError,
            callControlId: normalizeText(eventPayload.call_control_id),
          },
        });
        await VoiceFormulaState.updateAsync(actionId, {
          $set: {
            status: VOICE_CALL_STATUSES.BRIDGE_FAILED,
            computedValue: VOICE_CALL_STATUSES.BRIDGE_FAILED,
            displayValue: VOICE_CALL_STATUSES.BRIDGE_FAILED,
            record: {
              ...latestRecord,
              status: VOICE_CALL_STATUSES.BRIDGE_FAILED,
              outcome: VOICE_CALL_STATUSES.BRIDGE_FAILED,
              summary: bridgeError || 'Telnyx OpenAI bridge failed',
              eventsViewUrl: bridgeEventDoc && bridgeEventDoc._id
                ? `/channel-events/${bridgeEventDoc._id}`
                : latestRecord.eventsViewUrl,
            },
          },
        });
      }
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
              !isCall && status === VOICE_SMS_STATUSES.DELIVERED
                ? new Date().toISOString()
                : record.deliveredAt || '',
            endedAt:
              isCall && status === VOICE_CALL_STATUSES.COMPLETED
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

async function resolveVoiceRecordingRedirect(token) {
  const normalizedToken = normalizeText(token);
  if (!normalizedToken) return null;
  const state = await VoiceFormulaState.findOneAsync({
    'record.recordingAccessToken': normalizedToken,
  });
  if (!state) return null;
  const channelId = normalizeText(state.channelId);
  const channel =
    (channelId ? await findConfiguredChannelById(channelId) : null) ||
    (await findConfiguredOrSystemVoiceChannel({
      includeDisabled: false,
    }));
  if (!channel) throw new Error('Voice communication channel is not configured');
  const settings = buildVoiceRuntimeSettings(asPlainObject(channel.settings));
  const record = asPlainObject(state.record);
  let nextRecord = record;
  const refreshedRecording =
    (await fetchTelnyxRecordingById(settings, record.recordingId)) ||
    (await fetchTelnyxRecordingsForVoiceRecord(settings, record))[0] ||
    null;
  if (refreshedRecording) {
    nextRecord = {
      ...mergeTelnyxRecordingIntoVoiceRecord(record, refreshedRecording),
      recordingAccessToken: normalizedToken,
    };
    await VoiceFormulaState.updateAsync(state._id, {
      $set: {
        record: nextRecord,
      },
    });
  }
  const recordingUrl = normalizeText(
    (nextRecord.recording && nextRecord.recording.downloadUrl) ||
      nextRecord.recordingDownloadUrl ||
      nextRecord.recordingUrl,
  );
  return recordingUrl ? { url: recordingUrl, stateId: state._id } : null;
}

function getBearerTokenFromRequest(req) {
  const header = normalizeText(req && req.headers ? req.headers.authorization : '');
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? normalizeText(match[1]) : '';
}

function requireCallerApiAuth(req, res) {
  const expected = normalizeText(process.env.METACELLS_CALLER_API_TOKEN);
  if (!expected) {
    res.status(503).json({
      ok: false,
      error: 'Caller API is not configured.',
      errorType: 'caller-auth-not-configured',
    });
    return false;
  }
  if (!safeTokenEqual(getBearerTokenFromRequest(req), expected)) {
    res.status(401).set('WWW-Authenticate', 'Bearer').json({
      ok: false,
      error: 'Unauthorized',
      errorType: 'caller-unauthorized',
    });
    return false;
  }
  return true;
}

function getCallerApiTokenFromUpgradeRequest(request) {
  const header = normalizeText(request && request.headers ? request.headers.authorization : '');
  const headerMatch = header.match(/^Bearer\s+(.+)$/i);
  if (headerMatch) return normalizeText(headerMatch[1]);
  try {
    const requestUrl = new URL(
      String(request && request.url ? request.url : '/'),
      'https://app.metacells.dev',
    );
    return normalizeText(requestUrl.searchParams.get('access_token'));
  } catch (_error) {
    return '';
  }
}

function isCallerApiUpgradeAuthorized(request) {
  const expected = normalizeText(process.env.METACELLS_CALLER_API_TOKEN);
  return expected ? safeTokenEqual(getCallerApiTokenFromUpgradeRequest(request), expected) : false;
}

function buildCallerLiveWebSocketUrl(callId, settings = {}) {
  const actionId = normalizeText(callId);
  if (!actionId) return null;
  try {
    const base = new URL(normalizeText(settings.publicBaseUrl) || 'https://app.metacells.dev');
    base.protocol = base.protocol === 'http:' ? 'ws:' : 'wss:';
    base.pathname = `/api/caller/calls/${encodeURIComponent(actionId)}/live`;
    base.search = '';
    base.hash = '';
    return base.toString();
  } catch (_error) {
    return null;
  }
}

function buildCallerMediaStreamToken() {
  return crypto.randomBytes(24).toString('base64url');
}

function buildCallerMediaStreamWebSocketUrl(callId, settings = {}, token = '') {
  const actionId = normalizeText(callId);
  if (!actionId) return null;
  try {
    const base = new URL(normalizeText(settings.publicBaseUrl) || 'https://app.metacells.dev');
    base.protocol = base.protocol === 'http:' ? 'ws:' : 'wss:';
    base.pathname = `/api/caller/calls/${encodeURIComponent(actionId)}/media`;
    base.search = '';
    base.hash = '';
    const streamToken = normalizeText(token);
    if (streamToken) base.searchParams.set('stream_token', streamToken);
    return base.toString();
  } catch (_error) {
    return null;
  }
}

function sendCallerLiveSocket(socket, payload = {}) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  try {
    socket.send(JSON.stringify(payload));
  } catch (_error) {
    // ignore client send errors
  }
}

function hasCallerLiveClients(actionId) {
  const normalizedActionId = normalizeText(actionId);
  const clients = normalizedActionId ? ACTIVE_CALLER_LIVE_CLIENTS.get(normalizedActionId) : null;
  return Boolean(clients && clients.size);
}

function broadcastCallerLiveEvent(actionId, payload = {}) {
  const normalizedActionId = normalizeText(actionId);
  if (!normalizedActionId) return;
  const clients = ACTIVE_CALLER_LIVE_CLIENTS.get(normalizedActionId);
  if (!clients || !clients.size) return;
  const envelope = {
    callId: normalizedActionId,
    timestamp: new Date().toISOString(),
    ...asPlainObject(payload),
  };
  clients.forEach((socket) => sendCallerLiveSocket(socket, envelope));
}

function closeCallerOperatorTranscriber(actionId) {
  const normalizedActionId = normalizeText(actionId);
  const transcriber = ACTIVE_CALLER_OPERATOR_TRANSCRIBERS.get(normalizedActionId);
  if (!transcriber) return;
  ACTIVE_CALLER_OPERATOR_TRANSCRIBERS.delete(normalizedActionId);
  try {
    if (transcriber.ws && typeof transcriber.ws.close === 'function') {
      transcriber.ws.close();
    }
  } catch (_error) {
    // Ignore close errors from already-closed realtime sockets.
  }
}

function closeCallerTranslator(actionId) {
  const normalizedActionId = normalizeText(actionId);
  const translator = ACTIVE_CALLER_TRANSLATORS.get(normalizedActionId);
  if (!translator) return;
  ACTIVE_CALLER_TRANSLATORS.delete(normalizedActionId);
  translator.closed = true;
  try {
    if (translator.ws && translator.ws.readyState === WebSocket.OPEN) {
      translator.ws.send(JSON.stringify({ type: 'session.close' }));
    }
  } catch (_error) {
    // Ignore close errors from already-closed translation sockets.
  }
  try {
    if (translator.ws && typeof translator.ws.close === 'function') {
      translator.ws.close();
    }
  } catch (_error) {
    // Ignore close errors from already-closed translation sockets.
  }
}

function sendCallerTranslatorEvent(translator, payload = {}) {
  if (!translator || translator.closed) return false;
  if (translator.ready && translator.ws && translator.ws.readyState === WebSocket.OPEN) {
    translator.ws.send(JSON.stringify(payload));
    return true;
  }
  translator.pending.push(payload);
  return true;
}

function flushCallerTranslatorQueue(translator) {
  if (!translator || !translator.ready || !translator.ws || translator.ws.readyState !== WebSocket.OPEN) {
    return;
  }
  const pending = translator.pending.splice(0);
  pending.forEach((payload) => {
    translator.ws.send(JSON.stringify(payload));
  });
}

function getOrStartCallerTranslator(actionId, settings = {}, language = 'ru') {
  const normalizedActionId = normalizeText(actionId);
  const targetLanguage = normalizeText(language) || 'ru';
  if (!normalizedActionId) return { ok: false, error: 'Caller call id is missing' };
  const existing = ACTIVE_CALLER_TRANSLATORS.get(normalizedActionId);
  if (existing && !existing.closed && existing.language === targetLanguage) {
    return { ok: true, translator: existing };
  }
  if (existing && !existing.closed) closeCallerTranslator(normalizedActionId);
  if (!settings.openaiApiKey) return { ok: false, error: 'OpenAI API key is required' };

  const ws = new WebSocket(
    'wss://api.openai.com/v1/realtime/translations?model=gpt-realtime-translate',
    {
      headers: {
        Authorization: `Bearer ${settings.openaiApiKey}`,
      },
    },
  );
  const translator = {
    actionId: normalizedActionId,
    language: targetLanguage,
    ws,
    ready: false,
    closed: false,
    pending: [],
  };
  ACTIVE_CALLER_TRANSLATORS.set(normalizedActionId, translator);

  ws.on('open', () => {
    ws.send(JSON.stringify({
      type: 'session.update',
      session: {
        audio: {
          input: {
            transcription: {
              model: 'gpt-realtime-whisper',
            },
            noise_reduction: {
              type: 'near_field',
            },
          },
          output: {
            language: targetLanguage,
          },
        },
      },
    }));
    broadcastCallerLiveEvent(normalizedActionId, {
      type: 'translation.open',
      role: 'translator',
      status: CHANNEL_STATUSES.CONNECTED,
      text: `Translation stream connected (${targetLanguage}).`,
    });
  });
  ws.on('message', (data) => {
    const event = safeJsonParse(Buffer.isBuffer(data) ? data.toString('utf8') : data);
    const type = normalizeText(event && event.type);
    if (type === 'session.created' || type === 'session.updated') {
      if (type === 'session.updated') {
        translator.ready = true;
        flushCallerTranslatorQueue(translator);
      }
      broadcastCallerLiveEvent(normalizedActionId, {
        type: `translation.${type}`,
        role: 'translator',
        status: type === 'session.updated' ? 'ready' : 'connected',
        text: type === 'session.updated'
          ? `Live translation ready (${targetLanguage}).`
          : 'Live translation session created.',
      });
      return;
    }
    if (type === 'session.output_audio.delta') {
      const audio = normalizeText(event.delta);
      if (!audio) return;
      broadcastCallerLiveEvent(normalizedActionId, {
        type: 'translation.audio.delta',
        role: 'translator',
        source: 'openai-translation',
        track: 'translation',
        audio,
        format: normalizeText(event.format) || 'pcm16',
        sampleRate: Number(event.sample_rate || event.sampleRate) || 24000,
      });
      return;
    }
    if (type === 'session.output_transcript.delta') {
      const text = normalizeText(event.delta);
      if (!text) return;
      broadcastCallerLiveEvent(normalizedActionId, {
        type: 'translation.output.delta',
        role: 'translator',
        text,
      });
      return;
    }
    if (type === 'session.input_transcript.delta') {
      const text = normalizeText(event.delta);
      if (!text) return;
      broadcastCallerLiveEvent(normalizedActionId, {
        type: 'translation.input.delta',
        role: 'callee',
        text,
      });
      return;
    }
    if (type === 'session.closed') {
      closeCallerTranslator(normalizedActionId);
      return;
    }
    if (type === OPENAI_REALTIME_EVENT_TYPES.ERROR) {
      broadcastCallerLiveEvent(normalizedActionId, {
        type: 'translation.error',
        role: 'translator',
        status: VOICE_CALL_STATUSES.FAILED,
        text: normalizeText(event && event.error && event.error.message) || 'Live translation failed.',
      });
    }
  });
  ws.on('error', (error) => {
    broadcastCallerLiveEvent(normalizedActionId, {
      type: 'translation.error',
      role: 'translator',
      status: VOICE_CALL_STATUSES.FAILED,
      text: formatNestedError(error) || 'Live translation failed.',
    });
  });
  ws.on('close', () => {
    translator.closed = true;
    ACTIVE_CALLER_TRANSLATORS.delete(normalizedActionId);
    broadcastCallerLiveEvent(normalizedActionId, {
      type: 'translation.closed',
      role: 'translator',
      status: 'closed',
    });
  });
  return { ok: true, translator };
}

function appendCallerTranslatorAudio(actionId, audio) {
  const normalizedActionId = normalizeText(actionId);
  const translator = ACTIVE_CALLER_TRANSLATORS.get(normalizedActionId);
  if (!translator || translator.closed) return { ok: false, error: 'Live translation is not active' };
  const translatedInput = convertPcmu8kBase64ToPcm16_24kBase64(audio);
  if (!translatedInput) return { ok: false, error: 'Translation audio payload is empty' };
  sendCallerTranslatorEvent(translator, {
    type: 'session.input_audio_buffer.append',
    audio: translatedInput,
  });
  return { ok: true };
}

function sendCallerOperatorTranscriberEvent(transcriber, payload = {}) {
  if (!transcriber || transcriber.closed) return false;
  if (transcriber.ready && transcriber.ws && transcriber.ws.readyState === WebSocket.OPEN) {
    transcriber.ws.send(JSON.stringify(payload));
    return true;
  }
  transcriber.pending.push(payload);
  return true;
}

function flushCallerOperatorTranscriberQueue(transcriber) {
  if (!transcriber || !transcriber.ready || !transcriber.ws || transcriber.ws.readyState !== WebSocket.OPEN) {
    return;
  }
  const pending = transcriber.pending.splice(0);
  pending.forEach((payload) => {
    transcriber.ws.send(JSON.stringify(payload));
  });
}

function writeWavHeader(buffer, sampleRate = 24000, channels = 1, bitsPerSample = 16) {
  const blockAlign = channels * bitsPerSample / 8;
  const byteRate = sampleRate * blockAlign;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + buffer.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(buffer.length, 40);
  return Buffer.concat([header, buffer]);
}

function decodeMuLawByte(byte) {
  const value = (~byte) & 0xff;
  const sign = (value & 0x80) !== 0;
  const exponent = (value >> 4) & 0x07;
  const mantissa = value & 0x0f;
  let sample = (((mantissa << 3) + 0x84) << exponent) - 0x84;
  if (sign) sample = -sample;
  return Math.max(-32768, Math.min(32767, sample));
}

function convertPcmu8kBase64ToPcm16_24kBase64(audio) {
  const source = Buffer.from(normalizeText(audio), 'base64');
  if (!source.length) return '';
  const output = Buffer.alloc(source.length * 3 * 2);
  for (let index = 0; index < source.length; index += 1) {
    const sample = decodeMuLawByte(source[index]);
    const targetIndex = index * 6;
    output.writeInt16LE(sample, targetIndex);
    output.writeInt16LE(sample, targetIndex + 2);
    output.writeInt16LE(sample, targetIndex + 4);
  }
  return output.toString('base64');
}

async function transcribeCallerOperatorAudio(settings = {}, pcmChunks = []) {
  if (!settings.openaiApiKey) return { ok: false, error: 'OpenAI API key is required' };
  const chunks = Array.isArray(pcmChunks) ? pcmChunks.filter((chunk) => Buffer.isBuffer(chunk) && chunk.length) : [];
  if (!chunks.length) return { ok: false, error: 'No operator audio was captured' };
  const pcm = Buffer.concat(chunks);
  if (pcm.length < 1200) return { ok: false, error: 'Operator audio was too short' };
  const wav = writeWavHeader(pcm, 24000, 1, 16);
  const form = new FormData();
  form.append('model', 'gpt-4o-mini-transcribe');
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'operator-instruction.wav');
  const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${settings.openaiApiKey}`,
    },
    body: form,
  });
  const text = await response.text();
  if (!response.ok) {
    let message = text;
    try {
      const parsed = text ? JSON.parse(text) : {};
      message = normalizeText(parsed && parsed.error && parsed.error.message) || message;
    } catch (_error) {
      // keep raw response text
    }
    return { ok: false, error: `OpenAI transcription failed: ${message || response.status}` };
  }
  let parsed = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch (_error) {
    parsed = {};
  }
  const transcript = normalizeText(parsed.text);
  return transcript ? { ok: true, text: transcript } : { ok: false, error: 'OpenAI transcription returned empty text' };
}

async function transcribeCallerTaskAudio(payload = {}) {
  const input = asPlainObject(payload);
  const format = normalizeText(input.format).toLowerCase() || 'pcm16';
  const sampleRate = parseInt(input.sampleRate, 10) || 24000;
  const audio = normalizeText(input.audio);
  if (format !== 'pcm16') {
    const error = new Error('Caller task transcription expects pcm16 audio');
    error.statusCode = 400;
    throw error;
  }
  if (sampleRate !== 24000) {
    const error = new Error('Caller task transcription expects 24000 Hz audio');
    error.statusCode = 400;
    throw error;
  }
  if (!audio) {
    const error = new Error('Audio payload is required');
    error.statusCode = 400;
    throw error;
  }
  if (audio.length > 5_000_000) {
    const error = new Error('Audio payload is too large');
    error.statusCode = 413;
    throw error;
  }
  const chunk = Buffer.from(audio, 'base64');
  if (chunk.length < 1200) {
    const error = new Error('Audio was too short');
    error.statusCode = 400;
    throw error;
  }
  const { settings } = await getCallerVoiceContext();
  const transcription = await transcribeCallerOperatorAudio(settings, [chunk]);
  if (!transcription.ok) {
    const error = new Error(transcription.error || 'OpenAI transcription failed');
    error.statusCode = 502;
    throw error;
  }
  return { text: transcription.text };
}

function getOrStartCallerOperatorTranscriber(actionId, settings = {}) {
  const normalizedActionId = normalizeText(actionId);
  if (!normalizedActionId) return { ok: false, error: 'Caller call id is missing' };
  const existing = ACTIVE_CALLER_OPERATOR_TRANSCRIBERS.get(normalizedActionId);
  if (existing && !existing.closed) return { ok: true, transcriber: existing };
  if (!settings.openaiApiKey) return { ok: false, error: 'OpenAI API key is required' };

  const realtimeModel = normalizeText(settings.defaultModel) || 'gpt-realtime';
  const ws = new WebSocket(
    `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(realtimeModel)}`,
    {
    headers: {
      Authorization: `Bearer ${settings.openaiApiKey}`,
    },
    },
  );
  const transcriber = {
    actionId: normalizedActionId,
    ws,
    ready: false,
    closed: false,
    hasAudio: false,
    audioChunks: [],
    transcriptionPending: Promise.resolve(),
    pending: [],
  };
  ACTIVE_CALLER_OPERATOR_TRANSCRIBERS.set(normalizedActionId, transcriber);

  ws.on('open', () => {
    ws.send(JSON.stringify({
      type: 'session.update',
      session: {
        type: 'transcription',
        audio: {
          input: {
            format: {
              type: 'audio/pcm',
              rate: 24000,
            },
            transcription: {
              model: 'gpt-realtime-whisper',
              delay: 'low',
            },
            turn_detection: null,
          },
        },
      },
    }));
    broadcastCallerLiveEvent(normalizedActionId, {
      type: 'operator.transcription.open',
      role: 'operator',
      status: CHANNEL_STATUSES.CONNECTED,
      text: 'Operator speech recognition socket connected.',
    });
  });
  ws.on('message', (data) => {
    const event = safeJsonParse(Buffer.isBuffer(data) ? data.toString('utf8') : data);
    const type = normalizeText(event && event.type);
    if (type === 'session.created' || type === 'session.updated') {
      if (type === 'session.updated') {
        transcriber.ready = true;
        flushCallerOperatorTranscriberQueue(transcriber);
      }
      broadcastCallerLiveEvent(normalizedActionId, {
        type: `operator.transcription.${type}`,
        role: 'operator',
        status: type === 'session.updated' ? 'ready' : 'connected',
        text: type === 'session.updated'
          ? 'Operator speech recognition ready.'
          : 'Operator speech recognition session created.',
      });
      return;
    }
    if (type === 'conversation.item.input_audio_transcription.delta') {
      const text = normalizeText(event.delta);
      if (text) {
        broadcastCallerLiveEvent(normalizedActionId, {
          type: 'operator.transcription.delta',
          role: 'operator',
          text,
        });
      }
      return;
    }
    if (type === 'conversation.item.input_audio_transcription.completed') {
      transcriber.hasAudio = false;
      const text = normalizeText(event.transcript);
      if (!text) return;
      broadcastCallerLiveEvent(normalizedActionId, {
        type: 'operator.transcription.completed',
        role: 'operator',
        text,
      });
      const result = sendOperatorInstructionToOpenAIMonitor(normalizedActionId, text);
      broadcastCallerLiveEvent(normalizedActionId, {
        type: result.ok ? 'operator.instruction.accepted' : 'operator.instruction.rejected',
        role: 'operator',
        text: result.ok ? text : result.error,
      });
      if (result.ok) {
        broadcastCallerLiveEvent(normalizedActionId, {
          type: 'operator.instruction',
          role: 'operator',
          text,
        });
      }
      return;
    }
    if (type === OPENAI_REALTIME_EVENT_TYPES.ERROR) {
      broadcastCallerLiveEvent(normalizedActionId, {
        type: 'operator.transcription.error',
        role: 'operator',
        status: VOICE_CALL_STATUSES.FAILED,
        text: normalizeText(event && event.error && event.error.message) || 'Operator speech recognition failed.',
      });
    }
  });
  ws.on('error', (error) => {
    broadcastCallerLiveEvent(normalizedActionId, {
      type: 'operator.transcription.error',
      role: 'operator',
      status: VOICE_CALL_STATUSES.FAILED,
      text: formatNestedError(error) || 'Operator speech recognition failed.',
    });
  });
  ws.on('close', () => {
    transcriber.closed = true;
    ACTIVE_CALLER_OPERATOR_TRANSCRIBERS.delete(normalizedActionId);
    broadcastCallerLiveEvent(normalizedActionId, {
      type: 'operator.transcription.closed',
      role: 'operator',
      status: 'closed',
    });
  });
  return { ok: true, transcriber };
}

function appendCallerOperatorAudio(actionId, settings, audio) {
  const normalizedAudio = normalizeText(audio);
  if (!normalizedAudio) return { ok: false, error: 'Audio payload is empty' };
  const result = getOrStartCallerOperatorTranscriber(actionId, settings);
  if (!result.ok) return result;
  const chunk = Buffer.from(normalizedAudio, 'base64');
  if (chunk.length) result.transcriber.audioChunks.push(chunk);
  result.transcriber.hasAudio = true;
  result.transcriber.chunkCount = (Number(result.transcriber.chunkCount) || 0) + 1;
  sendCallerOperatorTranscriberEvent(result.transcriber, {
    type: 'input_audio_buffer.append',
    audio: normalizedAudio,
  });
  return { ok: true };
}

function commitCallerOperatorAudio(actionId, settings) {
  const normalizedActionId = normalizeText(actionId);
  const result = getOrStartCallerOperatorTranscriber(actionId, settings);
  if (!result.ok) return result;
  if (!result.transcriber.hasAudio) return { ok: true, skipped: true };
  result.transcriber.hasAudio = false;
  result.transcriber.committedCount = (Number(result.transcriber.committedCount) || 0) + 1;
  const chunksForRestTranscription = result.transcriber.audioChunks.splice(0);
  sendCallerOperatorTranscriberEvent(result.transcriber, {
    type: 'input_audio_buffer.commit',
  });
  result.transcriber.transcriptionPending = result.transcriber.transcriptionPending
    .then(async () => {
      broadcastCallerLiveEvent(normalizedActionId, {
        type: 'operator.transcription.file.started',
        role: 'operator',
        text: `Transcribing operator audio (${chunksForRestTranscription.length} chunks).`,
      });
      const transcription = await transcribeCallerOperatorAudio(settings, chunksForRestTranscription);
      if (!transcription.ok) {
        broadcastCallerLiveEvent(normalizedActionId, {
          type: 'operator.transcription.error',
          role: 'operator',
          status: VOICE_CALL_STATUSES.FAILED,
          text: transcription.error,
        });
        return;
      }
      broadcastCallerLiveEvent(normalizedActionId, {
        type: 'operator.transcription.completed',
        role: 'operator',
        text: transcription.text,
      });
      const instructionResult = sendOperatorInstructionToOpenAIMonitor(normalizedActionId, transcription.text);
      broadcastCallerLiveEvent(normalizedActionId, {
        type: instructionResult.ok ? 'operator.instruction.accepted' : 'operator.instruction.rejected',
        role: 'operator',
        text: instructionResult.ok ? transcription.text : instructionResult.error,
      });
      if (instructionResult.ok) {
        broadcastCallerLiveEvent(normalizedActionId, {
          type: 'operator.instruction',
          role: 'operator',
          text: transcription.text,
        });
      }
    })
    .catch((error) => {
      broadcastCallerLiveEvent(normalizedActionId, {
        type: 'operator.transcription.error',
        role: 'operator',
        status: VOICE_CALL_STATUSES.FAILED,
        text: formatNestedError(error) || 'Operator speech recognition failed.',
      });
    });
  return {
    ok: true,
    chunkCount: Number(result.transcriber.chunkCount) || 0,
    committedCount: Number(result.transcriber.committedCount) || 0,
  };
}

function addCallerLiveClient(actionId, socket) {
  const normalizedActionId = normalizeText(actionId);
  if (!normalizedActionId || !socket) return;
  let clients = ACTIVE_CALLER_LIVE_CLIENTS.get(normalizedActionId);
  if (!clients) {
    clients = new Set();
    ACTIVE_CALLER_LIVE_CLIENTS.set(normalizedActionId, clients);
  }
  clients.add(socket);
  socket.__metacellsCallerCallId = normalizedActionId;
  socket.on('close', () => {
    clients.delete(socket);
    if (!clients.size) {
      ACTIVE_CALLER_LIVE_CLIENTS.delete(normalizedActionId);
      closeCallerOperatorTranscriber(normalizedActionId);
      closeCallerTranslator(normalizedActionId);
    }
  });
}

export function sendOperatorInstructionToOpenAIMonitor(actionId, instruction) {
  const normalizedActionId = normalizeText(actionId);
  const text = normalizeText(instruction);
  if (!normalizedActionId || !text) return { ok: false, error: 'Operator instruction is empty' };
  let monitor = null;
  for (const nextMonitor of ACTIVE_OPENAI_CALL_MONITORS.values()) {
    if (normalizeText(nextMonitor && nextMonitor.state && nextMonitor.state.actionId) === normalizedActionId) {
      monitor = nextMonitor;
      break;
    }
  }
  if (!monitor || !monitor.ws || monitor.ws.readyState !== WebSocket.OPEN) {
    return { ok: false, error: 'OpenAI realtime monitor is not connected yet' };
  }
  const operatorText = [
    'Private operator instruction. This is not spoken content and is not from the callee.',
    'Silently incorporate it into the active phone-call strategy.',
    'Never acknowledge this private instruction to the callee. Do not say "Понял", "understood", "got it", or similar because of this instruction.',
    'Do not say that an operator is connected unless it is essential for the task.',
    `Instruction: ${text}`,
  ].join('\n');
  monitor.ws.send(JSON.stringify({
    type: 'conversation.item.create',
    item: {
      type: 'message',
      role: 'user',
      content: [
        {
          type: 'input_text',
          text: operatorText,
        },
      ],
    },
  }));
  monitor.ws.send(JSON.stringify({
    type: 'response.create',
    response: {
      instructions: 'Silently update the phone-call strategy using the latest private operator instruction. Do not acknowledge the private instruction, do not mention the operator, and do not say "Понял" or similar. Resume the live call by responding only to the callee or continuing the call task naturally.',
    },
  }));
  return { ok: true };
}

export function sendOperatorHoldToOpenAIMonitor(actionId) {
  const normalizedActionId = normalizeText(actionId);
  if (!normalizedActionId) return { ok: false, error: 'Caller call id is missing' };
  let monitor = null;
  for (const nextMonitor of ACTIVE_OPENAI_CALL_MONITORS.values()) {
    if (normalizeText(nextMonitor && nextMonitor.state && nextMonitor.state.actionId) === normalizedActionId) {
      monitor = nextMonitor;
      break;
    }
  }
  if (!monitor || !monitor.ws || monitor.ws.readyState !== WebSocket.OPEN) {
    return { ok: false, error: 'OpenAI realtime monitor is not connected yet' };
  }
  try {
    monitor.ws.send(JSON.stringify({ type: 'response.cancel' }));
  } catch (_error) {
    // The realtime session may not have an active response; the follow-up instruction is still useful.
  }
  monitor.ws.send(JSON.stringify({
    type: 'conversation.item.create',
    item: {
      type: 'message',
      role: 'user',
      content: [
        {
          type: 'input_text',
          text: [
            'Private operator signal: the operator started giving a live instruction.',
            'Stop speaking and wait for the next private operator instruction.',
            'Do not introduce new facts, offers, promises, decisions, or filler speech while waiting.',
          ].join('\n'),
        },
      ],
    },
  }));
  return { ok: true };
}

function buildCallerActionHash(input = {}) {
  const source = asPlainObject(input);
  return sha256(JSON.stringify({
    contactName: normalizeText(source.contactName),
    phoneNumber: normalizePhoneNumber(source.phoneNumber || source.phone),
    task: normalizeText(source.task),
    idempotencyKey: normalizeText(source.idempotencyKey),
  })).slice(0, 24).toUpperCase();
}

function buildCallerFormulaInput(input = {}) {
  const source = asPlainObject(input);
  const phone = normalizePhoneNumber(source.phoneNumber || source.phone);
  const task = normalizeText(source.task);
  const contactName = normalizeText(source.contactName);
  return {
    connectorId: VOICE_CONNECTOR_ID,
    kind: 'call',
    channelLabel: VOICE_CONNECTOR_ID,
    sheetDocumentId: 'caller',
    activeSheetId: 'caller',
    rootCellId: buildCallerActionHash({ ...source, phoneNumber: phone, task }),
    phone,
    task,
    contactName,
    callerLive: source.joinLive === true,
  };
}

function normalizeCallerStatus(value) {
  return normalizeText(value).toLowerCase() || VOICE_CALL_STATUSES.STATUS_UNKNOWN;
}

async function buildCallerHistoryItem(state, settings) {
  const source = asPlainObject(state);
  const record = asPlainObject(source.record);
  let nextRecord = record;
  const needsRecordingToken =
    (normalizeText(record.recordingId) || normalizeText(record.recordingUrl)) &&
    !getVoiceRecordingAccessToken(record);
  if (needsRecordingToken) {
    nextRecord = withVoiceRecordingAccessToken(record);
    await VoiceFormulaState.updateAsync(source._id, {
      $set: {
        record: nextRecord,
      },
    });
  }
  const recordingUrl = buildVoiceRecordingRouteUrl(settings, nextRecord);
  return {
    id: normalizeText(source._id),
    contactName: normalizeText(nextRecord.contactName) || normalizeText(nextRecord.to) || 'Unknown',
    phoneNumber: normalizeText(nextRecord.to),
    task: normalizeText(nextRecord.task),
    status: normalizeCallerStatus(source.status || nextRecord.status),
    summary: normalizeText(nextRecord.summary),
    result: Object.keys(asPlainObject(nextRecord.result)).length
      ? JSON.stringify(nextRecord.result)
      : '',
    recordingURL: recordingUrl || null,
    startedAt: normalizeText(nextRecord.startedAt || source.createdAt) || null,
    endedAt: normalizeText(nextRecord.endedAt) || null,
  };
}

async function getCallerVoiceContext() {
  const channel = await findConfiguredOrSystemVoiceChannel({ includeDisabled: false });
  if (!channel) throw new Error('Voice communication channel is not configured');
  const settings = buildVoiceRuntimeSettings(asPlainObject(channel.settings));
  return { channel, settings };
}

export async function startCallerCall(payload = {}) {
  const input = buildCallerFormulaInput(payload);
  if (!isValidE164(input.phone)) {
    const error = new Error('Call phone number must be E.164, for example +15551234567');
    error.statusCode = 400;
    throw error;
  }
  if (!input.task) {
    const error = new Error('Call task is required');
    error.statusCode = 400;
    throw error;
  }
  const result = await resolveVoiceFormulaInvocation(input);
  const actionId = buildStateId(input);
  const state = asPlainObject(await VoiceFormulaState.findOneAsync(actionId));
  const record = asPlainObject(state.record);
  const contactName = normalizeText(payload.contactName);
  if (contactName && normalizeText(record.contactName) !== contactName) {
    await VoiceFormulaState.updateAsync(actionId, {
      $set: {
        record: {
          ...record,
          contactName,
        },
      },
    });
  }
  const status = normalizeCallerStatus(
    state.status ||
    record.status ||
    result.displayValue ||
    result.computedValue,
  );
  const joinLive = payload && payload.joinLive === true;
  const { settings } = joinLive ? await getCallerVoiceContext() : { settings: {} };
  return {
    callId: actionId,
    status,
    liveWebSocketURL: joinLive ? buildCallerLiveWebSocketUrl(actionId, settings) : null,
    historyURL: `/api/caller/calls/${encodeURIComponent(actionId)}`,
  };
}

export async function listCallerCalls() {
  const { settings } = await getCallerVoiceContext();
  const states = await VoiceFormulaState.find(
    { kind: 'call' },
    { sort: { updatedAt: -1 }, limit: 200 },
  ).fetchAsync();
  const calls = [];
  const callerStates = states
    .filter((state) => normalizeText(state && state._id).startsWith(CALLER_API_STATE_PREFIX))
    .slice(0, 50);
  for (let index = 0; index < callerStates.length; index += 1) {
    calls.push(await buildCallerHistoryItem(callerStates[index], settings));
  }
  return { calls };
}

export async function getCallerCall(callId) {
  const actionId = normalizeText(callId);
  if (!actionId.startsWith(CALLER_API_STATE_PREFIX)) {
    const error = new Error('Caller call id is invalid');
    error.statusCode = 400;
    throw error;
  }
  const state = asPlainObject(await VoiceFormulaState.findOneAsync(actionId));
  if (!state._id) {
    const error = new Error('Caller call not found');
    error.statusCode = 404;
    throw error;
  }
  const { settings } = await getCallerVoiceContext();
  return { call: await buildCallerHistoryItem(state, settings) };
}

export async function hangUpCallerCall(callId) {
  const actionId = normalizeText(callId);
  if (!actionId.startsWith(CALLER_API_STATE_PREFIX)) {
    const error = new Error('Caller call id is invalid');
    error.statusCode = 400;
    throw error;
  }
  const state = asPlainObject(await VoiceFormulaState.findOneAsync(actionId));
  if (!state._id) {
    const error = new Error('Caller call not found');
    error.statusCode = 404;
    throw error;
  }
  const { channel, settings } = await getCallerVoiceContext();
  const result = await endTelnyxCallFromOpenAI({
    channel,
    settings,
    actionId,
    record: asPlainObject(state.record),
    reason: 'Call ended from Caller app.',
    outcome: VOICE_OUTCOMES.COMPLETED,
  });
  return { ok: true, status: result.status || CHANNEL_DELIVERY_STATUSES.COMPLETED };
}

function parseCallerLiveCallId(requestUrl) {
  try {
    const url = new URL(String(requestUrl || '/'), 'https://app.metacells.dev');
    const match = url.pathname.match(/^\/api\/caller\/calls\/([^/]+)\/live\/?$/);
    return match ? decodeURIComponent(match[1]) : '';
  } catch (_error) {
    return '';
  }
}

function parseCallerMediaStreamCallId(requestUrl) {
  try {
    const url = new URL(String(requestUrl || '/'), 'https://app.metacells.dev');
    const match = url.pathname.match(/^\/api\/caller\/calls\/([^/]+)\/media\/?$/);
    return match ? decodeURIComponent(match[1]) : '';
  } catch (_error) {
    return '';
  }
}

function getCallerMediaStreamTokenFromUpgradeRequest(request) {
  try {
    const url = new URL(
      String(request && request.url ? request.url : '/'),
      'https://app.metacells.dev',
    );
    const queryToken = firstNonEmpty(
      url.searchParams.get('stream_token'),
      url.searchParams.get('stream_auth_token'),
      url.searchParams.get('access_token'),
    );
    if (queryToken) return queryToken;
  } catch (_error) {
    // fall through to headers
  }
  const headers = asPlainObject(request && request.headers);
  const authHeader = normalizeText(headers.authorization);
  const authMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  return firstNonEmpty(
    authMatch ? authMatch[1] : '',
    headers['x-telnyx-stream-auth-token'],
    headers['telnyx-stream-auth-token'],
    headers['stream-auth-token'],
    headers.stream_auth_token,
  );
}

function isCallerMediaStreamUpgradeAuthorized(request, state) {
  const record = asPlainObject(state && state.record);
  const expected = normalizeText(record.callerMediaStreamToken);
  return expected
    ? safeTokenEqual(getCallerMediaStreamTokenFromUpgradeRequest(request), expected)
    : false;
}

function findActiveCallerMonitor(actionId) {
  const normalizedActionId = normalizeText(actionId);
  if (!normalizedActionId) return null;
  for (const monitor of ACTIVE_OPENAI_CALL_MONITORS.values()) {
    if (normalizeText(monitor && monitor.state && monitor.state.actionId) === normalizedActionId) {
      return monitor;
    }
  }
  return null;
}

function forwardCallerAudioToOpenAIMonitor(actionId, payload = {}) {
  const monitor = findActiveCallerMonitor(actionId);
  if (!monitor || !monitor.ws || monitor.ws.readyState !== WebSocket.OPEN) {
    return { ok: false, error: 'OpenAI realtime monitor is not connected yet' };
  }
  const audio = normalizeText(payload.audio);
  if (!audio) return { ok: false, error: 'Audio payload is empty' };
  monitor.ws.send(JSON.stringify({
    type: 'input_audio_buffer.append',
    audio,
  }));
  return { ok: true };
}

function handleCallerLiveClientMessage(actionId, socket, message) {
  const payload = safeJsonParse(Buffer.isBuffer(message) ? message.toString('utf8') : message);
  if (!payload || typeof payload !== 'object') return;
  const type = normalizeText(payload.type);
  if (type === 'client.ping') {
    sendCallerLiveSocket(socket, { type: 'server.pong', callId: actionId, timestamp: new Date().toISOString() });
    return;
  }
  if (type === 'client.leave') {
    socket.close(1000, 'Client left');
    return;
  }
  if (type === 'operator.instruction') {
    const result = sendOperatorInstructionToOpenAIMonitor(actionId, payload.text || payload.instruction);
    sendCallerLiveSocket(socket, {
      type: result.ok ? 'operator.instruction.accepted' : 'operator.instruction.rejected',
      callId: actionId,
      text: result.ok ? normalizeText(payload.text || payload.instruction) : result.error,
      timestamp: new Date().toISOString(),
    });
    if (result.ok) {
      broadcastCallerLiveEvent(actionId, {
        type: 'operator.instruction',
        role: 'operator',
        text: normalizeText(payload.text || payload.instruction),
      });
    }
    return;
  }
  if (type === 'operator.hold.start') {
    const result = sendOperatorHoldToOpenAIMonitor(actionId);
    sendCallerLiveSocket(socket, {
      type: result.ok ? 'operator.hold.accepted' : 'operator.hold.rejected',
      callId: actionId,
      role: 'operator',
      text: result.ok ? 'Operator hold started.' : result.error,
      timestamp: new Date().toISOString(),
    });
    return;
  }
  if (type === 'operator.audio.append') {
    const result = appendCallerOperatorAudio(actionId, socket.__metacellsCallerVoiceSettings, payload.audio);
    if (!result.ok) {
      sendCallerLiveSocket(socket, {
        type: 'operator.audio.rejected',
        callId: actionId,
        text: result.error,
        timestamp: new Date().toISOString(),
      });
    }
    return;
  }
  if (type === 'operator.audio.commit') {
    const result = commitCallerOperatorAudio(actionId, socket.__metacellsCallerVoiceSettings);
    if (!result.ok) {
      sendCallerLiveSocket(socket, {
        type: 'operator.audio.rejected',
        callId: actionId,
        text: result.error,
        timestamp: new Date().toISOString(),
      });
    } else {
      sendCallerLiveSocket(socket, {
        type: result.skipped ? 'operator.audio.commit.skipped' : 'operator.audio.commit.accepted',
        callId: actionId,
        role: 'operator',
        text: result.skipped
          ? 'No operator audio was captured.'
          : `Operator audio sent to transcription (${result.chunkCount || 0} chunks).`,
        timestamp: new Date().toISOString(),
      });
    }
    return;
  }
  if (type === 'operator.audio.stop') {
    commitCallerOperatorAudio(actionId, socket.__metacellsCallerVoiceSettings);
    closeCallerOperatorTranscriber(actionId);
    return;
  }
  if (type === 'translation.start') {
    const language = normalizeText(payload.language || payload.targetLanguage) || 'ru';
    const result = getOrStartCallerTranslator(actionId, socket.__metacellsCallerVoiceSettings, language);
    sendCallerLiveSocket(socket, {
      type: result.ok ? 'translation.start.accepted' : 'translation.start.rejected',
      callId: actionId,
      role: 'translator',
      text: result.ok ? `Live translation enabled (${language}).` : result.error,
      timestamp: new Date().toISOString(),
    });
    return;
  }
  if (type === 'translation.stop') {
    closeCallerTranslator(actionId);
    sendCallerLiveSocket(socket, {
      type: 'translation.stop.accepted',
      callId: actionId,
      role: 'translator',
      text: 'Live translation disabled.',
      timestamp: new Date().toISOString(),
    });
    return;
  }
  if (type === 'input_audio_buffer.append') {
    const result = forwardCallerAudioToOpenAIMonitor(actionId, payload);
    if (!result.ok) {
      sendCallerLiveSocket(socket, {
        type: 'operator.audio.rejected',
        callId: actionId,
        text: result.error,
        timestamp: new Date().toISOString(),
      });
    }
  }
}

function normalizeTelnyxMediaFormat(format = {}) {
  const source = asPlainObject(format);
  return {
    encoding: normalizeText(source.encoding).toLowerCase() || 'pcmu',
    sampleRate: Number(source.sample_rate || source.sampleRate) || 8000,
    channels: Number(source.channels) || 1,
  };
}

function handleCallerMediaStreamMessage(actionId, socket, message) {
  const payload = safeJsonParse(Buffer.isBuffer(message) ? message.toString('utf8') : message);
  if (!payload || typeof payload !== 'object') return;
  const event = normalizeText(payload.event);
  if (event === 'start') {
    const start = asPlainObject(payload.start);
    socket.__metacellsCallerMediaFormat = normalizeTelnyxMediaFormat(start.media_format);
    console.log(JSON.stringify({
      ts: new Date().toISOString(),
      level: 'info',
      scope: 'caller-live',
      event: 'telnyx.media.start',
      actionId,
      mediaFormat: socket.__metacellsCallerMediaFormat,
    }));
    broadcastCallerLiveEvent(actionId, {
      type: 'telnyx.media.ready',
      role: 'system',
      status: CHANNEL_STATUSES.CONNECTED,
      text: 'Call audio connected.',
    });
    return;
  }
  if (event === 'media') {
    const media = asPlainObject(payload.media);
    const audio = normalizeText(media.payload);
    if (!audio || !hasCallerLiveClients(actionId)) return;
    const format = socket.__metacellsCallerMediaFormat || normalizeTelnyxMediaFormat();
    const track = normalizeText(media.track);
    socket.__metacellsCallerMediaFrameCount = (socket.__metacellsCallerMediaFrameCount || 0) + 1;
    socket.__metacellsCallerMediaTrackCounts = {
      ...asPlainObject(socket.__metacellsCallerMediaTrackCounts),
      [track || 'unknown']: Number(asPlainObject(socket.__metacellsCallerMediaTrackCounts)[track || 'unknown']) + 1 || 1,
    };
    if (socket.__metacellsCallerMediaFrameCount === 1) {
      console.log(JSON.stringify({
        ts: new Date().toISOString(),
        level: 'info',
        scope: 'caller-live',
        event: 'telnyx.media.first_frame',
        actionId,
        track,
        format,
      }));
    }
    if (track === 'inbound') {
      appendCallerTranslatorAudio(actionId, audio);
    }
    broadcastCallerLiveEvent(actionId, {
      type: 'audio.delta',
      role: track === 'inbound' ? 'callee' : 'call',
      source: 'telnyx',
      track,
      audio,
      format: format.encoding,
      sampleRate: format.sampleRate,
    });
    return;
  }
  if (event === 'stop') {
    broadcastCallerLiveEvent(actionId, {
      type: 'telnyx.media.stopped',
      role: 'system',
      status: CHANNEL_DELIVERY_STATUSES.COMPLETED,
      text: 'Call audio disconnected.',
    });
  }
}

function handleCallerMediaStreamSocket(socket, actionId) {
  socket.__metacellsCallerMediaFormat = normalizeTelnyxMediaFormat();
  socket.__metacellsCallerMediaFrameCount = 0;
  socket.__metacellsCallerMediaTrackCounts = {};
  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    level: 'info',
    scope: 'caller-live',
    event: 'telnyx.media.socket_connected',
    actionId,
  }));
  broadcastCallerLiveEvent(actionId, {
    type: 'telnyx.media.connected',
    role: 'system',
    status: CHANNEL_STATUSES.CONNECTED,
    text: 'Call audio stream connected.',
  });
  socket.on('message', (message) => handleCallerMediaStreamMessage(actionId, socket, message));
  socket.on('close', () => {
    console.log(JSON.stringify({
      ts: new Date().toISOString(),
      level: 'info',
      scope: 'caller-live',
      event: 'telnyx.media.socket_closed',
      actionId,
      frameCount: socket.__metacellsCallerMediaFrameCount || 0,
      trackCounts: asPlainObject(socket.__metacellsCallerMediaTrackCounts),
    }));
    broadcastCallerLiveEvent(actionId, {
      type: 'telnyx.media.closed',
      role: 'system',
      status: 'closed',
      text: 'Call audio stream closed.',
    });
  });
}

export function setupCallerLiveWebSocketServer(server) {
  const wss = new WebSocketServer({ noServer: true });
  const heartbeatInterval = setInterval(() => {
    wss.clients.forEach((client) => {
      if (!client || client.readyState !== WebSocket.OPEN) return;
      if (client.__metacellsCallerRoute === 'media') return;
      sendCallerLiveSocket(client, { type: 'live.heartbeat', timestamp: new Date().toISOString() });
    });
  }, 15000);
  if (typeof heartbeatInterval.unref === 'function') heartbeatInterval.unref();

  server.on('upgrade', (request, socket, head) => {
    const liveActionId = parseCallerLiveCallId(request && request.url);
    const mediaActionId = parseCallerMediaStreamCallId(request && request.url);
    const actionId = liveActionId || mediaActionId;
    if (!actionId) return;
    if (!actionId.startsWith(CALLER_API_STATE_PREFIX)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if (liveActionId) {
      if (!isCallerApiUpgradeAuthorized(request)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request, actionId, 'live');
      });
      return;
    }
    (async () => {
      const state = await VoiceFormulaState.findOneAsync(actionId);
      if (!state || !isCallerMediaStreamUpgradeAuthorized(request, state)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request, actionId, 'media');
      });
    })().catch(() => {
      socket.write('HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n');
      socket.destroy();
    });
  });

  wss.on('connection', async (socket, request, actionId, route = 'live') => {
    socket.__metacellsCallerRoute = route;
    if (route === 'media') {
      handleCallerMediaStreamSocket(socket, actionId);
      return;
    }
    const state = asPlainObject(await VoiceFormulaState.findOneAsync(actionId));
    if (!state._id) {
      socket.close(4404, 'Caller call not found');
      return;
    }
    const context = await getCallerVoiceContext().catch(() => null);
    if (!context || !context.settings || !context.settings.openaiApiKey) {
      socket.close(4500, 'Voice context unavailable');
      return;
    }
    socket.__metacellsCallerVoiceSettings = context.settings;
    addCallerLiveClient(actionId, socket);
    sendCallerLiveSocket(socket, {
      type: 'live.connected',
      callId: actionId,
      status: normalizeCallerStatus(state.status || state.record && state.record.status),
      timestamp: new Date().toISOString(),
      text: 'Connected to Caller live session.',
    });
    socket.on('message', (message) => handleCallerLiveClientMessage(actionId, socket, message));
    socket.on('error', () => {});
    broadcastCallerLiveEvent(actionId, {
      type: 'live.client_joined',
      status: normalizeCallerStatus(state.status || state.record && state.record.status),
    });
  });

  wss.on('close', () => clearInterval(heartbeatInterval));
  return wss;
}

function createVoiceMiddleware() {
  const router = express.Router();

  router.post('/api/caller/calls', async (req, res) => {
    if (!requireCallerApiAuth(req, res)) return;
    try {
      const result = await startCallerCall(getRequestPayload(req));
      res.status(201).json(result);
    } catch (error) {
      res.status(error.statusCode || 500).json({
        ok: false,
        error: formatNestedError(error) || 'Failed to start caller call',
        errorType: 'caller-call-start-failed',
      });
    }
  });

  router.post('/api/caller/task-transcriptions', async (req, res) => {
    if (!requireCallerApiAuth(req, res)) return;
    try {
      res.json(await transcribeCallerTaskAudio(getRequestPayload(req)));
    } catch (error) {
      res.status(error.statusCode || 500).json({
        ok: false,
        error: formatNestedError(error) || 'Failed to transcribe caller task',
        errorType: 'caller-task-transcription-failed',
      });
    }
  });

  router.get('/api/caller/calls', async (req, res) => {
    if (!requireCallerApiAuth(req, res)) return;
    try {
      res.json(await listCallerCalls());
    } catch (error) {
      res.status(error.statusCode || 500).json({
        ok: false,
        error: formatNestedError(error) || 'Failed to list caller calls',
        errorType: 'caller-call-list-failed',
      });
    }
  });

  router.get('/api/caller/calls/:callId', async (req, res) => {
    if (!requireCallerApiAuth(req, res)) return;
    try {
      res.json(await getCallerCall(req.params.callId));
    } catch (error) {
      res.status(error.statusCode || 500).json({
        ok: false,
        error: formatNestedError(error) || 'Failed to load caller call',
        errorType: 'caller-call-load-failed',
      });
    }
  });

  router.post('/api/caller/calls/:callId/hangup', async (req, res) => {
    if (!requireCallerApiAuth(req, res)) return;
    try {
      res.json(await hangUpCallerCall(req.params.callId));
    } catch (error) {
      res.status(error.statusCode || 500).json({
        ok: false,
        error: formatNestedError(error) || 'Failed to hang up caller call',
        errorType: 'caller-call-hangup-failed',
      });
    }
  });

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

  router.post('/channels/voice/telnyx/status', async (req, res) => {
    try {
      const result = await processTelnyxStatusWebhook(req);
      res.json(result);
    } catch (error) {
      res.status(error.statusCode || 400).json({
        ok: false,
        error: formatNestedError(error) || 'Telnyx status webhook failed',
      });
    }
  });

  router.get('/channels/voice/recording/:token', async (req, res) => {
    try {
      const result = await resolveVoiceRecordingRedirect(req.params.token);
      if (!result || !result.url) {
        res.status(404).type('text/plain').send('Recording not found');
        return;
      }
      res.set('Cache-Control', 'no-store');
      res.redirect(302, result.url);
    } catch (error) {
      res.status(error.statusCode || 500).type('text/plain').send(
        formatNestedError(error) || 'Failed to open recording',
      );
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
