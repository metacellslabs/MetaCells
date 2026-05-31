import test from 'node:test';
import assert from 'node:assert/strict';

import { connectToPostgresTestDatabase } from './helpers/postgres-test-db.mjs';
import { installDefaultSettingsMutationLock } from './helpers/default-settings-lock.mjs';
import {
  AppSettings,
  DEFAULT_SETTINGS_ID,
  ensureDefaultSettings,
} from '../imports/api/settings/index.js';
import { resolveChannelFormulaInvocation } from '../imports/api/channels/formula-runtime.js';

installDefaultSettingsMutationLock(test);

async function connectTestDb() {
  await connectToPostgresTestDatabase();
}

test('INSTAGRAM_POST shows a connect account action when Instagram is not configured', async () => {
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
            (channel) => String(channel && channel.connectorId) !== 'instagram',
          ),
          updatedAt: new Date(),
        },
      },
    );

    const result = await resolveChannelFormulaInvocation({
      connectorId: 'instagram',
      kind: 'post',
      channelLabel: 'instagram',
      mediaRef: '@A1',
      caption: 'Launch day',
      sheetDocumentId: 'instagram-formula-test',
      activeSheetId: 'sheet-1',
      rootCellId: 'M18',
    });

    assert.equal(result.pending, true);
    assert.equal(result.state, 'pending');
    assert.equal(result.error, '');
    assert.equal(result.computedValue, '');
    assert.match(result.displayValue, /Connect Instagram account/);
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
