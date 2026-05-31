import crypto from 'node:crypto';
import { defineChannelHandler } from '../handler-definition.js';
import { logChannelServerMessage } from '../logging.js';
import { getAppAuthConfig } from '../../../auth/index.js';
import { ChannelEvents, insertChannelEvent } from '../../events.js';
import {
  findConfiguredChannelById,
  listConfiguredChannelsByConnectorId,
} from '../../configured-channels.js';
import { updateOauthGrant, upsertOauthAccount, upsertOauthGrant } from '../../../oauth/index.js';
import {
  beginChannelOauthConnect,
  buildOauthCallbackUrl,
  buildProviderOauthStatusRedirect,
  firstNonEmpty,
  normalizeScopeList,
  normalizeText,
  renderOauthResultPage,
  resolveProviderOauthResultRedirect,
  updateChannelOauthMetadata,
} from '../oauth-connect-helpers.js';
import { consumeChannelOauthSession } from '../oauth-sessions.js';
import {
  markOauthChannelConnected,
  markOauthChannelError,
} from '../oauth-channel-state.js';
import { resolveStoredBearerTokenSettings } from '../oauth-bearer-store.js';
import {
  CHANNEL_STATUSES,
  PROVIDER_OAUTH_RESULT_STATUSES,
} from '../../../../lib/cell-state.js';

const TWITTER_AUTHORIZE_URL = 'https://x.com/i/oauth2/authorize';
const TWITTER_TOKEN_URL = 'https://api.x.com/2/oauth2/token';
const TWITTER_OAUTH_CALLBACK_PATH = '/channels/twitter/oauth/callback';
const TWITTER_WEBHOOK_PATH = '/channels/twitter/webhook';
const TWITTER_OAUTH_SESSION_TTL_MS = 15 * 60 * 1000;
const TWITTER_TOKEN_REFRESH_SKEW_MS = 60 * 1000;

function formatNestedError(error) {
  if (!error) return '';
  if (Array.isArray(error.errors) && error.errors.length) {
    return error.errors
      .map((item) => formatNestedError(item))
      .filter(Boolean)
      .join('; ');
  }
  if (error.cause) {
    const causeMessage = formatNestedError(error.cause);
    if (causeMessage) return causeMessage;
  }
  return String(error.message || error.code || error || '').trim();
}

function logTwitter(event, payload) {
  logChannelServerMessage('channels.twitter', event, payload);
}

function normalizeTwitterSettings(settings) {
  const source = settings && typeof settings === 'object' ? settings : {};
  return {
    accessToken: normalizeText(source.accessToken),
    oauthScopes: normalizeScopeList(
      source.oauthScopes || 'tweet.read tweet.write users.read offline.access',
    ),
    apiBaseUrl: normalizeText(source.apiBaseUrl || 'https://api.x.com').replace(
      /\/+$/,
      '',
    ),
  };
}

function getTwitterWebhookConsumerSecret() {
  return firstNonEmpty(
    process.env.METACELLS_X_WEBHOOK_CONSUMER_SECRET,
    process.env.METACELLS_TWITTER_WEBHOOK_CONSUMER_SECRET,
    getAppAuthConfig().xClientSecret,
  );
}

function hmacSha256Base64(secret, payload) {
  return crypto
    .createHmac('sha256', String(secret || ''))
    .update(Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload || ''), 'utf8'))
    .digest('base64');
}

export function buildTwitterWebhookCrcResponse(crcToken, secret = getTwitterWebhookConsumerSecret()) {
  const token = normalizeText(crcToken);
  const resolvedSecret = normalizeText(secret);
  if (!token) throw new Error('X webhook CRC token is required');
  if (!resolvedSecret) throw new Error('X webhook consumer secret is not configured');
  return {
    response_token: `sha256=${hmacSha256Base64(resolvedSecret, token)}`,
  };
}

function safeEqualStrings(left, right) {
  const leftBuffer = Buffer.from(String(left || ''), 'utf8');
  const rightBuffer = Buffer.from(String(right || ''), 'utf8');
  if (leftBuffer.length !== rightBuffer.length) return false;
  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

export function verifyTwitterWebhookSignature({
  rawBody,
  signatureHeader,
  secret = getTwitterWebhookConsumerSecret(),
}) {
  const resolvedSecret = normalizeText(secret);
  const signature = normalizeText(signatureHeader);
  if (!resolvedSecret || !signature) return false;
  const expected = `sha256=${hmacSha256Base64(
    resolvedSecret,
    Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ''), 'utf8'),
  )}`;
  return safeEqualStrings(expected, signature);
}

function resolveTwitterOauthClientSettings(settings) {
  const normalized = normalizeTwitterSettings(settings);
  const appAuth = getAppAuthConfig();
  return {
    ...normalized,
    oauthClientId: normalizeText(appAuth.xClientId),
    oauthClientSecret: normalizeText(appAuth.xClientSecret),
  };
}

function validateTwitterSettings(settings) {
  const normalized = resolveTwitterOauthClientSettings(settings);
  if (!normalized.accessToken) {
    throw new Error('Twitter/X access token is required');
  }
  if (!normalized.apiBaseUrl) {
    throw new Error('Twitter/X API base URL is required');
  }
  return normalized;
}

function validateTwitterOauthSettings(settings) {
  const normalized = resolveTwitterOauthClientSettings(settings);
  if (!normalized.oauthClientId || !normalized.oauthClientSecret) {
    throw new Error('X OAuth credentials are not configured in the main app environment');
  }
  if (!normalized.oauthScopes.length) {
    throw new Error('X OAuth scopes are required');
  }
  if (!normalized.apiBaseUrl) {
    throw new Error('Twitter/X API base URL is required');
  }
  return normalized;
}

function buildBasicAuthHeader(clientId, clientSecret) {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
}

function buildPkceCodeVerifier() {
  return crypto.randomBytes(48).toString('base64url');
}

function buildPkceCodeChallenge(verifier) {
  return crypto.createHash('sha256').update(String(verifier || '')).digest('base64url');
}

function shouldRefreshToken(expiresAt) {
  const timestamp = new Date(String(expiresAt || ''));
  if (Number.isNaN(timestamp.getTime())) return false;
  return timestamp.getTime() <= Date.now() + TWITTER_TOKEN_REFRESH_SKEW_MS;
}

async function exchangeTwitterToken(params, settings) {
  const response = await fetch(TWITTER_TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: buildBasicAuthHeader(
        settings.oauthClientId,
        settings.oauthClientSecret,
      ),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(params).toString(),
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch (_error) {
    payload = null;
  }
  if (!response.ok) {
    throw new Error(
      buildTwitterErrorMessage(
        payload,
        response.statusText || 'Twitter/X OAuth token exchange failed',
      ),
    );
  }
  return payload || {};
}

async function maybeRefreshTwitterAccessToken(oauthContext, currentSettings) {
  const grant = oauthContext && oauthContext.grant;
  if (!grant || !normalizeText(grant.refreshToken) || !shouldRefreshToken(grant.expiresAt)) {
    return oauthContext.settings;
  }
  const settings = validateTwitterOauthSettings(currentSettings);
  const payload = await exchangeTwitterToken(
    {
      grant_type: 'refresh_token',
      refresh_token: normalizeText(grant.refreshToken),
      client_id: settings.oauthClientId,
    },
    settings,
  );
  const refreshedAccessToken = normalizeText(payload && payload.access_token);
  if (!refreshedAccessToken) {
    throw new Error('Twitter/X refresh token exchange did not return an access token');
  }
  const refreshedScopes = normalizeScopeList(
    normalizeText(payload && payload.scope) || settings.oauthScopes,
  );
  const expiresInSeconds = Math.max(0, Number(payload && payload.expires_in) || 0);
  const expiresAt =
    expiresInSeconds > 0
      ? new Date(Date.now() + expiresInSeconds * 1000).toISOString()
      : '';
  await updateOauthGrant(grant._id, {
    accessToken: refreshedAccessToken,
    refreshToken: normalizeText(payload && payload.refresh_token) || normalizeText(grant.refreshToken),
    expiresAt,
    grantedScopes: refreshedScopes,
    lastRefreshAt: new Date(),
    lastError: '',
    status: CHANNEL_STATUSES.ACTIVE,
  });
  return {
    ...oauthContext.settings,
    accessToken: refreshedAccessToken,
  };
}

async function buildTwitterRuntimeSettings(settings, channel = null) {
  const normalized = normalizeTwitterSettings(settings);
  const oauthContext = await resolveStoredBearerTokenSettings({
    provider: 'twitter',
    resourceId: 'twitter',
    accessTokenKey: 'accessToken',
    channel,
    settings,
    grantedScopes: normalized.oauthScopes,
    requiredScopes: normalized.oauthScopes,
    clientKey: normalizeText(getAppAuthConfig().xClientId),
    buildAccountInput({ channel: currentChannel }) {
      return {
        providerAccountId: normalizeText(
          currentChannel && (currentChannel.externalAccountId || currentChannel.id),
        ),
        displayName:
          normalizeText(
            currentChannel && (currentChannel.accountLabel || currentChannel.label),
          ) || 'twitter',
      };
    },
    buildMetadata({ channel: currentChannel }) {
      return {
        connectorId: 'twitter',
        channelId: normalizeText(currentChannel && currentChannel.id),
      };
    },
  });
  const mergedSettings = await maybeRefreshTwitterAccessToken(oauthContext, oauthContext.settings);
  return validateTwitterSettings(mergedSettings);
}

function buildTwitterErrorMessage(payload, fallback) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const errors = Array.isArray(source.errors) ? source.errors : [];
  const detail = normalizeText(source.detail || source.title || source.error || fallback);
  if (!errors.length) return detail;
  const nested = errors
    .map((item) =>
      normalizeText(item && (item.message || item.detail || item.title || item.value)),
    )
    .filter(Boolean)
    .join('; ');
  return nested || detail;
}

async function callTwitterApi({ accessToken, apiBaseUrl }, path, options = {}) {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    method: String(options.method || 'GET'),
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  let payload = null;
  try {
    payload = await response.json();
  } catch (_error) {
    payload = null;
  }

  if (!response.ok) {
    throw new Error(
      buildTwitterErrorMessage(
        payload,
        response.statusText || 'Twitter/X API request failed',
      ),
    );
  }

  return payload;
}

function asArray(value) {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function getHeader(req, name) {
  const headers = (req && req.headers) || {};
  const key = String(name || '').toLowerCase();
  return normalizeText(headers[key] || headers[String(name || '')]);
}

function getRawBody(req) {
  if (req && Buffer.isBuffer(req.rawBody)) return req.rawBody;
  if (req && Buffer.isBuffer(req.body)) return req.body;
  if (req && typeof req.body === 'string') return Buffer.from(req.body, 'utf8');
  return Buffer.from(JSON.stringify((req && req.body) || {}), 'utf8');
}

function findIncludedUser(payload, userId) {
  const normalizedUserId = normalizeText(userId);
  const users = Array.isArray(payload && payload.includes && payload.includes.users)
    ? payload.includes.users
    : [];
  return (
    users.find((user) => normalizeText(user && user.id) === normalizedUserId) || null
  );
}

function findIncludedTweet(payload, tweetId) {
  const normalizedTweetId = normalizeText(tweetId);
  const tweets = Array.isArray(payload && payload.includes && payload.includes.tweets)
    ? payload.includes.tweets
    : [];
  return (
    tweets.find((tweet) => normalizeText(tweet && tweet.id) === normalizedTweetId) ||
    null
  );
}

function collectTwitterWebhookPosts(payload) {
  const source = isPlainObject(payload) ? payload : {};
  const posts = [];
  asArray(source.data).forEach((item) => {
    if (isPlainObject(item) && normalizeText(item.id)) posts.push(item);
  });
  asArray(source.tweet_create_events).forEach((item) => {
    if (isPlainObject(item) && normalizeText(item.id || item.id_str)) posts.push(item);
  });
  return posts;
}

function collectMatchingRuleTags(payload) {
  return asArray(payload && payload.matching_rules)
    .map((rule) => normalizeText(rule && rule.tag))
    .filter(Boolean);
}

function collectChannelIdsFromRuleTags(payload) {
  return collectMatchingRuleTags(payload)
    .flatMap((tag) => {
      const matches = [];
      const channelMatch = /(?:^|[|,\s])channel(?:Id)?[:=]([A-Za-z0-9_-]+)/i.exec(tag);
      if (channelMatch && channelMatch[1]) matches.push(channelMatch[1]);
      return matches;
    })
    .filter(Boolean);
}

function collectTargetUserIds(payload, post) {
  const ids = new Set();
  [
    payload && payload.for_user_id,
    payload && payload.user_id,
    payload && payload.target_user_id,
    payload && payload.subscription_target,
  ].forEach((value) => {
    const text = normalizeText(value);
    if (text) ids.add(text);
  });

  asArray(post && post.referenced_tweets).forEach((ref) => {
    const included = findIncludedTweet(payload, ref && ref.id);
    const authorId = normalizeText(included && included.author_id);
    if (authorId) ids.add(authorId);
  });

  return Array.from(ids);
}

async function resolveTwitterWebhookChannel(payload, post) {
  const taggedChannelIds = collectChannelIdsFromRuleTags(payload);
  for (const channelId of taggedChannelIds) {
    const channel = await findConfiguredChannelById(channelId);
    if (channel && normalizeText(channel.connectorId || channel.type) === 'twitter') {
      return channel;
    }
  }

  const targetUserIds = collectTargetUserIds(payload, post);
  if (targetUserIds.length) {
    const channels = await listConfiguredChannelsByConnectorId('twitter', null, {
      includeDisabled: true,
    });
    const matched = channels.find((channel) => {
      const accountId = normalizeText(
        channel && (channel.externalAccountId || channel.accountKey),
      );
      return accountId && targetUserIds.includes(accountId);
    });
    if (matched) return matched;
  }

  return null;
}

function buildTwitterPostNativeUrl(post, author) {
  const postId = normalizeText(post && (post.id || post.id_str));
  const username = normalizeText(author && author.username);
  if (!postId || !username) return '';
  return `https://x.com/${encodeURIComponent(username)}/status/${encodeURIComponent(postId)}`;
}

function buildTwitterWebhookEventPayload(payload, post, channel) {
  const postId = normalizeText(post && (post.id || post.id_str));
  const authorId = normalizeText(post && (post.author_id || post.user && post.user.id_str));
  const author = findIncludedUser(payload, authorId) || {};
  const referencedTweets = asArray(post && post.referenced_tweets);
  const replyRef =
    referencedTweets.find((ref) => normalizeText(ref && ref.type) === 'replied_to') ||
    null;
  const repliedToId = normalizeText(replyRef && replyRef.id);
  const quoteRef =
    referencedTweets.find((ref) => normalizeText(ref && ref.type) === 'quoted') ||
    null;
  const event = repliedToId
    ? 'message.reply'
    : quoteRef
      ? 'message.quote'
      : 'message.new';
  const text = normalizeText(post && (post.text || post.full_text));
  const channelLabel = normalizeText(channel && channel.label) || 'twitter';

  return {
    channelId: normalizeText(channel && channel.id),
    label: channelLabel,
    connectorId: 'twitter',
    event,
    subchannel: normalizeText(channel && (channel.accountLabel || channel.externalAccountId)),
    messageId: postId,
    threadId: normalizeText(post && post.conversation_id) || repliedToId || postId,
    subject: repliedToId ? `X reply to ${repliedToId}` : 'X post',
    from: [
      {
        id: authorId,
        name: normalizeText(author.name),
        username: normalizeText(author.username),
      },
    ].filter((item) => item.id || item.name || item.username),
    date: normalizeText(post && post.created_at) || new Date().toISOString(),
    text,
    nativeUrl: buildTwitterPostNativeUrl(post, author),
    data: {
      source: 'x-webhook',
      post,
      includes: isPlainObject(payload && payload.includes) ? payload.includes : {},
      matchingRules: asArray(payload && payload.matching_rules),
      repliedToId,
      quotedPostId: normalizeText(quoteRef && quoteRef.id),
      targetUserIds: collectTargetUserIds(payload, post),
    },
  };
}

export function normalizeTwitterWebhookPayload(payload, channel = null) {
  return collectTwitterWebhookPosts(payload).map((post) =>
    buildTwitterWebhookEventPayload(payload, post, channel),
  );
}

async function insertTwitterWebhookPostEvent(payload, post) {
  const postId = normalizeText(post && (post.id || post.id_str));
  if (!postId) return null;
  const existing = await ChannelEvents.findOneAsync({
    connectorId: 'twitter',
    messageId: postId,
  });
  if (existing) return existing;
  const channel = await resolveTwitterWebhookChannel(payload, post);
  return insertChannelEvent(buildTwitterWebhookEventPayload(payload, post, channel));
}

export async function acceptTwitterWebhookPayload(payload) {
  const posts = collectTwitterWebhookPosts(payload);
  const events = [];
  for (const post of posts) {
    const event = await insertTwitterWebhookPostEvent(payload, post);
    if (event) events.push(event);
  }
  return {
    ok: true,
    received: posts.length,
    inserted: events.length,
    eventIds: events.map((event) => normalizeText(event && event._id)).filter(Boolean),
  };
}

export async function acceptTwitterWebhookRequest(req) {
  const rawBody = getRawBody(req);
  const signatureHeader = getHeader(req, 'x-twitter-webhooks-signature');
  if (!getTwitterWebhookConsumerSecret()) {
    throw new Error('X webhook consumer secret is not configured');
  }
  if (
    !verifyTwitterWebhookSignature({
      rawBody,
      signatureHeader,
    })
  ) {
    const error = new Error('X webhook signature verification failed');
    error.statusCode = 401;
    throw error;
  }
  const payload = isPlainObject(req && req.body)
    ? req.body
    : JSON.parse(rawBody.toString('utf8') || '{}');
  return acceptTwitterWebhookPayload(payload);
}

async function updateTwitterChannelAfterOauth({
  session,
  validated,
  tokenPayload,
  profile,
}) {
  const user = profile && profile.data && typeof profile.data === 'object' ? profile.data : {};
  const userId = normalizeText(user.id);
  const handle = normalizeText(user.username);
  const accountLabel = handle ? `@${handle}` : userId || session.label;
  const grantedScopes = normalizeScopeList(
    normalizeText(tokenPayload && tokenPayload.scope) || validated.oauthScopes,
  );
  const requiredScopes = normalizeScopeList(validated.oauthScopes);
  const expiresInSeconds = Math.max(0, Number(tokenPayload && tokenPayload.expires_in) || 0);
  const expiresAt =
    expiresInSeconds > 0
      ? new Date(Date.now() + expiresInSeconds * 1000).toISOString()
      : '';

  const account = await upsertOauthAccount({
    provider: 'twitter',
    providerAccountId: userId || handle || session.channelId,
    displayName: accountLabel,
    metadata: {
      connectorId: 'twitter',
      channelId: session.channelId,
      username: handle,
    },
    status: CHANNEL_STATUSES.ACTIVE,
  });

  const grant = await upsertOauthGrant({
    provider: 'twitter',
    accountId: String(account && account._id ? account._id : ''),
    clientKey: validated.oauthClientId,
    resourceType: 'channel-connector',
    resourceId: 'twitter',
    grantedScopes,
    requiredScopes,
    accessToken: normalizeText(tokenPayload && tokenPayload.access_token),
    refreshToken: normalizeText(tokenPayload && tokenPayload.refresh_token),
    expiresAt,
    tokenType: normalizeText(tokenPayload && tokenPayload.token_type) || 'Bearer',
    metadata: {
      connectorId: 'twitter',
      channelId: session.channelId,
      username: handle,
      userId,
    },
    status: CHANNEL_STATUSES.ACTIVE,
    lastUsedAt: new Date(),
  });

  const message = `Connected X account ${accountLabel}`;
  await updateChannelOauthMetadata(
    session.channelId,
    {
      accessToken: '',
      apiBaseUrl: validated.apiBaseUrl,
    },
    {
      oauthProvider: 'twitter',
      oauthAccountId: String(account && account._id ? account._id : ''),
      oauthGrantId: String(grant && grant._id ? grant._id : ''),
      accountKey: userId,
      accountLabel,
      externalAccountId: userId,
      lastTestAt: new Date(),
      lastTestMessage: message,
      watchError: '',
    },
  );
  await markOauthChannelConnected(session.channelId, {
    accountKey: userId,
    accountLabel,
    externalAccountId: userId,
    grantedScopes,
    requiredScopes,
    lastTestAt: new Date(),
    lastTestMessage: message,
    watchError: '',
  });
  return message;
}

async function beginTwitterOAuthConnect({
  channelId,
  label,
  enabled,
  settings,
  clientType,
  returnTo,
  req,
}) {
  const codeVerifier = buildPkceCodeVerifier();
  const draft = await beginChannelOauthConnect({
    connectorId: 'twitter',
    providerKey: 'twitter',
    channelId,
    label,
    enabled,
    settings,
    clientType,
    returnTo,
    ttlMs: TWITTER_OAUTH_SESSION_TTL_MS,
    metadata: {
      codeVerifier,
    },
    validateSettings: validateTwitterOauthSettings,
  });
  const validated = validateTwitterOauthSettings(draft.settings);
  const redirectUri = buildOauthCallbackUrl(TWITTER_OAUTH_CALLBACK_PATH, req);
  const authUrl = new URL(TWITTER_AUTHORIZE_URL);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('client_id', validated.oauthClientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('state', draft.state);
  authUrl.searchParams.set('scope', validated.oauthScopes.join(' '));
  authUrl.searchParams.set('code_challenge', buildPkceCodeChallenge(codeVerifier));
  authUrl.searchParams.set('code_challenge_method', 'S256');
  return {
    ok: true,
    authUrl: authUrl.toString(),
    url: authUrl.toString(),
  };
}

async function consumeTwitterOAuthCallback(req) {
  const query =
    req && req.query && typeof req.query === 'object'
      ? req.query
      : {};
  const state = normalizeText(query.state);
  const code = normalizeText(query.code);
  const oauthError = normalizeText(query.error);
  const oauthErrorDescription = normalizeText(query.error_description);
  const session = state ? await consumeChannelOauthSession(state) : null;

  if (!session) {
    const message = 'X authorization session is missing or expired.';
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message,
      redirectPath: buildProviderOauthStatusRedirect('twitter', PROVIDER_OAUTH_RESULT_STATUSES.ERROR, '', message),
    };
  }

  if (oauthError) {
    const message = firstNonEmpty(
      oauthErrorDescription,
      oauthError,
      'X authorization failed',
    );
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message,
      redirectPath: resolveProviderOauthResultRedirect('twitter', session, PROVIDER_OAUTH_RESULT_STATUSES.ERROR, message),
    };
  }

  if (!code) {
    const message = 'X authorization code is missing.';
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message,
      redirectPath: resolveProviderOauthResultRedirect('twitter', session, PROVIDER_OAUTH_RESULT_STATUSES.ERROR, message),
    };
  }

  try {
    const validated = validateTwitterOauthSettings(session.settings);
    const redirectUri = buildOauthCallbackUrl(TWITTER_OAUTH_CALLBACK_PATH, req);
    const tokenPayload = await exchangeTwitterToken(
      {
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
        code_verifier: normalizeText(session.metadata && session.metadata.codeVerifier),
      },
      validated,
    );
    const accessToken = normalizeText(tokenPayload && tokenPayload.access_token);
    if (!accessToken) {
      throw new Error('Twitter/X OAuth token exchange did not return an access token');
    }
    const profile = await callTwitterApi(
      { accessToken, apiBaseUrl: validated.apiBaseUrl },
      '/2/users/me',
    );
    const message = await updateTwitterChannelAfterOauth({
      session,
      validated,
      tokenPayload,
      profile,
    });
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.SUCCESS,
      message,
      redirectPath: resolveProviderOauthResultRedirect(
        'twitter',
        session,
        PROVIDER_OAUTH_RESULT_STATUSES.SUCCESS,
        message,
      ),
    };
  } catch (error) {
    const message = formatNestedError(error) || 'Twitter/X OAuth connect failed';
    try {
      await markOauthChannelError(session.channelId, message, {
        lastTestAt: new Date(),
        lastTestMessage: message,
        watchError: message,
      });
    } catch (_updateError) {}
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message,
      redirectPath: resolveProviderOauthResultRedirect('twitter', session, PROVIDER_OAUTH_RESULT_STATUSES.ERROR, message),
    };
  }
}

export async function testTwitterConnection(settings, channel = null) {
  const validated = await buildTwitterRuntimeSettings(settings, channel);

  try {
    logTwitter('test.start', { apiBaseUrl: validated.apiBaseUrl });
    const payload = await callTwitterApi(validated, '/2/users/me');
    const user =
      payload && payload.data && typeof payload.data === 'object'
        ? payload.data
        : {};
    const handle = normalizeText(user.username);
    const userId = normalizeText(user.id);
    logTwitter('test.success', { handle, userId });
    return {
      ok: true,
      message: `Connected Twitter/X account ${handle ? `@${handle}` : userId || '(unknown user)'}`,
    };
  } catch (error) {
    const message =
      formatNestedError(error) || 'Failed to connect to Twitter/X channel';
    logTwitter('test.failed', { message });
    throw new Error(message);
  }
}

export async function sendTwitterMessage(payload) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const settings =
    source.settings && typeof source.settings === 'object'
      ? source.settings
      : {};
  const validated = await buildTwitterRuntimeSettings(settings, source.channel || null);
  const body = normalizeText(source.body);
  const attachments = Array.isArray(source.attachments)
    ? source.attachments.filter((item) => item && typeof item === 'object')
    : [];

  if (!body) {
    throw new Error('Twitter/X send requires a message body');
  }
  if (attachments.length) {
    throw new Error('Twitter/X send does not support attachments yet');
  }

  const response = await callTwitterApi(validated, '/2/tweets', {
    method: 'POST',
    body: {
      text: body,
    },
  });
  const data =
    response && response.data && typeof response.data === 'object'
      ? response.data
      : {};

  return {
    ok: true,
    tweetId: normalizeText(data.id),
    text: normalizeText(data.text),
  };
}

const TWITTER_HANDLER = defineChannelHandler({
  id: 'twitter',
  name: 'X',
  summary: 'X/Twitter outbound posting and reply webhook channel.',
  providerFeatures: {
    supportsOAuth: true,
    supportsInteractiveOAuth: true,
    supportsPublishing: true,
    supportsWebhooks: true,
    supportsMultiAccount: true,
  },
  docs: [
    'https://developer.x.com/en/docs/x-api/tweets/manage-tweets/introduction',
    'https://developer.x.com/en/docs/x-api/tweets/search/introduction',
  ],
  popularMethods: ['POST /2/tweets', 'GET /2/tweets/search/recent', 'GET /2/users/me'],
  capabilities: {
    test: true,
    send: true,
    receive: true,
    poll: false,
    normalizeEvent: true,
    search: false,
    attachments: false,
    oauth: true,
    webhooks: true,
    actions: ['test', 'post', 'receive-replies'],
    entities: ['tweet', 'reply', 'user'],
  },
  testConnection: async ({ channel, settings }) => testTwitterConnection(settings, channel),
  send: async ({ channel, settings, payload }) =>
    sendTwitterMessage({ ...(payload || {}), settings, channel }),
  getConnectUrl: async (input) =>
    beginTwitterOAuthConnect({
      channelId: String(input && input.channelId ? input.channelId : ''),
      label: input && input.label,
      enabled: !input || input.enabled !== false,
      settings: (input && input.settings) || {},
      clientType: input && input.clientType,
      returnTo: input && input.returnTo,
      req: null,
    }),
  createMiddleware() {
    return async (req, res, next) => {
      const url = normalizeText(req && req.url);
      const method = normalizeText(req && req.method).toUpperCase() || 'GET';
      if (
        new RegExp(`^${TWITTER_OAUTH_CALLBACK_PATH.replace(/\//g, '\\/')}(?:\\?.*)?$`).test(
          url,
        ) &&
        method === 'GET'
      ) {
        const result = await consumeTwitterOAuthCallback(req);
        res.statusCode = result.status === PROVIDER_OAUTH_RESULT_STATUSES.SUCCESS ? 200 : 400;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(renderOauthResultPage('X', result.status, result.message, result.redirectPath));
        return;
      }
      if (
        new RegExp(`^${TWITTER_WEBHOOK_PATH.replace(/\//g, '\\/')}(?:\\?.*)?$`).test(
          url,
        )
      ) {
        if (method === 'GET') {
          try {
            const crcToken = normalizeText(req && req.query && req.query.crc_token);
            const payload = buildTwitterWebhookCrcResponse(crcToken);
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify(payload));
          } catch (error) {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: formatNestedError(error) || 'Invalid CRC request' }));
          }
          return;
        }
        if (method === 'POST') {
          try {
            const result = await acceptTwitterWebhookRequest(req);
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify(result));
          } catch (error) {
            const statusCode = Number(error && error.statusCode) || 500;
            const message = formatNestedError(error) || 'X webhook failed';
            logTwitter('webhook.failed', { statusCode, message });
            res.statusCode = statusCode;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ ok: false, error: message }));
          }
          return;
        }
        res.statusCode = 405;
        res.setHeader('Allow', 'GET, POST');
        res.end('Method not allowed');
        return;
      }
      next();
    };
  },
});

export default TWITTER_HANDLER;
