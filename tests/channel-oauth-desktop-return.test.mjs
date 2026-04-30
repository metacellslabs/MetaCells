import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildDefaultChannelOauthReturnTarget,
  isAllowedChannelOauthReturnTarget,
  resolveChannelOauthResultRedirect,
} from '../imports/api/channels/server/oauth-sessions.js';

test('desktop channel OAuth only accepts the metacells deep-link return target', () => {
  assert.equal(
    isAllowedChannelOauthReturnTarget('metacells://oauth?provider=instagram', 'desktop'),
    true,
  );
  assert.equal(isAllowedChannelOauthReturnTarget('/settings?tab=channels', 'desktop'), false);
  assert.equal(
    isAllowedChannelOauthReturnTarget('https://app.metacells.dev/settings?tab=channels', 'desktop'),
    false,
  );
});

test('web channel OAuth keeps relative settings redirects', () => {
  assert.equal(isAllowedChannelOauthReturnTarget('/settings?tab=channels', 'web'), true);
  assert.equal(buildDefaultChannelOauthReturnTarget('web'), '/settings?tab=channels');
});

test('mobile channel OAuth defaults to the shared metacells deep-link scheme', () => {
  assert.equal(buildDefaultChannelOauthReturnTarget('mobile'), 'metacells://oauth');
  assert.equal(
    isAllowedChannelOauthReturnTarget('metacells://oauth?provider=instagram', 'mobile'),
    true,
  );
  assert.equal(
    isAllowedChannelOauthReturnTarget('metacells-mobile-app://oauth?provider=instagram', 'mobile'),
    true,
  );
});

test('desktop channel OAuth redirects back to the desktop deep link with status params', () => {
  const redirect = resolveChannelOauthResultRedirect(
    {
      channelId: 'instagram-1',
      clientType: 'desktop',
      returnTo: 'metacells://oauth?provider=instagram',
    },
    'success',
    'Connected',
    {
      statusParam: 'instagram_oauth',
      channelIdParam: 'instagram_channel_id',
      messageParam: 'instagram_oauth_message',
    },
  );
  const url = new URL(redirect);
  assert.equal(url.protocol, 'metacells:');
  assert.equal(url.hostname, 'oauth');
  assert.equal(url.searchParams.get('provider'), 'instagram');
  assert.equal(url.searchParams.get('instagram_oauth'), 'success');
  assert.equal(url.searchParams.get('instagram_channel_id'), 'instagram-1');
  assert.equal(url.searchParams.get('instagram_oauth_message'), 'Connected');
});
