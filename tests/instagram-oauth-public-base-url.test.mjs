import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToDatabase } from '../lib/db.js';
import {
  AppSettings,
  DEFAULT_SETTINGS_ID,
  ensureDefaultSettings,
} from '../imports/api/settings/index.js';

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

test('Instagram OAuth connect uses public app base URL fallback for local RPC starts', async () => {
  await connectTestDb();

  const originalEnv = snapshotEnv([
    'METACELLS_META_APP_ID',
    'METACELLS_META_APP_SECRET',
    'METACELLS_PUBLIC_BASE_URL',
    'METACELLS_PUBLIC_APP_URL',
    'ROOT_URL',
    'PORT',
  ]);
  process.env.METACELLS_META_APP_ID = 'meta-app-id';
  process.env.METACELLS_META_APP_SECRET = 'meta-app-secret';
  delete process.env.METACELLS_PUBLIC_BASE_URL;
  delete process.env.METACELLS_PUBLIC_APP_URL;
  delete process.env.ROOT_URL;
  process.env.PORT = '3401';

  await ensureDefaultSettings();
  const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
  const originalChannels = structuredClone(
    Array.isArray(current && current.communicationChannels)
      ? current.communicationChannels
      : [],
  );
  const originalGeneral =
    current && current.general && typeof current.general === 'object'
      ? structuredClone(current.general)
      : {};
  const channelId = 'instagram-local-oauth-base-url-test';

  try {
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          general: {
            ...originalGeneral,
            publicBaseUrl: '',
          },
          communicationChannels: originalChannels.concat([
            {
              id: channelId,
              connectorId: 'instagram',
              type: 'instagram',
              label: 'instagram-local-test',
              enabled: true,
              status: 'draft',
              authState: 'pending-config',
              settings: {
                oauthScopes:
                  'instagram_business_basic,instagram_business_content_publish',
                apiBaseUrl: 'https://graph.instagram.com/v23.0',
              },
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ]),
          updatedAt: new Date(),
        },
      },
    );

    const { getRegisteredChannelHandlerById } = await import(
      '../imports/api/channels/server/handlers/index.js'
    );
    const instagramHandler = getRegisteredChannelHandlerById('instagram');
    const result = await instagramHandler.getConnectUrl({
      channelId,
      label: 'instagram-local-test',
      enabled: true,
      settings: {
        oauthScopes: 'instagram_business_basic,instagram_business_content_publish',
      },
      clientType: 'web',
      returnTo: '/settings?tab=channels',
    });

    const authUrl = new URL(result.authUrl);
    assert.equal(result.ok, true);
    assert.equal(
      authUrl.searchParams.get('redirect_uri'),
      'http://127.0.0.1:3401/channels/instagram/oauth/callback',
    );
  } finally {
    restoreEnv(originalEnv);
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          general: originalGeneral,
          communicationChannels: originalChannels,
          updatedAt: new Date(),
        },
      },
    );
  }
});
