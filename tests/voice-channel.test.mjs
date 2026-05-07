import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import path from 'node:path';

import { connectToDatabase } from '../lib/db.js';
import {
  AppSettings,
  DEFAULT_SETTINGS_ID,
  ensureDefaultSettings,
} from '../imports/api/settings/index.js';
import { resolveChannelFormulaInvocation } from '../imports/api/channels/formula-runtime.js';
import {
  processOpenAISipWebhook,
  startOpenAICallMonitor,
  validateOpenAIWebhookSignature,
  validateTwilioWebhookSignature,
  validateZadarmaWebhookSignature,
  VoiceFormulaState,
} from '../imports/api/channels/server/handlers/voice.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToDatabase({
    statePath: path.join(appRoot, '.data/sqlite/metacells-state.db'),
    runtimePath: path.join(appRoot, '.data/sqlite/metacells-runtime.db'),
    legacyPath: path.join(appRoot, '.data/sqlite/metacells.db'),
  });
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

test('OpenAI SIP webhook maps incoming call by voice job id', async () => {
  await connectTestDb();

  const originalFetch = global.fetch;
  const originalEnv = snapshotEnv(['OPENAI_API_KEY', 'ZADARMA_API_KEY', 'ZADARMA_API_SECRET']);
  const stateId = 'voice:sheet-voice-test:sheet-1:J1:call';
  const jobId = 'voice-job-test-openai-1';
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
      channelId: 'voice-job-test-channel',
      status: 'calling',
      record: {
        type: 'voice.call_result',
        provider: 'zadarma',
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
            id: 'evt_job_test',
            type: 'realtime.call.incoming',
            data: {
              call_id: 'call_job_test',
              sip_headers: [
                {
                  name: 'x-metacells-job-id',
                  value: jobId,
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
      FakeWebSocket.instance = this;
    }

    send(payload) {
      this.sent.push(String(payload || ''));
    }

    close() {
      this.emit('close');
    }
  }

  try {
    await VoiceFormulaState.removeAsync({ _id: stateId });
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
      WebSocketClass: FakeWebSocket,
    });

    assert.ok(monitor);
    assert.equal(FakeWebSocket.instance.url, 'wss://api.openai.com/v1/realtime?call_id=call_openai_test');
    assert.equal(
      FakeWebSocket.instance.options.headers.Authorization,
      'Bearer test-openai-key',
    );

    FakeWebSocket.instance.emit('open');
    assert.ok(FakeWebSocket.instance.sent[0].includes('response.create'));

    FakeWebSocket.instance.emit(
      'message',
      JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'item-user-1',
        transcript: 'Yes, I can hear you.',
      }),
    );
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
    await wait();

    const state = await VoiceFormulaState.findOneAsync(stateId);
    assert.equal(state.status, 'completed');
    assert.equal(state.displayValue, 'The callee confirmed they can hear us.');
    assert.equal(state.record.outcome, 'confirmed');
    assert.equal(state.record.report.needsFollowup, false);
    assert.equal(state.record.result.canHear, true);
    assert.equal(state.record.transcript.length, 2);
    assert.equal(state.record.usage.total_tokens, 42);
  } finally {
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
