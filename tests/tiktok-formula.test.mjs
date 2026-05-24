import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToDatabase } from '../lib/db.js';
import {
  AppSettings,
  DEFAULT_SETTINGS_ID,
  ensureDefaultSettings,
} from '../imports/api/settings/index.js';
import { Sheets } from '../imports/api/sheets/index.js';
import { getRegisteredChannelConnectorById } from '../imports/api/channels/connectors/index.js';
import { getRegisteredChannelFormulaDefinitions } from '../imports/api/channels/extensions/formulas.js';
import { resolveChannelFormulaInvocation } from '../imports/api/channels/formula-runtime.js';
import { TikTokFormulaState } from '../imports/api/channels/server/handlers/tiktok.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToDatabase({
    statePath: path.join(appRoot, '.data/sqlite/metacells-state.db'),
    runtimePath: path.join(appRoot, '.data/sqlite/metacells-runtime.db'),
    legacyPath: path.join(appRoot, '.data/sqlite/metacells.db'),
  });
}

test('TIKTOK connector and TIKTOK_POST formula are registered', () => {
  const connector = getRegisteredChannelConnectorById('tiktok');
  assert.ok(connector, 'expected TikTok connector to be registered');
  assert.equal(connector.id, 'tiktok');

  const definition = getRegisteredChannelFormulaDefinitions().find(
    (item) => String(item && item.name) === 'TIKTOK_POST',
  );
  assert.ok(definition, 'expected TIKTOK_POST to be registered');
  assert.equal(definition.signature, 'TIKTOK_POST(@MEDIA, caption, [channel])');
});

test('TIKTOK_POST formula builds a TikTok channel invocation', () => {
  const definition = getRegisteredChannelFormulaDefinitions().find(
    (item) => String(item && item.name) === 'TIKTOK_POST',
  );
  assert.ok(definition, 'expected TIKTOK_POST to be registered');

  const runtimeMeta = {};
  const mentionDependencies = [];
  const channelDependencies = [];
  const result = definition.execute({
    args: ['', 'Launch day', 'tiktok-main'],
    helpers: {
      firstScalar(value) {
        return value;
      },
    },
    engine: {
      getCellSourceValue() {
        return '=TIKTOK_POST(@B2, "Launch day", "tiktok-main")';
      },
      splitFormulaArgumentList(text) {
        return String(text || '').split(',').map((item) => item.trim().replace(/^"|"$/g, ''));
      },
      recordExplicitMentionDependenciesFromText(sheetId, text) {
        mentionDependencies.push({ sheetId, text });
      },
      recordDependencyChannel(_options, connectorId) {
        channelDependencies.push(connectorId);
      },
      getRuntimeMeta() {
        return runtimeMeta;
      },
    },
    options: {},
    sheetId: 'sheet-1',
    cellId: 'A1',
  });

  assert.equal(result, '...');
  assert.deepEqual(channelDependencies, ['tiktok']);
  assert.deepEqual(mentionDependencies, [{ sheetId: 'sheet-1', text: '@B2' }]);
  assert.equal(runtimeMeta.displayValue, 'Publishing TikTok post...');
  assert.equal(runtimeMeta.channelFormulaInvocation.connectorId, 'tiktok');
  assert.equal(runtimeMeta.channelFormulaInvocation.kind, 'post');
  assert.equal(runtimeMeta.channelFormulaInvocation.channelLabel, 'tiktok-main');
  assert.equal(runtimeMeta.channelFormulaInvocation.mediaRef, '@B2');
  assert.equal(runtimeMeta.channelFormulaInvocation.caption, 'Launch day');
});

test('TIKTOK_POST publishes workbook video media and reuses cached publish id', async () => {
  await connectTestDb();
  await ensureDefaultSettings();

  const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
  const originalChannels = structuredClone(
    Array.isArray(current && current.communicationChannels)
      ? current.communicationChannels
      : [],
  );
  const channelId = 'tiktok-formula-test-channel';
  const sheetDocumentId = 'tiktok-formula-test';
  const stateId = `${sheetDocumentId}:sheet-1:A1:post`;
  const fullStateId = `tiktok:${stateId}`;
  const originalFetch = global.fetch;
  const fetchCalls = [];

  global.fetch = async (url, options = {}) => {
    fetchCalls.push({ url: String(url || ''), options });
    if (
      String(url) ===
      'https://open.tiktok.test/v2/post/publish/creator_info/query/'
    ) {
      assert.equal(String(options.method || 'GET'), 'POST');
      assert.equal(options.headers.Authorization, 'Bearer tiktok-access-token');
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        async text() {
          return JSON.stringify({
            data: {
              creator_username: 'metacells',
              privacy_level_options: ['PUBLIC_TO_EVERYONE', 'SELF_ONLY'],
              comment_disabled: false,
              duet_disabled: false,
              stitch_disabled: false,
            },
            error: { code: 'ok', message: '', log_id: 'creator-log' },
          });
        },
      };
    }
    if (String(url) === 'https://open.tiktok.test/v2/post/publish/video/init/') {
      assert.equal(String(options.method || 'GET'), 'POST');
      assert.equal(options.headers.Authorization, 'Bearer tiktok-access-token');
      const body = JSON.parse(String(options.body || '{}'));
      assert.equal(body.post_info.title, 'Launch day');
      assert.equal(body.post_info.privacy_level, 'PUBLIC_TO_EVERYONE');
      assert.equal(body.post_info.disable_comment, false);
      assert.equal(body.post_info.disable_duet, false);
      assert.equal(body.post_info.disable_stitch, false);
      assert.equal(body.source_info.source, 'PULL_FROM_URL');
      assert.equal(body.source_info.video_url, 'https://cdn.example.test/launch.mp4');
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        async text() {
          return JSON.stringify({
            data: { publish_id: 'v_pub_url~v2.123456789' },
            error: { code: 'ok', message: '', log_id: 'publish-log' },
          });
        },
      };
    }
    throw new Error(`Unexpected fetch URL in TikTok formula test: ${url}`);
  };

  try {
    await TikTokFormulaState.removeAsync({ _id: fullStateId });
    await Sheets.removeAsync({ _id: sheetDocumentId });
    await Sheets.insertAsync({
      _id: sheetDocumentId,
      name: 'TikTok formula test',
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
                  name: 'launch.mp4',
                  type: 'video/mp4',
                  downloadUrl: 'https://cdn.example.test/launch.mp4',
                  previewUrl: 'https://cdn.example.test/launch.mp4',
                })}`,
                value: '',
                displayValue: 'launch.mp4',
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
              connectorId: 'tiktok',
              type: 'tiktok',
              label: 'tiktok-formula-test',
              enabled: true,
              status: 'connected',
              authState: 'connected',
              grantedScopes: ['user.info.basic', 'video.publish', 'video.upload'],
              settings: {
                accessToken: 'tiktok-access-token',
                openId: 'open-id-123',
                privacyLevel: 'PUBLIC_TO_EVERYONE',
                apiBaseUrl: 'https://open.tiktok.test',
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
      connectorId: 'tiktok',
      kind: 'post',
      channelLabel: 'tiktok-formula-test',
      mediaRef: '@B2',
      caption: 'Launch day',
      sheetDocumentId,
      activeSheetId: 'sheet-1',
      rootCellId: 'A1',
    };
    const firstResult = await resolveChannelFormulaInvocation(input);
    const secondResult = await resolveChannelFormulaInvocation(input);

    assert.equal(firstResult.state, 'resolved');
    assert.equal(firstResult.displayValue, 'v_pub_url~v2.123456789');
    assert.equal(firstResult.record.mediaKind, 'video');
    assert.equal(firstResult.record.privacyLevel, 'PUBLIC_TO_EVERYONE');
    assert.equal(secondResult.state, 'resolved');
    assert.equal(secondResult.displayValue, 'v_pub_url~v2.123456789');
    assert.equal(fetchCalls.length, 2);
  } finally {
    global.fetch = originalFetch;
    await TikTokFormulaState.removeAsync({ _id: fullStateId });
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
