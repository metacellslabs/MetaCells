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
const OPENAI_MONITOR_CLOSE_MS = 75 * 60 * 1000;

export const VoiceFormulaState = defineModel('voice_formula_state');
const ACTIVE_OPENAI_CALL_MONITORS = new Map();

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

function buildVoiceRuntimeSettings(settingsInput = {}) {
  const settings = asPlainObject(settingsInput);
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
  const fromNumber = normalizePhoneNumber(firstNonEmpty(settings.fromNumber, process.env.TWILIO_FROM_NUMBER));
  const provider = normalizeText(settings.provider || 'twilio').toLowerCase();
  const apiBaseUrl =
    normalizeText(settings.twilioApiBaseUrl || settings.apiBaseUrl) ||
    DEFAULT_TWILIO_API_BASE_URL;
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

  if (provider !== 'twilio') {
    throw new Error(`Unsupported voice provider: ${provider}`);
  }
  if (!accountSid) throw new Error('Twilio account SID is required');
  if (!authToken) throw new Error('Twilio auth token is required');
  if (!fromNumber) throw new Error('Twilio from number is required');
  if (!isValidE164(fromNumber)) {
    throw new Error('Twilio from number must be E.164, for example +15551234567');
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

async function resolveVoiceChannelContext(preferredLabel = '', contextOrOptions = null) {
  const channel = await findConfiguredChannelByConnectorId(VOICE_CONNECTOR_ID, {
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

function buildStatusCallbackUrl(settings, actionId = '') {
  if (!settings.publicBaseUrl) return '';
  const url = new URL('/channels/voice/twilio/status', settings.publicBaseUrl);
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
      provider: 'twilio',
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
      actionId,
      messageId,
      price: payload.price || '',
      errorCode: payload.error_code || '',
      errorMessage: payload.error_message || '',
    },
  });
  return { payload, eventDoc };
}

async function startCall({ channel, settings, to, task, actionId = '' }) {
  const phone = normalizePhoneNumber(to);
  const callTask = normalizeText(task);
  if (!isValidE164(phone)) throw new Error('Call phone number must be E.164');
  if (!callTask) throw new Error('Call task is required');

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
    data: {
      actionId,
      callId,
      duration: payload.duration || '',
      sipDestinationUri: settings.sipDestinationUri ? 'configured' : '',
    },
  });
  return { payload, eventDoc };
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
      provider: 'twilio',
      channelId: normalizeText(channel && channel.id),
      eventsViewUrl: eventDoc && eventDoc._id ? `/channel-events/${eventDoc._id}` : '',
      createdAt: new Date().toISOString(),
    },
  };
}

function buildResolvedCallResult(channel, settings, input, payload, eventDoc) {
  const status = normalizeText(payload.status) || 'queued';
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
      status,
      outcome: status,
      summary: `Call ${status}`,
      result: {},
      transcript: [],
      task: normalizeText(input.task),
      to: normalizePhoneNumber(input.phone || input.to),
      from: settings.fromNumber,
      provider: 'twilio',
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
    voice: settings.defaultVoice,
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
    clearTimeout(closeTimer);
    ACTIVE_OPENAI_CALL_MONITORS.delete(normalizedCallId);
    await finalizeOpenAICallMonitor({
      channel,
      actionId: normalizedActionId,
      monitorState,
      status,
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
    handleOpenAIRealtimeEvent({
      channel,
      actionId: normalizedActionId,
      monitorState,
      event,
    }).catch((error) => {
      monitorState.errors.push({ message: formatNestedError(error) });
    });
  });

  ws.on('error', (error) => {
    monitorState.errors.push({ message: formatNestedError(error) });
  });

  ws.on('close', () => {
    finalize(monitorState.report ? 'completed' : 'hung_up').catch(() => {});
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

async function processOpenAISipWebhook(req) {
  const rawBody = getRawBodyText(req);
  const payload = req && req.body && typeof req.body === 'object'
    ? req.body
    : JSON.parse(rawBody || '{}');
  const actionId = getSipHeaderValue(payload, 'x-metacells-action-id');
  const existingState = actionId ? await VoiceFormulaState.findOneAsync(actionId) : null;
  const channelId = normalizeText(existingState && existingState.channelId);
  const channel =
    (channelId ? await findConfiguredChannelById(channelId) : null) ||
    (await findConfiguredChannelByConnectorId(VOICE_CONNECTOR_ID, {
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

  if (normalizeText(payload.type) !== 'realtime.call.incoming') {
    return { ok: true, ignored: true };
  }

  const callId = normalizeText(payload && payload.data && payload.data.call_id);
  if (!callId) throw new Error('OpenAI SIP webhook is missing call_id');
  const record = asPlainObject(existingState && existingState.record);
  await callOpenAIRealtimeCallApi(
    settings,
    callId,
    'accept',
    buildOpenAIAcceptPayload(settings, record),
  );

  const eventDoc = await insertVoiceEvent(channel, {
    event: 'voice.call.openai_accepted',
    messageId: callId,
    threadId: callId,
    status: 'accepted',
    data: {
      actionId,
      callId,
      openaiEventId: normalizeText(payload.id),
    },
  });

  if (existingState && actionId) {
    await VoiceFormulaState.updateAsync(actionId, {
      $set: {
        openaiCallId: callId,
        openaiMonitorStatus: 'starting',
        record: {
          ...record,
          openaiCallId: callId,
          status: 'accepted',
          eventsViewUrl: eventDoc && eventDoc._id ? `/channel-events/${eventDoc._id}` : record.eventsViewUrl,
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

  return { ok: true, callId };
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
    const { _id, state } = await loadVoiceFormulaState(input);
    const requestSignature = buildVoiceFormulaRequestSignature({
      ...input,
      channelId: normalizeText(channel && channel.id),
    });

    if (
      normalizeText(state.requestSignature) === requestSignature &&
      normalizeText(state.status)
    ) {
      return {
        pending: false,
        state: 'resolved',
        error: '',
        computedValue: normalizeText(state.computedValue || state.status),
        displayValue: normalizeText(state.displayValue || state.status),
        record: asPlainObject(state.record),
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
      const result = await processOpenAISipWebhook(req);
      res.json(result);
    } catch (error) {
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
  summary: 'Twilio-backed voice channel for SMS and outbound call MVP.',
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
