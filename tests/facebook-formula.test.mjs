import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToPostgresTestDatabase } from './helpers/postgres-test-db.mjs';
import { installDefaultSettingsMutationLock } from './helpers/default-settings-lock.mjs';
import {
  AppSettings,
  DEFAULT_SETTINGS_ID,
  ensureDefaultSettings,
} from '../imports/api/settings/index.js';
import { Sheets } from '../imports/api/sheets/index.js';
import { getRegisteredChannelFormulaDefinitions } from '../imports/api/channels/extensions/formulas.js';
import { resolveChannelFormulaInvocation } from '../imports/api/channels/formula-runtime.js';
import { FacebookFormulaState } from '../imports/api/channels/server/handlers/facebook.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);
installDefaultSettingsMutationLock(test);

async function connectTestDb() {
  await connectToPostgresTestDatabase();
}

test('FACEBOOK_POST formula is registered as a channel formula', () => {
  const definition = getRegisteredChannelFormulaDefinitions().find(
    (item) => String(item && item.name) === 'FACEBOOK_POST',
  );
  assert.ok(definition, 'expected FACEBOOK_POST to be registered');
  assert.equal(
    definition.signature,
    'FACEBOOK_POST(text, [media], [channel]) or FACEBOOK_POST(@MEDIA, text, [channel])',
  );
});

test('FACEBOOK_POST formula builds a Facebook channel invocation', () => {
  const definition = getRegisteredChannelFormulaDefinitions().find(
    (item) => String(item && item.name) === 'FACEBOOK_POST',
  );
  assert.ok(definition, 'expected FACEBOOK_POST to be registered');

  const runtimeMeta = {};
  const channelDependencies = [];
  const result = definition.execute({
    args: ['Launch day', 'facebook-main'],
    helpers: {
      firstScalar(value) {
        return value;
      },
    },
    engine: {
      recordDependencyChannel(_options, connectorId) {
        channelDependencies.push(connectorId);
      },
      getRuntimeMeta() {
        return runtimeMeta;
      },
    },
    options: {},
  });

  assert.equal(result, '...');
  assert.deepEqual(channelDependencies, ['facebook']);
  assert.equal(runtimeMeta.displayValue, 'Publishing Facebook post...');
  assert.equal(runtimeMeta.channelFormulaInvocation.connectorId, 'facebook');
  assert.equal(runtimeMeta.channelFormulaInvocation.kind, 'post');
  assert.equal(runtimeMeta.channelFormulaInvocation.channelLabel, 'facebook-main');
  assert.equal(runtimeMeta.channelFormulaInvocation.body, 'Launch day');
});

test('FACEBOOK_POST formula accepts Instagram-style workbook media reference', () => {
  const definition = getRegisteredChannelFormulaDefinitions().find(
    (item) => String(item && item.name) === 'FACEBOOK_POST',
  );
  assert.ok(definition, 'expected FACEBOOK_POST to be registered');

  const runtimeMeta = {};
  const mentionDependencies = [];
  const result = definition.execute({
    args: ['', 'Launch day', 'facebook-main'],
    helpers: {
      firstScalar(value) {
        return value;
      },
    },
    engine: {
      getCellSourceValue() {
        return '=FACEBOOK_POST(@B2, "Launch day", "facebook-main")';
      },
      splitFormulaArgumentList(text) {
        return String(text || '').split(',').map((item) => item.trim().replace(/^"|"$/g, ''));
      },
      recordExplicitMentionDependenciesFromText(sheetId, text) {
        mentionDependencies.push({ sheetId, text });
      },
      recordDependencyChannel() {},
      getRuntimeMeta() {
        return runtimeMeta;
      },
    },
    options: {},
    sheetId: 'sheet-1',
    cellId: 'A1',
  });

  assert.equal(result, '...');
  assert.deepEqual(mentionDependencies, [{ sheetId: 'sheet-1', text: '@B2' }]);
  assert.equal(runtimeMeta.channelFormulaInvocation.mediaRef, '@B2');
  assert.equal(runtimeMeta.channelFormulaInvocation.body, 'Launch day');
  assert.equal(runtimeMeta.channelFormulaInvocation.channelLabel, 'facebook-main');
});

test('FACEBOOK_POST formula accepts named text reference without media', () => {
  const definition = getRegisteredChannelFormulaDefinitions().find(
    (item) => String(item && item.name) === 'FACEBOOK_POST',
  );
  assert.ok(definition, 'expected FACEBOOK_POST to be registered');

  const runtimeMeta = {};
  const mentionDependencies = [];
  const result = definition.execute({
    args: ['Launch day from named text'],
    helpers: {
      firstScalar(value) {
        return value;
      },
    },
    engine: {
      getCellSourceValue() {
        return '=FACEBOOK_POST(@text)';
      },
      splitFormulaArgumentList(text) {
        return String(text || '').split(',').map((item) => item.trim().replace(/^"|"$/g, ''));
      },
      recordExplicitMentionDependenciesFromText(sheetId, text) {
        mentionDependencies.push({ sheetId, text });
      },
      recordDependencyChannel() {},
      getRuntimeMeta() {
        return runtimeMeta;
      },
    },
    options: {},
    sheetId: 'sheet-1',
    cellId: 'A1',
  });

  assert.equal(result, '...');
  assert.deepEqual(mentionDependencies, [{ sheetId: 'sheet-1', text: '@text' }]);
  assert.equal(runtimeMeta.channelFormulaInvocation.mediaRef, '');
  assert.equal(runtimeMeta.channelFormulaInvocation.body, 'Launch day from named text');
  assert.equal(runtimeMeta.channelFormulaInvocation.channelLabel, 'facebook');
});

test('FACEBOOK_POST formula accepts named text reference with optional media', () => {
  const definition = getRegisteredChannelFormulaDefinitions().find(
    (item) => String(item && item.name) === 'FACEBOOK_POST',
  );
  assert.ok(definition, 'expected FACEBOOK_POST to be registered');

  const runtimeMeta = {};
  const mentionDependencies = [];
  const result = definition.execute({
    args: ['Launch day from named text', '', 'facebook-main'],
    helpers: {
      firstScalar(value) {
        return value;
      },
    },
    engine: {
      getCellSourceValue() {
        return '=FACEBOOK_POST(@text, @media, "facebook-main")';
      },
      splitFormulaArgumentList(text) {
        return String(text || '').split(',').map((item) => item.trim().replace(/^"|"$/g, ''));
      },
      recordExplicitMentionDependenciesFromText(sheetId, text) {
        mentionDependencies.push({ sheetId, text });
      },
      recordDependencyChannel() {},
      getRuntimeMeta() {
        return runtimeMeta;
      },
    },
    options: {},
    sheetId: 'sheet-1',
    cellId: 'A1',
  });

  assert.equal(result, '...');
  assert.deepEqual(mentionDependencies, [
    { sheetId: 'sheet-1', text: '@text' },
    { sheetId: 'sheet-1', text: '@media' },
  ]);
  assert.equal(runtimeMeta.channelFormulaInvocation.mediaRef, '@media');
  assert.equal(runtimeMeta.channelFormulaInvocation.body, 'Launch day from named text');
  assert.equal(runtimeMeta.channelFormulaInvocation.channelLabel, 'facebook-main');
});

test('channel formulas show a connect action when the channel is not configured', async () => {
  await connectTestDb();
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
          communicationChannels: originalChannels.filter(
            (channel) => String(channel && channel.connectorId) !== 'facebook',
          ),
          updatedAt: new Date(),
        },
      },
    );

    const result = await resolveChannelFormulaInvocation({
      connectorId: 'facebook',
      kind: 'post',
      channelLabel: 'facebook-formula-test',
      body: 'Our launch update is live.',
      sheetDocumentId: 'facebook-formula-test',
      activeSheetId: 'sheet-1',
      rootCellId: 'A1',
    });

    assert.equal(result.pending, true);
    assert.equal(result.state, 'pending');
    assert.equal(result.error, '');
    assert.equal(result.computedValue, '');
    assert.match(result.displayValue, /Connect Facebook account/);
    assert.match(result.displayValue, /\[Open channel settings\]\(\/settings\?tab=channels\)/);
    assert.equal(result.record.reason, 'channel_not_configured');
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
});

test('FACEBOOK_POST publishes once and reuses the cached post on recalculation', async () => {
  await connectTestDb();
  await ensureDefaultSettings();

  const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
  const originalChannels = structuredClone(
    Array.isArray(current && current.communicationChannels)
      ? current.communicationChannels
      : [],
  );
  const channelId = 'facebook-formula-test-channel';
  const stateId = 'facebook:facebook-formula-test:sheet-1:A1:post';
  const originalFetch = global.fetch;
  const fetchCalls = [];

  global.fetch = async (url, options = {}) => {
    fetchCalls.push({ url: String(url || ''), options });
    const parsed = new URL(String(url));
    assert.equal(
      `${parsed.origin}${parsed.pathname}`,
      'https://graph.facebook.test/page-123/feed',
    );
    assert.equal(parsed.searchParams.get('access_token'), 'test-page-auth-value');
    assert.equal(String(options.method || 'GET'), 'POST');
    const body = JSON.parse(String(options.body || '{}'));
    assert.equal(body.message, 'Our launch update is live.');
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return JSON.stringify({ id: 'page-123_post-456' });
      },
    };
  };

  try {
    await FacebookFormulaState.removeAsync({ _id: stateId });
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: originalChannels.concat([
            {
              id: channelId,
              connectorId: 'facebook',
              type: 'facebook',
              label: 'facebook-formula-test',
              enabled: true,
              status: 'connected',
              authState: 'connected',
              grantedScopes: [
                'pages_show_list',
                'pages_manage_posts',
                'pages_read_engagement',
              ],
              settings: {
                pageAccessToken: 'test-page-auth-value',
                pageId: 'page-123',
                apiBaseUrl: 'https://graph.facebook.test',
              },
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ]),
          updatedAt: new Date(),
        },
      },
    );

    const input = {
      connectorId: 'facebook',
      kind: 'post',
      channelLabel: 'facebook-formula-test',
      body: 'Our launch update is live.',
      sheetDocumentId: 'facebook-formula-test',
      activeSheetId: 'sheet-1',
      rootCellId: 'A1',
    };
    const firstResult = await resolveChannelFormulaInvocation(input);
    const secondResult = await resolveChannelFormulaInvocation(input);

    assert.equal(firstResult.state, 'resolved');
    assert.equal(firstResult.displayValue, 'page-123_post-456');
    assert.equal(secondResult.state, 'resolved');
    assert.equal(secondResult.displayValue, 'page-123_post-456');
    assert.equal(fetchCalls.length, 1);
  } finally {
    global.fetch = originalFetch;
    await FacebookFormulaState.removeAsync({ _id: stateId });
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
});

test('FACEBOOK_POST publishes workbook image media through Page photos', async () => {
  await connectTestDb();
  await ensureDefaultSettings();

  const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
  const originalChannels = structuredClone(
    Array.isArray(current && current.communicationChannels)
      ? current.communicationChannels
      : [],
  );
  const channelId = 'facebook-media-formula-test-channel';
  const sheetDocumentId = 'facebook-media-formula-test';
  const stateId = `${sheetDocumentId}:sheet-1:A1:post`;
  const fullStateId = `facebook:${stateId}`;
  const originalFetch = global.fetch;
  const fetchCalls = [];

  global.fetch = async (url, options = {}) => {
    fetchCalls.push({ url: String(url || ''), options });
    const parsed = new URL(String(url));
    assert.equal(
      `${parsed.origin}${parsed.pathname}`,
      'https://graph.facebook.test/page-123/photos',
    );
    assert.equal(parsed.searchParams.get('access_token'), 'test-page-auth-value');
    assert.equal(String(options.method || 'GET'), 'POST');
    const body = JSON.parse(String(options.body || '{}'));
    assert.equal(body.message, 'Launch day');
    assert.equal(body.url, 'https://cdn.example.test/poster.png');
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return JSON.stringify({ id: 'photo-456', post_id: 'page-123_photo-post-456' });
      },
    };
  };

  try {
    await FacebookFormulaState.removeAsync({ _id: fullStateId });
    await Sheets.removeAsync({ _id: sheetDocumentId });
    await Sheets.insertAsync({
      _id: sheetDocumentId,
      name: 'Facebook media formula test',
      workbook: {
        version: 1,
        tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        activeTabId: 'sheet-1',
        namedCells: {},
        sheets: {
          'sheet-1': {
            cells: {
              B2: {
                source: `__ATTACHMENT__:${JSON.stringify({
                  name: 'poster.png',
                  type: 'image/png',
                  downloadUrl: 'https://cdn.example.test/poster.png',
                  previewUrl: 'https://cdn.example.test/poster.png',
                })}`,
                value: '',
                displayValue: 'poster.png',
                state: 'resolved',
              },
            },
          },
        },
      },
      runtimeWorkbook: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: originalChannels.concat([
            {
              id: channelId,
              connectorId: 'facebook',
              type: 'facebook',
              label: 'facebook-media-formula-test',
              enabled: true,
              status: 'connected',
              authState: 'connected',
              grantedScopes: [
                'pages_show_list',
                'pages_manage_posts',
                'pages_read_engagement',
              ],
              settings: {
                pageAccessToken: 'test-page-auth-value',
                pageId: 'page-123',
                apiBaseUrl: 'https://graph.facebook.test',
              },
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ]),
          updatedAt: new Date(),
        },
      },
    );

    const result = await resolveChannelFormulaInvocation({
      connectorId: 'facebook',
      kind: 'post',
      channelLabel: 'facebook-media-formula-test',
      mediaRef: '@B2',
      body: 'Launch day',
      sheetDocumentId,
      activeSheetId: 'sheet-1',
      rootCellId: 'A1',
    });

    assert.equal(result.state, 'resolved');
    assert.equal(result.displayValue, 'page-123_photo-post-456');
    assert.equal(result.record.mediaKind, 'image');
    assert.equal(result.record.mediaId, 'photo-456');
    assert.equal(fetchCalls.length, 1);
  } finally {
    global.fetch = originalFetch;
    await FacebookFormulaState.removeAsync({ _id: fullStateId });
    await Sheets.removeAsync({ _id: sheetDocumentId });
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
});

test('FACEBOOK_POST publishes video media through Page videos', async () => {
  await connectTestDb();
  await ensureDefaultSettings();

  const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
  const originalChannels = structuredClone(
    Array.isArray(current && current.communicationChannels)
      ? current.communicationChannels
      : [],
  );
  const channelId = 'facebook-video-formula-test-channel';
  const stateId = 'facebook:facebook-video-formula-test:sheet-1:A1:post';
  const originalFetch = global.fetch;
  const fetchCalls = [];

  global.fetch = async (url, options = {}) => {
    fetchCalls.push({ url: String(url || ''), options });
    const parsed = new URL(String(url));
    assert.equal(
      `${parsed.origin}${parsed.pathname}`,
      'https://graph.facebook.test/page-123/videos',
    );
    assert.equal(parsed.searchParams.get('access_token'), 'test-page-auth-value');
    assert.equal(String(options.method || 'GET'), 'POST');
    const body = JSON.parse(String(options.body || '{}'));
    assert.equal(body.description, 'Launch video');
    assert.equal(body.file_url, 'https://cdn.example.test/launch.mp4');
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return JSON.stringify({ id: 'video-456' });
      },
    };
  };

  try {
    await FacebookFormulaState.removeAsync({ _id: stateId });
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: originalChannels.concat([
            {
              id: channelId,
              connectorId: 'facebook',
              type: 'facebook',
              label: 'facebook-video-formula-test',
              enabled: true,
              status: 'connected',
              authState: 'connected',
              grantedScopes: [
                'pages_show_list',
                'pages_manage_posts',
                'pages_read_engagement',
              ],
              settings: {
                pageAccessToken: 'test-page-auth-value',
                pageId: 'page-123',
                apiBaseUrl: 'https://graph.facebook.test',
              },
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ]),
          updatedAt: new Date(),
        },
      },
    );

    const result = await resolveChannelFormulaInvocation({
      connectorId: 'facebook',
      kind: 'post',
      channelLabel: 'facebook-video-formula-test',
      mediaAttachment: {
        name: 'launch.mp4',
        type: 'video/mp4',
        downloadUrl: 'https://cdn.example.test/launch.mp4',
      },
      body: 'Launch video',
      sheetDocumentId: 'facebook-video-formula-test',
      activeSheetId: 'sheet-1',
      rootCellId: 'A1',
    });

    assert.equal(result.state, 'resolved');
    assert.equal(result.displayValue, 'video-456');
    assert.equal(result.record.mediaKind, 'video');
    assert.equal(result.record.mediaId, 'video-456');
    assert.equal(fetchCalls.length, 1);
  } finally {
    global.fetch = originalFetch;
    await FacebookFormulaState.removeAsync({ _id: stateId });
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
});
