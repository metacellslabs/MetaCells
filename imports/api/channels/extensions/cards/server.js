import crypto from 'node:crypto';
import { defineModel } from '../../../../../lib/orm.js';
import { getPublicAppBaseUrl } from '../../../../../lib/service-defaults.js';
import {
  invokeMethod,
  invokeMethodWithContext,
  SYSTEM_METHOD_CONTEXT,
} from '../../../../../lib/rpc.js';
import {
  AppSettings,
  DEFAULT_SETTINGS_ID,
  ensureDefaultSettings,
} from '../../../settings/index.js';
import { normalizeChannelLabel } from '../../mentioning.js';
import {
  buildChannelEventPreview,
  ChannelEvents,
  insertChannelEvent,
} from '../../events.js';
import {
  buildGenericCardOpsPageUrl,
  buildGenericCardPanPreviewPageUrl,
  buildGenericCardReviewPageUrl,
  createGenericCardProviderPagesMiddleware,
} from '../card-provider/pages.js';

export const CardIssuances = defineModel('card_issuances');

const CARDS_CONNECTOR_ID = 'cards';
const DEFAULT_CARDS_API_BASE_URL =
  'https://partner-api.staging.portal.leadtonegroup.com/v1';
const DEFAULT_PUBLIC_BASE_URL = getPublicAppBaseUrl();

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeLookupText(value) {
  return normalizeText(value).replace(/\s+/g, ' ').toLowerCase();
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
  const environment = normalizeText(source.environment).toLowerCase() === 'prod'
    ? 'prod'
    : 'sandbox';
  const envPrefix = environment === 'prod' ? 'prod' : 'sandbox';
  const envApiBaseUrl = normalizeText(source[`${envPrefix}ApiBaseUrl`]);
  const envApiKey = normalizeText(source[`${envPrefix}ApiKey`]);
  const envApiSecret = normalizeText(source[`${envPrefix}ApiSecret`]);
  const envWebhookSecret = normalizeText(source[`${envPrefix}WebhookSecret`]);
  const envDefaultUserId = Number(source[`${envPrefix}DefaultUserId`]) || 0;
  const envDialCode = source[`${envPrefix}DefaultOtpPhoneNumberDialCode`];
  const envPhoneNumber = source[`${envPrefix}DefaultOtpPhoneNumberNumber`];
  return {
    environment,
    apiBaseUrl:
      envApiBaseUrl.replace(/\/+$/, '') ||
      normalizeText(source.apiBaseUrl).replace(/\/+$/, '') ||
      (environment === 'prod' ? '' : DEFAULT_CARDS_API_BASE_URL),
    apiKey: envApiKey || normalizeText(source.apiKey),
    apiSecret: envApiSecret || normalizeText(source.apiSecret),
    publicBaseUrl:
      normalizeText(source.publicBaseUrl).replace(/\/+$/, '') ||
      DEFAULT_PUBLIC_BASE_URL,
    sumsubSdkUrl:
      normalizeText(source.sumsubSdkUrl) ||
      'https://static.sumsub.com/idensic/static/sns-websdk-builder.js',
    webhookSecret: envWebhookSecret || normalizeText(source.webhookSecret),
    defaultUserId: envDefaultUserId || Number(source.defaultUserId) || 0,
    defaultOtpPhoneNumberDialCode: normalizeDigits(
      envDialCode || source.defaultOtpPhoneNumberDialCode,
    ),
    defaultOtpPhoneNumberNumber: normalizeDigits(
      envPhoneNumber || source.defaultOtpPhoneNumberNumber,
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

function coerceCardsListValue(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return JSON.stringify(value);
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

async function listCards(settings, options = {}) {
  let page = 1;
  const limit = Math.max(1, Math.min(100, Number(options.limit) || 100));
  const results = [];
  while (page <= 20) {
    const payload = await callCardsApi(settings, 'GET', '/api/v1/cards', {
      query: {
        page,
        limit,
        ...(options.userId ? { userId: Number(options.userId) || 0 } : {}),
        ...(options.type ? { type: String(options.type) } : {}),
        ...(options.status ? { status: String(options.status) } : {}),
        ...(options.sortBy ? { sortBy: String(options.sortBy) } : {}),
        ...(options.sortOrder ? { sortOrder: String(options.sortOrder) } : {}),
      },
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
  const normalizedLookup = normalizeLookupText(lookupValue);
  const normalizedDefaultId = Number(defaultUserId) || 0;

  if (normalizedDefaultId) {
    const byId = items.find((item) => Number(item && item.id) === normalizedDefaultId);
    if (byId) return byId;
  }

  if (!normalizedLookup) return null;

  const getUserMatchKeys = (item) => {
    const source = asPlainObject(item);
    const firstName = normalizeText(source.firstName || source.givenName);
    const lastName = normalizeText(source.lastName || source.familyName);
    const fullName = firstNonEmpty(
      source.name,
      source.fullName,
      source.displayName,
      [firstName, lastName].filter(Boolean).join(' '),
    );

    return [
      normalizeText(source.id),
      normalizeText(source.email),
      fullName,
      normalizeText(source.externalReferenceId),
      normalizeText(source.externalRefId),
      normalizeText(source.externalId),
      normalizeText(source.referenceId),
      normalizeText(source.reference),
    ]
      .map((value) => normalizeLookupText(value))
      .filter(Boolean);
  };

  const findExactMatch = () =>
    items.find((item) => getUserMatchKeys(item).includes(normalizedLookup)) || null;

  const exactMatch = findExactMatch();
  if (exactMatch) return exactMatch;

  const partialMatch =
    items.find((item) =>
      getUserMatchKeys(item).some(
        (candidate) =>
          candidate.length >= 3 &&
          (candidate.includes(normalizedLookup) || normalizedLookup.includes(candidate)),
      ),
    ) || null;
  if (partialMatch) return partialMatch;

  return (
    items.find((item) => Number(item && item.id) === Number(normalizedLookup)) ||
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
  const kycUrl = normalizeText(record.kycUrl);
  if (kycUrl) {
    return `[Complete KYC](${kycUrl})`;
  }
  return 'Complete KYC';
}

function normalizeCardListRow(card) {
  const source = asPlainObject(card);
  const expiryMonth = Number(source.expiryMonth) || 0;
  const expiryYear = Number(source.expiryYear) || 0;
  const expiryText =
    expiryMonth && expiryYear
      ? `${String(expiryMonth).padStart(2, '0')}/${String(expiryYear)}`
      : '';
  const details = [
    firstNonEmpty(source.cardLabel, source.name, source.label),
    normalizeText(source.lastFour || source.last4)
      ? `****${normalizeText(source.lastFour || source.last4)}`
      : '',
    expiryText,
    normalizeText(source.type),
  ]
    .filter(Boolean)
    .join(' | ');
  return [
    coerceCardsListValue(source.id),
    coerceCardsListValue(
      source.cardUser ||
        source.userName ||
        source.userFullName ||
        source.holderName ||
        source.ownerName,
    ),
    coerceCardsListValue(details),
    coerceCardsListValue(source.status),
  ];
}

function buildCardsListMatrix(cards) {
  const items = Array.isArray(cards) ? cards : [];
  const header = ['Card ID', 'Holder', 'Card data', 'Status'];
  return [header].concat(items.map((card) => normalizeCardListRow(card)));
}

function normalizeTransactionRow(transaction) {
  const source = asPlainObject(transaction);
  return [
    coerceCardsListValue(source.id),
    coerceCardsListValue(source.createdAt),
    coerceCardsListValue(source.details),
    coerceCardsListValue(source.amount),
    coerceCardsListValue(source.currency),
    coerceCardsListValue(source.status),
  ];
}

function buildTransactionsMatrix(payload) {
  const items = Array.isArray(payload && payload.data) ? payload.data : [];
  return [['Transaction ID', 'Created At', 'Details', 'Amount', 'Currency', 'Status']]
    .concat(items.map((item) => normalizeTransactionRow(item)));
}

function buildTransactionSummaryMatrix(payload, period = '') {
  const items = Array.isArray(payload && payload.data) ? payload.data : [];
  let spend = 0;
  let topups = 0;
  let count = 0;
  let lastCreatedAt = '';
  let lastDetails = '';

  items.forEach((item) => {
    const source = asPlainObject(item);
    const amount = Number(source.amount) || 0;
    const details = normalizeText(source.details).toLowerCase();
    const isTopup =
      amount > 0 ||
      details.includes('top up') ||
      details.includes('top-up') ||
      details.includes('deposit') ||
      details.includes('crypto');
    if (isTopup) topups += amount;
    else spend += Math.abs(amount);
    count += 1;
    const createdAt = normalizeText(source.createdAt);
    if (!lastCreatedAt || createdAt > lastCreatedAt) {
      lastCreatedAt = createdAt;
      lastDetails = normalizeText(source.details);
    }
  });

  return [
    ['Field', 'Value'],
    ['Period', coerceCardsListValue(period || 'all')],
    ['Transaction count', coerceCardsListValue(count)],
    ['Total spend', coerceCardsListValue(spend)],
    ['Total topups', coerceCardsListValue(topups)],
    ['Last transaction at', coerceCardsListValue(lastCreatedAt)],
    ['Last transaction details', coerceCardsListValue(lastDetails)],
  ].filter((row) => String(row[1] || '').trim() !== '' || row[0] === 'Field');
}

function buildTopUpCurrenciesMatrix(currencies) {
  const items = Array.isArray(currencies) ? currencies : [];
  return [['Currency ID', 'Code', 'Symbol', 'Name', 'Network', 'Standard', 'Minimum Amount']]
    .concat(
      items.map((item) => {
        const source = asPlainObject(item);
        return [
          coerceCardsListValue(source.id),
          coerceCardsListValue(source.code),
          coerceCardsListValue(source.symbol),
          coerceCardsListValue(source.name),
          coerceCardsListValue(source.network),
          coerceCardsListValue(source.standard),
          coerceCardsListValue(source.minimumAmount),
        ];
      }),
    );
}

async function listCryptoCurrencies(settings) {
  const payload = await callCardsApi(settings, 'GET', '/api/v1/crypto/currencies');
  return Array.isArray(payload) ? payload : [];
}

async function fetchTopUpDetails(settings, input) {
  return callCardsApi(settings, 'POST', '/api/v1/crypto/top-up-details', {
    body: {
      cardId: normalizeText(input.cardId),
      currencyId: normalizeText(input.currencyId),
      userId: Number(input.userId) || 0,
    },
  });
}

function normalizeTopUpDetailsRow(currency, details) {
  const sourceCurrency = asPlainObject(currency);
  const sourceDetails = asPlainObject(details);
  return [
    coerceCardsListValue(firstNonEmpty(sourceCurrency.id, sourceDetails.currencyId)),
    coerceCardsListValue(
      [
        firstNonEmpty(sourceCurrency.symbol, sourceCurrency.code),
        sourceCurrency.network,
        sourceCurrency.standard,
      ]
        .filter(Boolean)
        .join(' | '),
    ),
    coerceCardsListValue(sourceCurrency.minimumAmount || sourceDetails.minimumAmount),
    coerceCardsListValue(sourceDetails.address),
    coerceCardsListValue(sourceDetails.fee),
    coerceCardsListValue(sourceDetails.rate),
    coerceCardsListValue(sourceDetails.qrCode ? 'available' : ''),
  ];
}

function buildTopUpDetailsMatrix(rows) {
  return [[
    'Currency ID',
    'Method',
    'Minimum Amount',
    'Deposit Address',
    'Fee',
    'Rate',
    'QR Code',
  ]].concat(Array.isArray(rows) ? rows : []);
}

function normalizeReviewTransactionStatus(value) {
  return normalizeText(value).toUpperCase();
}

function shouldIncludePendingReviewEvent(doc) {
  const source = asPlainObject(doc);
  if (normalizeText(source.connectorId) !== CARDS_CONNECTOR_ID) return false;
  const eventName = normalizeText(source.event);
  const data = asPlainObject(source.data);
  if (eventName === 'card.transaction') {
    const status = normalizeReviewTransactionStatus(data.status || source.status);
    return !['COMPLETED', 'SETTLED', 'APPROVED', 'SUCCESS'].includes(status);
  }
  if (eventName === 'card.kyc.status') {
    const kycStatus = normalizeReviewTransactionStatus(data.kycStatus || data.status);
    return ['FAILED', 'RETRY', 'REQUIRES_ACTION'].includes(kycStatus);
  }
  return false;
}

function buildPendingReviewRow(eventDoc, reviewPageUrl = '') {
  const source = asPlainObject(eventDoc);
  const data = asPlainObject(source.data);
  const status = firstNonEmpty(data.status, data.kycStatus, source.status);
  const details = firstNonEmpty(data.details, source.subject, source.text);
  const amount =
    Object.prototype.hasOwnProperty.call(data, 'amount') && data.amount != null
      ? String(data.amount)
      : '';
  return [
    coerceCardsListValue(source._id),
    coerceCardsListValue(source.event),
    coerceCardsListValue(firstNonEmpty(data.cardId, data.issuanceId)),
    coerceCardsListValue(firstNonEmpty(data.cardName, source.subject)),
    coerceCardsListValue(status),
    coerceCardsListValue(details),
    coerceCardsListValue(amount),
    coerceCardsListValue(source.createdAt instanceof Date ? source.createdAt.toISOString() : source.createdAt),
    reviewPageUrl ? `[Open review](${reviewPageUrl})` : '',
  ];
}

function buildPendingReviewMatrix(eventDocs, reviewPageUrl = '') {
  const items = Array.isArray(eventDocs) ? eventDocs : [];
  return [[
    'Review ID',
    'Type',
    'Card ID',
    'Card Name',
    'Status',
    'Details',
    'Amount',
    'Created At',
    'Open',
  ]].concat(items.map((item) => buildPendingReviewRow(item, reviewPageUrl)));
}

function normalizeReviewQueueItem(eventDoc) {
  const source = asPlainObject(eventDoc);
  const data = asPlainObject(source.data);
  return {
    id: normalizeText(source._id),
    event: normalizeText(source.event),
    cardId: normalizeText(firstNonEmpty(data.cardId, data.issuanceId)),
    cardName: normalizeText(firstNonEmpty(data.cardName, source.subject)),
    status: normalizeText(firstNonEmpty(data.status, data.kycStatus)),
    details: normalizeText(firstNonEmpty(data.details, source.subject, source.text)),
    amount: Object.prototype.hasOwnProperty.call(data, 'amount') ? data.amount : '',
    createdAt:
      source.createdAt instanceof Date
        ? source.createdAt.toISOString()
        : normalizeText(source.createdAt),
    raw: source,
  };
}

async function listPendingReviewEvents(options = {}) {
  const days = Math.max(1, Math.min(90, Number(options.days) || 30));
  const after = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const docs = await ChannelEvents.find(
    {
      connectorId: CARDS_CONNECTOR_ID,
      createdAt: { $gte: after },
    },
    {
      sort: { createdAt: -1, _id: -1 },
      limit: Math.max(20, Math.min(500, Number(options.limit) || 200)),
    },
  ).fetchAsync();
  return docs.filter((doc) => shouldIncludePendingReviewEvent(doc));
}

function findCardsByUser(cards, lookupValue) {
  const items = Array.isArray(cards) ? cards : [];
  const normalizedLookup = normalizeLookupText(lookupValue);
  if (!normalizedLookup) return items;
  return items.filter((item) => {
    const source = asPlainObject(item);
    const keys = [
      source.cardUser,
      source.userName,
      source.userFullName,
      source.holderName,
      source.ownerName,
      source.userEmail,
      source.email,
      source.userId,
      source.ownerId,
    ]
      .map((value) => normalizeLookupText(value))
      .filter(Boolean);
    return keys.some(
      (candidate) =>
        candidate === normalizedLookup ||
        candidate.includes(normalizedLookup) ||
        normalizedLookup.includes(candidate),
    );
  });
}

function normalizeCardDetailsPayload(payload) {
  const source = asPlainObject(payload);
  const nestedData = asPlainObject(source.data);
  return Object.keys(nestedData).length ? nestedData : source;
}

function buildCardDetailsMatrix(card) {
  const source = normalizeCardDetailsPayload(card);
  const expiryMonth = Number(source.expiryMonth) || 0;
  const expiryYear = Number(source.expiryYear) || 0;
  const rows = [
    ['Card ID', coerceCardsListValue(source.id)],
    ['Holder', coerceCardsListValue(source.cardUser)],
    ['Card label', coerceCardsListValue(firstNonEmpty(source.cardLabel, source.name, source.label))],
    ['Status', coerceCardsListValue(source.status)],
    ['Type', coerceCardsListValue(source.type)],
    [
      'Last4',
      coerceCardsListValue(firstNonEmpty(source.lastFour, source.last4)),
    ],
    [
      'Expiry',
      coerceCardsListValue(
        expiryMonth && expiryYear
          ? `${String(expiryMonth).padStart(2, '0')}/${String(expiryYear)}`
          : firstNonEmpty(source.expiryDate),
      ),
    ],
    ['Currency', coerceCardsListValue(source.currency)],
    ['Balance', coerceCardsListValue(source.balance)],
    ['Account ID', coerceCardsListValue(source.accountId)],
    ['Created at', coerceCardsListValue(source.createdAt)],
    ['Activated at', coerceCardsListValue(source.activatedAt)],
  ].filter((row) => String(row[1] || '').trim() !== '');

  const seenKeys = {
    id: true,
    cardUser: true,
    cardLabel: true,
    name: true,
    label: true,
    status: true,
    type: true,
    lastFour: true,
    last4: true,
    expiryMonth: true,
    expiryYear: true,
    expiryDate: true,
    currency: true,
    balance: true,
    accountId: true,
    createdAt: true,
    activatedAt: true,
  };

  Object.keys(source).forEach((key) => {
    if (seenKeys[key]) return;
    const value = source[key];
    if (value == null) return;
    if (typeof value === 'object') return;
    const text = coerceCardsListValue(value);
    if (!text) return;
    rows.push([key, text]);
  });

  return [['Field', 'Value']].concat(rows);
}

function buildCardStatusMatrix(card) {
  const source = normalizeCardDetailsPayload(card);
  const expiryMonth = Number(source.expiryMonth) || 0;
  const expiryYear = Number(source.expiryYear) || 0;
  return [
    ['Field', 'Value'],
    ['Card ID', coerceCardsListValue(source.id)],
    ['Holder', coerceCardsListValue(source.cardUser)],
    ['Status', coerceCardsListValue(source.status)],
    ['Card label', coerceCardsListValue(firstNonEmpty(source.cardLabel, source.name, source.label))],
    ['Last4', coerceCardsListValue(firstNonEmpty(source.lastFour, source.last4))],
    [
      'Expiry',
      coerceCardsListValue(
        expiryMonth && expiryYear
          ? `${String(expiryMonth).padStart(2, '0')}/${String(expiryYear)}`
          : firstNonEmpty(source.expiryDate),
      ),
    ],
    ['Type', coerceCardsListValue(source.type)],
    ['Currency', coerceCardsListValue(source.currency)],
    ['Balance', coerceCardsListValue(source.balance)],
  ].filter((row) => String(row[1] || '').trim() !== '' || row[0] === 'Field');
}

async function listAccountHolders(settings, options = {}) {
  const payload = await callCardsApi(settings, 'GET', '/api/v1/account-holders', {
    query: {
      status: String(options.status || 'ACTIVE'),
      customerType: String(options.customerType || 'BUSINESS'),
      page: 1,
      limit: Math.max(1, Math.min(20, Number(options.limit) || 10)),
    },
  });
  return Array.isArray(payload && payload.data) ? payload.data : [];
}

function buildAccountHolderMatrix(holder) {
  const source = asPlainObject(holder);
  const stats = asPlainObject(source.stats);
  return [
    ['Field', 'Value'],
    ['Account holder ID', coerceCardsListValue(source.id)],
    ['Name', coerceCardsListValue(source.name)],
    ['Status', coerceCardsListValue(source.status)],
    ['Customer type', coerceCardsListValue(source.customerType)],
    ['Currency', coerceCardsListValue(extractNestedValue(source, ['currency', 'name']) || source.currency)],
    ['Cards limit', coerceCardsListValue(source.cardsLimit)],
    ['Active cards', coerceCardsListValue(stats.activeCards)],
    ['Total cards', coerceCardsListValue(stats.totalCards)],
    ['Total users', coerceCardsListValue(stats.totalUsers)],
    ['Frozen cards', coerceCardsListValue(stats.frozenCards)],
    ['Blocked cards', coerceCardsListValue(stats.blockedCards)],
    ['Total card accounts', coerceCardsListValue(stats.totalCardAccounts)],
    ['Top-up commission %', coerceCardsListValue(source.topUpCommissionPercent)],
    ['Created at', coerceCardsListValue(source.createdAt)],
  ].filter((row) => String(row[1] || '').trim() !== '' || row[0] === 'Field');
}

function buildKycStatusMatrix(payload, userId) {
  const source = asPlainObject(payload);
  return [
    ['Field', 'Value'],
    ['User ID', coerceCardsListValue(userId)],
    ['Status', coerceCardsListValue(source.status)],
    ['Sub-status', coerceCardsListValue(source.subStatus)],
    ['Provider', coerceCardsListValue(source.provider)],
  ].filter((row) => String(row[1] || '').trim() !== '' || row[0] === 'Field');
}

function buildCardBalanceMatrix(payload) {
  const source = asPlainObject(payload);
  return [
    ['Field', 'Value'],
    ['Card ID', coerceCardsListValue(source.id || source.cardId)],
    ['Available balance', coerceCardsListValue(source.balance || source.availableBalance)],
    ['Currency', coerceCardsListValue(source.currency)],
    ['Fetched at', coerceCardsListValue(source.fetchedAt || source.updatedAt)],
  ].filter((row) => String(row[1] || '').trim() !== '' || row[0] === 'Field');
}

function buildCard3dsStatusMatrix(payload) {
  const source = asPlainObject(payload);
  return [
    ['Field', 'Value'],
    ['Status', coerceCardsListValue(source.status)],
    ['OTP dial code', coerceCardsListValue(source.otpPhoneNumberDialCode)],
    ['OTP phone number', coerceCardsListValue(source.otpPhoneNumberNumber)],
    ['Card ID', coerceCardsListValue(source.cardId || source.id)],
  ].filter((row) => String(row[1] || '').trim() !== '' || row[0] === 'Field');
}

function buildActivationCodeMatrix(payload) {
  const source = asPlainObject(payload);
  return [
    ['Field', 'Value'],
    ['Card ID', coerceCardsListValue(source.cardId || source.id)],
    ['Activation code', coerceCardsListValue(source.code || source.activationCode)],
    ['Message', coerceCardsListValue(source.message)],
  ].filter((row) => String(row[1] || '').trim() !== '' || row[0] === 'Field');
}

function buildActionResultMatrix(payload, fallbackMessage = '') {
  const source = normalizeCardDetailsPayload(payload);
  const rows = [
    ['Field', 'Value'],
    ['Card ID', coerceCardsListValue(source.id || source.cardId)],
    ['Status', coerceCardsListValue(source.status)],
    ['Message', coerceCardsListValue(source.message || fallbackMessage)],
    ['Holder', coerceCardsListValue(source.cardUser)],
    ['Card label', coerceCardsListValue(firstNonEmpty(source.cardLabel, source.name, source.label))],
    ['Last4', coerceCardsListValue(firstNonEmpty(source.lastFour, source.last4))],
  ];
  if (Object.prototype.hasOwnProperty.call(source, 'isActivated')) {
    rows.push(['Is activated', coerceCardsListValue(source.isActivated)]);
  }
  return rows.filter((row) => String(row[1] || '').trim() !== '' || row[0] === 'Field');
}

function buildCardLimitsMatrix(card) {
  const source = normalizeCardDetailsPayload(card);
  const limits = asPlainObject(source.limits);
  return [
    ['Field', 'Value'],
    ['Card ID', coerceCardsListValue(source.id)],
    ['Status', coerceCardsListValue(source.status)],
    ['Daily limit', coerceCardsListValue(limits.daily)],
    ['Monthly limit', coerceCardsListValue(limits.monthly)],
    ['Per-transaction limit', coerceCardsListValue(limits.perTransaction)],
    ['Currency', coerceCardsListValue(source.currency)],
  ].filter((row) => String(row[1] || '').trim() !== '' || row[0] === 'Field');
}

function filterReviewItemsByCardId(eventDocs, cardId) {
  const normalizedCardId = normalizeText(cardId);
  if (!normalizedCardId) return [];
  const items = Array.isArray(eventDocs) ? eventDocs : [];
  return items.filter((doc) => {
    const source = asPlainObject(doc);
    const data = asPlainObject(source.data);
    return normalizeText(firstNonEmpty(data.cardId, data.issuanceId)) === normalizedCardId;
  });
}

async function buildCardOpsState(settings, cardId) {
  const [detailsPayload, balancePayload, forwardingPayload, reviewEvents, transactionsPayload, currencies] = await Promise.all([
    fetchCardDetails(settings, cardId),
    fetchCardBalance(settings, cardId).catch((error) => ({
      error: firstNonEmpty(error && error.message, error, 'Failed to load balance'),
    })),
    fetchCard3dsForwarding(settings, cardId).catch((error) => ({
      error: firstNonEmpty(error && error.message, error, 'Failed to load 3DS forwarding'),
    })),
    listPendingReviewEvents({ days: 30, limit: 200 }),
    fetchCardTransactions(settings, cardId).catch((error) => ({
      error: firstNonEmpty(error && error.message, error, 'Failed to load transactions'),
      data: [],
    })),
    listCryptoCurrencies(settings).catch(() => []),
  ]);
  const details = normalizeCardDetailsPayload(detailsPayload);
  const balance = asPlainObject(balancePayload);
  const forwarding = asPlainObject(forwardingPayload);
  const cardUserId = Number(firstNonEmpty(details.userId, details.ownerId, details.cardUserId)) || 0;
  const topupRows = [];
  for (let index = 0; index < Math.min(5, Array.isArray(currencies) ? currencies.length : 0); index += 1) {
    const currency = asPlainObject(currencies[index]);
    try {
      const topupDetails = await fetchTopUpDetails(settings, {
        cardId,
        currencyId: normalizeText(currency.id),
        userId: cardUserId,
      });
      topupRows.push({
        currencyId: normalizeText(firstNonEmpty(currency.id, topupDetails && topupDetails.currencyId)),
        method: [
          firstNonEmpty(currency.symbol, currency.code),
          normalizeText(currency.network),
          normalizeText(currency.standard),
        ].filter(Boolean).join(' | '),
        minimumAmount: coerceCardsListValue(currency.minimumAmount || (topupDetails && topupDetails.minimumAmount)),
        address: normalizeText(topupDetails && topupDetails.address),
        fee: coerceCardsListValue(topupDetails && topupDetails.fee),
        rate: coerceCardsListValue(topupDetails && topupDetails.rate),
      });
    } catch (_error) {
      // Skip failing top-up method lookups so the operator page remains usable.
    }
  }
  const reviewItems = filterReviewItemsByCardId(reviewEvents, cardId).map((item) => {
    const source = asPlainObject(item);
    const data = asPlainObject(source.data);
    return {
      id: normalizeText(source._id),
      event: normalizeText(source.event),
      status: normalizeText(firstNonEmpty(data.status, data.kycStatus, source.status)),
      details: normalizeText(firstNonEmpty(data.details, source.subject, source.text)),
      amount: Object.prototype.hasOwnProperty.call(data, 'amount') ? data.amount : '',
      createdAt:
        source.createdAt instanceof Date
          ? source.createdAt.toISOString()
          : normalizeText(source.createdAt),
    };
  });
  return {
    cardId: normalizeText(firstNonEmpty(details.id, cardId)),
    details,
    balance,
    forwarding,
    transactions: Array.isArray(transactionsPayload && transactionsPayload.data)
      ? transactionsPayload.data.slice(0, 20).map((item) => {
          const source = asPlainObject(item);
          return {
            id: normalizeText(source.id),
            createdAt: normalizeText(source.createdAt),
            details: normalizeText(source.details),
            amount: coerceCardsListValue(source.amount),
            currency: normalizeText(source.currency),
            status: normalizeText(source.status),
          };
        })
      : [],
    topupMethods: topupRows,
    reviewItems,
  };
}

async function executeCardOpsAction(settings, cardId, action, payload = {}) {
  const normalizedAction = normalizeText(action).toLowerCase();
  switch (normalizedAction) {
    case 'refresh':
      return { ok: true, message: 'Refreshed card state' };
    case 'freeze':
      return freezeCard(settings, cardId);
    case 'unfreeze':
      return unfreezeCard(settings, cardId);
    case 'block':
      return blockCard(settings, cardId, payload.reason);
    case 'unblock':
      return unblockCard(settings, cardId);
    case 'delete':
      return deleteCard(settings, cardId);
    case 'update-name':
      return updateCardName(settings, cardId, payload.name);
    case 'update-3ds-phone':
      return updateCardOtpPhone(
        settings,
        cardId,
        payload.otpPhoneNumberDialCode,
        payload.otpPhoneNumberNumber,
      );
    default:
      throw new Error(`Unsupported card ops action: ${normalizedAction || 'unknown'}`);
  }
}

async function requestIssuanceCellRecompute(record, reason = '') {
  const source = asPlainObject(record);
  const sheetDocumentId = normalizeText(source.sheetDocumentId);
  const activeSheetId = normalizeText(source.activeSheetId);
  const rootCellId = normalizeText(source.rootCellId).toUpperCase();
  if (!sheetDocumentId || !activeSheetId || !rootCellId) return;

  try {
    await invokeMethodWithContext(
      SYSTEM_METHOD_CONTEXT,
      'sheets.computeGrid',
      sheetDocumentId,
      activeSheetId,
      {
        targetCellIds: [rootCellId],
        computeReason: reason || 'cards-issuance-status-update',
      },
    );
  } catch (error) {
    console.error(
      '[cards] failed to recompute issuance cell',
      {
        sheetDocumentId,
        activeSheetId,
        rootCellId,
        reason: reason || 'cards-issuance-status-update',
        error: error && error.message ? error.message : String(error),
      },
    );
  }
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

async function fetchCardBalance(settings, cardId) {
  return callCardsApi(
    settings,
    'GET',
    `/api/v1/cards/${encodeURIComponent(cardId)}/balance`,
  );
}

async function fetchCardPanReveal(settings, cardId) {
  return callCardsApi(settings, 'GET', `/api/v1/cards/${encodeURIComponent(cardId)}/pan`);
}

async function fetchCard3dsForwarding(settings, cardId) {
  return callCardsApi(
    settings,
    'GET',
    `/api/v1/cards/${encodeURIComponent(cardId)}/3ds-forwarding`,
  );
}

async function activateCard(settings, cardId, code) {
  return callCardsApi(
    settings,
    'POST',
    `/api/v1/cards/${encodeURIComponent(cardId)}/activate`,
    {
      body: { code: normalizeText(code) },
    },
  );
}

async function fetchActivationCode(settings, cardId) {
  return callCardsApi(
    settings,
    'GET',
    `/api/v1/cards/${encodeURIComponent(cardId)}/activation-code`,
  );
}

async function blockCard(settings, cardId, reason) {
  return callCardsApi(
    settings,
    'PUT',
    `/api/v1/cards/${encodeURIComponent(cardId)}/block`,
    {
      body: { reason: normalizeText(reason) || 'Blocked from MetaCells' },
    },
  );
}

async function unblockCard(settings, cardId) {
  return callCardsApi(
    settings,
    'PUT',
    `/api/v1/cards/${encodeURIComponent(cardId)}/unblock`,
  );
}

async function freezeCard(settings, cardId) {
  return callCardsApi(
    settings,
    'PUT',
    `/api/v1/cards/${encodeURIComponent(cardId)}/freeze`,
  );
}

async function unfreezeCard(settings, cardId) {
  return callCardsApi(
    settings,
    'PUT',
    `/api/v1/cards/${encodeURIComponent(cardId)}/unfreeze`,
  );
}

async function updateCardOtpPhone(
  settings,
  cardId,
  otpPhoneNumberDialCode,
  otpPhoneNumberNumber,
) {
  return callCardsApi(
    settings,
    'PUT',
    `/api/v1/cards/${encodeURIComponent(cardId)}/phone`,
    {
      body: {
        otpPhoneNumberDialCode: normalizeDigits(otpPhoneNumberDialCode),
        otpPhoneNumberNumber: normalizeDigits(otpPhoneNumberNumber),
      },
    },
  );
}

async function updateCardName(settings, cardId, name) {
  return callCardsApi(
    settings,
    'PATCH',
    `/api/v1/cards/${encodeURIComponent(cardId)}`,
    {
      body: { name: normalizeText(name) },
    },
  );
}

async function deleteCard(settings, cardId) {
  return callCardsApi(
    settings,
    'DELETE',
    `/api/v1/cards/${encodeURIComponent(cardId)}`,
  );
}

async function updateCardPin(settings, cardId, pin) {
  return callCardsApi(
    settings,
    'PUT',
    `/api/v1/cards/${encodeURIComponent(cardId)}/pin`,
    {
      body: { pin: normalizeDigits(pin) },
    },
  );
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

  if (Number(settings && settings.defaultUserId)) {
    return {
      user: { id: Number(settings.defaultUserId) },
      otp: resolveOtpValues(settings, {}, record),
    };
  }

  const users = await listUsers(settings);
  const user = matchUser(users, cardName, settings.defaultUserId);
  if (!user) {
    throw new Error(
      'CARDS channel requires Default user ID. MetaCells uses that userId for issuance and uses CARD() argument as the card name.',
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
  const invocationKind = normalizeText(source.kind || 'issue').toLowerCase();
  if (invocationKind === 'list') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const cards = await listCards(settings, {
      type: 'VIRTUAL',
      sortBy: 'createdAt',
      sortOrder: 'desc',
      limit: 100,
    });
    const matrix = buildCardsListMatrix(cards);
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: 'Cards',
      spillMatrix: matrix,
      record: null,
    };
  }

  if (invocationKind === 'details') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const cardId = normalizeText(source.cardId);
    if (!cardId) {
      return {
        pending: false,
        state: 'error',
        error: 'CARD_DETAILS requires a card ID',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const card = await fetchCardDetails(settings, cardId);
    const matrix = buildCardDetailsMatrix(card);
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: 'Card details',
      spillMatrix: matrix,
      record: null,
    };
  }

  if (invocationKind === 'pan') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const cardId = normalizeText(source.cardId);
    if (!cardId) {
      return {
        pending: false,
        state: 'error',
        error: 'CARD_PAN requires a card ID',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const payload = await fetchCardPanReveal(settings, cardId);
    const accessUrl = normalizeText(
      payload && (payload.accessUrl || payload.url || payload.revealUrl),
    );
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: accessUrl ? `[Open PAN URL](${accessUrl})` : '',
      record: null,
    };
  }

  if (invocationKind === 'reveal') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const cardId = normalizeText(source.cardId);
    if (!cardId) {
      return {
        pending: false,
        state: 'error',
        error: 'CARD_REVEAL requires a card ID',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const previewUrl = buildGenericCardPanPreviewPageUrl(settings, cardId, '/cards');
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: `[Reveal PAN](${previewUrl})`,
      record: null,
    };
  }

  if (invocationKind === 'ops') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const cardId = normalizeText(source.cardId);
    if (!cardId) {
      return {
        pending: false,
        state: 'error',
        error: 'CARD_OPS requires a card ID',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const opsUrl = buildGenericCardOpsPageUrl(settings, cardId, '/cards');
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: `[Open card ops](${opsUrl})`,
      record: null,
    };
  }

  if (invocationKind === 'transactions') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const cardId = normalizeText(source.cardId);
    if (!cardId) {
      return {
        pending: false,
        state: 'error',
        error: 'TRANSACTIONS requires a card ID',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const payload = await fetchCardTransactions(settings, cardId);
    const matrix = buildTransactionsMatrix(payload);
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: 'Transactions',
      spillMatrix: matrix,
      record: null,
    };
  }

  if (invocationKind === 'user-cards') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const userLookup = normalizeText(source.userLookup);
    if (!userLookup) {
      return {
        pending: false,
        state: 'error',
        error: 'USER_CARDS requires a user name, email, or ID',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const cards = await listCards(settings, {
      type: 'VIRTUAL',
      sortBy: 'createdAt',
      sortOrder: 'desc',
      limit: 100,
    });
    const filteredCards = findCardsByUser(cards, userLookup);
    const matrix = buildCardsListMatrix(filteredCards);
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: 'User cards',
      spillMatrix: matrix,
      record: null,
    };
  }

  if (invocationKind === 'card-status') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const cardId = normalizeText(source.cardId);
    if (!cardId) {
      return {
        pending: false,
        state: 'error',
        error: 'CARD_STATUS requires a card ID',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const card = await fetchCardDetails(settings, cardId);
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: 'Card status',
      spillMatrix: buildCardStatusMatrix(card),
      record: null,
    };
  }

  if (invocationKind === 'card-balance') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const cardId = normalizeText(source.cardId);
    if (!cardId) {
      return {
        pending: false,
        state: 'error',
        error: 'CARD_BALANCE requires a card ID',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const payload = await fetchCardBalance(settings, cardId);
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: 'Card balance',
      spillMatrix: buildCardBalanceMatrix(payload),
      record: null,
    };
  }

  if (invocationKind === 'card-3ds-status') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const cardId = normalizeText(source.cardId);
    if (!cardId) {
      return {
        pending: false,
        state: 'error',
        error: 'CARD_3DS_STATUS requires a card ID',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const payload = await fetchCard3dsForwarding(settings, cardId);
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: '3DS status',
      spillMatrix: buildCard3dsStatusMatrix(payload),
      record: null,
    };
  }

  if (invocationKind === 'card-limits') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const cardId = normalizeText(source.cardId);
    if (!cardId) {
      return {
        pending: false,
        state: 'error',
        error: 'CARD_LIMITS requires a card ID',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const card = await fetchCardDetails(settings, cardId);
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: 'Card limits',
      spillMatrix: buildCardLimitsMatrix(card),
      record: null,
    };
  }

  if (invocationKind === 'activation-code') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const cardId = normalizeText(source.cardId);
    if (!cardId) {
      return {
        pending: false,
        state: 'error',
        error: 'ACTIVATION_CODE requires a card ID',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const payload = await fetchActivationCode(settings, cardId);
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: 'Activation code',
      spillMatrix: buildActivationCodeMatrix(payload),
      record: null,
    };
  }

  if (invocationKind === 'kyc-status') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const userId = Number(source.userId) || 0;
    if (!userId) {
      return {
        pending: false,
        state: 'error',
        error: 'KYC_STATUS requires a user ID',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const payload = await fetchKycStatus(settings, userId);
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: 'KYC status',
      spillMatrix: buildKycStatusMatrix(payload, userId),
      record: null,
    };
  }

  if (invocationKind === 'transaction-summary') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const cardId = normalizeText(source.cardId);
    const period = normalizeText(source.period || 'all');
    if (!cardId) {
      return {
        pending: false,
        state: 'error',
        error: 'TRANSACTION_SUMMARY requires a card ID',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const payload = await fetchCardTransactions(settings, cardId);
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: 'Transaction summary',
      spillMatrix: buildTransactionSummaryMatrix(payload, period),
      record: null,
    };
  }

  if (invocationKind === 'account-holder') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const holders = await listAccountHolders(settings, {});
    const holder = holders[0] || {};
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: 'Account holder',
      spillMatrix: buildAccountHolderMatrix(holder),
      record: null,
    };
  }

  if (invocationKind === 'activate-card') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const cardId = normalizeText(source.cardId);
    const code = normalizeText(source.code);
    if (!cardId || !code) {
      return {
        pending: false,
        state: 'error',
        error: 'ACTIVATE_CARD requires card ID and activation code',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const payload = await activateCard(settings, cardId, code);
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: 'Card activated',
      spillMatrix: buildActionResultMatrix(payload, 'Card activated'),
      record: null,
    };
  }

  if (invocationKind === 'block-card') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const cardId = normalizeText(source.cardId);
    const reason = normalizeText(source.reason);
    if (!cardId) {
      return {
        pending: false,
        state: 'error',
        error: 'BLOCK_CARD requires a card ID',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const payload = await blockCard(settings, cardId, reason);
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: 'Card blocked',
      spillMatrix: buildActionResultMatrix(payload, 'Card blocked'),
      record: null,
    };
  }

  if (invocationKind === 'unblock-card') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const cardId = normalizeText(source.cardId);
    if (!cardId) {
      return {
        pending: false,
        state: 'error',
        error: 'UNBLOCK_CARD requires a card ID',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const payload = await unblockCard(settings, cardId);
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: 'Card unblocked',
      spillMatrix: buildActionResultMatrix(payload, 'Card unblocked'),
      record: null,
    };
  }

  if (invocationKind === 'freeze-card') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const cardId = normalizeText(source.cardId);
    if (!cardId) {
      return {
        pending: false,
        state: 'error',
        error: 'FREEZE_CARD requires a card ID',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const payload = await freezeCard(settings, cardId);
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: 'Card frozen',
      spillMatrix: buildActionResultMatrix(payload, 'Card frozen'),
      record: null,
    };
  }

  if (invocationKind === 'unfreeze-card') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const cardId = normalizeText(source.cardId);
    if (!cardId) {
      return {
        pending: false,
        state: 'error',
        error: 'UNFREEZE_CARD requires a card ID',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const payload = await unfreezeCard(settings, cardId);
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: 'Card unfrozen',
      spillMatrix: buildActionResultMatrix(payload, 'Card unfrozen'),
      record: null,
    };
  }

  if (invocationKind === 'update-3ds-phone') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const cardId = normalizeText(source.cardId);
    const dialCode = normalizeText(source.otpPhoneNumberDialCode);
    const phoneNumber = normalizeText(source.otpPhoneNumberNumber);
    if (!cardId || !dialCode || !phoneNumber) {
      return {
        pending: false,
        state: 'error',
        error: 'UPDATE_3DS_PHONE requires card ID, dial code, and phone number',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const payload = await updateCardOtpPhone(
      settings,
      cardId,
      dialCode,
      phoneNumber,
    );
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: '3DS phone updated',
      spillMatrix: buildActionResultMatrix(payload, '3DS phone updated'),
      record: null,
    };
  }

  if (invocationKind === 'update-card-name') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const cardId = normalizeText(source.cardId);
    const name = normalizeText(source.name);
    if (!cardId || !name) {
      return {
        pending: false,
        state: 'error',
        error: 'UPDATE_CARD_NAME requires card ID and name',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const payload = await updateCardName(settings, cardId, name);
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: 'Card updated',
      spillMatrix: buildActionResultMatrix(payload, 'Card updated'),
      record: null,
    };
  }

  if (invocationKind === 'delete-card') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const cardId = normalizeText(source.cardId);
    if (!cardId) {
      return {
        pending: false,
        state: 'error',
        error: 'DELETE_CARD requires a card ID',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const payload = await deleteCard(settings, cardId);
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: 'Card deleted',
      spillMatrix: buildActionResultMatrix(payload, 'Card deleted'),
      record: null,
    };
  }

  if (invocationKind === 'update-card-pin') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const cardId = normalizeText(source.cardId);
    const pin = normalizeText(source.pin);
    if (!cardId || !pin) {
      return {
        pending: false,
        state: 'error',
        error: 'UPDATE_CARD_PIN requires card ID and PIN',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const payload = await updateCardPin(settings, cardId, pin);
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: 'Card PIN updated',
      spillMatrix: buildActionResultMatrix(payload, 'Card PIN updated'),
      record: null,
    };
  }

  if (invocationKind === 'pending-review') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const days = Math.max(1, Math.min(90, Number(source.days) || 30));
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const items = await listPendingReviewEvents({ days, limit: 200 });
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: 'Pending review',
      spillMatrix: buildPendingReviewMatrix(items, buildGenericCardReviewPageUrl(settings, '/cards')),
      record: null,
    };
  }

  if (invocationKind === 'topup-currencies') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const currencies = await listCryptoCurrencies(settings);
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: 'Top-up currencies',
      spillMatrix: buildTopUpCurrenciesMatrix(currencies),
      record: null,
    };
  }

  if (invocationKind === 'topup-details') {
    const preferredChannelLabel = normalizeText(source.channelLabel || 'cards');
    const cardId = normalizeText(source.cardId);
    if (!cardId) {
      return {
        pending: false,
        state: 'error',
        error: 'TOPUP_DETAILS requires a card ID',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const { settings } = await resolveCardsChannelContext(preferredChannelLabel);
    const userId = Number(settings.defaultUserId) || 0;
    if (!userId) {
      return {
        pending: false,
        state: 'error',
        error: 'TOPUP_DETAILS requires Default user ID in the active CARDS environment settings',
        computedValue: '#ERROR',
        displayValue: '#ERROR',
        record: null,
      };
    }
    const currencies = await listCryptoCurrencies(settings);
    const rows = [];
    for (let index = 0; index < currencies.length; index += 1) {
      const currency = currencies[index];
      const currencyId = normalizeText(currency && currency.id);
      if (!currencyId) continue;
      try {
        const details = await fetchTopUpDetails(settings, {
          cardId,
          currencyId,
          userId,
        });
        rows.push(normalizeTopUpDetailsRow(currency, details));
      } catch (error) {
        rows.push([
          coerceCardsListValue(currencyId),
          coerceCardsListValue(
            [
              firstNonEmpty(currency && currency.symbol, currency && currency.code),
              currency && currency.network,
              currency && currency.standard,
            ]
              .filter(Boolean)
              .join(' | '),
          ),
          coerceCardsListValue(currency && currency.minimumAmount),
          '',
          '',
          '',
          coerceCardsListValue(
            firstNonEmpty(error && error.message, error, 'Top-up details unavailable'),
          ),
        ]);
      }
    }
    const matrix = buildTopUpDetailsMatrix(rows);
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: 'Top-up details',
      spillMatrix: matrix,
      record: null,
    };
  }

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
  if (Object.prototype.hasOwnProperty.call(output, 'spillMatrix')) {
    target.spillMatrix = Array.isArray(output.spillMatrix) ? output.spillMatrix : [];
  }
  if (output.pending) {
    target.channelFormulaInvocation = {
      pending: true,
      connectorId: CARDS_CONNECTOR_ID,
      kind: normalizeText(output.kind || (output.record ? 'issue' : 'list')) || 'issue',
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
  await requestIssuanceCellRecompute(record, 'cards-kyc-status-refresh');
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
  await requestIssuanceCellRecompute(record, 'cards-kyc-token-refresh');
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
  const genericPagesMiddleware = createGenericCardProviderPagesMiddleware({
    basePath: '/cards',
    async resolveRevealUrl({ cardId }) {
      const { settings } = await resolveCardsChannelContext('cards');
      const payload = await fetchCardPanReveal(settings, cardId);
      return normalizeText(payload && (payload.accessUrl || payload.url || payload.revealUrl));
    },
    async resolveOpsState({ cardId }) {
      const { settings } = await resolveCardsChannelContext('cards');
      return buildCardOpsState(settings, cardId);
    },
    async executeOpsAction({ cardId, action, payload }) {
      const { settings } = await resolveCardsChannelContext('cards');
      return executeCardOpsAction(settings, cardId, action, payload);
    },
    async listReviewItems({ days }) {
      const items = await listPendingReviewEvents({ days, limit: 200 });
      return items.map((item) => normalizeReviewQueueItem(item));
    },
  });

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

    let delegated = false;
    await genericPagesMiddleware(req, res, () => {
      delegated = true;
    });
    if (!delegated) return;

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
      (async () => {
        try {
          if (!currentToken) {
            currentToken = await loadToken();
          }
          await mountWebSdk(currentToken);
        } catch (error) {
          document.getElementById('errorText').textContent =
            error && error.message ? error.message : String(error);
        }
      })();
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
