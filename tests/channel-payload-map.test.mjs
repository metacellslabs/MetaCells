import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToDatabase } from '../lib/db.js';
import {
  AppSettings,
  getSettingsDoc,
} from '../imports/api/settings/index.js';
import {
  ChannelEvents,
  insertChannelEvent,
} from '../imports/api/channels/events.js';
import { getActiveChannelPayloadMap } from '../imports/api/channels/runtime-state.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToDatabase({
    statePath: path.join(appRoot, '.data/sqlite/metacells-state.db'),
    runtimePath: path.join(appRoot, '.data/sqlite/metacells-runtime.db'),
    legacyPath: path.join(appRoot, '.data/sqlite/metacells.db'),
  });
}

test('getActiveChannelPayloadMap loads only requested channel labels', async () => {
  await connectTestDb();

  const userId = `channel-filter-test-${Date.now()}`;
  const context = { userId };
  const settings = await getSettingsDoc(context);
  const supportEventId = `${userId}-support-event`;
  const salesEventId = `${userId}-sales-event`;

  try {
    await ChannelEvents.createAsync({
      _id: supportEventId,
      event: 'message.new',
      text: 'support body',
    });
    await ChannelEvents.createAsync({
      _id: salesEventId,
      event: 'message.new',
      text: 'sales body',
    });
    await AppSettings.updateAsync(settings._id, {
      $set: {
        communicationChannels: [
          {
            id: `${userId}-support`,
            label: 'Support',
            connectorId: 'imap',
            enabled: true,
            lastEventId: supportEventId,
          },
          {
            id: `${userId}-sales`,
            label: 'Sales',
            connectorId: 'imap',
            enabled: true,
            lastEventId: salesEventId,
          },
        ],
      },
    });

    const filtered = await getActiveChannelPayloadMap({
      ...context,
      labels: ['support'],
    });
    assert.deepEqual(Object.keys(filtered), ['support']);
    assert.equal(filtered.support.text, 'support body');

    const empty = await getActiveChannelPayloadMap({
      ...context,
      labels: [],
    });
    assert.deepEqual(empty, {});
  } finally {
    await ChannelEvents.removeAsync({ _id: { $in: [supportEventId, salesEventId] } });
    await AppSettings.removeAsync(settings._id);
  }
});

test('insertChannelEvent stores normalized labels for indexed exact lookup', async () => {
  await connectTestDb();

  const event = await insertChannelEvent({
    channelId: `channel-normalized-${Date.now()}`,
    label: 'Support',
    event: 'message.new',
    text: 'hello',
  });

  try {
    const stored = await ChannelEvents.findOneAsync(event._id, {
      fields: {
        _id: 1,
        label: 1,
        labelNormalized: 1,
      },
    });
    assert.equal(stored.label, 'Support');
    assert.equal(stored.labelNormalized, 'support');
  } finally {
    await ChannelEvents.removeAsync(event._id);
  }
});
