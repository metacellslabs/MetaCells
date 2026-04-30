import crypto from 'node:crypto';
import { defineModel } from '../../../../lib/orm.js';

export const ChannelOAuthSessions = defineModel('channel_oauth_sessions');

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

export function normalizeChannelOauthClientType(value) {
  const normalized = normalizeText(value).toLowerCase();
  if (normalized === 'mobile') return 'mobile';
  if (normalized === 'desktop') return 'desktop';
  return 'web';
}

export function isSafeRelativeOauthRedirectPath(value) {
  const text = normalizeText(value);
  return Boolean(text) && text.startsWith('/') && !text.startsWith('//');
}

export function isAllowedChannelOauthReturnTarget(target, clientType) {
  const normalizedTarget = normalizeText(target);
  const normalizedClientType = normalizeChannelOauthClientType(clientType);
  if (!normalizedTarget) return false;
  if (isSafeRelativeOauthRedirectPath(normalizedTarget)) {
    return normalizedClientType === 'web';
  }
  let parsed = null;
  try {
    parsed = new URL(normalizedTarget);
  } catch (_error) {
    return false;
  }
  const protocol = normalizeText(parsed.protocol).toLowerCase();
  if (normalizedClientType === 'mobile') {
    return (
      protocol === 'metacells-mobile-app:' ||
      protocol === 'metacells:' ||
      protocol === 'https:' ||
      protocol === 'http:'
    );
  }
  if (normalizedClientType === 'desktop') {
    return protocol === 'metacells:';
  }
  return protocol === 'https:' || protocol === 'http:';
}

export function appendChannelOauthParamsToReturnTarget(
  target,
  { status, channelId, message, statusParam, channelIdParam, messageParam },
) {
  const normalizedTarget = normalizeText(target);
  const encodedStatus = normalizeText(status);
  const encodedChannelId = normalizeText(channelId);
  const encodedMessage = normalizeText(message);
  const normalizedStatusParam = normalizeText(statusParam) || 'oauth';
  const normalizedChannelIdParam = normalizeText(channelIdParam) || 'channel_id';
  const normalizedMessageParam = normalizeText(messageParam) || 'oauth_message';
  if (!normalizedTarget || !encodedStatus) return normalizedTarget;

  if (isSafeRelativeOauthRedirectPath(normalizedTarget)) {
    const url = new URL(normalizedTarget, 'https://metacells.local');
    url.searchParams.set(normalizedStatusParam, encodedStatus);
    if (encodedChannelId) url.searchParams.set(normalizedChannelIdParam, encodedChannelId);
    if (encodedMessage) {
      url.searchParams.set(normalizedMessageParam, encodedMessage);
    } else {
      url.searchParams.delete(normalizedMessageParam);
    }
    return `${url.pathname}${url.search}${url.hash}`;
  }

  const url = new URL(normalizedTarget);
  url.searchParams.set(normalizedStatusParam, encodedStatus);
  if (encodedChannelId) url.searchParams.set(normalizedChannelIdParam, encodedChannelId);
  if (encodedMessage) {
    url.searchParams.set(normalizedMessageParam, encodedMessage);
  } else {
    url.searchParams.delete(normalizedMessageParam);
  }
  return url.toString();
}

export function buildChannelOauthStatusRedirect(
  { tab = 'channels', statusParam = 'oauth', channelIdParam = 'channel_id', messageParam = 'oauth_message' },
  status,
  channelId,
  message,
) {
  const params = new URLSearchParams();
  params.set('tab', normalizeText(tab) || 'channels');
  params.set(normalizeText(statusParam) || 'oauth', normalizeText(status));
  if (normalizeText(channelId)) {
    params.set(normalizeText(channelIdParam) || 'channel_id', normalizeText(channelId));
  }
  if (normalizeText(message)) {
    params.set(normalizeText(messageParam) || 'oauth_message', normalizeText(message));
  }
  return `/settings?${params.toString()}`;
}

export function buildDefaultChannelOauthReturnTarget(clientType, mobileTarget) {
  const normalizedClientType = normalizeChannelOauthClientType(clientType);
  if (normalizedClientType === 'mobile') {
    return normalizeText(mobileTarget) || 'metacells://oauth';
  }
  if (normalizedClientType === 'desktop') {
    return 'metacells://oauth';
  }
  return '/settings?tab=channels';
}

export function resolveChannelOauthResultRedirect(
  session,
  status,
  message,
  { mobileTarget, tab, statusParam, channelIdParam, messageParam } = {},
) {
  const fallback = buildChannelOauthStatusRedirect(
    { tab, statusParam, channelIdParam, messageParam },
    status,
    session && session.channelId,
    message,
  );
  const clientType = normalizeChannelOauthClientType(session && session.clientType);
  const preferredTarget =
    normalizeText(session && session.returnTo) ||
    buildDefaultChannelOauthReturnTarget(clientType, mobileTarget);
  if (!isAllowedChannelOauthReturnTarget(preferredTarget, clientType)) {
    return fallback;
  }
  return appendChannelOauthParamsToReturnTarget(preferredTarget, {
    status,
    channelId: session && session.channelId,
    message,
    statusParam,
    channelIdParam,
    messageParam,
  });
}

export async function purgeExpiredChannelOauthSessions(connectorId = '') {
  const selector = {
    expiresAt: { $lt: new Date() },
  };
  const normalizedConnectorId = normalizeText(connectorId);
  if (normalizedConnectorId) {
    selector.connectorId = normalizedConnectorId;
  }
  await ChannelOAuthSessions.removeAsync(selector);
}

export async function createChannelOauthSession({
  connectorId,
  channelId,
  label,
  enabled,
  settings,
  clientType,
  returnTo,
  ttlMs = 15 * 60 * 1000,
  metadata = {},
}) {
  const state = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + Math.max(1000, Number(ttlMs) || 15 * 60 * 1000));
  await ChannelOAuthSessions.insertAsync({
    _id: state,
    connectorId: normalizeText(connectorId),
    channelId: normalizeText(channelId),
    label: normalizeText(label),
    enabled: enabled !== false,
    settings: settings && typeof settings === 'object' ? { ...settings } : {},
    clientType: normalizeChannelOauthClientType(clientType),
    returnTo: normalizeText(returnTo),
    expiresAt,
    metadata: metadata && typeof metadata === 'object' ? { ...metadata } : {},
  });
  return {
    state,
    expiresAt,
  };
}

export async function consumeChannelOauthSession(state) {
  const normalizedState = normalizeText(state);
  if (!normalizedState) return null;
  const session = await ChannelOAuthSessions.findOneAsync(normalizedState);
  if (!session) return null;
  await ChannelOAuthSessions.removeAsync(normalizedState);
  return session;
}
