import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import {
  buildTwitterWebhookCrcResponse,
  normalizeTwitterWebhookPayload,
  verifyTwitterWebhookSignature,
} from '../imports/api/channels/server/handlers/twitter.js';

function hmac(secret, payload) {
  return `sha256=${crypto.createHmac('sha256', secret).update(payload).digest('base64')}`;
}

test('X webhook CRC response uses HMAC-SHA256 with configured secret', () => {
  const response = buildTwitterWebhookCrcResponse('challenge-token', 'consumer-secret');
  assert.deepEqual(response, {
    response_token: hmac('consumer-secret', 'challenge-token'),
  });
});

test('X webhook signature verification compares raw body signatures', () => {
  const rawBody = Buffer.from(JSON.stringify({ data: { id: 'post-1' } }));
  const signatureHeader = hmac('consumer-secret', rawBody);

  assert.equal(
    verifyTwitterWebhookSignature({
      rawBody,
      signatureHeader,
      secret: 'consumer-secret',
    }),
    true,
  );
  assert.equal(
    verifyTwitterWebhookSignature({
      rawBody,
      signatureHeader: hmac('other-secret', rawBody),
      secret: 'consumer-secret',
    }),
    false,
  );
});

test('X webhook payload normalizes replies into channel events', () => {
  const normalized = normalizeTwitterWebhookPayload(
    {
      data: {
        id: '1888000000000000001',
        text: 'This is a reply',
        author_id: 'reply-author',
        conversation_id: '1888000000000000000',
        created_at: '2026-05-26T12:00:00.000Z',
        referenced_tweets: [
          {
            type: 'replied_to',
            id: '1888000000000000000',
          },
        ],
      },
      includes: {
        users: [
          {
            id: 'reply-author',
            username: 'reader',
            name: 'Reader',
          },
        ],
        tweets: [
          {
            id: '1888000000000000000',
            author_id: 'connected-account',
          },
        ],
      },
      matching_rules: [
        {
          id: 'rule-1',
          tag: 'channel:channel-x-posts',
        },
      ],
    },
    {
      id: 'channel-x-posts',
      label: 'x',
      accountLabel: '@metacells',
      externalAccountId: 'connected-account',
    },
  );

  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].event, 'message.reply');
  assert.equal(normalized[0].channelId, 'channel-x-posts');
  assert.equal(normalized[0].connectorId, 'twitter');
  assert.equal(normalized[0].messageId, '1888000000000000001');
  assert.equal(normalized[0].threadId, '1888000000000000000');
  assert.equal(normalized[0].from[0].username, 'reader');
  assert.equal(normalized[0].nativeUrl, 'https://x.com/reader/status/1888000000000000001');
  assert.deepEqual(normalized[0].data.targetUserIds, ['connected-account']);
});
