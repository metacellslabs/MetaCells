import crypto from 'node:crypto';
import { defineModel } from '../../../lib/orm.js';
import {
  AppSettings,
  DEFAULT_SETTINGS_ID,
  ensureDefaultSettings,
} from '../settings/index.js';
import { normalizeChannelLabel } from '../channels/mentioning.js';
import {
  buildChannelEventPreview,
  insertChannelEvent,
} from '../channels/events.js';

export const CardIssuances = defineModel('card_issuances');

const CARDS_CONNECTOR_ID = 'cards';
const DEFAULT_CARDS_API_BASE_URL =
  'https://partner-api.staging.portal.leadtonegroup.com/v1';
const DEFAULT_PUBLIC_BASE_URL = 'http://localhost:3400';

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeDigits(value) {
  return String(value == null ? '' : value).replace(/\D+/g, '');
}

function firstNonEmpty(...values) {
  for (let index = 0; index < values.length; index += 1) {
    const text = normalizeText(values[index]);
    if (text) return text;
  }
  return '';
}

function normalizeSettings(settings) {
  const source = asPlainObject(settings);
  return {
    apiBaseUrl:
      normalizeText(source.apiBaseUrl).replace(/\/+$/, '') ||
      DEFAULT_CARDS_API_BASE_URL,
    apiKey: normalizeText(source.apiKey),
    apiSecret: normalizeText(source.apiSecret),
    publicBaseUrl:
      normalizeText(source.publicBaseUrl).replace(/\/+$/, '') ||
      DEFAULT_PUBLIC_BASE_URL,
    sumsubSdkUrl:
      normalizeText(source.sumsubSdkUrl) ||
      'https://static.sumsub.com/idensic/static/sns-websdk-builder.js',
    webhookSecret: normalizeText(source.webhookSecret),
    defaultUserId: Number(source.defaultUserId) || 0,
    defaultOtpPhoneNumberDialCode: normalizeDigits(
      source.defaultOtpPhoneNumberDialCode,
    ),
    defaultOtpPhoneNumberNumber: normalizeDigits(
      source.defaultOtpPhoneNumberNumber,
    ),
  };
}

function normalizeApiPathForBase(apiBaseUrl, apiPath) {
  const normalizedBaseUrl = normalizeText(apiBaseUrl).replace(/\/+$/, '');
  const normalizedPath = `/${normalizeText(apiPath).replace(/^\/+/, '')}`;
  if (!normalizedBaseUrl) return normalizedPath;
  try {
    const basePathname = new URL(normalizedBaseUrl).pathname.replace(/\/+$/, '');
    if (/\/v\d+$/i.test(basePathname) && /^\/api\/v\d+\b/i.test(normalizedPath)) {
      return normalizedPath.replace(/^\/api(?=\/v\d+\b)/i, '');
    }
  } catch (_error) {
    return normalizedPath;
  }
  return normalizedPath;
}

function buildSignedHeaders(settings, method, apiPath) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const payload = `${timestamp}${String(method || 'GET').toUpperCase()}${apiPath}`;
  const signature = crypto
    .createHmac('sha256', String(settings.apiSecret || ''))
    .update(payload)
    .digest('hex');
  return {
    'x-api-key': String(settings.apiKey || ''),
    'x-timestamp': timestamp,
    'x-signature': signature,
  };
}

function buildUrl(apiBaseUrl, apiPath, query = {}) {
  const url = new URL(apiBaseUrl);
  const basePath = normalizeText(url.pathname).replace(/\/+$/, '');
  const normalizedPath = `/${normalizeText(apiPath).replace(/^\/+/, '')}`;
  if (basePath && normalizedPath === basePath) {
    url.pathname = basePath;
  } else if (basePath && normalizedPath.startsWith(`${basePath}/`)) {
    url.pathname = normalizedPath;
  } else {
    url.pathname = `${basePath}${normalizedPath}`;
  }
  Object.keys(query || {}).forEach((key) => {
    const value = query[key];
    if (value == null || value === '') return;
    url.searchParams.set(key, String(value));
  });
  return url.toString();
}

async function callCardsApi(settingsInput, method, apiPath, { query, body } = {}) {
  const settings = normalizeSettings(settingsInput);
  if (!settings.apiBaseUrl) throw new Error('CARDS API base URL is required');
  if (!settings.apiKey) throw new Error('CARDS API key is required');
  if (!settings.apiSecret) throw new Error('CARDS API secret is required');
  const effectiveApiPath = normalizeApiPathForBase(settings.apiBaseUrl, apiPath);

  const response = await fetch(buildUrl(settings.apiBaseUrl, effectiveApiPath, query), {
    method: String(method || 'GET').toUpperCase(),
    headers: {
      ...buildSignedHeaders(settings, method, effectiveApiPath),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const text = normalizeText(await response.text());
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch (_error) {
    payload = null;
  }

  if (!response.ok) {
    throw new Error(
      firstNonEmpty(
        payload && payload.message,
        payload && payload.error,
        text,
        response.statusText,
        'CARDS API request failed',
      ),
    );
  }

  return payload;
}

async function loadCardsChannels() {
  await ensureDefaultSettings();
  const settingsDoc = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
  return Array.isArray(settingsDoc && settingsDoc.communicationChannels)
    ? settingsDoc.communicationChannels.filter(
        (channel) =>
          channel &&
          channel.enabled !== false &&
          String(channel.connectorId || channel.type || '') === CARDS_CONNECTOR_ID,
      )
    : [];
}

export async function findConfiguredCardsChannel(preferredLabel = '') {
  const channels = await loadCardsChannels();
  const normalizedPreferred = normalizeChannelLabel(preferredLabel);
  if (normalizedPreferred) {
    const matched = channels.find(
      (channel) => normalizeChannelLabel(channel.label) === normalizedPreferred,
    );
    if (matched) return matched;
  }
  return channels[0] || null;
}

export async function resolveCardsChannelContext(preferredLabel = '') {
  const channel = await findConfiguredCardsChannel(preferredLabel);
  if (!channel) {
    throw new Error('No enabled CARDS channel is configured');
  }
  return {
    channel,
    settings: normalizeSettings(channel.settings),
    channelLabel: normalizeChannelLabel(channel.label) || 'cards',
  };
}

export async function testCardsConnection(settingsInput) {
  const settings = normalizeSettings(settingsInput);
  const payload = await callCardsApi(settings, 'GET', '/api/v1/users', {
    query: { page: 1, limit: 1 },
  });
  const total = Number(payload && payload.pagination && payload.pagination.total) || 0;
  return {
    ok: true,
    message: `Connected to Leadtone CARDS API${total ? ` (${total} users visible)` : ''}`,
  };
}

async function listUsers(settings) {
  let page = 1;
  const limit = 100;
  const results = [];
  while (page <= 20) {
    const payload = await callCardsApi(settings, 'GET', '/api/v1/users', {
      query: { page, limit },
    });
    const items = Array.isArray(payload && payload.data) ? payload.data : [];
    results.push(...items);
    const pages = Number(payload && payload.pagination && payload.pagination.pages) || 0;
    if (!items.length || (pages && page >= pages)) break;
    page += 1;
  }
  return results;
}

function matchUser(users, lookupValue, defaultUserId) {
  const items = Array.isArray(users) ? users : [];
  const normalizedLookup = normalizeText(lookupValue).toLowerCase();
  const normalizedDefaultId = Number(defaultUserId) || 0;

  if (normalizedDefaultId) {
    const byId = items.find((item) => Number(item && item.id) === normalizedDefaultId);
    if (byId) return byId;
  }

  if (!normalizedLookup) return null;
  return (
    items.find((item) => Number(item && item.id) === Number(normalizedLookup)) ||
    items.find(
      (item) => normalizeText(item && item.email).toLowerCase() === normalizedLookup,
    ) ||
    items.find(
      (item) => normalizeText(item && item.name).toLowerCase() === normalizedLookup,
    ) ||
    items.find(
      (item) =>
        normalizeText(
          item && (item.externalReferenceId || item.externalRefId || item.externalId),
        ).toLowerCase() === normalizedLookup,
    ) ||
    null
  );
}

function resolveOtpValues(settings, user, record) {
  const sourceUser = asPlainObject(user);
  const sourceRecord = asPlainObject(record);
  const dialCode = firstNonEmpty(
    sourceRecord.otpPhoneNumberDialCode,
    sourceUser.otpPhoneNumberDialCode,
    sourceUser.phoneDialCode,
    sourceUser.phoneCountryCode,
    settings.defaultOtpPhoneNumberDialCode,
  );
  const phoneNumber = firstNonEmpty(
    sourceRecord.otpPhoneNumberNumber,
    sourceUser.otpPhoneNumberNumber,
    sourceUser.phoneNumber,
    sourceUser.phone,
    settings.defaultOtpPhoneNumberNumber,
  );
  return {
    otpPhoneNumberDialCode: normalizeDigits(dialCode),
    otpPhoneNumberNumber: normalizeDigits(phoneNumber),
  };
}

function buildKycHandoffUrl(settings, issuanceId) {
  return `${settings.publicBaseUrl}/cards/kyc/${encodeURIComponent(issuanceId)}`;
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildJsonScriptValue(value) {
  return JSON.stringify(value == null ? '' : value).replace(/</g, '\\u003c');
}

function extractNestedValue(source, path) {
  const keys = Array.isArray(path) ? path : [];
  let current = source;
  for (let index = 0; index < keys.length; index += 1) {
    if (!current || typeof current !== 'object') return '';
    current = current[keys[index]];
  }
  return current;
}

function extractWebhookSecret(req) {
  const headers = req && req.headers ? req.headers : {};
  return firstNonEmpty(
    headers['x-webhook-secret'],
    headers['x-cards-webhook-secret'],
    headers['x-signature-secret'],
    String(headers.authorization || '').replace(/^Bearer\s+/i, ''),
  );
}

function normalizeWebhookPayload(body) {
  return asPlainObject(body);
}

function extractWebhookEventName(payload) {
  return firstNonEmpty(
    payload.event,
    payload.eventType,
    payload.type,
    payload.name,
    extractNestedValue(payload, ['data', 'event']),
    extractNestedValue(payload, ['data', 'type']),
    'card.balance.changed',
  );
}

function extractWebhookCardId(payload) {
  return firstNonEmpty(
    payload.cardId,
    payload.card_id,
    extractNestedValue(payload, ['data', 'cardId']),
    extractNestedValue(payload, ['data', 'card_id']),
    extractNestedValue(payload, ['payload', 'cardId']),
    extractNestedValue(payload, ['payload', 'card_id']),
  );
}

function extractWebhookUserId(payload) {
  const raw = firstNonEmpty(
    payload.userId,
    payload.user_id,
    extractNestedValue(payload, ['data', 'userId']),
    extractNestedValue(payload, ['data', 'user_id']),
    extractNestedValue(payload, ['payload', 'userId']),
    extractNestedValue(payload, ['payload', 'user_id']),
  );
  return Number(raw) || 0;
}

async function findConfiguredCardsChannelById(channelId = '') {
  const channels = await loadCardsChannels();
  return (
    channels.find((channel) => normalizeText(channel && channel.id) === normalizeText(channelId)) ||
    null
  );
}

async function updateCardsChannelRuntimeState(channel, eventDoc) {
  const channelId = normalizeText(channel && channel.id);
  if (!channelId || !eventDoc) return;
  const uid = Number(eventDoc.uid) || Date.now();
  await AppSettings.updateAsync(
    { _id: DEFAULT_SETTINGS_ID, 'communicationChannels.id': channelId },
    {
      $set: {
        'communicationChannels.$.status': 'connected',
        'communicationChannels.$.watchError': '',
        'communicationChannels.$.lastEventId': normalizeText(eventDoc && eventDoc._id),
        'communicationChannels.$.lastEventPreview': buildChannelEventPreview(eventDoc),
        'communicationChannels.$.lastEventAt': new Date(),
        'communicationChannels.$.lastSeenUid': uid,
        'communicationChannels.$.lastPolledAt': new Date(),
        updatedAt: new Date(),
      },
    },
  );
}

async function storeCardsChannelEvent(channel, payload) {
  const savedEvent = await insertChannelEvent({
    ...(payload && typeof payload === 'object' ? payload : {}),
    channelId: normalizeText(channel && channel.id),
    label: normalizeText(channel && channel.label) || 'cards',
    connectorId: CARDS_CONNECTOR_ID,
  });
  await updateCardsChannelRuntimeState(channel, savedEvent);
  return savedEvent;
}

function buildCardSummaryValue(record) {
  const summary = {
    id: normalizeText(record.cardId),
    name: normalizeText(record.cardName),
    status: normalizeText(record.cardStatus || record.status),
    kycStatus: normalizeText(record.kycStatus),
    last4: normalizeText(record.last4),
    expiryDate: normalizeText(record.expiryDate),
    userId: Number(record.userId) || 0,
  };
  return JSON.stringify(summary);
}

function buildCardDisplayValue(record) {
  return [
    normalizeText(record.cardName) || 'Card',
    normalizeText(record.cardStatus || record.status) || 'ACTIVE',
    normalizeText(record.last4) ? `****${normalizeText(record.last4)}` : '',
    normalizeText(record.expiryDate),
  ]
    .filter(Boolean)
    .join(' | ');
}

function buildPendingKycDisplayValue(record) {
  return firstNonEmpty(
    normalizeText(record.kycUrl),
    'Complete KYC',
  );
}

async function persistIssuanceRecord(existing, patch) {
  const sourceExisting = existing && typeof existing === 'object' ? existing : null;
  const sourcePatch = asPlainObject(patch);
  if (sourceExisting && sourceExisting._id) {
    await CardIssuances.updateAsync(
      { _id: sourceExisting._id },
      { $set: sourcePatch },
    );
    return CardIssuances.findOneAsync({ _id: sourceExisting._id });
  }
  const createdId = await CardIssuances.insertAsync(sourcePatch);
  return CardIssuances.findOneAsync({ _id: createdId });
}

async function getIssuanceByFormulaCell(sheetDocumentId, activeSheetId, rootCellId) {
  return CardIssuances.findOneAsync({
    sheetDocumentId: normalizeText(sheetDocumentId),
    activeSheetId: normalizeText(activeSheetId),
    rootCellId: normalizeText(rootCellId).toUpperCase(),
  });
}

async function fetchKycStatus(settings, userId) {
  return callCardsApi(settings, 'GET', '/api/v1/compliance/kyc/status', {
    query: { userId: Number(userId) || 0 },
  });
}

async function startKyc(settings, userId) {
  return callCardsApi(settings, 'POST', '/api/v1/compliance/kyc/start', {
    body: { userId: Number(userId) || 0 },
  });
}

async function createCard(settings, input) {
  return callCardsApi(settings, 'POST', '/api/v1/cards', {
    body: {
      name: normalizeText(input.name),
      cardType: 'VIRTUAL',
      otpPhoneNumberDialCode: normalizeDigits(input.otpPhoneNumberDialCode),
      otpPhoneNumberNumber: normalizeDigits(input.otpPhoneNumberNumber),
      userId: Number(input.userId) || 0,
    },
  });
}

async function fetchCardTransactions(settings, cardId, fromDate = '') {
  return callCardsApi(settings, 'GET', `/api/v1/cards/${encodeURIComponent(cardId)}/transactions`, {
    query: {
      page: 1,
      limit: 100,
      ...(fromDate ? { fromDate } : {}),
    },
  });
}

async function fetchCardDetails(settings, cardId) {
  return callCardsApi(settings, 'GET', `/api/v1/cards/${encodeURIComponent(cardId)}`, {
    query: { noCache: 'true' },
  });
}

function buildStatusEvent(record, type, summary, extra = {}) {
  const recordId = normalizeText(record._id);
  const createdAt = new Date();
  return {
    uid: createdAt.getTime(),
    event: type,
    messageId: `${type}:${recordId}:${createdAt.getTime()}`,
    subject: summary,
    text: summary,
    date: createdAt.toISOString(),
    data: {
      issuanceId: recordId,
      cardId: normalizeText(record.cardId),
      cardName: normalizeText(record.cardName),
      userId: Number(record.userId) || 0,
      kycStatus: normalizeText(record.kycStatus),
      ...extra,
    },
  };
}

function buildTransactionEvent(record, transaction) {
  const source = asPlainObject(transaction);
  const createdAt = firstNonEmpty(source.createdAt, new Date().toISOString());
  return {
    uid: Date.parse(createdAt) || Date.now(),
    event: 'card.transaction',
    messageId: normalizeText(source.id) || `tx:${Date.now()}`,
    subject: `${normalizeText(record.cardName) || 'Card'}: ${normalizeText(source.details) || 'Transaction'}`,
    text: [
      normalizeText(source.details) || 'Transaction',
      `${Number(source.amount) || 0} ${normalizeText(source.currency) || 'USD'}`,
      normalizeText(source.status) || '',
    ]
      .filter(Boolean)
      .join(' | '),
    date: createdAt,
    data: {
      issuanceId: normalizeText(record._id),
      cardId: normalizeText(record.cardId),
      cardName: normalizeText(record.cardName),
      transactionId: normalizeText(source.id),
      amount: Number(source.amount) || 0,
      currency: normalizeText(source.currency),
      details: normalizeText(source.details),
      status: normalizeText(source.status),
      createdAt,
    },
  };
}

async function resolveIssuanceUser(settings, record, cardName) {
  if (Number(record && record.userId)) {
    return {
      user: { id: Number(record.userId) },
      otp: resolveOtpValues(settings, {}, record),
    };
  }

  const users = await listUsers(settings);
  const user = matchUser(users, cardName, settings.defaultUserId);
  if (!user) {
    throw new Error(
      'No Leadtone user matched the CARD() argument. Configure defaultUserId or use a user name/email/reference that exists in Leadtone.',
    );
  }
  const otp = resolveOtpValues(settings, user, record);
  if (!otp.otpPhoneNumberDialCode || !otp.otpPhoneNumberNumber) {
    throw new Error(
      'Missing OTP phone settings for card issuance. Configure default OTP phone fields on the CARDS channel.',
    );
  }
  return { user, otp };
}

export async function resolveCardsFormulaInvocation(input) {
  const source = asPlainObject(input);
  const sheetDocumentId = normalizeText(source.sheetDocumentId);
  const activeSheetId = normalizeText(source.activeSheetId);
  const rootCellId = normalizeText(source.rootCellId).toUpperCase();
  const cardName = normalizeText(source.cardName);
  const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');

  if (!sheetDocumentId || !activeSheetId || !rootCellId || !cardName) {
    return {
      pending: false,
      state: 'error',
      error: 'CARD invocation is missing sheet or card identity',
      computedValue: '#ERROR',
      displayValue: '#ERROR',
      record: null,
    };
  }

  const { channel, settings } = await resolveCardsChannelContext(preferredChannelLabel);
  let record = await getIssuanceByFormulaCell(sheetDocumentId, activeSheetId, rootCellId);
  const baseRecord = {
    channelId: normalizeText(channel.id),
    channelLabel: normalizeText(channel.label),
    sheetDocumentId,
    activeSheetId,
    rootCellId,
    cardName,
  };

  if (
    !record ||
    normalizeText(record.cardName) !== cardName ||
    normalizeText(record.channelId) !== normalizeText(channel.id)
  ) {
    record = await persistIssuanceRecord(record, {
      ...baseRecord,
      cardId: '',
      cardStatus: '',
      last4: '',
      expiryDate: '',
      kycStatus: 'NOT_STARTED',
      kycSubStatus: '',
      kycToken: '',
      kycUrl: '',
      issueError: '',
      lastTransactionCreatedAt: '',
      seenTransactionIds: [],
      userId: 0,
      otpPhoneNumberDialCode: '',
      otpPhoneNumberNumber: '',
    });
  }

  try {
    const { user, otp } = await resolveIssuanceUser(settings, record, cardName);
    record = await persistIssuanceRecord(record, {
      ...baseRecord,
      userId: Number(user && user.id) || 0,
      otpPhoneNumberDialCode: normalizeDigits(otp.otpPhoneNumberDialCode),
      otpPhoneNumberNumber: normalizeDigits(otp.otpPhoneNumberNumber),
      issueError: '',
    });

    if (normalizeText(record.cardId)) {
      const cardDetails = await fetchCardDetails(settings, record.cardId);
      record = await persistIssuanceRecord(record, {
        cardStatus: normalizeText(cardDetails && cardDetails.status),
        last4: normalizeText(cardDetails && cardDetails.last4),
        expiryDate: normalizeText(cardDetails && cardDetails.expiryDate),
        kycStatus: normalizeText(record.kycStatus || 'PASSED') || 'PASSED',
      });
      return {
        pending: false,
        state: 'resolved',
        error: '',
        computedValue: buildCardSummaryValue(record),
        displayValue: buildCardDisplayValue(record),
        record,
      };
    }

    let kycStatusPayload = null;
    try {
      kycStatusPayload = await fetchKycStatus(settings, record.userId);
    } catch (_error) {
      kycStatusPayload = null;
    }

    let kycStatus = normalizeText(kycStatusPayload && kycStatusPayload.status);
    let kycSubStatus = normalizeText(kycStatusPayload && kycStatusPayload.subStatus);
    let kycToken = normalizeText(record.kycToken);

    if (!kycStatus || kycStatus === 'NOT_STARTED' || (kycStatus === 'FAILED' && kycSubStatus === 'RETRY')) {
      const started = await startKyc(settings, record.userId);
      kycStatus = normalizeText(started && started.status) || 'IN_PROGRESS';
      kycSubStatus = normalizeText(started && started.subStatus);
      kycToken = firstNonEmpty(
        started && started.providerMeta && started.providerMeta.token,
        kycToken,
      );
    }

    const kycUrl = buildKycHandoffUrl(settings, record._id);
    record = await persistIssuanceRecord(record, {
      kycStatus,
      kycSubStatus,
      kycToken,
      kycUrl,
      issueError: '',
    });

    if (kycStatus === 'FAILED' && kycSubStatus === 'FINAL') {
      return {
        pending: false,
        state: 'error',
        error: 'KYC permanently failed for this user',
        computedValue: '#KYC_FAILED',
        displayValue: '#KYC_FAILED',
        record,
      };
    }

    if (kycStatus !== 'PASSED') {
      return {
        pending: true,
        state: 'pending',
        error: '',
        computedValue: normalizeText(record.kycUrl),
        displayValue: buildPendingKycDisplayValue(record),
        record,
      };
    }

    const createdCard = await createCard(settings, {
      name: cardName,
      userId: record.userId,
      otpPhoneNumberDialCode: record.otpPhoneNumberDialCode,
      otpPhoneNumberNumber: record.otpPhoneNumberNumber,
    });
    record = await persistIssuanceRecord(record, {
      cardId: normalizeText(createdCard && createdCard.id),
      cardStatus: normalizeText(createdCard && createdCard.status),
      last4: normalizeText(createdCard && createdCard.last4),
      expiryDate: normalizeText(createdCard && createdCard.expiryDate),
      kycStatus: 'PASSED',
      issueError: '',
    });
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: buildCardSummaryValue(record),
      displayValue: buildCardDisplayValue(record),
      record,
    };
  } catch (error) {
    const message = firstNonEmpty(
      error && error.message,
      error,
      'CARD issuance failed',
    );
    record = await persistIssuanceRecord(record, {
      issueError: message,
    });
    return {
      pending: false,
      state: 'error',
      error: message,
      computedValue: '#CARD_ERROR',
      displayValue: '#CARD_ERROR',
      record,
    };
  }
}

export function applyCardsFormulaRuntimeMeta(result, runtimeMeta) {
  const output = asPlainObject(result);
  const target = runtimeMeta && typeof runtimeMeta === 'object' ? runtimeMeta : null;
  if (!target) return output;
  if (Object.prototype.hasOwnProperty.call(output, 'displayValue')) {
    target.displayValue = normalizeText(output.displayValue);
  }
  if (output.pending) {
    target.cardsFormulaInvocation = {
      pending: true,
      cardName: normalizeText(output.record && output.record.cardName),
      channelLabel: normalizeText(output.record && output.record.channelLabel) || 'cards',
      issuanceId: normalizeText(output.record && output.record._id),
      statusText: normalizeText(output.displayValue),
    };
  }
  return output;
}

async function syncSingleIssuanceRecord(record, settings) {
  const source = asPlainObject(record);
  const previousKycStatus = normalizeText(source.kycStatus);
  const previousCardId = normalizeText(source.cardId);
  const events = [];

  let nextRecord = source;
  if (!previousCardId) {
    const statusPayload = await fetchKycStatus(settings, source.userId);
    const nextKycStatus = normalizeText(statusPayload && statusPayload.status) || previousKycStatus;
    const nextSubStatus = normalizeText(statusPayload && statusPayload.subStatus);
    if (
      nextKycStatus !== previousKycStatus ||
      nextSubStatus !== normalizeText(source.kycSubStatus)
    ) {
      events.push(
        buildStatusEvent(source, 'card.kyc.status', `KYC ${nextKycStatus || 'updated'}`, {
          subStatus: nextSubStatus,
        }),
      );
    }
    nextRecord = await persistIssuanceRecord(nextRecord, {
      kycStatus: nextKycStatus,
      kycSubStatus: nextSubStatus,
    });

    if (nextKycStatus === 'PASSED') {
      const createdCard = await createCard(settings, {
        name: normalizeText(source.cardName),
        userId: Number(source.userId) || 0,
        otpPhoneNumberDialCode: normalizeText(source.otpPhoneNumberDialCode),
        otpPhoneNumberNumber: normalizeText(source.otpPhoneNumberNumber),
      });
      nextRecord = await persistIssuanceRecord(nextRecord, {
        cardId: normalizeText(createdCard && createdCard.id),
        cardStatus: normalizeText(createdCard && createdCard.status),
        last4: normalizeText(createdCard && createdCard.last4),
        expiryDate: normalizeText(createdCard && createdCard.expiryDate),
      });
      events.push(
        buildStatusEvent(nextRecord, 'card.issued', `Card issued: ${normalizeText(nextRecord.cardName)}`),
      );
    }
  }

  if (!normalizeText(nextRecord.cardId)) {
    return { record: nextRecord, events };
  }

  const transactionsPayload = await fetchCardTransactions(
    settings,
    nextRecord.cardId,
    normalizeText(nextRecord.lastTransactionCreatedAt),
  );
  const items = Array.isArray(transactionsPayload && transactionsPayload.data)
    ? transactionsPayload.data.slice()
    : [];
  const seen = new Set(
    Array.isArray(nextRecord.seenTransactionIds) ? nextRecord.seenTransactionIds : [],
  );
  const fresh = items
    .filter((item) => {
      const transactionId = normalizeText(item && item.id);
      if (!transactionId || seen.has(transactionId)) return false;
      return true;
    })
    .sort((left, right) => {
      const leftTime = Date.parse(firstNonEmpty(left && left.createdAt)) || 0;
      const rightTime = Date.parse(firstNonEmpty(right && right.createdAt)) || 0;
      return leftTime - rightTime;
    });

  fresh.forEach((item) => {
    const transactionId = normalizeText(item && item.id);
    if (transactionId) seen.add(transactionId);
    events.push(buildTransactionEvent(nextRecord, item));
  });

  const lastCreatedAt = fresh.length
    ? firstNonEmpty(fresh[fresh.length - 1] && fresh[fresh.length - 1].createdAt)
    : normalizeText(nextRecord.lastTransactionCreatedAt);
  nextRecord = await persistIssuanceRecord(nextRecord, {
    lastTransactionCreatedAt: lastCreatedAt,
    seenTransactionIds: Array.from(seen).slice(-200),
  });

  return { record: nextRecord, events };
}

export async function pollCardsTransactions(channel, settingsInput) {
  const settings = normalizeSettings(settingsInput);
  const records = await CardIssuances.find(
    { channelId: normalizeText(channel && channel.id) },
    { sort: { updatedAt: 1, _id: 1 }, limit: 500 },
  ).fetchAsync();
  const events = [];
  let lastSeenUid = Number(channel && channel.lastSeenUid) || 0;

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    try {
      const result = await syncSingleIssuanceRecord(record, settings);
      const fresh = Array.isArray(result && result.events) ? result.events : [];
      fresh.forEach((item) => {
        const uid = Number(item && item.uid) || Date.now();
        if (uid > lastSeenUid) lastSeenUid = uid;
        events.push(item);
      });
    } catch (error) {
      await persistIssuanceRecord(record, {
        issueError: firstNonEmpty(error && error.message, error, 'CARDS poll failed'),
      });
    }
  }

  return { ok: true, lastSeenUid, events };
}

export async function getCardsKycStatusPayload(issuanceId) {
  const issuance = await CardIssuances.findOneAsync({ _id: normalizeText(issuanceId) });
  if (!issuance) return null;
  const { settings } = await resolveCardsChannelContext(issuance.channelLabel);
  const synced = await syncSingleIssuanceRecord(issuance, settings);
  const record = synced && synced.record ? synced.record : issuance;
  return {
    issuanceId: normalizeText(record._id),
    cardName: normalizeText(record.cardName),
    kycStatus: normalizeText(record.kycStatus),
    kycSubStatus: normalizeText(record.kycSubStatus),
    kycUrl: normalizeText(record.kycUrl),
    kycToken: normalizeText(record.kycToken),
    cardId: normalizeText(record.cardId),
    cardStatus: normalizeText(record.cardStatus),
    displayValue: normalizeText(record.cardId)
      ? buildCardDisplayValue(record)
      : buildPendingKycDisplayValue(record),
    value: normalizeText(record.cardId)
      ? buildCardSummaryValue(record)
      : normalizeText(record.kycUrl),
    issueError: normalizeText(record.issueError),
  };
}

async function refreshCardsKycToken(issuanceId) {
  const issuance = await CardIssuances.findOneAsync({ _id: normalizeText(issuanceId) });
  if (!issuance) return null;
  const channel = await findConfiguredCardsChannelById(issuance.channelId);
  const settings = normalizeSettings((channel && channel.settings) || {});
  let record = issuance;
  const currentStatus = normalizeText(record.kycStatus);
  if (currentStatus !== 'PASSED') {
    const started = await startKyc(settings, record.userId);
    record = await persistIssuanceRecord(record, {
      kycStatus: normalizeText(started && started.status) || currentStatus || 'IN_PROGRESS',
      kycSubStatus: normalizeText(started && started.subStatus),
      kycToken: firstNonEmpty(
        started && started.providerMeta && started.providerMeta.token,
        record.kycToken,
      ),
      issueError: '',
    });
  }
  return {
    issuanceId: normalizeText(record._id),
    kycStatus: normalizeText(record.kycStatus),
    kycSubStatus: normalizeText(record.kycSubStatus),
    kycToken: normalizeText(record.kycToken),
  };
}

async function locateWebhookIssuance(payload) {
  const cardId = extractWebhookCardId(payload);
  const userId = extractWebhookUserId(payload);
  if (cardId) {
    const byCardId = await CardIssuances.findOneAsync({ cardId: normalizeText(cardId) });
    if (byCardId) return byCardId;
  }
  if (userId) {
    return CardIssuances.findOneAsync(
      { userId: Number(userId) || 0 },
      { sort: { updatedAt: -1, _id: -1 } },
    );
  }
  return null;
}

async function syncIssuanceEventsToChannel(record, settings) {
  const source = asPlainObject(record);
  const channel = await findConfiguredCardsChannelById(source.channelId);
  if (!channel) {
    return { record: source, inserted: 0, eventIds: [] };
  }
  const result = await syncSingleIssuanceRecord(source, settings);
  const fresh = Array.isArray(result && result.events) ? result.events : [];
  const eventIds = [];
  for (let index = 0; index < fresh.length; index += 1) {
    const saved = await storeCardsChannelEvent(channel, fresh[index]);
    eventIds.push(normalizeText(saved && saved._id));
  }
  return {
    record: result && result.record ? result.record : source,
    inserted: fresh.length,
    eventIds,
  };
}

async function processCardsWebhook(body) {
  const payload = normalizeWebhookPayload(body);
  const issuance = await locateWebhookIssuance(payload);
  if (!issuance) {
    return {
      ok: true,
      matched: false,
      event: extractWebhookEventName(payload),
      insertedEvents: 0,
    };
  }
  const channel = await findConfiguredCardsChannelById(issuance.channelId);
  const settings = normalizeSettings((channel && channel.settings) || {});
  const synced = await syncIssuanceEventsToChannel(issuance, settings);

  const summaryEvent = {
    uid: Date.now(),
    event: 'card.balance.webhook',
    messageId: `card.balance.webhook:${normalizeText(issuance._id)}:${Date.now()}`,
    subject: `Balance webhook: ${normalizeText(issuance.cardName) || 'Card'}`,
    text: `${extractWebhookEventName(payload)} received`,
    date: new Date().toISOString(),
    data: {
      issuanceId: normalizeText(issuance._id),
      cardId: normalizeText((synced.record && synced.record.cardId) || issuance.cardId),
      userId: Number((synced.record && synced.record.userId) || issuance.userId) || 0,
      webhookEvent: extractWebhookEventName(payload),
      payload,
    },
  };

  let summaryEventId = '';
  if (channel) {
    const saved = await storeCardsChannelEvent(channel, summaryEvent);
    summaryEventId = normalizeText(saved && saved._id);
  }

  return {
    ok: true,
    matched: true,
    issuanceId: normalizeText(issuance._id),
    cardId: normalizeText((synced.record && synced.record.cardId) || issuance.cardId),
    event: extractWebhookEventName(payload),
    insertedEvents: Number(synced.inserted) || 0,
    eventIds: synced.eventIds,
    summaryEventId,
  };
}

export function createCardsKycMiddleware() {
  return async (req, res, next) => {
    const url = normalizeText(req.url);
    if (/^\/cards\/webhook(?:\?.*)?$/i.test(url) && String(req.method || 'GET').toUpperCase() === 'POST') {
      try {
        const payload = normalizeWebhookPayload(req.body);
        const issuance = await locateWebhookIssuance(payload);
        if (issuance) {
          const channel = await findConfiguredCardsChannelById(issuance.channelId);
          const settings = normalizeSettings((channel && channel.settings) || {});
          const expectedSecret = normalizeText(settings.webhookSecret);
          const providedSecret = extractWebhookSecret(req);
          if (expectedSecret && expectedSecret !== providedSecret) {
            res.statusCode = 401;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: 'Invalid CARDS webhook secret' }));
            return;
          }
        }
        const result = await processCardsWebhook(payload);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(result));
        return;
      } catch (error) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify({
            error: firstNonEmpty(error && error.message, error, 'Failed to process CARDS webhook'),
          }),
        );
        return;
      }
    }

    const statusMatch = url.match(/^\/cards\/kyc\/([^/?#]+)\/status(?:\?.*)?$/);
    if (statusMatch) {
      try {
        const payload = await getCardsKycStatusPayload(decodeURIComponent(statusMatch[1]));
        if (!payload) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: 'KYC session not found' }));
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(payload));
        return;
      } catch (error) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify({
            error: firstNonEmpty(error && error.message, error, 'Failed to load KYC status'),
          }),
        );
        return;
      }
    }

    const tokenMatch = url.match(/^\/cards\/kyc\/([^/?#]+)\/token(?:\?.*)?$/);
    if (tokenMatch) {
      try {
        const payload = await refreshCardsKycToken(decodeURIComponent(tokenMatch[1]));
        if (!payload) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: 'KYC session not found' }));
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(payload));
        return;
      } catch (error) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify({
            error: firstNonEmpty(error && error.message, error, 'Failed to refresh KYC token'),
          }),
        );
        return;
      }
    }

    const match = url.match(/^\/cards\/kyc\/([^/?#]+)(?:\?.*)?$/);
    if (!match) {
      next();
      return;
    }

    try {
      const payload = await getCardsKycStatusPayload(decodeURIComponent(match[1]));
      if (!payload) {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end('KYC session not found');
        return;
      }
      const issuance = await CardIssuances.findOneAsync({ _id: normalizeText(payload.issuanceId) });
      const channel = issuance
        ? await findConfiguredCardsChannelById(issuance.channelId)
        : null;
      const settings = normalizeSettings((channel && channel.settings) || {});

      const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>Card KYC</title>
    <script src="${escapeHtml(settings.sumsubSdkUrl)}"></script>
    <style>
      :root { color-scheme: light; }
      body { font-family: ui-sans-serif, system-ui, sans-serif; background:linear-gradient(180deg,#f4f1ea 0%,#ebe2d3 100%); color:#1f1f1f; margin:0; }
      main { max-width:720px; margin:40px auto; background:white; border:1px solid #ddd2bf; border-radius:18px; padding:24px; box-shadow:0 12px 36px rgba(0,0,0,0.08); }
      h1 { margin:0 0 8px; font-size:28px; }
      p { line-height:1.5; }
      .meta { padding:12px 14px; background:#faf6ee; border-radius:12px; margin:16px 0; }
      .actions { display:flex; gap:12px; flex-wrap:wrap; margin-top:16px; }
      a.button, button { border:0; border-radius:999px; padding:12px 18px; background:#1d6b57; color:white; text-decoration:none; font-weight:600; cursor:pointer; }
      button.secondary { background:#d7c5a6; color:#1f1f1f; }
      #sumsub-websdk-container { min-height:560px; margin-top:20px; border:1px solid #ddd2bf; border-radius:16px; overflow:hidden; background:#fff; }
      #sdkNotice { margin-top:16px; padding:12px 14px; border-radius:12px; background:#faf6ee; }
      code { display:block; white-space:pre-wrap; word-break:break-word; background:#111; color:#f1f1f1; padding:12px; border-radius:10px; }
    </style>
  </head>
  <body>
    <main>
      <h1>${escapeHtml(payload.cardName || 'Card KYC')}</h1>
      <p id="summary">${escapeHtml(payload.displayValue || '')}</p>
      <div class="meta">
        <div><strong>KYC status:</strong> <span id="kycStatus">${escapeHtml(payload.kycStatus || 'UNKNOWN')}</span></div>
        <div><strong>Card status:</strong> <span id="cardStatus">${escapeHtml(payload.cardStatus || '-')}</span></div>
        <div><strong>Card ID:</strong> <span id="cardId">${escapeHtml(payload.cardId || '-')}</span></div>
      </div>
      <div class="actions">
        <button id="refreshButton" type="button">Refresh status</button>
        <button id="restartButton" class="secondary" type="button">Reload widget</button>
      </div>
      <p id="sdkNotice">This page launches the embedded Sumsub WebSDK using the token returned by the provider KYC start endpoint. When KYC reaches <code>PASSED</code>, MetaCells can create the card immediately.</p>
      <p id="errorText" style="color:#a33;">${escapeHtml(payload.issueError || '')}</p>
      <div id="sumsub-websdk-container"></div>
      <code id="value">${escapeHtml(payload.value || '')}</code>
    </main>
    <script>
      let currentToken = ${buildJsonScriptValue(payload.kycToken)};
      const statusUrl = window.location.pathname + '/status';
      const tokenUrl = window.location.pathname + '/token';
      let sdkInstance = null;

      const loadToken = async () => {
        const response = await fetch(tokenUrl, { method: 'GET' });
        const nextPayload = await response.json();
        if (!response.ok) {
          throw new Error(nextPayload.error || 'Failed to refresh KYC token');
        }
        currentToken = nextPayload.kycToken || currentToken || '';
        return currentToken;
      };

      const mountWebSdk = async (accessToken) => {
        const container = document.getElementById('sumsub-websdk-container');
        container.innerHTML = '';
        if (!accessToken) {
          container.innerHTML = '<p style="padding:16px;">KYC token is not available yet. Refresh the page after a new token is issued.</p>';
          return;
        }
        if (!window.snsWebSdk || typeof window.snsWebSdk.init !== 'function') {
          container.innerHTML = '<p style="padding:16px;">Sumsub WebSDK failed to load. Check the Sumsub SDK script URL in the CARDS channel settings.</p>';
          return;
        }
        sdkInstance = window.snsWebSdk
          .init(accessToken, async () => loadToken())
          .withConf({
            lang: 'en',
          })
          .on('idCheck.onApplicantStatusChanged', () => {
            refresh();
          })
          .on('idCheck.onStepCompleted', () => {
            refresh();
          })
          .onMessage((type) => {
            if (String(type || '').toLowerCase().includes('error')) {
              refresh();
            }
          })
          .build();
        sdkInstance.launch('#sumsub-websdk-container');
      };

      const refresh = async () => {
        const response = await fetch(statusUrl);
        const payload = await response.json();
        document.getElementById('summary').textContent = payload.displayValue || '';
        document.getElementById('kycStatus').textContent = payload.kycStatus || 'UNKNOWN';
        document.getElementById('cardStatus').textContent = payload.cardStatus || '-';
        document.getElementById('cardId').textContent = payload.cardId || '-';
        document.getElementById('value').textContent = payload.value || '';
        document.getElementById('errorText').textContent = payload.issueError || '';
        if (payload.kycStatus === 'PASSED') {
          document.getElementById('sdkNotice').textContent = 'KYC is passed. The card can be created immediately and the status above will update once the provider returns the card details.';
        }
      };
      document.getElementById('refreshButton').addEventListener('click', refresh);
      document.getElementById('restartButton').addEventListener('click', async () => {
        const nextToken = await loadToken();
        await mountWebSdk(nextToken || currentToken);
        await refresh();
      });
      mountWebSdk(currentToken).catch((error) => {
        document.getElementById('errorText').textContent = error && error.message ? error.message : String(error);
      });
      setInterval(refresh, 10000);
    </script>
  </body>
</html>`;
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(html);
    } catch (error) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end(firstNonEmpty(error && error.message, error, 'Failed to render KYC page'));
    }
  };
}
