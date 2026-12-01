import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import path from 'node:path';

import { connectToPostgresTestDatabase } from './helpers/postgres-test-db.mjs';
import { installDefaultSettingsMutationLock } from './helpers/default-settings-lock.mjs';
import { defineModel } from '../lib/orm.js';
import {
  AppSettings,
  DEFAULT_SETTINGS_ID,
  ensureDefaultSettings,
} from '../imports/api/settings/index.js';
import { AppUsers } from '../imports/api/auth/index.js';
import { invokeMethodWithContext } from '../lib/rpc.js';
import { resolveChannelFormulaInvocation } from '../imports/api/channels/formula-runtime.js';
import {
  processOpenAISipWebhook,
  processTelnyxStatusWebhook,
  startCallerCall,
  listCallerCalls,
  sendOperatorHoldToOpenAIMonitor,
  sendOperatorInstructionToOpenAIMonitor,
  startOpenAICallMonitor,
  validateOpenAIWebhookSignature,
  validateTelnyxWebhookSignature,
  validateTwilioWebhookSignature,
  validateZadarmaWebhookSignature,
  VoiceFormulaState,
} from '../imports/api/channels/server/handlers/voice.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);
installDefaultSettingsMutationLock(test);
const TestSheets = defineModel('sheets');
process.env.METACELLS_VOICE_CALLS_ENABLED ||= '1';

async function connectTestDb() {
  await connectToPostgresTestDatabase();
}

function snapshotEnv(keys) {
  return Object.fromEntries(keys.map((key) => [key, process.env[key]]));
}

function restoreEnv(snapshot) {
  Object.keys(snapshot).forEach((key) => {
    if (snapshot[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = snapshot[key];
    }
  });
}

function wait(ms = 20) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatUtcDateTime(date) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
}

async function withVoiceChannel(channel, fn) {
  await ensureDefaultSettings();
  const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
  const originalChannels = structuredClone(
    Array.isArray(current && current.communicationChannels)
      ? current.communicationChannels
      : [],
  );
  try {
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: originalChannels.concat([channel]),
          updatedAt: new Date(),
        },
      },
    );
    return await fn();
  } finally {
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: originalChannels,
          updatedAt: new Date(),
        },
      },
    );
  }
}

async function withCommunicationChannels(channels, fn) {
  await ensureDefaultSettings();
  const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
  const originalChannels = structuredClone(
    Array.isArray(current && current.communicationChannels)
      ? current.communicationChannels
      : [],
  );
  try {
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: Array.isArray(channels) ? channels : [],
          updatedAt: new Date(),
        },
      },
    );
    return await fn();
  } finally {
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: originalChannels,
          updatedAt: new Date(),
        },
      },
    );
  }
}

test('voice SMS formula invokes Twilio once for the same cell inputs', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const originalEnv = snapshotEnv([
    'TWILIO_ACCOUNT_SID',
    'TWILIO_AUTH_TOKEN',
    'TWILIO_WEBHOOK_AUTH_TOKEN',
    'METACELLS_PUBLIC_BASE_URL',
  ]);
  const stateId = 'voice:sheet-voice-test:sheet-1:A1:sms';
  const fetchCalls = [];

  process.env.TWILIO_ACCOUNT_SID = 'AC00000000000000000000000000000000';
  process.env.TWILIO_AUTH_TOKEN = 'test-auth-token';
  process.env.TWILIO_WEBHOOK_AUTH_TOKEN = 'test-webhook-token';
  process.env.METACELLS_PUBLIC_BASE_URL = 'https://metacells.test';

  global.fetch = async (url, options = {}) => {
    const href = String(url || '');
    fetchCalls.push({ url: href, body: String(options.body || '') });
    assert.ok(href.endsWith('/Accounts/AC00000000000000000000000000000000/Messages.json'));
    const params = new URLSearchParams(String(options.body || ''));
    assert.equal(params.get('To'), '+15551234567');
    assert.equal(params.get('From'), '+15557654321');
    assert.equal(params.get('Body'), 'hello from test');
    assert.ok(
      params
        .get('StatusCallback')
        .startsWith('https://metacells.test/channels/voice/twilio/status?'),
    );
    return {
      ok: true,
      status: 201,
      statusText: 'Created',
      async text() {
        return JSON.stringify({
          sid: 'SM00000000000000000000000000000000',
          status: 'queued',
        });
      },
    };
  };

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await withVoiceChannel(
      {
        id: 'voice-test-channel',
        connectorId: 'voice',
        type: 'voice',
        label: 'voice-test',
        enabled: true,
        status: 'connected',
        settings: {
          provider: 'twilio',
          fromNumber: '+15557654321',
          authTokenRef: 'TWILIO_AUTH_TOKEN',
          webhookAuthTokenRef: 'TWILIO_WEBHOOK_AUTH_TOKEN',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      async () => {
        const input = {
          connectorId: 'voice',
          kind: 'sms',
          channelLabel: 'voice-test',
          phone: '+15551234567',
          text: 'hello from test',
          sheetDocumentId: 'sheet-voice-test',
          activeSheetId: 'sheet-1',
          rootCellId: 'A1',
        };
        const firstResult = await resolveChannelFormulaInvocation(input);
        const secondResult = await resolveChannelFormulaInvocation(input);

        assert.equal(firstResult.state, 'resolved');
        assert.equal(firstResult.displayValue, 'queued');
        assert.equal(secondResult.state, 'resolved');
        assert.equal(secondResult.displayValue, 'queued');
        assert.equal(fetchCalls.length, 1);
      },
    );
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
    await VoiceFormulaState.removeAsync({ _id: stateId });
  }
});

test('voice SMS formula sends Telnyx messages with configured SMS sender', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const originalEnv = snapshotEnv([
    'TELNYX_API_KEY',
    'TELNYX_CONNECTION_ID',
    'TELNYX_SMS_FROM_NUMBER',
    'OPENAI_SIP_DESTINATION_URI',
    'METACELLS_PUBLIC_BASE_URL',
  ]);
  const stateId = 'voice:sheet-voice-test:sheet-1:A4:sms';
  const fetchCalls = [];

  process.env.TELNYX_API_KEY = 'test-telnyx-key';
  process.env.TELNYX_CONNECTION_ID = 'telnyx-connection-1';
  process.env.TELNYX_SMS_FROM_NUMBER = '+12814298969';
  process.env.OPENAI_SIP_DESTINATION_URI = 'sip:proj_test@sip.api.openai.com;transport=tls';
  process.env.METACELLS_PUBLIC_BASE_URL = 'https://metacells.test';

  global.fetch = async (url, options = {}) => {
    const href = String(url || '');
    const payload = JSON.parse(String(options.body || '{}'));
    fetchCalls.push({ url: href, payload });
    assert.equal(href, 'https://api.telnyx.com/v2/messages');
    assert.equal(options.headers.Authorization, 'Bearer test-telnyx-key');
    assert.equal(payload.from, '+12814298969');
    assert.equal(payload.to, '+15551234567');
    assert.equal(payload.text, 'hello from telnyx');
    assert.ok(
      payload.webhook_url.startsWith('https://metacells.test/channels/voice/telnyx/status?'),
    );
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return JSON.stringify({ data: { id: 'telnyx-message-1', to: [{ status: 'queued' }] } });
      },
    };
  };

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await withVoiceChannel(
      {
        id: 'voice-telnyx-sms-test-channel',
        connectorId: 'voice',
        type: 'voice',
        label: 'voice-telnyx-sms-test',
        enabled: true,
        status: 'connected',
        settings: {
          provider: 'telenyx',
          fromNumber: '+15557654321',
          telnyxApiKeyRef: 'TELNYX_API_KEY',
          telnyxConnectionId: 'telnyx-connection-1',
          publicBaseUrl: 'https://metacells.test',
          sipDestinationUri: 'sip:proj_test@sip.api.openai.com;transport=tls',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      async () => {
        const result = await resolveChannelFormulaInvocation({
          connectorId: 'voice',
          kind: 'sms',
          channelLabel: 'voice-telnyx-sms-test',
          phone: '+15551234567',
          text: 'hello from telnyx',
          sheetDocumentId: 'sheet-voice-test',
          activeSheetId: 'sheet-1',
          rootCellId: 'A4',
        });

        assert.equal(result.state, 'resolved');
        assert.equal(result.displayValue, 'queued');
        assert.equal(result.record.provider, 'telnyx');
        assert.equal(result.record.from, '+12814298969');
        assert.equal(fetchCalls.length, 1);
      },
    );
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
    await VoiceFormulaState.removeAsync({ _id: stateId });
  }
});

test('Telnyx SMS webhook updates formula state after provider delivery', async () => {
  await connectTestDb();

  const originalEnv = snapshotEnv(['TELNYX_API_KEY', 'TELNYX_SMS_FROM_NUMBER']);
  const sheetDocumentId = 'sheet-voice-webhook-runtime-test';
  const stateId = `voice:${sheetDocumentId}:sheet-1:A5:sms`;

  process.env.TELNYX_API_KEY = 'test-telnyx-key';
  process.env.TELNYX_SMS_FROM_NUMBER = '+12814298969';

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await TestSheets.removeAsync({ _id: sheetDocumentId });
    await TestSheets.insertAsync({
      _id: sheetDocumentId,
      name: 'Voice webhook runtime test',
      workbook: { sheets: { 'sheet-1': { cells: {} } } },
      runtimeWorkbook: {
        sheets: {
          'sheet-1': {
            cells: {
              A5: {
                state: 'resolved',
                value: 'queued',
                displayValue: 'queued',
                computedVersion: 1,
              },
            },
          },
        },
      },
      createdAt: new Date(),
      updatedAt: new Date(),
      runtimeUpdatedAt: new Date(),
    });
    await VoiceFormulaState.createAsync({
      _id: stateId,
      channelId: 'voice-telnyx-sms-webhook-test-channel',
      status: 'queued',
      displayValue: 'queued',
      computedValue: 'queued',
      record: {
        type: 'voice.sms_result',
        provider: 'telnyx',
        messageId: 'telnyx-message-delivered-1',
        from: '+12814298969',
        to: '+15551234567',
        status: 'queued',
      },
    });
    await withVoiceChannel(
      {
        id: 'voice-telnyx-sms-webhook-test-channel',
        connectorId: 'voice',
        type: 'voice',
        label: 'voice-telnyx-sms-webhook-test',
        enabled: true,
        status: 'connected',
        settings: {
          provider: 'telnyx',
          fromNumber: '+15557654321',
          telnyxApiKeyRef: 'TELNYX_API_KEY',
          telnyxConnectionId: 'telnyx-connection-1',
          smsFromNumber: '+12814298969',
          sipDestinationUri: 'sip:proj_test@sip.api.openai.com;transport=tls',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      async () => {
        const result = await processTelnyxStatusWebhook({
          query: {},
          rawBody: Buffer.from('{}'),
          body: {
            data: {
              id: 'evt-telnyx-message-delivered-1',
              event_type: 'message.delivered',
              payload: {
                id: 'telnyx-message-delivered-1',
                direction: 'outbound',
                from: { phone_number: '+12814298969' },
                to: [{ phone_number: '+15551234567', status: 'delivered' }],
                text: 'hello from telnyx',
              },
            },
          },
          get() {
            return '';
          },
        });
        const state = await VoiceFormulaState.findOneAsync(stateId);
        assert.equal(result.ok, true);
        assert.equal(state.status, 'delivered');
        assert.equal(state.displayValue, 'delivered');
        assert.equal(state.record.status, 'delivered');
        assert.match(state.record.deliveredAt, /^\d{4}-\d{2}-\d{2}T/);
        const sheet = await TestSheets.findOneAsync(sheetDocumentId);
        const runtimeCell = sheet.runtimeWorkbook.sheets['sheet-1'].cells.A5;
        assert.equal(runtimeCell.state, 'resolved');
        assert.equal(runtimeCell.displayValue, 'delivered');
        assert.equal(runtimeCell.value, 'delivered');
      },
    );
  } finally {
    restoreEnv(originalEnv);
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await TestSheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('Telnyx recording saved webhook stores recording without overwriting completed call summary', async () => {
  await connectTestDb();

  const originalEnv = snapshotEnv(['TELNYX_API_KEY']);
  const sheetDocumentId = 'sheet-voice-recording-webhook-test';
  const stateId = `voice:${sheetDocumentId}:sheet-1:D6:call`;

  process.env.TELNYX_API_KEY = 'test-telnyx-key';

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await TestSheets.removeAsync({ _id: sheetDocumentId });
    await TestSheets.insertAsync({
      _id: sheetDocumentId,
      name: 'Voice recording webhook test',
      workbook: { sheets: { 'sheet-1': { cells: {} } } },
      runtimeWorkbook: {
        sheets: {
          'sheet-1': {
            cells: {
              D6: {
                state: 'resolved',
                value: 'Completed summary',
                displayValue: 'Completed summary',
                computedVersion: 1,
              },
            },
          },
        },
      },
      createdAt: new Date(),
      updatedAt: new Date(),
      runtimeUpdatedAt: new Date(),
    });
    await VoiceFormulaState.createAsync({
      _id: stateId,
      channelId: 'voice-telnyx-recording-test-channel',
      kind: 'call',
      status: 'completed',
      displayValue: 'Completed summary',
      computedValue: 'Completed summary',
      record: {
        type: 'voice.call_result',
        provider: 'telnyx',
        callId: 'telnyx-phone-leg-recording-1',
        status: 'completed',
        outcome: 'completed',
        summary: 'Completed summary',
      },
    });
    await withVoiceChannel(
      {
        id: 'voice-telnyx-recording-test-channel',
        connectorId: 'voice',
        type: 'voice',
        label: 'voice-telnyx-recording-test',
        enabled: true,
        status: 'connected',
        settings: {
          provider: 'telnyx',
          fromNumber: '+15557654321',
          telnyxApiKeyRef: 'TELNYX_API_KEY',
          telnyxConnectionId: 'telnyx-connection-1',
          sipDestinationUri: 'sip:proj_test@sip.api.openai.com;transport=tls',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      async () => {
        const result = await processTelnyxStatusWebhook({
          query: {},
          rawBody: Buffer.from('{}'),
          body: {
            data: {
              id: 'evt-telnyx-recording-saved-1',
              event_type: 'call.recording.saved',
              payload: {
                recording_id: 'recording-1',
                call_leg_id: 'telnyx-phone-leg-recording-1',
                call_session_id: 'telnyx-session-recording-1',
                format: 'mp3',
                channels: 'single',
                recording_started_at: '2026-05-15T20:21:16Z',
                recording_ended_at: '2026-05-15T20:21:32Z',
                recording_urls: {
                  mp3: 'https://recordings.example.test/call.mp3',
                },
              },
            },
          },
          get() {
            return '';
          },
        });
        const state = await VoiceFormulaState.findOneAsync(stateId);
        assert.equal(result.ok, true);
        assert.equal(state.status, 'completed');
        assert.match(state.displayValue, /^Completed summary/);
        assert.match(state.displayValue, /\[Audio recording\]\(\/channels\/voice\/recording\//);
        assert.equal(state.record.recordingId, 'recording-1');
        assert.equal(state.record.recordingUrl, 'https://recordings.example.test/call.mp3');
        assert.match(state.record.recordingAccessToken, /^[A-Za-z0-9_-]+$/);
        assert.equal(state.record.recordings.length, 1);
        const sheet = await TestSheets.findOneAsync(sheetDocumentId);
        const runtimeCell = sheet.runtimeWorkbook.sheets['sheet-1'].cells.D6;
        assert.match(runtimeCell.displayValue, /^Completed summary/);
        assert.match(runtimeCell.displayValue, /\[Audio recording\]\(\/channels\/voice\/recording\//);
        assert.match(
          runtimeCell.meta.voice.callRecordingUrl,
          /^\/channels\/voice\/recording\//,
        );
      },
    );
  } finally {
    restoreEnv(originalEnv);
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await TestSheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('voice SMS formula stores current Telnyx provider failure', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const originalEnv = snapshotEnv([
    'TELNYX_API_KEY',
    'TELNYX_CONNECTION_ID',
    'TELNYX_SMS_FROM_NUMBER',
    'OPENAI_SIP_DESTINATION_URI',
  ]);
  const stateId = 'voice:sheet-voice-test:sheet-1:A6:sms';

  process.env.TELNYX_API_KEY = 'test-telnyx-key';
  process.env.TELNYX_CONNECTION_ID = 'telnyx-connection-1';
  process.env.TELNYX_SMS_FROM_NUMBER = '+12814298969';
  process.env.OPENAI_SIP_DESTINATION_URI = 'sip:proj_test@sip.api.openai.com;transport=tls';

  global.fetch = async () => ({
    ok: false,
    status: 422,
    statusText: 'Unprocessable Entity',
    async text() {
      return JSON.stringify({
        errors: [{ detail: 'The destination is not whitelisted.' }],
      });
    },
  });

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await withVoiceChannel(
      {
        id: 'voice-telnyx-sms-failure-test-channel',
        connectorId: 'voice',
        type: 'voice',
        label: 'voice-telnyx-sms-failure-test',
        enabled: true,
        status: 'connected',
        settings: {
          provider: 'telnyx',
          fromNumber: '+15557654321',
          telnyxApiKeyRef: 'TELNYX_API_KEY',
          telnyxConnectionId: 'telnyx-connection-1',
          smsFromNumber: '+12814298969',
          sipDestinationUri: 'sip:proj_test@sip.api.openai.com;transport=tls',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      async () => {
        const result = await resolveChannelFormulaInvocation({
          connectorId: 'voice',
          kind: 'sms',
          channelLabel: 'voice-telnyx-sms-failure-test',
          phone: '+995559000001',
          text: 'hello from telnyx',
          sheetDocumentId: 'sheet-voice-test',
          activeSheetId: 'sheet-1',
          rootCellId: 'A6',
        });
        const state = await VoiceFormulaState.findOneAsync(stateId);
        assert.equal(result.state, 'resolved');
        assert.equal(result.displayValue, 'failed');
        assert.match(result.error, /destination is not whitelisted/);
        assert.equal(state.status, 'failed');
        assert.equal(state.displayValue, 'failed');
        assert.match(state.error, /destination is not whitelisted/);
        assert.equal(state.record.to, '+995559000001');
        assert.equal(state.record.status, 'failed');
      },
    );
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
    await VoiceFormulaState.removeAsync({ _id: stateId });
  }
});

test('voice call formula is disabled until deployment feature flag is enabled', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const originalEnv = snapshotEnv(['METACELLS_VOICE_CALLS_ENABLED']);
  const stateId = 'voice:sheet-voice-test:sheet-1:A2:call';
  const fetchCalls = [];

  process.env.METACELLS_VOICE_CALLS_ENABLED = '0';
  global.fetch = async (url, options = {}) => {
    fetchCalls.push({ url: String(url || ''), body: String(options.body || '') });
    throw new Error('provider fetch must not be called when voice calls are disabled');
  };

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    const result = await resolveChannelFormulaInvocation({
      connectorId: 'voice',
      kind: 'call',
      channelLabel: 'voice-test',
      phone: '+15551234567',
      text: 'Call only when enabled',
      sheetDocumentId: 'sheet-voice-test',
      activeSheetId: 'sheet-1',
      rootCellId: 'A2',
    });

    assert.equal(result.state, 'resolved');
    assert.equal(result.displayValue, 'voice_calls_disabled');
    assert.equal(fetchCalls.length, 0);
    const state = await VoiceFormulaState.findOneAsync(stateId);
    assert.equal(state.status, 'voice_calls_disabled');
    assert.equal(state.record.outcome, 'voice_calls_disabled');
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
    await VoiceFormulaState.removeAsync({ _id: stateId });
  }
});

test('voice call formula stores current failure reason for invalid phone input', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const originalEnv = snapshotEnv([
    'METACELLS_VOICE_CALLS_ENABLED',
    'METACELLS_CALLS_VOICE_ENABLED',
    'TELNYX_API_KEY',
  ]);
  const stateId = 'voice:sheet-voice-test:sheet-1:A3:call';
  const fetchCalls = [];

  delete process.env.METACELLS_VOICE_CALLS_ENABLED;
  process.env.METACELLS_CALLS_VOICE_ENABLED = '1';
  process.env.TELNYX_API_KEY = 'test-telnyx-key';
  global.fetch = async (url, options = {}) => {
    fetchCalls.push({ url: String(url || ''), body: String(options.body || '') });
    throw new Error('provider fetch must not be called for invalid phone input');
  };

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await withVoiceChannel(
      {
        id: 'voice-invalid-phone-test-channel',
        connectorId: 'voice',
        type: 'voice',
        label: 'voice-invalid-phone-test',
        enabled: true,
        status: 'connected',
        settings: {
          provider: 'telnyx',
          fromNumber: '+15557654321',
          telnyxApiKeyRef: 'TELNYX_API_KEY',
          telnyxConnectionId: 'telnyx-connection-1',
          publicBaseUrl: 'https://metacells.test',
          sipDestinationUri: 'sip:proj_test@sip.api.openai.com;transport=tls',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      async () => {
        const result = await resolveChannelFormulaInvocation({
          connectorId: 'voice',
          kind: 'call',
          channelLabel: 'voice-invalid-phone-test',
          phone: '5551234567',
          task: 'Ask a question',
          sheetDocumentId: 'sheet-voice-test',
          activeSheetId: 'sheet-1',
          rootCellId: 'A3',
        });

        assert.equal(result.state, 'resolved');
        assert.equal(result.displayValue, 'failed');
        assert.equal(result.error, 'Call phone number must be E.164');
        assert.equal(fetchCalls.length, 0);
        const state = await VoiceFormulaState.findOneAsync(stateId);
        assert.equal(state.status, 'failed');
        assert.equal(state.error, 'Call phone number must be E.164');
        assert.equal(state.record.error, 'Call phone number must be E.164');
      },
    );
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
    await VoiceFormulaState.removeAsync({ _id: stateId });
  }
});

test('settings verifies handoff phone with Telnyx SMS code', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const originalEnv = snapshotEnv([
    'METACELLS_VOICE_CALLS_ENABLED',
    'TELNYX_API_KEY',
    'TELNYX_SMS_FROM_NUMBER',
    'METACELLS_AUTH_SECRET',
  ]);
  const userId = 'settings-handoff-user-test';
  let sentCode = '';
  const fetchCalls = [];

  process.env.METACELLS_VOICE_CALLS_ENABLED = '1';
  process.env.TELNYX_API_KEY = 'test-telnyx-key';
  process.env.TELNYX_SMS_FROM_NUMBER = '+358942721719';
  process.env.METACELLS_AUTH_SECRET = 'handoff-test-secret';

  global.fetch = async (url, options = {}) => {
    const payload = JSON.parse(String(options.body || '{}'));
    fetchCalls.push({ url: String(url || ''), payload });
    const match = String(payload.text || '').match(/\b(\d{6})\b/);
    sentCode = match ? match[1] : '';
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return JSON.stringify({ data: { id: 'sms-test' } });
      },
    };
  };

  try {
    await AppUsers.removeAsync({ _id: userId });
    await AppUsers.insertAsync({
      _id: userId,
      email: 'settings-handoff@example.test',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const pending = await invokeMethodWithContext(
      { userId },
      'settings.sendHandoffPhoneVerification',
      '+358401234567',
    );

    assert.equal(pending.status, 'pending');
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, 'https://api.telnyx.com/v2/messages');
    assert.equal(fetchCalls[0].payload.from, '+358942721719');
    assert.equal(fetchCalls[0].payload.to, '+358401234567');
    assert.match(sentCode, /^\d{6}$/);

    const verified = await invokeMethodWithContext(
      { userId },
      'settings.verifyHandoffPhoneCode',
      sentCode,
    );

    assert.equal(verified.status, 'verified');
    assert.equal(verified.verified, true);
    assert.equal(verified.last4, '4567');
    const user = await AppUsers.findOneAsync({ _id: userId });
    assert.equal(user.handoffPhone.verified, true);
    assert.equal(user.handoffPhone.phoneNumber, '+358401234567');
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
    await AppUsers.removeAsync({ _id: userId });
  }
});

test('voice call formula creates Twilio call with escaped task TwiML', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const originalEnv = snapshotEnv(['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN']);
  const stateId = 'voice:sheet-voice-test:sheet-1:B1:call';

  process.env.TWILIO_ACCOUNT_SID = 'AC11111111111111111111111111111111';
  process.env.TWILIO_AUTH_TOKEN = 'test-auth-token';

  global.fetch = async (url, options = {}) => {
    const href = String(url || '');
    assert.ok(href.endsWith('/Accounts/AC11111111111111111111111111111111/Calls.json'));
    const params = new URLSearchParams(String(options.body || ''));
    assert.equal(params.get('To'), '+15551234567');
    assert.equal(params.get('From'), '+15557654321');
    assert.ok(params.get('Twiml').includes('Confirm availability &amp; summarize'));
    assert.deepEqual(params.getAll('StatusCallbackEvent'), [
      'initiated',
      'ringing',
      'answered',
      'completed',
    ]);
    return {
      ok: true,
      status: 201,
      statusText: 'Created',
      async text() {
        return JSON.stringify({
          sid: 'CA00000000000000000000000000000000',
          status: 'queued',
        });
      },
    };
  };

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await withVoiceChannel(
      {
        id: 'voice-call-test-channel',
        connectorId: 'voice',
        type: 'voice',
        label: 'voice-call-test',
        enabled: true,
        status: 'connected',
        settings: {
          provider: 'twilio',
          fromNumber: '+15557654321',
          authTokenRef: 'TWILIO_AUTH_TOKEN',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      async () => {
        const result = await resolveChannelFormulaInvocation({
          connectorId: 'voice',
          kind: 'call',
          channelLabel: 'voice-call-test',
          phone: '+15551234567',
          task: 'Confirm availability & summarize',
          sheetDocumentId: 'sheet-voice-test',
          activeSheetId: 'sheet-1',
          rootCellId: 'B1',
        });

        assert.equal(result.state, 'resolved');
        assert.equal(result.displayValue, 'queued');
        assert.equal(result.record.callId, 'CA00000000000000000000000000000000');
      },
    );
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
    await VoiceFormulaState.removeAsync({ _id: stateId });
  }
});

test('voice handler validates Twilio webhook signatures', () => {
  const url = 'https://metacells.test/channels/voice/twilio/status';
  const params = {
    MessageSid: 'SM00000000000000000000000000000000',
    MessageStatus: 'delivered',
  };
  const signed = Object.keys(params)
    .sort()
    .reduce((result, key) => `${result}${key}${params[key]}`, url);
  const signature = crypto
    .createHmac('sha1', 'test-webhook-token')
    .update(signed)
    .digest('base64');

  assert.equal(
    validateTwilioWebhookSignature({
      url,
      params,
      signature,
      authToken: 'test-webhook-token',
    }),
    true,
  );
  assert.equal(
    validateTwilioWebhookSignature({
      url,
      params,
      signature,
      authToken: 'wrong-token',
    }),
    false,
  );
});

test('voice handler validates Zadarma webhook signatures', () => {
  const params = {
    event: 'NOTIFY_OUT_END',
    internal: '997105',
    destination: '+15551234567',
    call_start: '2026-04-29 12:00:00',
    disposition: 'answered',
  };
  const signature = crypto
    .createHmac('sha1', 'test-zadarma-secret')
    .update(`${params.internal}${params.destination}${params.call_start}`)
    .digest('hex');
  const encodedSignature = Buffer.from(signature).toString('base64');

  assert.equal(
    validateZadarmaWebhookSignature({
      params,
      signature: encodedSignature,
      apiSecret: 'test-zadarma-secret',
    }),
    true,
  );
  assert.equal(
    validateZadarmaWebhookSignature({
      params,
      signature: encodedSignature,
      apiSecret: 'wrong-secret',
    }),
    false,
  );
});

test('voice handler validates Telnyx webhook signatures', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const rawPublicKey = publicKey.export({ format: 'der', type: 'spki' }).slice(-32).toString('base64');
  const timestamp = String(Math.floor(Date.now() / 1000));
  const rawBody = JSON.stringify({
    data: {
      event_type: 'call.initiated',
      payload: { call_leg_id: 'telnyx-leg-1' },
    },
  });
  const signature = crypto
    .sign(null, Buffer.from(`${timestamp}|${rawBody}`), privateKey)
    .toString('base64');

  assert.equal(
    validateTelnyxWebhookSignature({
      rawBody,
      signature,
      timestamp,
      publicKey: rawPublicKey,
    }),
    true,
  );
  assert.equal(
    validateTelnyxWebhookSignature({
      rawBody,
      signature,
      timestamp,
      publicKey: crypto.generateKeyPairSync('ed25519').publicKey
        .export({ format: 'der', type: 'spki' })
        .slice(-32)
        .toString('base64'),
    }),
    false,
  );
});

test('voice call formula creates Telnyx PSTN leg before OpenAI bridge', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const originalEnv = snapshotEnv(['TELNYX_API_KEY', 'TELNYX_CONNECTION_ID']);
  const stateId = 'voice:sheet-voice-test:sheet-1:T1:call';

  process.env.TELNYX_API_KEY = 'test-telnyx-key';
  process.env.TELNYX_CONNECTION_ID = 'telnyx-connection-1';

  const fetchCalls = [];
  global.fetch = async (url, options = {}) => {
    const href = String(url || '');
    assert.equal(href, 'https://api.telnyx.com/v2/calls');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, 'Bearer test-telnyx-key');
    const body = JSON.parse(String(options.body || '{}'));
    fetchCalls.push(body);
    assert.equal(body.connection_id, 'telnyx-connection-1');
    assert.equal(body.from, '+15557654321');
    assert.ok(body.webhook_url.startsWith('https://metacells.test/channels/voice/telnyx/status?'));

    assert.equal(body.to, '+15551234567');
    assert.match(body.command_id, /-phone$/);
    assert.equal(Object.prototype.hasOwnProperty.call(body, 'link_to'), false);
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return JSON.stringify({
          data: {
            call_control_id: 'telnyx-phone-control-1',
            call_leg_id: 'telnyx-phone-leg-1',
            call_session_id: 'telnyx-session-1',
          },
        });
      },
    };
  };

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await withVoiceChannel(
      {
        id: 'voice-telnyx-test-channel',
        connectorId: 'voice',
        type: 'voice',
        label: 'voice-telnyx-test',
        enabled: true,
        status: 'connected',
        settings: {
          provider: 'telnyx',
          fromNumber: '+15557654321',
          telnyxApiKeyRef: 'TELNYX_API_KEY',
          telnyxConnectionId: 'telnyx-connection-1',
          publicBaseUrl: 'https://metacells.test',
          sipDestinationUri: 'sip:proj_test@sip.api.openai.com;transport=tls',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      async () => {
        const result = await resolveChannelFormulaInvocation({
          connectorId: 'voice',
          kind: 'call',
          channelLabel: 'voice-telnyx-test',
          phone: '+15551234567',
          task: 'Ask a question',
          sheetDocumentId: 'sheet-voice-test',
          activeSheetId: 'sheet-1',
          rootCellId: 'T1',
        });

        assert.equal(result.state, 'resolved');
        assert.equal(result.displayValue, 'calling');
        assert.equal(result.record.provider, 'telnyx');
        assert.equal(result.record.callId, 'telnyx-phone-leg-1');
        assert.match(result.record.jobId, /^voice-job-/);
        assert.equal(fetchCalls.length, 1);
      },
    );
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
    await VoiceFormulaState.removeAsync({ _id: stateId });
  }
});

test('caller API wrapper starts Telnyx call once and returns history', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const originalEnv = snapshotEnv([
    'METACELLS_SYSTEM_VOICE_PROVIDER',
    'METACELLS_VOICE_CALLS_ENABLED',
    'METACELLS_PUBLIC_BASE_URL',
    'TELNYX_API_KEY',
    'TELNYX_CONNECTION_ID',
    'TELNYX_FROM_NUMBER',
    'METACELLS_VOICE_SIP_DESTINATION_URI',
  ]);

  process.env.METACELLS_SYSTEM_VOICE_PROVIDER = 'telnyx';
  process.env.METACELLS_VOICE_CALLS_ENABLED = '1';
  process.env.METACELLS_PUBLIC_BASE_URL = 'https://metacells.test';
  process.env.TELNYX_API_KEY = 'test-telnyx-key';
  process.env.TELNYX_CONNECTION_ID = 'telnyx-connection-1';
  process.env.TELNYX_FROM_NUMBER = '+15557654321';
  process.env.METACELLS_VOICE_SIP_DESTINATION_URI = 'sip:proj_test@sip.api.openai.com;transport=tls';

  const fetchCalls = [];
  global.fetch = async (url, options = {}) => {
    const href = String(url || '');
    assert.equal(href, 'https://api.telnyx.com/v2/calls');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, 'Bearer test-telnyx-key');
    const body = JSON.parse(String(options.body || '{}'));
    fetchCalls.push(body);
    assert.equal(body.to, '+15551234567');
    assert.equal(body.from, '+15557654321');
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return JSON.stringify({
          data: {
            call_control_id: 'caller-phone-control-1',
            call_leg_id: 'caller-phone-leg-1',
            call_session_id: 'caller-session-1',
          },
        });
      },
    };
  };

  try {
    const payload = {
      contactName: 'Ada Lovelace',
      phoneNumber: '+15551234567',
      task: 'Ask whether Tuesday works.',
      joinLive: true,
      idempotencyKey: 'caller-test-once',
    };
    const first = await startCallerCall(payload);
    const second = await startCallerCall(payload);
    assert.equal(fetchCalls.length, 1);
    assert.equal(first.callId, second.callId);
    assert.equal(first.status, 'calling');
    assert.equal(fetchCalls[0].stream_track, 'both_tracks');
    assert.equal(fetchCalls[0].stream_codec, 'PCMU');
    assert.ok(fetchCalls[0].stream_auth_token);
    assert.match(
      fetchCalls[0].stream_url,
      /^wss:\/\/metacells\.test\/api\/caller\/calls\/voice%3Acaller%3Acaller%3A/,
    );
    assert.ok(fetchCalls[0].stream_url.includes('/media?stream_token='));
    assert.equal(
      first.liveWebSocketURL,
      `wss://metacells.test/api/caller/calls/${encodeURIComponent(first.callId)}/live`,
    );

    const history = await listCallerCalls();
    const item = history.calls.find((call) => call.id === first.callId);
    assert.ok(item);
    assert.equal(item.contactName, 'Ada Lovelace');
    assert.equal(item.phoneNumber, '+15551234567');
    assert.equal(item.task, 'Ask whether Tuesday works.');
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
    const states = (await VoiceFormulaState.find({ kind: 'call' }).fetchAsync())
      .filter((state) => String(state && state._id || '').startsWith('voice:caller:caller:'));
    for (let index = 0; index < states.length; index += 1) {
      await VoiceFormulaState.removeAsync({ _id: states[index]._id });
    }
  }
});

test('voice call formula blocks parallel Telnyx calls from different cells in one workbook', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const originalEnv = snapshotEnv(['TELNYX_API_KEY', 'TELNYX_CONNECTION_ID']);
  const firstStateId = 'voice:sheet-voice-parallel-test:sheet-1:T3:call';
  const secondStateId = 'voice:sheet-voice-parallel-test:sheet-1:T4:call';
  const fetchCalls = [];

  process.env.TELNYX_API_KEY = 'test-telnyx-key';
  process.env.TELNYX_CONNECTION_ID = 'telnyx-connection-1';

  global.fetch = async (url, options = {}) => {
    const href = String(url || '');
    assert.equal(href, 'https://api.telnyx.com/v2/calls');
    const body = JSON.parse(String(options.body || '{}'));
    fetchCalls.push(body);
    await wait(30);
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return JSON.stringify({
          data: {
            call_control_id: 'telnyx-phone-control-parallel-1',
            call_leg_id: 'telnyx-phone-leg-parallel-1',
            call_session_id: 'telnyx-session-parallel-1',
          },
        });
      },
    };
  };

  try {
    await VoiceFormulaState.removeAsync({ _id: firstStateId });
    await VoiceFormulaState.removeAsync({ _id: secondStateId });
    await withVoiceChannel(
      {
        id: 'voice-telnyx-parallel-test-channel',
        connectorId: 'voice',
        type: 'voice',
        label: 'voice-telnyx-parallel-test',
        enabled: true,
        status: 'connected',
        settings: {
          provider: 'telnyx',
          fromNumber: '+15557654321',
          telnyxApiKeyRef: 'TELNYX_API_KEY',
          telnyxConnectionId: 'telnyx-connection-1',
          publicBaseUrl: 'https://metacells.test',
          sipDestinationUri: 'sip:proj_test@sip.api.openai.com;transport=tls',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      async () => {
        const baseInput = {
          connectorId: 'voice',
          kind: 'call',
          channelLabel: 'voice-telnyx-parallel-test',
          phone: '+15551234567',
          task: 'Ask a question',
          sheetDocumentId: 'sheet-voice-parallel-test',
          activeSheetId: 'sheet-1',
        };
        const [firstResult, secondResult] = await Promise.all([
          resolveChannelFormulaInvocation({ ...baseInput, rootCellId: 'T3' }),
          resolveChannelFormulaInvocation({ ...baseInput, rootCellId: 'T4' }),
        ]);

        assert.equal(fetchCalls.length, 1);
        assert.deepEqual(
          [firstResult.displayValue, secondResult.displayValue].sort(),
          ['blocked_by_active_call', 'calling'],
        );
        const blockedResult = [firstResult, secondResult]
          .find((result) => result.displayValue === 'blocked_by_active_call');
        assert.equal(blockedResult.record.activeCallId, 'telnyx-phone-leg-parallel-1');
      },
    );
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
    await VoiceFormulaState.removeAsync({ _id: firstStateId });
    await VoiceFormulaState.removeAsync({ _id: secondStateId });
  }
});

test('voice call formula reuses completed Telnyx state with legacy signature mismatch', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const originalEnv = snapshotEnv(['TELNYX_API_KEY', 'TELNYX_CONNECTION_ID']);
  const stateId = 'voice:sheet-voice-test:sheet-1:T5:call';
  const fetchCalls = [];

  process.env.TELNYX_API_KEY = 'test-telnyx-key';
  process.env.TELNYX_CONNECTION_ID = 'telnyx-connection-1';

  global.fetch = async (url, options = {}) => {
    fetchCalls.push({ url: String(url || ''), body: String(options.body || '') });
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return JSON.stringify({ data: { call_leg_id: 'unexpected-call' } });
      },
    };
  };

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await VoiceFormulaState.createAsync({
      _id: stateId,
      kind: 'call',
      channelId: 'voice-telnyx-legacy-signature-test-channel',
      requestSignature: 'legacy-signature',
      status: 'completed',
      computedValue: 'Call already completed',
      displayValue: 'Call already completed',
      record: {
        type: 'voice.call_result',
        provider: 'telnyx',
        status: 'completed',
        outcome: 'confirmed',
        summary: 'Call already completed',
        to: '+15551234567',
        from: '+15557654321',
        task: 'Ask a question',
        jobId: 'voice-job-legacy-signature-1',
        callId: 'telnyx-completed-leg-1',
        endedAt: new Date().toISOString(),
      },
    });
    await withVoiceChannel(
      {
        id: 'voice-telnyx-legacy-signature-test-channel',
        connectorId: 'voice',
        type: 'voice',
        label: 'voice-telnyx-legacy-signature-test',
        enabled: true,
        status: 'connected',
        settings: {
          provider: 'telnyx',
          fromNumber: '+15557654321',
          telnyxApiKeyRef: 'TELNYX_API_KEY',
          telnyxConnectionId: 'telnyx-connection-1',
          publicBaseUrl: 'https://metacells.test',
          sipDestinationUri: 'sip:proj_test@sip.api.openai.com;transport=tls',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      async () => {
        const result = await resolveChannelFormulaInvocation({
          connectorId: 'voice',
          kind: 'call',
          channelLabel: 'voice-telnyx-legacy-signature-test',
          phone: '+15551234567',
          task: 'Ask a question',
          sheetDocumentId: 'sheet-voice-test',
          activeSheetId: 'sheet-1',
          rootCellId: 'T5',
        });

        assert.equal(result.state, 'resolved');
        assert.equal(result.displayValue, 'Call already completed');
        assert.equal(result.record.callId, 'telnyx-completed-leg-1');
        assert.equal(fetchCalls.length, 0);
      },
    );
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
    await VoiceFormulaState.removeAsync({ _id: stateId });
  }
});

test('voice call formula never redials a terminal Telnyx state for the same cell', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const originalEnv = snapshotEnv(['TELNYX_API_KEY', 'TELNYX_CONNECTION_ID']);
  const stateId = 'voice:sheet-voice-test:sheet-1:T6:call';
  const fetchCalls = [];

  process.env.TELNYX_API_KEY = 'test-telnyx-key';
  process.env.TELNYX_CONNECTION_ID = 'telnyx-connection-1';

  global.fetch = async (url, options = {}) => {
    fetchCalls.push({ url: String(url || ''), body: String(options.body || '') });
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return JSON.stringify({ data: { call_leg_id: 'unexpected-redial' } });
      },
    };
  };

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await VoiceFormulaState.createAsync({
      _id: stateId,
      kind: 'call',
      channelId: 'voice-telnyx-terminal-redial-test-channel',
      requestSignature: 'old-signature',
      status: 'completed',
      computedValue: 'Original terminal result',
      displayValue: 'Original terminal result',
      record: {
        type: 'voice.call_result',
        provider: 'telnyx',
        status: 'completed',
        outcome: 'confirmed',
        summary: 'Original terminal result',
        to: '+15551234567',
        from: '+15557654321',
        task: 'Original task',
        jobId: 'voice-job-terminal-redial-1',
        callId: 'telnyx-terminal-leg-1',
        endedAt: new Date().toISOString(),
      },
    });
    await withVoiceChannel(
      {
        id: 'voice-telnyx-terminal-redial-test-channel',
        connectorId: 'voice',
        type: 'voice',
        label: 'voice-telnyx-terminal-redial-test',
        enabled: true,
        status: 'connected',
        settings: {
          provider: 'telnyx',
          fromNumber: '+15557654321',
          telnyxApiKeyRef: 'TELNYX_API_KEY',
          telnyxConnectionId: 'telnyx-connection-1',
          publicBaseUrl: 'https://metacells.test',
          sipDestinationUri: 'sip:proj_test@sip.api.openai.com;transport=tls',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      async () => {
        const result = await resolveChannelFormulaInvocation({
          connectorId: 'voice',
          kind: 'call',
          channelLabel: 'voice-telnyx-terminal-redial-test',
          phone: '+15559990000',
          task: 'Changed task that would otherwise redial',
          sheetDocumentId: 'sheet-voice-test',
          activeSheetId: 'sheet-1',
          rootCellId: 'T6',
        });

        assert.equal(result.state, 'resolved');
        assert.equal(result.displayValue, 'Original terminal result');
        assert.equal(result.record.callId, 'telnyx-terminal-leg-1');
        assert.equal(fetchCalls.length, 0);
      },
    );
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
    await VoiceFormulaState.removeAsync({ _id: stateId });
  }
});

test('Telnyx answered webhook starts OpenAI SIP bridge', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const originalEnv = snapshotEnv(['TELNYX_API_KEY', 'TELNYX_CONNECTION_ID']);
  const stateId = 'voice:sheet-voice-test:sheet-1:T2:call';
  const jobId = 'voice-job-telnyx-bridge-1';
  const clientState = Buffer.from(JSON.stringify({ actionId: stateId, jobId })).toString('base64');
  const fetchCalls = [];

  process.env.TELNYX_API_KEY = 'test-telnyx-key';
  process.env.TELNYX_CONNECTION_ID = 'telnyx-connection-1';

  global.fetch = async (url, options = {}) => {
    const href = String(url || '');
    assert.equal(href, 'https://api.telnyx.com/v2/calls');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, 'Bearer test-telnyx-key');
    const body = JSON.parse(String(options.body || '{}'));
    fetchCalls.push(body);
    assert.equal(body.to, 'sip:proj_test@sip.api.openai.com;transport=tls');
    assert.equal(body.from, '+15557654321');
    assert.equal(body.link_to, 'telnyx-phone-control-2');
    assert.equal(body.bridge_intent, true);
    assert.equal(body.bridge_on_answer, true);
    assert.equal(body.sip_transport_protocol, 'TLS');
    assert.deepEqual(body.sip_headers, [
      { name: 'User-to-User', value: `mca-${Buffer.from(jobId).toString('base64url')}` },
    ]);
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return JSON.stringify({
          data: {
            call_control_id: 'telnyx-openai-control-2',
            call_leg_id: 'telnyx-openai-leg-2',
            call_session_id: 'telnyx-session-2',
          },
        });
      },
    };
  };

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await VoiceFormulaState.createAsync({
      _id: stateId,
      channelId: 'voice-telnyx-bridge-test-channel',
      status: 'calling',
      record: {
        type: 'voice.call_result',
        provider: 'telnyx',
        jobId,
        callId: 'telnyx-phone-leg-2',
        telnyxCallControlId: 'telnyx-phone-control-2',
        task: 'Ask a question',
        status: 'calling',
      },
    });
    await withVoiceChannel(
      {
        id: 'voice-telnyx-bridge-test-channel',
        connectorId: 'voice',
        type: 'voice',
        label: 'voice-telnyx-bridge-test',
        enabled: true,
        status: 'connected',
        settings: {
          provider: 'telnyx',
          fromNumber: '+15557654321',
          telnyxApiKeyRef: 'TELNYX_API_KEY',
          telnyxConnectionId: 'telnyx-connection-1',
          publicBaseUrl: 'https://metacells.test',
          sipDestinationUri: 'sip:proj_test@sip.api.openai.com;transport=tls',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      async () => {
        const result = await processTelnyxStatusWebhook({
          query: { actionId: stateId },
          rawBody: Buffer.from('{}'),
          body: {
            data: {
              id: 'evt-telnyx-answered-1',
              event_type: 'call.answered',
              payload: {
                call_control_id: 'telnyx-phone-control-2',
                call_leg_id: 'telnyx-phone-leg-2',
                call_session_id: 'telnyx-session-2',
                client_state: clientState,
                from: '+15557654321',
                to: '+15551234567',
                direction: 'outgoing',
                state: 'answered',
              },
            },
          },
          get() {
            return '';
          },
        });
        const state = await VoiceFormulaState.findOneAsync(stateId);
        assert.equal(result.ok, true);
        assert.equal(fetchCalls.length, 1);
        assert.equal(state.status, 'bridging');
        assert.equal(state.record.telnyxOpenAiCallControlId, 'telnyx-openai-control-2');
        assert.equal(state.record.telnyxOpenAiCallLegId, 'telnyx-openai-leg-2');
      },
    );
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
    await VoiceFormulaState.removeAsync({ _id: stateId });
  }
});

test('voice call formula can start a Zadarma callback call', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const originalEnv = snapshotEnv([
    'ZADARMA_API_KEY',
    'ZADARMA_API_SECRET',
    'ZADARMA_SIP_ID',
  ]);
  const stateId = 'voice:sheet-voice-test:sheet-1:Z1:call';

  process.env.ZADARMA_API_KEY = 'test-zadarma-key';
  process.env.ZADARMA_API_SECRET = 'test-zadarma-secret';
  process.env.ZADARMA_SIP_ID = '997105';

  const fetchCalls = [];
  global.fetch = async (url, options = {}) => {
    const href = String(url || '');
    fetchCalls.push({ href, method: options.method, body: String(options.body || '') });
    assert.ok(String(options.headers.Authorization || '').startsWith('test-zadarma-key:'));
    if (href.startsWith('https://api.zadarma.com/v1/pbx/redirection/')) {
      assert.equal(options.method, 'POST');
      const params = new URLSearchParams(String(options.body || ''));
      assert.equal(params.get('pbx_number'), '100');
      assert.equal(params.get('status'), 'on');
      assert.equal(params.get('type'), 'sip_uri');
      assert.equal(params.get('condition'), 'always');
      assert.equal(
        params.get('destination'),
        'proj_test@sip.api.openai.com;transport=tls',
      );
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        async text() {
          return JSON.stringify({ status: 'success' });
        },
      };
    }
    assert.ok(href.startsWith('https://api.zadarma.com/v1/request/callback/?'));
    assert.equal(options.method, 'GET');
    const parsed = new URL(href);
    assert.equal(parsed.searchParams.get('from'), '100');
    assert.equal(parsed.searchParams.get('to'), '+15551234567');
    assert.equal(parsed.searchParams.get('sip'), null);
    assert.equal(parsed.searchParams.get('predicted'), '1');
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return JSON.stringify({
          status: 'success',
          pbx_call_id: 'zd-call-1',
        });
      },
    };
  };

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await withVoiceChannel(
      {
        id: 'voice-zadarma-test-channel',
        connectorId: 'voice',
        type: 'voice',
        label: 'voice-zadarma-test',
        enabled: true,
        status: 'connected',
        settings: {
          provider: 'zadarma',
          fromNumber: '+15557654321',
          zadarmaApiKeyRef: 'ZADARMA_API_KEY',
          zadarmaApiSecretRef: 'ZADARMA_API_SECRET',
          zadarmaSipId: '997105',
          zadarmaCallbackFrom: '100',
          sipDestinationUri: 'sip:proj_test@sip.api.openai.com;transport=tls',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      async () => {
        const result = await resolveChannelFormulaInvocation({
          connectorId: 'voice',
          kind: 'call',
          channelLabel: 'voice-zadarma-test',
          phone: '+15551234567',
          task: 'Ask a question',
          sheetDocumentId: 'sheet-voice-test',
          activeSheetId: 'sheet-1',
          rootCellId: 'Z1',
        });

        assert.equal(result.state, 'resolved');
        assert.equal(result.displayValue, 'calling');
        assert.equal(result.record.provider, 'zadarma');
        assert.equal(result.record.callId, 'zd-call-1');
        assert.equal(result.record.status, 'calling');
        assert.equal(result.record.providerStatus, 'success');
        assert.deepEqual(
          fetchCalls.map((call) => call.href.replace(/\?.*$/, '')),
          [
            'https://api.zadarma.com/v1/pbx/redirection/',
            'https://api.zadarma.com/v1/request/callback/',
          ],
        );
      },
    );
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
    await VoiceFormulaState.removeAsync({ _id: stateId });
  }
});

test('voice call formula uses system Zadarma provider when no voice channel is configured', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const originalEnv = snapshotEnv([
    'METACELLS_SYSTEM_VOICE_PROVIDER',
    'ZADARMA_API_KEY',
    'ZADARMA_API_SECRET',
    'ZADARMA_FROM_NUMBER',
    'ZADARMA_SIP_ID',
    'ZADARMA_CALLBACK_FROM',
    'METACELLS_PUBLIC_BASE_URL',
    'OPENAI_SIP_DESTINATION_URI',
  ]);
  const stateId = 'voice:sheet-voice-test:sheet-1:Z5:call';

  process.env.METACELLS_SYSTEM_VOICE_PROVIDER = 'zadarma';
  process.env.ZADARMA_API_KEY = 'test-zadarma-key';
  process.env.ZADARMA_API_SECRET = 'test-zadarma-secret';
  process.env.ZADARMA_FROM_NUMBER = '+15557654321';
  process.env.ZADARMA_SIP_ID = '997105';
  process.env.ZADARMA_CALLBACK_FROM = '100';
  process.env.METACELLS_PUBLIC_BASE_URL = 'https://metacells.test';
  process.env.OPENAI_SIP_DESTINATION_URI = 'sip:metacells@sip.metacells.dev:5060';

  global.fetch = async (url, options = {}) => {
    const href = String(url || '');
    assert.ok(String(options.headers.Authorization || '').startsWith('test-zadarma-key:'));
    if (href.startsWith('https://api.zadarma.com/v1/pbx/redirection/')) {
      const params = new URLSearchParams(String(options.body || ''));
      assert.equal(params.get('pbx_number'), '100');
      assert.match(params.get('destination'), /^mca-[A-Za-z0-9_-]+@sip\.metacells\.dev:5060$/);
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        async text() {
          return JSON.stringify({ status: 'success' });
        },
      };
    }
    assert.ok(href.startsWith('https://api.zadarma.com/v1/request/callback/?'));
    const parsed = new URL(href);
    assert.equal(parsed.searchParams.get('from'), '100');
    assert.equal(parsed.searchParams.get('to'), '+15551234567');
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return JSON.stringify({
          status: 'success',
          pbx_call_id: 'zd-system-call-1',
        });
      },
    };
  };

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await withCommunicationChannels([], async () => {
      const result = await resolveChannelFormulaInvocation({
        connectorId: 'voice',
        kind: 'call',
        settingsUserId: 'system-zadarma-test-user',
        phone: '+15551234567',
        task: 'Ask a question',
        sheetDocumentId: 'sheet-voice-test',
        activeSheetId: 'sheet-1',
        rootCellId: 'Z5',
      });

      assert.equal(result.error, '');
      assert.equal(result.state, 'resolved');
      assert.equal(result.displayValue, 'calling');
      assert.equal(result.record.provider, 'zadarma');
      assert.equal(result.record.channelId, 'voice-zadarma-system');
      assert.equal(result.record.callId, 'zd-system-call-1');
    });
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
    await VoiceFormulaState.removeAsync({ _id: stateId });
  }
});

test('voice call formula keeps static Zadarma proxy destination and stores job id', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const originalEnv = snapshotEnv([
    'ZADARMA_API_KEY',
    'ZADARMA_API_SECRET',
    'ZADARMA_SIP_ID',
  ]);
  const stateId = 'voice:sheet-voice-test:sheet-1:Z2:call';

  process.env.ZADARMA_API_KEY = 'test-zadarma-key';
  process.env.ZADARMA_API_SECRET = 'test-zadarma-secret';
  process.env.ZADARMA_SIP_ID = '997105';

  global.fetch = async (url, options = {}) => {
    const href = String(url || '');
    if (href.startsWith('https://api.zadarma.com/v1/pbx/redirection/')) {
      const params = new URLSearchParams(String(options.body || ''));
      assert.equal(params.get('pbx_number'), '100');
      const destination = params.get('destination');
      assert.match(destination, /^mca-[A-Za-z0-9_-]+@sip\.metacells\.dev:5060$/);
      const token = destination.split('@')[0];
      assert.match(Buffer.from(token.slice(4), 'base64url').toString('utf8'), /^voice-job-/);
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        async text() {
          return JSON.stringify({ status: 'success' });
        },
      };
    }
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return JSON.stringify({
          status: 'success',
          pbx_call_id: 'zd-proxy-call-1',
        });
      },
    };
  };

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await withVoiceChannel(
      {
        id: 'voice-zadarma-proxy-test-channel',
        connectorId: 'voice',
        type: 'voice',
        label: 'voice-zadarma-proxy-test',
        enabled: true,
        status: 'connected',
        settings: {
          provider: 'zadarma',
          fromNumber: '+15557654321',
          zadarmaApiKeyRef: 'ZADARMA_API_KEY',
          zadarmaApiSecretRef: 'ZADARMA_API_SECRET',
          zadarmaSipId: '997105',
          zadarmaCallbackFrom: '100',
          sipDestinationUri: 'sip:metacells@sip.metacells.dev:5060',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      async () => {
        const result = await resolveChannelFormulaInvocation({
          connectorId: 'voice',
          kind: 'call',
          channelLabel: 'voice-zadarma-proxy-test',
          phone: '+15551234567',
          task: 'Ask a question',
          sheetDocumentId: 'sheet-voice-test',
          activeSheetId: 'sheet-1',
          rootCellId: 'Z2',
        });

        assert.equal(result.state, 'resolved');
        assert.equal(result.displayValue, 'calling');
        assert.equal(result.record.callId, 'zd-proxy-call-1');
        assert.match(result.record.jobId, /^voice-job-/);
      },
    );
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
    await VoiceFormulaState.removeAsync({ _id: stateId });
  }
});

test('voice call formula refreshes Zadarma no-answer statistics with provider clock skew', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const originalEnv = snapshotEnv([
    'ZADARMA_API_KEY',
    'ZADARMA_API_SECRET',
    'ZADARMA_SIP_ID',
  ]);
  const stateId = 'voice:sheet-voice-test:sheet-1:Z3:call';
  const futureCallStart = new Date(Date.now() + 5 * 60 * 1000);

  process.env.ZADARMA_API_KEY = 'test-zadarma-key';
  process.env.ZADARMA_API_SECRET = 'test-zadarma-secret';
  process.env.ZADARMA_SIP_ID = '997105';

  global.fetch = async (url, options = {}) => {
    const href = String(url || '');
    if (href.startsWith('https://api.zadarma.com/v1/pbx/redirection/')) {
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        async text() {
          return JSON.stringify({ status: 'success' });
        },
      };
    }
    if (href.startsWith('https://api.zadarma.com/v1/request/callback/')) {
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        async text() {
          return JSON.stringify({
            status: 'success',
            pbx_call_id: 'zd-skew-call-1',
          });
        },
      };
    }
    assert.ok(href.startsWith('https://api.zadarma.com/v1/statistics/?'));
    const parsed = new URL(href);
    const requestedEnd = new Date(`${parsed.searchParams.get('end').replace(' ', 'T')}Z`);
    assert.ok(requestedEnd.getTime() >= futureCallStart.getTime());
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return JSON.stringify({
          stats: [
            {
              id: 'zd-stat-skew-1',
              sip: '997105',
              callstart: formatUtcDateTime(futureCallStart),
              from: 15551234567,
              to: 15557654321,
              disposition: 'no answer',
              hangupcause: '19',
              billseconds: 0,
            },
          ],
        });
      },
    };
  };

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await withVoiceChannel(
      {
        id: 'voice-zadarma-skew-test-channel',
        connectorId: 'voice',
        type: 'voice',
        label: 'voice-zadarma-skew-test',
        enabled: true,
        status: 'connected',
        settings: {
          provider: 'zadarma',
          fromNumber: '+15557654321',
          zadarmaApiKeyRef: 'ZADARMA_API_KEY',
          zadarmaApiSecretRef: 'ZADARMA_API_SECRET',
          zadarmaSipId: '997105',
          zadarmaCallbackFrom: '100',
          sipDestinationUri: 'sip:proj_test@sip.api.openai.com;transport=tls',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      async () => {
        const input = {
          connectorId: 'voice',
          kind: 'call',
          channelLabel: 'voice-zadarma-skew-test',
          phone: '+15551234567',
          task: 'Ask a question',
          sheetDocumentId: 'sheet-voice-test',
          activeSheetId: 'sheet-1',
          rootCellId: 'Z3',
        };

        const firstResult = await resolveChannelFormulaInvocation(input);
        const immediateResult = await resolveChannelFormulaInvocation(input);
        const currentState = await VoiceFormulaState.findOneAsync(stateId);
        await VoiceFormulaState.updateAsync(stateId, {
          $set: {
            record: {
              ...currentState.record,
              startedAt: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
            },
          },
        });
        const secondResult = await resolveChannelFormulaInvocation(input);

        assert.equal(firstResult.displayValue, 'calling');
        assert.equal(immediateResult.displayValue, 'calling');
        assert.equal(secondResult.displayValue, 'no_answer');
        assert.equal(secondResult.record.status, 'no_answer');
        assert.equal(secondResult.record.zadarmaStatId, 'zd-stat-skew-1');
      },
    );
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
    await VoiceFormulaState.removeAsync({ _id: stateId });
  }
});

test('voice call formula deduplicates concurrent Zadarma evaluations for one cell', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const originalEnv = snapshotEnv([
    'ZADARMA_API_KEY',
    'ZADARMA_API_SECRET',
    'ZADARMA_SIP_ID',
  ]);
  const stateId = 'voice:sheet-voice-test:sheet-1:Z4:call';
  const callbackCalls = [];

  process.env.ZADARMA_API_KEY = 'test-zadarma-key';
  process.env.ZADARMA_API_SECRET = 'test-zadarma-secret';
  process.env.ZADARMA_SIP_ID = '997105';

  global.fetch = async (url, options = {}) => {
    const href = String(url || '');
    if (href.startsWith('https://api.zadarma.com/v1/pbx/redirection/')) {
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        async text() {
          return JSON.stringify({ status: 'success' });
        },
      };
    }
    if (href.startsWith('https://api.zadarma.com/v1/statistics/?')) {
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        async text() {
          return JSON.stringify({ stats: [] });
        },
      };
    }
    assert.ok(href.startsWith('https://api.zadarma.com/v1/request/callback/?'));
    callbackCalls.push(href);
    await wait(30);
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return JSON.stringify({
          status: 'success',
          pbx_call_id: 'zd-concurrent-call-1',
        });
      },
    };
  };

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await withVoiceChannel(
      {
        id: 'voice-zadarma-concurrent-test-channel',
        connectorId: 'voice',
        type: 'voice',
        label: 'voice-zadarma-concurrent-test',
        enabled: true,
        status: 'connected',
        settings: {
          provider: 'zadarma',
          fromNumber: '+15557654321',
          zadarmaApiKeyRef: 'ZADARMA_API_KEY',
          zadarmaApiSecretRef: 'ZADARMA_API_SECRET',
          zadarmaSipId: '997105',
          zadarmaCallbackFrom: '100',
          sipDestinationUri: 'sip:proj_test@sip.api.openai.com;transport=tls',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      async () => {
        const input = {
          connectorId: 'voice',
          kind: 'call',
          channelLabel: 'voice-zadarma-concurrent-test',
          phone: '+15551234567',
          task: 'Ask a question',
          sheetDocumentId: 'sheet-voice-test',
          activeSheetId: 'sheet-1',
          rootCellId: 'Z4',
        };

        const [firstResult, secondResult] = await Promise.all([
          resolveChannelFormulaInvocation(input),
          resolveChannelFormulaInvocation(input),
        ]);

        assert.equal(callbackCalls.length, 1);
        assert.equal(firstResult.displayValue, 'calling');
        assert.equal(secondResult.displayValue, 'calling');
        assert.equal(firstResult.record.callId, 'zd-concurrent-call-1');
        assert.equal(secondResult.record.callId, 'zd-concurrent-call-1');
      },
    );
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
    await VoiceFormulaState.removeAsync({ _id: stateId });
  }
});

test('voice call formula can bridge Twilio calls to OpenAI SIP', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const originalEnv = snapshotEnv(['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN']);
  const stateId = 'voice:sheet-voice-test:sheet-1:C1:call';

  process.env.TWILIO_ACCOUNT_SID = 'AC22222222222222222222222222222222';
  process.env.TWILIO_AUTH_TOKEN = 'test-auth-token';

  global.fetch = async (url, options = {}) => {
    const href = String(url || '');
    assert.ok(href.endsWith('/Accounts/AC22222222222222222222222222222222/Calls.json'));
    const params = new URLSearchParams(String(options.body || ''));
    const twiml = params.get('Twiml');
    assert.ok(twiml.includes('<Dial>'));
    assert.ok(twiml.includes('sip:proj_test@sip.api.openai.com;transport=tls'));
    assert.ok(twiml.includes('x-metacells-action-id=voice%3Asheet-voice-test%3Asheet-1%3AC1%3Acall'));
    return {
      ok: true,
      status: 201,
      statusText: 'Created',
      async text() {
        return JSON.stringify({
          sid: 'CA22222222222222222222222222222222',
          status: 'queued',
        });
      },
    };
  };

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await withVoiceChannel(
      {
        id: 'voice-sip-test-channel',
        connectorId: 'voice',
        type: 'voice',
        label: 'voice-sip-test',
        enabled: true,
        status: 'connected',
        settings: {
          provider: 'twilio',
          fromNumber: '+15557654321',
          authTokenRef: 'TWILIO_AUTH_TOKEN',
          sipDestinationUri: 'sip:proj_test@sip.api.openai.com;transport=tls',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      async () => {
        const result = await resolveChannelFormulaInvocation({
          connectorId: 'voice',
          kind: 'call',
          channelLabel: 'voice-sip-test',
          phone: '+15551234567',
          task: 'Ask a question',
          sheetDocumentId: 'sheet-voice-test',
          activeSheetId: 'sheet-1',
          rootCellId: 'C1',
        });

        assert.equal(result.state, 'resolved');
        assert.equal(result.record.callId, 'CA22222222222222222222222222222222');
      },
    );
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
    await VoiceFormulaState.removeAsync({ _id: stateId });
  }
});

test('voice handler validates OpenAI standard webhook signatures', () => {
  const rawBody = JSON.stringify({ type: 'realtime.call.incoming' });
  const secret = `whsec_${Buffer.from('test-openai-webhook-secret').toString('base64')}`;
  const headers = {
    'webhook-id': 'wh_test',
    'webhook-timestamp': '1760000000',
  };
  const signed = `${headers['webhook-id']}.${headers['webhook-timestamp']}.${rawBody}`;
  headers['webhook-signature'] = `v1,${crypto
    .createHmac('sha256', Buffer.from('test-openai-webhook-secret'))
    .update(signed)
    .digest('base64')}`;

  assert.equal(
    validateOpenAIWebhookSignature({ rawBody, headers, secret }),
    true,
  );
  assert.equal(
    validateOpenAIWebhookSignature({ rawBody, headers, secret: 'wrong-secret' }),
    false,
  );
});

test('OpenAI SIP webhook test event without action id is ignored', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url, options = {}) => {
    fetchCalls.push({ url: String(url || ''), options });
    return {
      ok: false,
      status: 400,
      statusText: 'Bad Request',
      async text() {
        return JSON.stringify({ error: { message: 'test calls cannot be accepted' } });
      },
    };
  };

  try {
    const result = await processOpenAISipWebhook({
      body: {
        type: 'realtime.call.incoming',
        data: {
          call_id: 'call_openai_dashboard_test',
          sip_headers: [],
        },
      },
      get() {
        return '';
      },
    });

    assert.equal(result.ok, true);
    assert.equal(result.ignored, true);
    assert.equal(result.reason, 'missing_action_id');
    assert.equal(result.callId, 'call_openai_dashboard_test');
    assert.equal(fetchCalls.length, 0);
  } finally {
    global.fetch = originalFetch;
  }
});

test('OpenAI SIP webhook test event without call id is ignored when action id is absent', async () => {
  await connectTestDb();

  const result = await processOpenAISipWebhook({
    body: {
      type: 'realtime.call.incoming',
      data: {},
    },
    get() {
      return '';
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.ignored, true);
  assert.equal(result.reason, 'missing_action_id');
  assert.equal(Object.prototype.hasOwnProperty.call(result, 'callId'), false);
});

test('OpenAI SIP webhook decodes action token from proxy header', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const originalEnv = snapshotEnv(['OPENAI_API_KEY', 'ZADARMA_API_KEY', 'ZADARMA_API_SECRET']);
  const stateId = 'voice:sheet-voice-test:sheet-1:Z2:call';
  const calls = [];

  process.env.OPENAI_API_KEY = 'test-openai-key';
  process.env.ZADARMA_API_KEY = 'test-zadarma-key';
  process.env.ZADARMA_API_SECRET = 'test-zadarma-secret';
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url || ''), body: String(options.body || '') });
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return JSON.stringify({ ok: true });
      },
    };
  };

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await VoiceFormulaState.createAsync({
      _id: stateId,
      channelId: 'voice-token-test-channel',
      status: 'success',
      record: {
        type: 'voice.call_result',
        task: 'Ask a question',
        status: 'success',
      },
    });
    await withVoiceChannel(
      {
        id: 'voice-token-test-channel',
        connectorId: 'voice',
        type: 'voice',
        label: 'voice-token-test',
        enabled: true,
        status: 'connected',
        settings: {
          provider: 'zadarma',
          fromNumber: '+15557654321',
          zadarmaApiKeyRef: 'ZADARMA_API_KEY',
          zadarmaApiSecretRef: 'ZADARMA_API_SECRET',
          zadarmaCallbackFrom: '100',
          openaiApiKeyRef: 'OPENAI_API_KEY',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      async () => {
        const result = await processOpenAISipWebhook({
          body: {
            type: 'realtime.call.incoming',
            data: {
              call_id: 'call_token_test',
              sip_headers: [
                {
                  name: 'x-metacells-action-token',
                  value: 'mca-dm9pY2U6c2hlZXQtdm9pY2UtdGVzdDpzaGVldC0xOloyOmNhbGw',
                },
              ],
            },
          },
          get() {
            return '';
          },
        });
        assert.equal(result.ok, true);
        assert.equal(result.callId, 'call_token_test');
        assert.equal(calls.length, 1);
        assert.ok(calls[0].url.endsWith('/v1/realtime/calls/call_token_test/accept'));
      },
    );
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
    await VoiceFormulaState.removeAsync({ _id: stateId });
  }
});

test('OpenAI SIP webhook maps incoming Telnyx call by User-to-User job token', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const originalEnv = snapshotEnv(['OPENAI_API_KEY', 'TELNYX_API_KEY', 'TELNYX_CONNECTION_ID']);
  const stateId = 'voice:sheet-voice-test:sheet-1:J1:call';
  const jobId = 'voice-job-test-openai-1';
  const calls = [];

  process.env.OPENAI_API_KEY = 'test-openai-key';
  process.env.TELNYX_API_KEY = 'test-telnyx-key';
  process.env.TELNYX_CONNECTION_ID = 'telnyx-connection-1';
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url || ''), body: String(options.body || '') });
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return JSON.stringify({ ok: true });
      },
    };
  };

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await VoiceFormulaState.createAsync({
      _id: stateId,
      channelId: 'voice-job-test-channel',
      status: 'calling',
      record: {
        type: 'voice.call_result',
        provider: 'telnyx',
        jobId,
        task: 'Ask a question',
        status: 'calling',
      },
    });
    await withVoiceChannel(
      {
        id: 'voice-job-test-channel',
        connectorId: 'voice',
        type: 'voice',
        label: 'voice-job-test',
        enabled: true,
        status: 'connected',
        settings: {
          provider: 'telnyx',
          fromNumber: '+15557654321',
          telnyxApiKeyRef: 'TELNYX_API_KEY',
          telnyxConnectionId: 'telnyx-connection-1',
          sipDestinationUri: 'sip:proj_test@sip.api.openai.com;transport=tls',
          openaiApiKeyRef: 'OPENAI_API_KEY',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      async () => {
        const result = await processOpenAISipWebhook({
          body: {
            id: 'evt_job_test',
            type: 'realtime.call.incoming',
            data: {
              call_id: 'call_job_test',
              sip_headers: [
                {
                  name: 'User-to-User',
                  value: `mca-${Buffer.from(jobId).toString('base64url')}`,
                },
              ],
            },
          },
          get() {
            return '';
          },
        });
        const state = await VoiceFormulaState.findOneAsync(stateId);
        assert.equal(result.ok, true);
        assert.equal(result.callId, 'call_job_test');
        assert.equal(result.jobId, jobId);
        assert.equal(calls.length, 1);
        assert.ok(calls[0].url.endsWith('/v1/realtime/calls/call_job_test/accept'));
        const acceptPayload = JSON.parse(calls[0].body);
        assert.equal(
          acceptPayload.audio.input.turn_detection.interrupt_response,
          false,
        );
        assert.equal(
          acceptPayload.audio.input.turn_detection.create_response,
          false,
        );
        assert.equal(acceptPayload.audio.input.turn_detection.type, 'server_vad');
        assert.equal(state.status, 'accepted');
        assert.equal(state.record.jobId, jobId);
        assert.equal(state.record.openaiCallId, 'call_job_test');
      },
    );
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
    await VoiceFormulaState.removeAsync({ _id: stateId });
  }
});

test('OpenAI call monitor stores transcript and submit_call_report result', async () => {
  await connectTestDb();

  const stateId = 'voice:sheet-voice-test:sheet-1:D1:call';
  class FakeWebSocket extends EventEmitter {
    constructor(url, options) {
      super();
      this.url = url;
      this.options = options;
      this.sent = [];
      this.readyState = 1;
      FakeWebSocket.instance = this;
    }

    send(payload) {
      this.sent.push(String(payload || ''));
    }

    close() {
      this.readyState = 3;
      this.emit('close');
    }
  }
  const originalFetch = global.fetch;
  const classifierCalls = [];

  try {
    global.fetch = async (url, options = {}) => {
      assert.equal(String(url), 'https://api.openai.com/v1/chat/completions');
      assert.equal(options.method, 'POST');
      assert.equal(options.headers.Authorization, 'Bearer test-openai-key');
      const payload = JSON.parse(String(options.body || '{}'));
      assert.equal(payload.model, process.env.METACELLS_OPENAI_CALL_TURN_CLASSIFIER_MODEL || 'gpt-4.1-nano');
      const userMessage = payload.messages.find((message) => message.role === 'user');
      const transcript = JSON.parse(String(userMessage.content || '').replace(/^Transcript:\s*/, ''));
      classifierCalls.push(transcript);
      const decision = transcript === 'Да' ? 'substantive' : 'filler';
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({ decision }),
                },
              },
            ],
          });
        },
      };
    };
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await TestSheets.removeAsync({ _id: 'sheet-voice-test' });
    await TestSheets.insertAsync({
      _id: 'sheet-voice-test',
      name: 'Voice monitor runtime test',
      workbook: {
        sheets: {
          'sheet-1': {
            cells: {
              D1: {
                state: 'stale',
                source: '=call(@A1,@B1)',
                sourceType: 'formula',
                value: '',
              },
            },
          },
        },
      },
      runtimeWorkbook: {
        sheets: {
          'sheet-1': {
            cells: {
              D1: {
                state: 'resolved',
                value: 'accepted',
                displayValue: 'accepted',
                computedVersion: 1,
              },
            },
          },
        },
      },
      createdAt: new Date(),
      updatedAt: new Date(),
      runtimeUpdatedAt: new Date(),
    });
    await VoiceFormulaState.createAsync({
      _id: stateId,
      status: 'accepted',
      record: {
        type: 'voice.call_result',
        callId: 'CA33333333333333333333333333333333',
        openaiCallId: 'call_openai_test',
        status: 'accepted',
        task: 'Ask if they can hear us.',
      },
    });

    const monitor = startOpenAICallMonitor({
      channel: {
        id: 'voice-monitor-test-channel',
        label: 'voice-monitor-test',
      },
      settings: {
        openaiApiKey: 'test-openai-key',
      },
      callId: 'call_openai_test',
      actionId: stateId,
      record: {
        task: 'Ask if they can hear us.',
      },
      WebSocketClass: FakeWebSocket,
    });

    assert.ok(monitor);
    assert.equal(FakeWebSocket.instance.url, 'wss://api.openai.com/v1/realtime?call_id=call_openai_test');
    assert.equal(
      FakeWebSocket.instance.options.headers.Authorization,
      'Bearer test-openai-key',
    );

    FakeWebSocket.instance.emit('open');
    assert.ok(FakeWebSocket.instance.sent[0].includes('session.update'));
    const sessionUpdateMessage = JSON.parse(FakeWebSocket.instance.sent[0]);
    assert.equal(
      sessionUpdateMessage.session.audio.input.turn_detection.interrupt_response,
      false,
    );
    assert.equal(
      sessionUpdateMessage.session.audio.input.turn_detection.create_response,
      false,
    );
    assert.ok(FakeWebSocket.instance.sent[1].includes('response.create'));
    const startupMessage = JSON.parse(FakeWebSocket.instance.sent[1]);
    assert.match(
      startupMessage.response.instructions,
      /first spoken sentence must directly execute the call task/i,
    );
    assert.match(startupMessage.response.instructions, /one-time only/i);
    assert.match(startupMessage.response.instructions, /Do not repeat the opening greeting/i);
    assert.match(startupMessage.response.instructions, /Ask if they can hear us\./);
    assert.match(startupMessage.response.instructions, /short acknowledgements/i);
    assert.match(startupMessage.response.instructions, /substantive sentence/i);

    const beforeLowConfidenceSttNoise = FakeWebSocket.instance.sent.length;
    FakeWebSocket.instance.emit(
      'message',
      JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'item-low-confidence-stt-noise',
        transcript: 'Ēvočiča',
      }),
    );
    await monitor.state.pending;
    const lowConfidenceSttNoiseMessages = FakeWebSocket.instance.sent
      .slice(beforeLowConfidenceSttNoise)
      .map((payloadText) => JSON.parse(payloadText));
    assert.equal(
      lowConfidenceSttNoiseMessages.some((message) => message.type === 'response.cancel'),
      false,
    );
    assert.equal(
      lowConfidenceSttNoiseMessages.some((message) => message.type === 'response.create'),
      false,
    );

    const beforeMeaningfulShortAnswer = FakeWebSocket.instance.sent.length;
    FakeWebSocket.instance.emit(
      'message',
      JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'item-meaningful-short-answer',
        transcript: 'Да',
      }),
    );
    await monitor.state.pending;
    const meaningfulShortAnswerMessages = FakeWebSocket.instance.sent
      .slice(beforeMeaningfulShortAnswer)
      .map((payloadText) => JSON.parse(payloadText));
    assert.equal(
      meaningfulShortAnswerMessages.some((message) => message.type === 'response.cancel'),
      true,
    );
    assert.equal(
      meaningfulShortAnswerMessages.some((message) =>
        message.type === 'response.create' &&
        String(message.response?.instructions || '').includes('Latest callee transcript: Да')
      ),
      true,
    );

    const beforeShortBackchannel = FakeWebSocket.instance.sent.length;
    FakeWebSocket.instance.emit('message', JSON.stringify({ type: 'input_audio_buffer.speech_started' }));
    await wait(50);
    FakeWebSocket.instance.emit('message', JSON.stringify({ type: 'input_audio_buffer.speech_stopped' }));
    await wait(2100);
    assert.equal(
      FakeWebSocket.instance.sent
        .slice(beforeShortBackchannel)
        .some((payloadText) => JSON.parse(payloadText).type === 'response.cancel'),
      false,
    );
    const beforeFillerTranscript = FakeWebSocket.instance.sent.length;
    FakeWebSocket.instance.emit(
      'message',
      JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'item-filler-1',
        transcript: 'Um',
      }),
    );
    await monitor.state.pending;
    assert.equal(
      FakeWebSocket.instance.sent
        .slice(beforeFillerTranscript)
        .some((payloadText) => JSON.parse(payloadText).type === 'response.create'),
      false,
    );

    const beforeTranscriptBeforeStop = FakeWebSocket.instance.sent.length;
    FakeWebSocket.instance.emit('message', JSON.stringify({ type: 'input_audio_buffer.speech_started' }));
    await wait(50);
    FakeWebSocket.instance.emit(
      'message',
      JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'item-user-before-stop',
        transcript: 'Please ask the next question.',
      }),
    );
    await monitor.state.pending;
    await wait(2100);
    const transcriptBeforeStopMessages = FakeWebSocket.instance.sent
      .slice(beforeTranscriptBeforeStop)
      .map((payloadText) => JSON.parse(payloadText));
    assert.equal(
      transcriptBeforeStopMessages.filter((message) => message.type === 'response.cancel').length,
      1,
    );

    const beforeNoTranscriptInterrupt = FakeWebSocket.instance.sent.length;
    FakeWebSocket.instance.emit('message', JSON.stringify({ type: 'input_audio_buffer.speech_started' }));
    await wait(1950);
    assert.equal(
      FakeWebSocket.instance.sent
        .slice(beforeNoTranscriptInterrupt)
        .some((payloadText) => JSON.parse(payloadText).type === 'response.cancel'),
      false,
    );
    await wait(150);
    assert.equal(
      FakeWebSocket.instance.sent
        .slice(beforeNoTranscriptInterrupt)
        .some((payloadText) => JSON.parse(payloadText).type === 'response.cancel'),
      true,
    );
    const beforeInterruptedFillerTranscript = FakeWebSocket.instance.sent.length;
    FakeWebSocket.instance.emit(
      'message',
      JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'item-filler-2',
        transcript: 'так',
      }),
    );
    await monitor.state.pending;
    const fillerResumeMessage = FakeWebSocket.instance.sent
      .slice(beforeInterruptedFillerTranscript)
      .map((payloadText) => JSON.parse(payloadText))
      .find((message) =>
        message.type === 'response.create' &&
        String(message.response?.instructions || '').includes('non-meaningful filler')
      );
    assert.match(fillerResumeMessage.response.instructions, /Do not answer or acknowledge/i);
    assert.match(fillerResumeMessage.response.instructions, /prior assistant audio was cut off/i);
    assert.doesNotMatch(fillerResumeMessage.response.instructions, /Continue the live phone call now/i);

    const beforeHold = FakeWebSocket.instance.sent.length;
    const holdResult = sendOperatorHoldToOpenAIMonitor(stateId);
    assert.equal(holdResult.ok, true);
    const holdMessages = FakeWebSocket.instance.sent
      .slice(beforeHold)
      .map((payloadText) => JSON.parse(payloadText));
    assert.equal(holdMessages.some((message) => message.type === 'response.cancel'), true);
    assert.equal(
      holdMessages.some((message) => message.type === 'response.create'),
      false,
    );

    const operatorResult = sendOperatorInstructionToOpenAIMonitor(
      stateId,
      'Ask whether tomorrow morning works instead.',
    );
    assert.equal(operatorResult.ok, true);
    const operatorMessage = FakeWebSocket.instance.sent
      .map((payloadText) => JSON.parse(payloadText))
      .find((message) =>
        message.type === 'conversation.item.create' &&
        message.item &&
        message.item.type === 'message' &&
        String(message.item.content?.[0]?.text || '').includes('tomorrow morning works')
      );
    assert.match(operatorMessage.item.content[0].text, /Private operator instruction/i);
    assert.match(operatorMessage.item.content[0].text, /not spoken content/i);
    assert.match(operatorMessage.item.content[0].text, /Never acknowledge/i);
    assert.match(operatorMessage.item.content[0].text, /Понял/);
    assert.match(operatorMessage.item.content[0].text, /tomorrow morning works/i);
    const operatorResponse = FakeWebSocket.instance.sent
      .map((payloadText) => JSON.parse(payloadText))
      .find((message) =>
        message.type === 'response.create' &&
        String(message.response?.instructions || '').includes('private operator instruction')
      );
    assert.match(operatorResponse.response.instructions, /Do not acknowledge/i);
    assert.match(operatorResponse.response.instructions, /do not mention the operator/i);
    assert.match(operatorResponse.response.instructions, /Понял/);

    const beforeSubstantiveTranscript = FakeWebSocket.instance.sent.length;
    FakeWebSocket.instance.emit(
      'message',
      JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'item-user-1',
        transcript: 'Yes, I can hear you.',
      }),
    );
    await monitor.state.pending;
    const substantiveTurnMessages = FakeWebSocket.instance.sent
      .slice(beforeSubstantiveTranscript)
      .map((payloadText) => JSON.parse(payloadText));
    assert.equal(
      substantiveTurnMessages.some((message) => message.type === 'response.cancel'),
      true,
    );
    const calleeResponseMessage = FakeWebSocket.instance.sent
      .map((payloadText) => JSON.parse(payloadText))
      .find((message) =>
        message.type === 'response.create' &&
        String(message.response?.instructions || '').includes('Latest callee transcript: Yes, I can hear you.')
      );
    assert.match(calleeResponseMessage.response.instructions, /Continue the live phone call now/i);
    assert.match(calleeResponseMessage.response.instructions, /do not greet back/i);
    assert.match(calleeResponseMessage.response.instructions, /do not restart the conversation/i);
    assert.match(calleeResponseMessage.response.instructions, /Do not prepend a greeting/i);
    FakeWebSocket.instance.emit(
      'message',
      JSON.stringify({
        type: 'response.output_audio_transcript.done',
        item_id: 'item-assistant-1',
        response_id: 'resp-1',
        transcript: 'Thanks, that is all I needed.',
      }),
    );
    FakeWebSocket.instance.emit(
      'message',
      JSON.stringify({
        type: 'response.done',
        response: {
          id: 'resp-2',
          status: 'completed',
          usage: { total_tokens: 42 },
          output: [
            {
              type: 'function_call',
              name: 'submit_call_report',
              arguments: JSON.stringify({
                outcome: 'confirmed',
                summary: 'The callee confirmed they can hear us.',
                answered: true,
                needsFollowup: false,
                result: { canHear: true },
              }),
            },
          ],
        },
      }),
    );
    FakeWebSocket.instance.emit('close');
    let state;
    const deadline = Date.now() + 2000;
    do {
      state = await VoiceFormulaState.findOneAsync(stateId);
      const persistedSheet = await TestSheets.findOneAsync('sheet-voice-test');
      const persistedCell = persistedSheet?.runtimeWorkbook?.sheets?.['sheet-1']?.cells?.D1;
      if (state?.status === 'completed' && persistedCell?.state === 'resolved' &&
          persistedCell.value === state.displayValue) break;
      await wait();
    } while (Date.now() < deadline);
    assert.equal(state.status, 'completed');
    assert.equal(state.displayValue, 'The callee confirmed they can hear us.');
    assert.equal(state.record.outcome, 'confirmed');
    assert.equal(state.record.report.needsFollowup, false);
    assert.equal(state.record.result.canHear, true);
    const transcriptTexts = state.record.transcript.map((entry) => entry.text);
    assert.ok(transcriptTexts.includes('Ēvočiča'));
    assert.ok(transcriptTexts.includes('Да'));
    assert.ok(transcriptTexts.includes('Yes, I can hear you.'));
    assert.ok(transcriptTexts.includes('Thanks, that is all I needed.'));
    assert.deepEqual(classifierCalls, ['Ēvočiča', 'Да', 'Um', 'так']);
    assert.equal(state.record.usage.total_tokens, 42);
    const sheet = await TestSheets.findOneAsync('sheet-voice-test');
    const runtimeCell = sheet.runtimeWorkbook.sheets['sheet-1'].cells.D1;
    assert.equal(runtimeCell.state, 'resolved');
    assert.equal(runtimeCell.value, 'The callee confirmed they can hear us.');
    assert.equal(runtimeCell.displayValue, 'The callee confirmed they can hear us.');
  } finally {
    global.fetch = originalFetch;
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await TestSheets.removeAsync({ _id: 'sheet-voice-test' });
  }
});

test('OpenAI transfer_to_user tool transfers Telnyx call to verified user phone', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const stateId = 'voice:sheet-voice-test:sheet-1:D2:call';
  const userId = 'voice-handoff-user-test';
  const fetchCalls = [];

  class FakeWebSocket extends EventEmitter {
    constructor() {
      super();
      this.sent = [];
      FakeWebSocket.instance = this;
    }

    send(payload) {
      this.sent.push(String(payload || ''));
    }

    close() {
      this.emit('close');
    }
  }

  global.fetch = async (url, options = {}) => {
    fetchCalls.push({ url: String(url || ''), options });
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return JSON.stringify({
          data: {
            result: 'ok',
          },
        });
      },
    };
  };

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await AppUsers.removeAsync({ _id: userId });
    await AppUsers.insertAsync({
      _id: userId,
      email: 'handoff@example.test',
      handoffPhone: {
        phoneNumber: '+358401234567',
        verified: true,
        verifiedAt: new Date().toISOString(),
        handoffEnabled: true,
      },
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await VoiceFormulaState.createAsync({
      _id: stateId,
      status: 'accepted',
      record: {
        type: 'voice.call_result',
        provider: 'telnyx',
        callId: 'telnyx-call-id',
        telnyxCallControlId: 'telnyx-control-id',
        openaiCallId: 'call_openai_transfer_test',
        ownerUserId: userId,
        jobId: 'job-transfer-test',
        status: 'accepted',
        task: 'Transfer if a human is requested.',
      },
    });

    startOpenAICallMonitor({
      channel: {
        id: 'voice-transfer-test-channel',
        label: 'voice-transfer-test',
      },
      settings: {
        provider: 'telnyx',
        apiBaseUrl: 'https://api.telnyx.test/v2',
        telnyxApiKey: 'test-telnyx-key',
        fromNumber: '+358942721719',
        openaiApiKey: 'test-openai-key',
      },
      callId: 'call_openai_transfer_test',
      actionId: stateId,
      WebSocketClass: FakeWebSocket,
    });

    FakeWebSocket.instance.emit(
      'message',
      JSON.stringify({
        type: 'response.done',
        response: {
          id: 'resp-transfer',
          status: 'completed',
          output: [
            {
              type: 'function_call',
              name: 'transfer_to_user',
              call_id: 'tool-transfer-1',
              arguments: JSON.stringify({
                reason: 'The callee asked for a human.',
                priority: 'urgent',
              }),
            },
          ],
        },
      }),
    );
    await wait();
    FakeWebSocket.instance.emit('close');
    await wait();

    const transferCalls = fetchCalls.filter((call) =>
      call.url.includes('/actions/transfer'),
    );
    assert.equal(transferCalls.length, 1);
    assert.ok(fetchCalls.some((call) => call.url === 'https://api.telnyx.test/v2/recordings?page%5Bsize%5D=25'));
    assert.equal(
      transferCalls[0].url,
      'https://api.telnyx.test/v2/calls/telnyx-control-id/actions/transfer',
    );
    const payload = JSON.parse(String(transferCalls[0].options.body || '{}'));
    assert.equal(payload.to, '+358401234567');
    assert.equal(payload.from, '+358942721719');
    assert.equal(payload.command_id, 'job-transfer-test-handoff');
    const toolOutputMessage = FakeWebSocket.instance.sent
      .map((payloadText) => JSON.parse(payloadText))
      .find((message) => message.type === 'conversation.item.create');
    assert.equal(toolOutputMessage.item.type, 'function_call_output');
    assert.equal(JSON.parse(toolOutputMessage.item.output).status, 'transferred');

    const state = await VoiceFormulaState.findOneAsync(stateId);
    assert.equal(state.status, 'transferred');
    assert.equal(state.record.outcome, 'transferred_to_user');
    assert.equal(state.record.handoff.targetPhoneLast4, '4567');
    assert.equal(state.record.systemEvents.length, 1);
    assert.equal(state.record.systemEvents[0].type, 'transfer_to_user');
  } finally {
    global.fetch = originalFetch;
    await AppUsers.removeAsync({ _id: userId });
    await VoiceFormulaState.removeAsync({ _id: stateId });
  }
});

test('OpenAI end_call tool hangs up Telnyx call and logs system event', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const stateId = 'voice:sheet-voice-test:sheet-1:D3:call';
  const fetchCalls = [];

  class FakeWebSocket extends EventEmitter {
    constructor() {
      super();
      this.sent = [];
      FakeWebSocket.instance = this;
    }

    send(payload) {
      this.sent.push(String(payload || ''));
    }

    close() {
      this.emit('close');
    }
  }

  global.fetch = async (url, options = {}) => {
    fetchCalls.push({ url: String(url || ''), options });
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return JSON.stringify({
          data: {
            result: 'ok',
          },
        });
      },
    };
  };

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await VoiceFormulaState.createAsync({
      _id: stateId,
      status: 'bridging',
      record: {
        type: 'voice.call_result',
        provider: 'telnyx',
        callId: 'telnyx-call-end-id',
        telnyxCallControlId: 'telnyx-phone-control-end',
        telnyxOpenAiCallControlId: 'telnyx-openai-control-end',
        openaiCallId: 'call_openai_end_test',
        jobId: 'job-end-test',
        status: 'bridging',
        task: 'Ask one question and end when answered.',
      },
    });

    startOpenAICallMonitor({
      channel: {
        id: 'voice-end-test-channel',
        label: 'voice-end-test',
      },
      settings: {
        provider: 'telnyx',
        apiBaseUrl: 'https://api.telnyx.test/v2',
        telnyxApiKey: 'test-telnyx-key',
        fromNumber: '+358942721719',
        openaiApiKey: 'test-openai-key',
      },
      callId: 'call_openai_end_test',
      actionId: stateId,
      WebSocketClass: FakeWebSocket,
    });

    FakeWebSocket.instance.emit(
      'message',
      JSON.stringify({
        type: 'response.done',
        response: {
          id: 'resp-end',
          status: 'completed',
          output: [
            {
              type: 'function_call',
              name: 'submit_call_report',
              arguments: JSON.stringify({
                outcome: 'confirmed',
                summary: 'The callee confirmed the appointment.',
                answered: true,
                needsFollowup: false,
                result: { appointmentConfirmed: true },
              }),
            },
            {
              type: 'function_call',
              name: 'end_call',
              call_id: 'tool-end-1',
              arguments: JSON.stringify({
                reason: 'The appointment was confirmed.',
                outcome: 'confirmed',
              }),
            },
          ],
        },
      }),
    );
    await wait();
    FakeWebSocket.instance.emit('close');
    await wait();

    const hangupCalls = fetchCalls.filter((call) =>
      call.url.includes('/actions/hangup'),
    );
    assert.equal(hangupCalls.length, 2);
    assert.ok(fetchCalls.some((call) => call.url === 'https://api.telnyx.test/v2/recordings?page%5Bsize%5D=25'));
    assert.deepEqual(
      hangupCalls.map((call) => call.url),
      [
        'https://api.telnyx.test/v2/calls/telnyx-phone-control-end/actions/hangup',
        'https://api.telnyx.test/v2/calls/telnyx-openai-control-end/actions/hangup',
      ],
    );
    const firstPayload = JSON.parse(String(hangupCalls[0].options.body || '{}'));
    assert.equal(firstPayload.command_id, 'job-end-test-end');
    const toolOutputMessage = FakeWebSocket.instance.sent
      .map((payloadText) => JSON.parse(payloadText))
      .find((message) => message.type === 'conversation.item.create');
    assert.equal(toolOutputMessage.item.type, 'function_call_output');
    assert.equal(JSON.parse(toolOutputMessage.item.output).status, 'completed');

    const state = await VoiceFormulaState.findOneAsync(stateId);
    assert.equal(state.status, 'completed');
    assert.equal(state.record.outcome, 'confirmed');
    assert.equal(state.record.result.appointmentConfirmed, true);
    assert.equal(state.record.endCall.outcome, 'confirmed');
    assert.equal(state.record.systemEvents.length, 1);
    assert.equal(state.record.systemEvents[0].type, 'end_call');
  } finally {
    global.fetch = originalFetch;
    await VoiceFormulaState.removeAsync({ _id: stateId });
  }
});

test('OpenAI call monitor creates fallback report when call closes before report tool', async () => {
  await connectTestDb();

  const stateId = 'voice:sheet-voice-test:sheet-1:E1:call';
  class FakeWebSocket extends EventEmitter {
    constructor() {
      super();
      this.sent = [];
      FakeWebSocket.instance = this;
    }

    send(payload) {
      this.sent.push(String(payload || ''));
    }
  }

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await VoiceFormulaState.createAsync({
      _id: stateId,
      status: 'accepted',
      record: {
        type: 'voice.call_result',
        callId: 'CA44444444444444444444444444444444',
        openaiCallId: 'call_openai_hangup_test',
        status: 'accepted',
        task: 'Ask if they can meet.',
      },
    });

    startOpenAICallMonitor({
      channel: {
        id: 'voice-monitor-hangup-channel',
        label: 'voice-monitor-hangup',
      },
      settings: {
        openaiApiKey: 'test-openai-key',
      },
      callId: 'call_openai_hangup_test',
      actionId: stateId,
      WebSocketClass: FakeWebSocket,
    });

    FakeWebSocket.instance.emit(
      'message',
      JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'item-user-1',
        transcript: 'I cannot talk now.',
      }),
    );
    FakeWebSocket.instance.emit('close');
    await wait();

    const state = await VoiceFormulaState.findOneAsync(stateId);
    assert.equal(state.status, 'hung_up');
    assert.equal(state.record.outcome, 'needs_followup');
    assert.equal(state.record.report.needsFollowup, true);
    assert.ok(state.record.summary.includes('I cannot talk now.'));
    assert.equal(state.record.transcript.length, 1);
  } finally {
    await VoiceFormulaState.removeAsync({ _id: stateId });
  }
});

test('OpenAI call monitor fallback includes assistant transcript when callee is silent', async () => {
  await connectTestDb();

  const stateId = 'voice:sheet-voice-test:sheet-1:E2:call';
  class FakeWebSocket extends EventEmitter {
    constructor() {
      super();
      this.sent = [];
      FakeWebSocket.instance = this;
    }

    send(payload) {
      this.sent.push(String(payload || ''));
    }
  }

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
    await VoiceFormulaState.createAsync({
      _id: stateId,
      status: 'accepted',
      record: {
        type: 'voice.call_result',
        callId: 'CA55555555555555555555555555555555',
        openaiCallId: 'call_openai_silent_hangup_test',
        status: 'accepted',
        task: 'Congratulate them on their birthday.',
      },
    });

    startOpenAICallMonitor({
      channel: {
        id: 'voice-monitor-silent-hangup-channel',
        label: 'voice-monitor-silent-hangup',
      },
      settings: {
        openaiApiKey: 'test-openai-key',
      },
      callId: 'call_openai_silent_hangup_test',
      actionId: stateId,
      WebSocketClass: FakeWebSocket,
    });

    FakeWebSocket.instance.emit(
      'message',
      JSON.stringify({
        type: 'response.output_audio_transcript.done',
        item_id: 'item-assistant-1',
        response_id: 'resp-1',
        transcript: 'Happy birthday! I wish you happiness and good health.',
      }),
    );
    FakeWebSocket.instance.emit(
      'message',
      JSON.stringify({
        type: 'response.output_audio_transcript.done',
        item_id: 'item-assistant-1',
        response_id: 'resp-1',
        transcript: 'Happy birthday! I wish you happiness and good health.',
      }),
    );
    FakeWebSocket.instance.emit('close');
    let state;
    const deadline = Date.now() + 2000;
    do {
      state = await VoiceFormulaState.findOneAsync(stateId);
      if (state?.status === 'hung_up') break;
      await wait();
    } while (Date.now() < deadline);
    assert.equal(state.status, 'hung_up');
    assert.equal(state.record.outcome, 'hung_up');
    assert.equal(state.record.report.answered, false);
    assert.match(state.record.summary, /Assistant said: Happy birthday!/);
    assert.equal(
      state.record.summary.match(/Happy birthday!/g).length,
      1,
    );
    assert.match(state.displayValue, /Assistant said: Happy birthday!/);
    assert.equal(state.record.transcript.length, 2);
  } finally {
    await VoiceFormulaState.removeAsync({ _id: stateId });
  }
});
