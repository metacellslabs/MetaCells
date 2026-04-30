import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';

import { connectToDatabase } from '../lib/db.js';
import { AppUsers } from '../imports/api/auth/index.js';
import {
  EmailEvents,
  EmailNotifications,
  enqueueEmailNotification,
  sendEmailNotificationNow,
} from '../imports/api/email/index.js';
import { renderEmailTemplate } from '../imports/api/email/render.js';
import { setEmailSenderForTests } from '../imports/api/email/sender.js';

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

function restoreEnv(previous) {
  Object.entries(previous).forEach(([key, value]) => {
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  });
}

test('email templates render required variables and optional sections', () => {
  const rendered = renderEmailTemplate('action.request.pending', {
    userName: 'Ada',
    requestTitle: 'Approve launch',
    requestSummary: 'Publish the post',
    originLabel: 'Sheet1!A1',
    actionUrl: 'https://app.example.test/actions/1',
    expiresAt: '2026-05-01T12:00:00Z',
  });

  assert.equal(rendered.subject, 'MetaCells needs your review: Approve launch');
  assert.match(rendered.text, /This request is expected to expire/);
  assert.match(rendered.html, /Approve launch/);
});

test('email templates reject secret-like variables', () => {
  assert.throws(
    () =>
      renderEmailTemplate('user.welcome', {
        userName: 'Ada',
        appUrl: 'https://app.example.test',
        supportEmail: 'support@example.test',
        api_token: 'secret',
      }),
    /not allowed/,
  );
});

test('email notifications dedupe queue records and send through injectable sender', async () => {
  await connectTestDb();
  const envKeys = [
    'METACELLS_EMAIL_ENABLED',
    'METACELLS_EMAIL_PROVIDER',
    'METACELLS_EMAIL_FROM',
    'METACELLS_EMAIL_REPLY_TO',
    'METACELLS_EMAIL_PUBLIC_APP_URL',
  ];
  const previous = snapshotEnv(envKeys);
  process.env.METACELLS_EMAIL_ENABLED = 'false';
  process.env.METACELLS_EMAIL_PROVIDER = 'smtp';
  process.env.METACELLS_EMAIL_FROM = 'MetaCells <notifications@example.test>';
  process.env.METACELLS_EMAIL_REPLY_TO = 'support@example.test';
  process.env.METACELLS_EMAIL_PUBLIC_APP_URL = 'https://app.example.test';

  const userId = 'email-test-user';
  const dedupeKey = 'email-test:user.welcome';
  try {
    await AppUsers.updateAsync(
      { _id: userId },
      {
        $set: {
          _id: userId,
          email: 'ada@example.test',
          name: 'Ada',
          role: 'user',
          authProvider: 'test',
          loginCount: 1,
        },
      },
      { upsert: true },
    );

    const first = await enqueueEmailNotification({
      templateId: 'user.welcome',
      userId,
      dedupeKey,
      variables: {},
    });
    const second = await enqueueEmailNotification({
      templateId: 'user.welcome',
      userId,
      dedupeKey,
      variables: {},
    });

    assert.equal(first.deduped, false);
    assert.equal(second.deduped, true);
    assert.equal(first.notification.status, 'skipped');
    assert.equal(first.notification.email, 'ada@example.test');
    assert.match(first.notification.text, /Welcome to MetaCells/);

    const sent = [];
    setEmailSenderForTests(async (message, config) => {
      sent.push({ message, config });
      return {
        provider: 'test',
        providerMessageId: 'message-1',
      };
    });
    await sendEmailNotificationNow(first.notification._id, {
      config: {
        enabled: true,
        provider: 'test',
        from: 'MetaCells <notifications@example.test>',
        replyTo: 'support@example.test',
      },
    });

    assert.equal(sent.length, 1);
    assert.equal(sent[0].message.to, 'ada@example.test');
    assert.equal(sent[0].message.subject, 'Welcome to MetaCells');
    const updated = await EmailNotifications.findOneAsync(first.notification._id);
    assert.equal(updated.status, 'sent');
    assert.equal(updated.providerMessageId, 'message-1');
    const events = await EmailEvents.find({
      notificationId: first.notification._id,
    }).fetchAsync();
    assert.ok(events.some((event) => event.event === 'skipped'));
    assert.ok(events.some((event) => event.event === 'sent'));
  } finally {
    setEmailSenderForTests(null);
    await EmailEvents.removeAsync({ notificationId: firstNotificationIdFromDedupe(dedupeKey) });
    await EmailNotifications.removeAsync(firstNotificationIdFromDedupe(dedupeKey));
    await AppUsers.removeAsync(userId);
    restoreEnv(previous);
  }
});

function firstNotificationIdFromDedupe(dedupeKey) {
  const digest = cryptoHash(dedupeKey).slice(0, 48);
  return `email:${digest}`;
}

function cryptoHash(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}
