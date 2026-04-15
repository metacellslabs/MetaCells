import {
  buildGenericCardOpsPageUrl,
  createGenericCardProviderPagesMiddleware,
} from '../card-provider/pages.js';
import crypto from 'node:crypto';
import {
  getPublicAppBaseUrl,
  INTERNAL_URL_PARSE_BASE,
} from '../../../../../lib/service-defaults.js';
import {
  AppSettings,
  DEFAULT_SETTINGS_ID,
  ensureDefaultSettings,
} from '../../../settings/index.js';
import { normalizeChannelLabel } from '../../mentioning.js';

const WISE_CONNECTOR_ID = 'wise-cards';
const DEFAULT_PUBLIC_BASE_URL = getPublicAppBaseUrl();
const DEFAULT_SANDBOX_API_BASE_URL = 'https://api.sandbox.transferwise.tech';
const DEFAULT_PROD_API_BASE_URL = 'https://api.wise.com';
const DEFAULT_SANDBOX_TWCARD_API_BASE_URL = 'https://twcard.wise-sandbox.com';
const DEFAULT_PROD_TWCARD_API_BASE_URL = 'https://twcard.wise.com';

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function firstNonEmpty(...values) {
  for (let index = 0; index < values.length; index += 1) {
    const text = normalizeText(values[index]);
    if (text) return text;
  }
  return '';
}

function coerceValue(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

function normalizeSettings(settings) {
  const source = asPlainObject(settings);
  const environment = normalizeText(source.environment).toLowerCase() === 'prod'
    ? 'prod'
    : 'sandbox';
  const envPrefix = environment === 'prod' ? 'prod' : 'sandbox';
  return {
    environment,
    apiBaseUrl:
      normalizeText(source[`${envPrefix}ApiBaseUrl`]).replace(/\/+$/, '') ||
      (environment === 'prod' ? DEFAULT_PROD_API_BASE_URL : DEFAULT_SANDBOX_API_BASE_URL),
    apiToken:
      normalizeText(source[`${envPrefix}ApiToken`]) ||
      normalizeText(source[`${envPrefix}ApiKey`]) ||
      normalizeText(source.apiToken) ||
      normalizeText(source.apiKey),
    defaultProfileId:
      Number(source[`${envPrefix}DefaultProfileId`]) ||
      Number(source.defaultProfileId) ||
      0,
    twcardApiBaseUrl:
      normalizeText(source[`${envPrefix}TwcardApiBaseUrl`]).replace(/\/+$/, '') ||
      normalizeText(source.twcardApiBaseUrl).replace(/\/+$/, '') ||
      (environment === 'prod' ? DEFAULT_PROD_TWCARD_API_BASE_URL : DEFAULT_SANDBOX_TWCARD_API_BASE_URL),
    publicBaseUrl:
      normalizeText(source.publicBaseUrl).replace(/\/+$/, '') ||
      DEFAULT_PUBLIC_BASE_URL,
  };
}

function buildUrl(apiBaseUrl, apiPath, query = {}) {
  const url = new URL(apiBaseUrl);
  url.pathname = `/${normalizeText(apiPath).replace(/^\/+/, '')}`;
  Object.keys(query || {}).forEach((key) => {
    const value = query[key];
    if (value == null || value === '') return;
    url.searchParams.set(key, String(value));
  });
  return url.toString();
}

async function callWiseApi(settingsInput, method, apiPath, { query, body, headers } = {}) {
  const settings = normalizeSettings(settingsInput);
  if (!settings.apiBaseUrl) throw new Error('WISE_CARDS API base URL is required');
  if (!settings.apiToken) throw new Error('WISE_CARDS API token is required');

  const response = await fetch(buildUrl(settings.apiBaseUrl, apiPath, query), {
    method: String(method || 'GET').toUpperCase(),
    headers: {
      Authorization: `Bearer ${settings.apiToken}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(headers || {}),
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
        payload && payload.errorMessage,
        text,
        response.statusText,
        'WISE_CARDS API request failed',
      ),
    );
  }

  return payload;
}

async function callWiseTwcardApi(settingsInput, method, apiPath, { body, headers } = {}) {
  const settings = normalizeSettings(settingsInput);
  if (!settings.twcardApiBaseUrl) throw new Error('WISE_CARDS twcard API base URL is required');
  if (!settings.apiToken) throw new Error('WISE_CARDS API token is required');

  const response = await fetch(buildUrl(settings.twcardApiBaseUrl, apiPath), {
    method: String(method || 'GET').toUpperCase(),
    headers: {
      Authorization: `Bearer ${settings.apiToken}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(headers || {}),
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
        payload && payload.errorMessage,
        text,
        response.statusText,
        'WISE_CARDS twcard API request failed',
      ),
    );
  }

  return payload;
}

async function loadWiseChannels() {
  await ensureDefaultSettings();
  const settingsDoc = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
  return Array.isArray(settingsDoc && settingsDoc.communicationChannels)
    ? settingsDoc.communicationChannels.filter(
        (channel) =>
          channel &&
          channel.enabled !== false &&
          String(channel.connectorId || channel.type || '') === WISE_CONNECTOR_ID,
      )
    : [];
}

async function findConfiguredWiseChannel(preferredLabel = '') {
  const channels = await loadWiseChannels();
  const normalizedPreferred = normalizeChannelLabel(preferredLabel);
  if (normalizedPreferred) {
    const matched = channels.find(
      (channel) => normalizeChannelLabel(channel.label) === normalizedPreferred,
    );
    if (matched) return matched;
  }
  return channels[0] || null;
}

async function resolveWiseChannelContext(preferredLabel = '') {
  const channel = await findConfiguredWiseChannel(preferredLabel);
  if (!channel) throw new Error('No enabled WISE_CARDS channel is configured');
  return {
    channel,
    settings: normalizeSettings(channel.settings),
    channelLabel: normalizeChannelLabel(channel.label) || 'wise-cards',
  };
}

function resolveProfileId(source, settings) {
  const explicit = Number(source && source.profileId) || 0;
  const fromSettings = Number(settings && settings.defaultProfileId) || 0;
  const profileId = explicit || fromSettings;
  if (!profileId) {
    throw new Error(
      'Wise profileId is required. Pass it to the formula or configure Default profile ID in WISE_CARDS channel settings',
    );
  }
  return profileId;
}

async function listProfiles(settings) {
  const payload = await callWiseApi(settings, 'GET', '/v2/profiles');
  return Array.isArray(payload) ? payload : [];
}

async function listCards(settings, profileId) {
  const payload = await callWiseApi(
    settings,
    'GET',
    `/v3/spend/profiles/${encodeURIComponent(profileId)}/cards`,
    { query: { pageSize: 100, pageNumber: 1 } },
  );
  return Array.isArray(payload && payload.cards) ? payload.cards : [];
}

async function fetchCardDetails(settings, profileId, cardToken) {
  return callWiseApi(
    settings,
    'GET',
    `/v3/spend/profiles/${encodeURIComponent(profileId)}/cards/${encodeURIComponent(cardToken)}`,
  );
}

async function listCardTransactions(settings, profileId, cardToken) {
  const payload = await callWiseApi(
    settings,
    'GET',
    `/v4/spend/profiles/${encodeURIComponent(profileId)}/cards/${encodeURIComponent(cardToken)}/transactions`,
  );
  return Array.isArray(payload && payload.transactions)
    ? payload.transactions
    : Array.isArray(payload)
      ? payload
      : [];
}

async function fetchCardPermissions(settings, profileId, cardToken) {
  return callWiseApi(
    settings,
    'GET',
    `/v3/spend/profiles/${encodeURIComponent(profileId)}/cards/${encodeURIComponent(cardToken)}/spending-permissions`,
  );
}

async function updateCardPermissions(settings, profileId, cardToken, permissions) {
  return callWiseApi(
    settings,
    'PATCH',
    `/v3/spend/profiles/${encodeURIComponent(profileId)}/cards/${encodeURIComponent(cardToken)}/spending-permissions`,
    { body: { permissions } },
  );
}

async function listCardPrograms(settings, profileId) {
  const payload = await callWiseApi(
    settings,
    'GET',
    `/v3/spend/profiles/${encodeURIComponent(profileId)}/card-orders/availability`,
  );
  return Array.isArray(payload && payload.cardPrograms)
    ? payload.cardPrograms
    : Array.isArray(payload && payload.availableCardPrograms)
      ? payload.availableCardPrograms
      : Array.isArray(payload && payload.programs)
        ? payload.programs
        : [];
}

async function listCardOrders(settings, profileId) {
  const payload = await callWiseApi(
    settings,
    'GET',
    `/v3/spend/profiles/${encodeURIComponent(profileId)}/card-orders`,
    { query: { pageSize: 100, pageNumber: 1 } },
  );
  return Array.isArray(payload && payload.cardOrders)
    ? payload.cardOrders
    : Array.isArray(payload && payload.items)
      ? payload.items
      : [];
}

async function fetchCardOrder(settings, profileId, cardOrderId) {
  return callWiseApi(
    settings,
    'GET',
    `/v3/spend/profiles/${encodeURIComponent(profileId)}/card-orders/${encodeURIComponent(cardOrderId)}`,
  );
}

async function fetchCardOrderRequirements(settings, profileId, cardOrderId) {
  return callWiseApi(
    settings,
    'GET',
    `/v3/spend/profiles/${encodeURIComponent(profileId)}/card-orders/${encodeURIComponent(cardOrderId)}/requirements`,
  );
}

async function createCardOrder(settings, profileId, payload) {
  return callWiseApi(
    settings,
    'POST',
    `/v3/spend/profiles/${encodeURIComponent(profileId)}/card-orders`,
    {
      headers: {
        'X-idempotence-uuid': crypto.randomUUID(),
      },
      body: payload,
    },
  );
}

async function updateCardOrderStatus(settings, profileId, cardOrderId, status) {
  return callWiseApi(
    settings,
    'PUT',
    `/v3/spend/profiles/${encodeURIComponent(profileId)}/card-orders/${encodeURIComponent(cardOrderId)}/status`,
    { body: { status: normalizeText(status).toUpperCase() } },
  );
}

async function fetchCardProductionStatus(settings, profileId, cardToken) {
  return callWiseApi(
    settings,
    'GET',
    `/v3/spend/profiles/${encodeURIComponent(profileId)}/cards/${encodeURIComponent(cardToken)}/production`,
  );
}

async function produceCard(settings, profileId, cardToken, kioskId) {
  return callWiseApi(
    settings,
    'PUT',
    `/v3/spend/profiles/${encodeURIComponent(profileId)}/cards/${encodeURIComponent(cardToken)}/production`,
    { body: { kioskId: normalizeText(kioskId) } },
  );
}

async function fetchWiseRsaKey(settings) {
  return callWiseTwcardApi(settings, 'GET', '/twcard-data/v1/clientSideEncryption/fetchEncryptingKey');
}

async function fetchSensitiveCardDetails(settings, cardToken, encryptedPayload, keyVersion = 1) {
  return callWiseTwcardApi(
    settings,
    'POST',
    '/twcard-data/v1/sensitive-card-data/details',
    {
      headers: {
        'x-tw-twcard-card-token': normalizeText(cardToken),
      },
      body: {
        keyVersion: Number(keyVersion) || 1,
        encryptedPayload: normalizeText(encryptedPayload),
      },
    },
  );
}

async function fetchSensitiveCardPin(settings, cardToken, encryptedPayload, keyVersion = 1) {
  return callWiseTwcardApi(
    settings,
    'POST',
    '/twcard-data/v1/sensitive-card-data/pin',
    {
      headers: {
        'x-tw-twcard-card-token': normalizeText(cardToken),
      },
      body: {
        keyVersion: Number(keyVersion) || 1,
        encryptedPayload: normalizeText(encryptedPayload),
      },
    },
  );
}

function parseJsonInput(text, label) {
  const normalized = normalizeText(text);
  if (!normalized) throw new Error(`${label} JSON is required`);
  try {
    const parsed = JSON.parse(normalized);
    if (!parsed || typeof parsed !== 'object') {
      throw new Error(`${label} must be a JSON object or array`);
    }
    return parsed;
  } catch (error) {
    throw new Error(`${label} must be valid JSON: ${error && error.message ? error.message : error}`);
  }
}

async function updateCardStatus(settings, profileId, cardToken, status) {
  return callWiseApi(
    settings,
    'PUT',
    `/v3/spend/profiles/${encodeURIComponent(profileId)}/cards/${encodeURIComponent(cardToken)}/status`,
    { body: { status: normalizeText(status).toUpperCase() } },
  );
}

function makeResult(displayValue, spillMatrix) {
  return {
    pending: false,
    state: 'resolved',
    error: '',
    computedValue: '',
    displayValue,
    spillMatrix,
    record: null,
  };
}

function makeError(message) {
  return {
    pending: false,
    state: 'error',
    error: normalizeText(message),
    computedValue: '#ERROR',
    displayValue: '#ERROR',
    record: null,
  };
}

function buildCardRows(cards) {
  const items = Array.isArray(cards) ? cards : [];
  return [['Card token', 'Holder', 'Card data', 'Status']].concat(
    items.map((card) => {
      const source = asPlainObject(card);
      const status = asPlainObject(source.status);
      const label = firstNonEmpty(
        source.nameOnCard,
        source.embossedName,
        source.displayName,
        source.label,
      );
      const details = [
        label,
        firstNonEmpty(source.lastFourDigits, source.lastFour),
        firstNonEmpty(source.cardType, source.type),
        firstNonEmpty(source.cardDesign, source.scheme),
      ]
        .filter(Boolean)
        .join(' | ');
      return [
        coerceValue(firstNonEmpty(source.token, source.id)),
        coerceValue(firstNonEmpty(source.cardHolderName, source.cardholderName, source.cardholder && source.cardholder.name)),
        coerceValue(details),
        coerceValue(firstNonEmpty(status.value, status.name, source.status)),
      ];
    }),
  );
}

function buildFieldValueMatrix(rows) {
  return [['Field', 'Value']].concat(rows).filter(
    (row) => row[0] === 'Field' || String(row[1] || '').trim() !== '',
  );
}

function buildCardDetailsMatrix(card) {
  const source = asPlainObject(card);
  const status = asPlainObject(source.status);
  const cardholder = asPlainObject(source.cardholder);
  return buildFieldValueMatrix([
    ['Card token', coerceValue(firstNonEmpty(source.token, source.id))],
    ['Profile ID', coerceValue(source.profileId)],
    ['Holder', coerceValue(firstNonEmpty(source.cardHolderName, cardholder.name))],
    ['Label', coerceValue(firstNonEmpty(source.nameOnCard, source.embossedName, source.displayName))],
    ['Status', coerceValue(firstNonEmpty(status.value, status.name, source.status))],
    ['Type', coerceValue(firstNonEmpty(source.cardType, source.type))],
    ['Scheme', coerceValue(source.scheme)],
    ['Last4', coerceValue(firstNonEmpty(source.lastFourDigits, source.lastFour))],
    ['Expiry month', coerceValue(source.expiryMonth)],
    ['Expiry year', coerceValue(source.expiryYear)],
    ['Created at', coerceValue(source.createdAt)],
    ['Updated at', coerceValue(source.updatedAt)],
  ]);
}

function buildCardStatusMatrix(card) {
  const source = asPlainObject(card);
  const status = asPlainObject(source.status);
  return buildFieldValueMatrix([
    ['Card token', coerceValue(firstNonEmpty(source.token, source.id))],
    ['Status', coerceValue(firstNonEmpty(status.value, status.name, source.status))],
    ['Status reason', coerceValue(firstNonEmpty(status.reason, source.statusReason))],
    ['Type', coerceValue(firstNonEmpty(source.cardType, source.type))],
    ['Last4', coerceValue(firstNonEmpty(source.lastFourDigits, source.lastFour))],
  ]);
}

function buildPermissionMatrix(payload) {
  const items = Array.isArray(payload && payload.permissions) ? payload.permissions : [];
  return [['Permission', 'Enabled', 'Reason']].concat(
    items.map((item) => {
      const source = asPlainObject(item);
      return [
        coerceValue(source.type),
        coerceValue(source.isEnabled),
        coerceValue(firstNonEmpty(source.reason, source.message)),
      ];
    }),
  );
}

function buildProgramsMatrix(programs) {
  const items = Array.isArray(programs) ? programs : [];
  return [['Program', 'Scheme', 'Country', 'Type', 'Virtual', 'Physical']].concat(
    items.map((item) => {
      const source = asPlainObject(item);
      return [
        coerceValue(source.name),
        coerceValue(source.scheme),
        coerceValue(firstNonEmpty(source.country, source.issuingCountry)),
        coerceValue(firstNonEmpty(source.productType, source.type)),
        coerceValue(source.virtualCardEnabled),
        coerceValue(source.physicalCardEnabled),
      ];
    }),
  );
}

function buildOrdersMatrix(orders) {
  const items = Array.isArray(orders) ? orders : [];
  return [['Order ID', 'Program', 'Status', 'Card token', 'Type', 'Created at']].concat(
    items.map((item) => {
      const source = asPlainObject(item);
      const cardProgram = asPlainObject(source.cardProgram);
      return [
        coerceValue(source.id),
        coerceValue(firstNonEmpty(cardProgram.name, source.cardProgramName)),
        coerceValue(source.status),
        coerceValue(firstNonEmpty(source.cardToken, source.token)),
        coerceValue(firstNonEmpty(source.cardType, source.type)),
        coerceValue(source.createdAt),
      ];
    }),
  );
}

function buildOrderDetailsMatrix(order) {
  const source = asPlainObject(order);
  const cardProgram = asPlainObject(source.cardProgram);
  return buildFieldValueMatrix([
    ['Order ID', coerceValue(source.id)],
    ['Profile ID', coerceValue(source.profileId)],
    ['Status', coerceValue(source.status)],
    ['Card token', coerceValue(firstNonEmpty(source.cardToken, source.token))],
    ['Card type', coerceValue(firstNonEmpty(source.cardType, source.type))],
    ['Program', coerceValue(cardProgram.name)],
    ['Scheme', coerceValue(cardProgram.scheme)],
    ['Issuing country', coerceValue(firstNonEmpty(cardProgram.issuingCountry, cardProgram.country))],
    ['Created at', coerceValue(source.createdAt)],
    ['Updated at', coerceValue(source.updatedAt)],
  ]);
}

function buildOrderRequirementsMatrix(payload) {
  const items = Array.isArray(payload && payload.requirements)
    ? payload.requirements
    : Array.isArray(payload)
      ? payload
      : [];
  return [['Requirement', 'Status', 'Type', 'Details']].concat(
    items.map((item) => {
      const source = asPlainObject(item);
      return [
        coerceValue(firstNonEmpty(source.key, source.name, source.id)),
        coerceValue(source.status),
        coerceValue(source.type),
        coerceValue(firstNonEmpty(source.details, source.message)),
      ];
    }),
  );
}

function buildTransactionsMatrix(transactions) {
  const items = Array.isArray(transactions) ? transactions : [];
  return [['Transaction ID', 'Created At', 'Merchant / Details', 'Amount', 'Currency', 'State']].concat(
    items.map((item) => {
      const source = asPlainObject(item);
      const amount = asPlainObject(source.amount);
      const merchant = asPlainObject(source.merchant);
      return [
        coerceValue(source.id),
        coerceValue(firstNonEmpty(source.createdAt, source.date)),
        coerceValue(firstNonEmpty(merchant.name, source.description, source.type)),
        coerceValue(firstNonEmpty(amount.value, source.amount)),
        coerceValue(firstNonEmpty(amount.currency, source.currency)),
        coerceValue(firstNonEmpty(source.state, source.status)),
      ];
    }),
  );
}

function buildRsaKeyMatrix(payload) {
  const source = asPlainObject(payload);
  return buildFieldValueMatrix([
    ['Key version', coerceValue(source.version)],
    ['RSA key', coerceValue(source.key)],
  ]);
}

function buildProductionMatrix(payload) {
  const source = asPlainObject(payload);
  return buildFieldValueMatrix([
    ['Status', coerceValue(source.status)],
    ['Kiosk ID', coerceValue(source.kioskId)],
    ['Occurred at', coerceValue(source.occurredAt)],
    ['Error code', coerceValue(source.errorCode)],
    ['Error message', coerceValue(firstNonEmpty(source.errorMessage, source.message))],
  ]);
}

async function buildOpsState(settings, profileId, cardToken) {
  const [details, permissions, transactions] = await Promise.all([
    fetchCardDetails(settings, profileId, cardToken),
    fetchCardPermissions(settings, profileId, cardToken).catch((error) => ({
      error: firstNonEmpty(error && error.message, error, 'Failed to load permissions'),
      permissions: [],
    })),
    listCardTransactions(settings, profileId, cardToken).catch(() => []),
  ]);
  const permissionsPayload = asPlainObject(permissions);
  return {
    cardId: normalizeText(cardToken),
    details: {
      ...asPlainObject(details),
      limits: '',
    },
    balance: {
      balance: '',
      currency: '',
      updatedAt: '',
      error: '',
    },
    forwarding: {
      status: Array.isArray(permissionsPayload.permissions)
        ? `${permissionsPayload.permissions.length} permissions`
        : '',
      otpPhoneNumberDialCode: '',
      otpPhoneNumberNumber: '',
      error: normalizeText(permissionsPayload.error),
    },
    reviewItems: [],
    transactions: Array.isArray(transactions)
      ? transactions.slice(0, 20).map((item) => {
          const source = asPlainObject(item);
          const amount = asPlainObject(source.amount);
          const merchant = asPlainObject(source.merchant);
          return {
            id: normalizeText(source.id),
            createdAt: normalizeText(firstNonEmpty(source.createdAt, source.date)),
            details: normalizeText(firstNonEmpty(merchant.name, source.description, source.type)),
            amount: coerceValue(firstNonEmpty(amount.value, source.amount)),
            currency: normalizeText(firstNonEmpty(amount.currency, source.currency)),
            status: normalizeText(firstNonEmpty(source.state, source.status)),
          };
        })
      : [],
    topupMethods: [],
  };
}

function buildActionResultMatrix(payload, fallbackMessage = '') {
  const source = asPlainObject(payload);
  const status = asPlainObject(source.status);
  return buildFieldValueMatrix([
    ['Card token', coerceValue(firstNonEmpty(source.token, source.id))],
    ['Status', coerceValue(firstNonEmpty(status.value, status.name, source.status))],
    ['Message', coerceValue(firstNonEmpty(source.message, fallbackMessage))],
  ]);
}

export async function testWiseConnection(settingsInput) {
  const settings = normalizeSettings(settingsInput);
  if (Number(settings.defaultProfileId) > 0) {
    const programs = await listCardPrograms(settings, settings.defaultProfileId);
    return {
      ok: true,
      message: `Connected to Wise${programs.length ? ` (${programs.length} card programs visible)` : ''}`,
    };
  }
  const profiles = await listProfiles(settings);
  return {
    ok: true,
    message: `Connected to Wise${profiles.length ? ` (${profiles.length} profiles visible)` : ''}`,
  };
}

export async function resolveWiseCardsFormulaInvocation(input) {
  const source = asPlainObject(input);
  const kind = normalizeText(source.kind || 'list').toLowerCase();
  const preferredChannelLabel = normalizeText(source.channelLabel || 'wise-cards');
  const { settings } = await resolveWiseChannelContext(preferredChannelLabel);

  if (kind === 'list') {
    const profileId = resolveProfileId(source, settings);
    const cards = await listCards(settings, profileId);
    return makeResult('Wise cards', buildCardRows(cards));
  }

  if (kind === 'details') {
    const cardToken = normalizeText(source.cardToken);
    if (!cardToken) return makeError('WISE_CARD_DETAILS requires a card token');
    const profileId = resolveProfileId(source, settings);
    const card = await fetchCardDetails(settings, profileId, cardToken);
    return makeResult('Wise card details', buildCardDetailsMatrix(card));
  }

  if (kind === 'card-status') {
    const cardToken = normalizeText(source.cardToken);
    if (!cardToken) return makeError('WISE_CARD_STATUS requires a card token');
    const profileId = resolveProfileId(source, settings);
    const card = await fetchCardDetails(settings, profileId, cardToken);
    return makeResult('Wise card status', buildCardStatusMatrix(card));
  }

  if (kind === 'transactions') {
    const cardToken = normalizeText(source.cardToken);
    if (!cardToken) return makeError('WISE_TRANSACTIONS requires a card token');
    const profileId = resolveProfileId(source, settings);
    const transactions = await listCardTransactions(settings, profileId, cardToken);
    return makeResult('Wise transactions', buildTransactionsMatrix(transactions));
  }

  if (kind === 'permissions') {
    const cardToken = normalizeText(source.cardToken);
    if (!cardToken) return makeError('WISE_CARD_PERMISSIONS requires a card token');
    const profileId = resolveProfileId(source, settings);
    const permissions = await fetchCardPermissions(settings, profileId, cardToken);
    return makeResult('Wise card permissions', buildPermissionMatrix(permissions));
  }

  if (kind === 'programs') {
    const profileId = resolveProfileId(source, settings);
    const programs = await listCardPrograms(settings, profileId);
    return makeResult('Wise card programs', buildProgramsMatrix(programs));
  }

  if (kind === 'orders') {
    const profileId = resolveProfileId(source, settings);
    const orders = await listCardOrders(settings, profileId);
    return makeResult('Wise card orders', buildOrdersMatrix(orders));
  }

  if (kind === 'order-details') {
    const cardOrderId = normalizeText(source.cardOrderId);
    if (!cardOrderId) return makeError('WISE_CARD_ORDER_DETAILS requires a card order ID');
    const profileId = resolveProfileId(source, settings);
    const order = await fetchCardOrder(settings, profileId, cardOrderId);
    return makeResult('Wise card order', buildOrderDetailsMatrix(order));
  }

  if (kind === 'ops') {
    const cardToken = normalizeText(source.cardToken);
    if (!cardToken) return makeError('WISE_CARD_OPS requires a card token');
    const profileId = resolveProfileId(source, settings);
    const opsUrl = buildGenericCardOpsPageUrl(settings, `${profileId}:${cardToken}`, '/wise-cards');
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: `[Open Wise card ops](${opsUrl})`,
      record: null,
    };
  }

  if (kind === 'order-editor') {
    const profileId = resolveProfileId(source, settings);
    const url = `${settings.publicBaseUrl}/wise-cards/orders/new?profileId=${encodeURIComponent(profileId)}`;
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: `[Open Wise order editor](${url})`,
      record: null,
    };
  }

  if (kind === 'permissions-editor') {
    const cardToken = normalizeText(source.cardToken);
    if (!cardToken) return makeError('WISE_PERMISSIONS_EDITOR requires a card token');
    const profileId = resolveProfileId(source, settings);
    const url = `${settings.publicBaseUrl}/wise-cards/permissions/${encodeURIComponent(`${profileId}:${cardToken}`)}`;
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: `[Open Wise permissions editor](${url})`,
      record: null,
    };
  }

  if (kind === 'reveal') {
    const cardToken = normalizeText(source.cardToken);
    if (!cardToken) return makeError('WISE_CARD_REVEAL requires a card token');
    const profileId = resolveProfileId(source, settings);
    const revealUrl = `${settings.publicBaseUrl}/wise-cards/pan/${encodeURIComponent(`${profileId}:${cardToken}`)}`;
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: `[Reveal Wise details](${revealUrl})`,
      record: null,
    };
  }

  if (kind === 'rsa-key') {
    const payload = await fetchWiseRsaKey(settings);
    return makeResult('Wise RSA key', buildRsaKeyMatrix(payload));
  }

  if (kind === 'order-requirements') {
    const cardOrderId = normalizeText(source.cardOrderId);
    if (!cardOrderId) return makeError('WISE_CARD_ORDER_REQUIREMENTS requires a card order ID');
    const profileId = resolveProfileId(source, settings);
    const payload = await fetchCardOrderRequirements(settings, profileId, cardOrderId);
    return makeResult('Wise order requirements', buildOrderRequirementsMatrix(payload));
  }

  if (kind === 'create-order') {
    const profileId = resolveProfileId(source, settings);
    const address = parseJsonInput(source.addressJson, 'Address');
    const payload = await createCardOrder(settings, profileId, {
      program: normalizeText(source.program),
      cardHolderName: normalizeText(source.cardHolderName),
      embossedName: normalizeText(source.embossedName),
      phoneNumber: normalizeText(source.phoneNumber),
      address,
      ...(Number(source.cardHolderProfileId) > 0
        ? { cardHolderProfileId: Number(source.cardHolderProfileId) }
        : {}),
      ...(Number(source.lifetimeLimit) > 0
        ? { lifetimeLimit: Number(source.lifetimeLimit) }
        : {}),
    });
    return makeResult('Wise card order created', buildOrderDetailsMatrix(payload));
  }

  if (kind === 'cancel-order') {
    const cardOrderId = normalizeText(source.cardOrderId);
    if (!cardOrderId) return makeError('WISE_CANCEL_CARD_ORDER requires a card order ID');
    const profileId = resolveProfileId(source, settings);
    const payload = await updateCardOrderStatus(settings, profileId, cardOrderId, 'CANCELLED');
    return makeResult('Wise card order cancelled', buildOrderDetailsMatrix(payload));
  }

  if (kind === 'update-permissions') {
    const cardToken = normalizeText(source.cardToken);
    if (!cardToken) return makeError('WISE_UPDATE_CARD_PERMISSIONS requires a card token');
    const profileId = resolveProfileId(source, settings);
    const permissions = parseJsonInput(source.permissionsJson, 'Permissions');
    if (!Array.isArray(permissions)) {
      return makeError('Permissions JSON must be an array');
    }
    const payload = await updateCardPermissions(settings, profileId, cardToken, permissions);
    return makeResult('Wise permissions updated', buildPermissionMatrix(payload));
  }

  if (kind === 'production-status') {
    const cardToken = normalizeText(source.cardToken);
    if (!cardToken) return makeError('WISE_CARD_PRODUCTION requires a card token');
    const profileId = resolveProfileId(source, settings);
    const payload = await fetchCardProductionStatus(settings, profileId, cardToken);
    return makeResult('Wise card production', buildProductionMatrix(payload));
  }

  if (kind === 'produce-card') {
    const cardToken = normalizeText(source.cardToken);
    const kioskId = normalizeText(source.kioskId);
    if (!cardToken || !kioskId) return makeError('WISE_PRODUCE_CARD requires a card token and kiosk ID');
    const profileId = resolveProfileId(source, settings);
    const payload = await produceCard(settings, profileId, cardToken, kioskId);
    return makeResult('Wise card production requested', buildProductionMatrix(payload));
  }

  if (kind === 'freeze-card' || kind === 'unfreeze-card' || kind === 'activate-card' || kind === 'block-card') {
    const cardToken = normalizeText(source.cardToken);
    if (!cardToken) return makeError(`${String(source.kind || '').toUpperCase()} requires a card token`);
    const profileId = resolveProfileId(source, settings);
    const statusByKind = {
      'freeze-card': 'FROZEN',
      'unfreeze-card': 'ACTIVE',
      'activate-card': 'ACTIVE',
      'block-card': 'BLOCKED',
    };
    const payload = await updateCardStatus(settings, profileId, cardToken, statusByKind[kind]);
    return makeResult('Wise card updated', buildActionResultMatrix(payload, `Card status updated to ${statusByKind[kind]}`));
  }

  return makeError(`Unsupported WISE_CARDS formula invocation: ${kind || 'unknown'}`);
}

export function createWiseCardsMiddleware() {
  const genericPagesMiddleware = createGenericCardProviderPagesMiddleware({
    basePath: '/wise-cards',
    async resolveRevealUrl() {
      return '';
    },
    async resolveOpsState({ cardId }) {
      const [profileIdText, cardToken] = normalizeText(cardId).split(':');
      const { settings } = await resolveWiseChannelContext('wise-cards');
      const profileId = Number(profileIdText) || Number(settings.defaultProfileId) || 0;
      if (!profileId || !normalizeText(cardToken)) {
        throw new Error('Wise card ops page requires profileId and card token');
      }
      return buildOpsState(settings, profileId, cardToken);
    },
    async executeOpsAction({ cardId, action }) {
      const [profileIdText, cardToken] = normalizeText(cardId).split(':');
      const { settings } = await resolveWiseChannelContext('wise-cards');
      const profileId = Number(profileIdText) || Number(settings.defaultProfileId) || 0;
      const normalizedAction = normalizeText(action).toLowerCase();
      if (!profileId || !normalizeText(cardToken)) {
        throw new Error('Wise card ops action requires profileId and card token');
      }
      if (normalizedAction === 'refresh') return { ok: true };
      if (normalizedAction === 'freeze') return updateCardStatus(settings, profileId, cardToken, 'FROZEN');
      if (normalizedAction === 'unfreeze') return updateCardStatus(settings, profileId, cardToken, 'ACTIVE');
      if (normalizedAction === 'block') return updateCardStatus(settings, profileId, cardToken, 'BLOCKED');
      if (normalizedAction === 'unblock') return updateCardStatus(settings, profileId, cardToken, 'ACTIVE');
      if (normalizedAction === 'update-name' || normalizedAction === 'update-3ds-phone' || normalizedAction === 'delete') {
        throw new Error(`Wise built-in adapter does not support "${normalizedAction}" yet`);
      }
      throw new Error(`Unsupported Wise ops action: ${normalizedAction || 'unknown'}`);
    },
    async listReviewItems() {
      return [];
    },
  });

  function renderSensitivePage(cardId) {
    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>Wise Sensitive Details</title>
    <style>
      body { font-family: ui-sans-serif, system-ui, sans-serif; background:linear-gradient(180deg,#f0f5f4 0%,#dde8e5 100%); color:#16322b; margin:0; }
      main { max-width:1120px; margin:24px auto; background:white; border:1px solid #c7d8d1; border-radius:18px; padding:20px; box-shadow:0 12px 36px rgba(0,0,0,0.08); }
      h1 { margin:0 0 8px; }
      p, li { line-height:1.5; }
      .panel { background:#f7faf9; border:1px solid #d5e2de; border-radius:14px; padding:14px; margin-top:16px; }
      textarea { width:100%; min-height:180px; font: 12px ui-monospace, SFMono-Regular, monospace; padding:12px; border-radius:12px; border:1px solid #cfded9; box-sizing:border-box; }
      input { width:100%; padding:10px 12px; border-radius:10px; border:1px solid #cfded9; box-sizing:border-box; }
      .actions { display:flex; gap:12px; flex-wrap:wrap; margin-top:12px; }
      button { border:0; border-radius:999px; padding:11px 16px; background:#165c4a; color:white; font-weight:600; cursor:pointer; }
      pre { white-space:pre-wrap; word-break:break-word; background:#0e1f19; color:#d7efe7; padding:14px; border-radius:12px; overflow:auto; }
      code { white-space:pre-wrap; word-break:break-word; }
      .muted { color:#506861; }
    </style>
  </head>
  <body>
    <main>
      <h1>Wise Sensitive Details</h1>
      <p>This page helps with Wise's JWE-based sensitive card data flow. Encryption and decryption still happen on the client side. MetaCells proxies the final request to Wise using the configured user token.</p>
      <div class="panel">
        <div><strong>Card:</strong> <code>${cardId}</code></div>
        <div class="muted">Use the same AES key locally to decrypt Wise's encrypted response when applicable.</div>
      </div>
      <div class="panel">
        <h2>1. Fetch RSA Key</h2>
        <div class="actions">
          <button id="fetchKeyButton" type="button">Fetch RSA key</button>
        </div>
        <pre id="keyOutput"></pre>
      </div>
      <div class="panel">
        <h2>2. Submit Encrypted JWE</h2>
        <label>Key version<input id="keyVersion" type="number" min="1" value="1" /></label>
        <div style="height:12px"></div>
        <label>Encrypted JWE payload<textarea id="encryptedPayload" placeholder="Paste JWE encrypted payload here"></textarea></label>
        <div class="actions">
          <button id="detailsButton" type="button">Fetch details</button>
          <button id="pinButton" type="button">Fetch PIN</button>
        </div>
        <pre id="resultOutput"></pre>
      </div>
    </main>
    <script>
      const keyOutput = document.getElementById('keyOutput');
      const resultOutput = document.getElementById('resultOutput');
      async function fetchJson(path, body) {
        const response = await fetch(path, {
          method: body ? 'POST' : 'GET',
          headers: body ? { 'Content-Type': 'application/json' } : undefined,
          body: body ? JSON.stringify(body) : undefined,
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || 'Request failed');
        return payload;
      }
      document.getElementById('fetchKeyButton').addEventListener('click', async () => {
        try {
          const payload = await fetchJson(window.location.pathname + '/rsa-key');
          keyOutput.textContent = JSON.stringify(payload, null, 2);
        } catch (error) {
          keyOutput.textContent = error && error.message ? error.message : String(error);
        }
      });
      async function sendSensitive(kind) {
        const encryptedPayload = String(document.getElementById('encryptedPayload').value || '').trim();
        const keyVersion = Number(document.getElementById('keyVersion').value) || 1;
        if (!encryptedPayload) {
          resultOutput.textContent = 'Encrypted payload is required';
          return;
        }
        try {
          const payload = await fetchJson(window.location.pathname + '/' + kind, {
            keyVersion,
            encryptedPayload,
          });
          resultOutput.textContent = JSON.stringify(payload, null, 2);
        } catch (error) {
          resultOutput.textContent = error && error.message ? error.message : String(error);
        }
      }
      document.getElementById('detailsButton').addEventListener('click', () => sendSensitive('details'));
      document.getElementById('pinButton').addEventListener('click', () => sendSensitive('pin'));
    </script>
  </body>
</html>`;
  }

  function renderOrderEditorPage(defaultProfileId) {
    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>Wise Order Editor</title>
    <style>
      body { font-family: ui-sans-serif, system-ui, sans-serif; background:linear-gradient(180deg,#eef4f2 0%,#dde8e5 100%); color:#16322b; margin:0; }
      main { max-width:980px; margin:24px auto; background:white; border:1px solid #c7d8d1; border-radius:18px; padding:20px; box-shadow:0 12px 36px rgba(0,0,0,0.08); }
      h1 { margin:0 0 8px; } p { line-height:1.5; }
      .grid { display:grid; grid-template-columns: repeat(auto-fit,minmax(220px,1fr)); gap:12px; }
      label { display:grid; gap:6px; font-weight:600; }
      input, select, textarea { width:100%; box-sizing:border-box; padding:10px 12px; border-radius:10px; border:1px solid #cfded9; font:inherit; }
      textarea { min-height:100px; }
      button { border:0; border-radius:999px; padding:11px 16px; background:#165c4a; color:white; font-weight:600; cursor:pointer; }
      .actions { margin-top:16px; display:flex; gap:12px; flex-wrap:wrap; }
      pre { white-space:pre-wrap; word-break:break-word; background:#0e1f19; color:#d7efe7; padding:14px; border-radius:12px; }
      .panel { background:#f7faf9; border:1px solid #d5e2de; border-radius:14px; padding:14px; margin-top:16px; }
    </style>
  </head>
  <body>
    <main>
      <h1>Wise Card Order Editor</h1>
      <p>Structured form for creating a Wise card order without writing a JSON payload in a cell.</p>
      <div class="grid">
        <label>Profile ID<input id="profileId" type="number" value="${defaultProfileId || ''}" /></label>
        <label>Program<input id="program" type="text" placeholder="Program code" /></label>
        <label>Card holder name<input id="cardHolderName" type="text" /></label>
        <label>Embossed name<input id="embossedName" type="text" /></label>
        <label>Phone number<input id="phoneNumber" type="text" placeholder="+441234567890" /></label>
        <label>Card holder profile ID<input id="cardHolderProfileId" type="number" /></label>
        <label>Lifetime limit<input id="lifetimeLimit" type="number" step="0.01" /></label>
      </div>
      <div class="panel">
        <h2>Address</h2>
        <div class="grid">
          <label>Line 1<input id="addressLine1" type="text" /></label>
          <label>Line 2<input id="addressLine2" type="text" /></label>
          <label>City<input id="addressCity" type="text" /></label>
          <label>Postcode<input id="addressPostcode" type="text" /></label>
          <label>State<input id="addressState" type="text" /></label>
          <label>Country<input id="addressCountry" type="text" placeholder="GB" /></label>
        </div>
      </div>
      <div class="actions">
        <button id="createButton" type="button">Create order</button>
      </div>
      <pre id="output"></pre>
    </main>
    <script>
      const output = document.getElementById('output');
      document.getElementById('createButton').addEventListener('click', async () => {
        const body = {
          profileId: Number(document.getElementById('profileId').value) || 0,
          program: String(document.getElementById('program').value || '').trim(),
          cardHolderName: String(document.getElementById('cardHolderName').value || '').trim(),
          embossedName: String(document.getElementById('embossedName').value || '').trim(),
          phoneNumber: String(document.getElementById('phoneNumber').value || '').trim(),
          cardHolderProfileId: Number(document.getElementById('cardHolderProfileId').value) || 0,
          lifetimeLimit: Number(document.getElementById('lifetimeLimit').value) || 0,
          address: {
            line1: String(document.getElementById('addressLine1').value || '').trim(),
            line2: String(document.getElementById('addressLine2').value || '').trim(),
            city: String(document.getElementById('addressCity').value || '').trim(),
            postcode: String(document.getElementById('addressPostcode').value || '').trim(),
            state: String(document.getElementById('addressState').value || '').trim(),
            country: String(document.getElementById('addressCountry').value || '').trim(),
          },
        };
        try {
          const response = await fetch('/wise-cards/orders/new', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          const payload = await response.json();
          if (!response.ok) throw new Error(payload.error || 'Failed to create order');
          output.textContent = JSON.stringify(payload, null, 2);
        } catch (error) {
          output.textContent = error && error.message ? error.message : String(error);
        }
      });
    </script>
  </body>
</html>`;
  }

  function renderPermissionsEditorPage(cardId) {
    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>Wise Permissions Editor</title>
    <style>
      body { font-family: ui-sans-serif, system-ui, sans-serif; background:linear-gradient(180deg,#eef4f2 0%,#dde8e5 100%); color:#16322b; margin:0; }
      main { max-width:980px; margin:24px auto; background:white; border:1px solid #c7d8d1; border-radius:18px; padding:20px; box-shadow:0 12px 36px rgba(0,0,0,0.08); }
      h1 { margin:0 0 8px; }
      .list { display:grid; gap:10px; margin-top:16px; }
      .item { display:flex; justify-content:space-between; align-items:center; padding:12px 14px; border:1px solid #d5e2de; border-radius:12px; background:#f7faf9; }
      button { border:0; border-radius:999px; padding:11px 16px; background:#165c4a; color:white; font-weight:600; cursor:pointer; }
      pre { white-space:pre-wrap; word-break:break-word; background:#0e1f19; color:#d7efe7; padding:14px; border-radius:12px; }
    </style>
  </head>
  <body>
    <main>
      <h1>Wise Permissions Editor</h1>
      <p>Structured editor for card spending permissions.</p>
      <div><strong>Card:</strong> ${cardId}</div>
      <div id="list" class="list"></div>
      <div style="margin-top:16px;">
        <button id="saveButton" type="button">Save permissions</button>
      </div>
      <pre id="output"></pre>
    </main>
    <script>
      const cardId = ${JSON.stringify(cardId)};
      const list = document.getElementById('list');
      const output = document.getElementById('output');
      let current = [];
      async function load() {
        const response = await fetch('/wise-cards/permissions/' + encodeURIComponent(cardId) + '/data');
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || 'Failed to load permissions');
        current = Array.isArray(payload.permissions) ? payload.permissions : [];
        list.innerHTML = '';
        current.forEach((item, index) => {
          const row = document.createElement('div');
          row.className = 'item';
          row.innerHTML = '<div><strong>' + String(item.type || '') + '</strong><div>' + String(item.reason || '') + '</div></div>';
          const input = document.createElement('input');
          input.type = 'checkbox';
          input.checked = !!item.isEnabled;
          input.addEventListener('change', () => {
            current[index] = { ...current[index], isEnabled: !!input.checked };
          });
          row.appendChild(input);
          list.appendChild(row);
        });
      }
      document.getElementById('saveButton').addEventListener('click', async () => {
        try {
          const response = await fetch('/wise-cards/permissions/' + encodeURIComponent(cardId), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ permissions: current }),
          });
          const payload = await response.json();
          if (!response.ok) throw new Error(payload.error || 'Failed to update permissions');
          output.textContent = JSON.stringify(payload, null, 2);
        } catch (error) {
          output.textContent = error && error.message ? error.message : String(error);
        }
      });
      load().catch((error) => {
        output.textContent = error && error.message ? error.message : String(error);
      });
    </script>
  </body>
</html>`;
  }

  return async (req, res, next) => {
    const url = normalizeText(req.url);
    const orderEditorGetMatch = url.match(/^\/wise-cards\/orders\/new(?:\?.*)?$/);
    if (orderEditorGetMatch && String(req.method || 'GET').toUpperCase() === 'GET') {
      const profileId = Number(new URL(url, INTERNAL_URL_PARSE_BASE).searchParams.get('profileId')) || 0;
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(renderOrderEditorPage(profileId));
      return;
    }
    if (orderEditorGetMatch && String(req.method || 'GET').toUpperCase() === 'POST') {
      try {
        const body = asPlainObject(req.body);
        const settings = (await resolveWiseChannelContext('wise-cards')).settings;
        const profileId = resolveProfileId(body, settings);
        const payload = await createCardOrder(settings, profileId, {
          program: normalizeText(body.program),
          cardHolderName: normalizeText(body.cardHolderName),
          embossedName: normalizeText(body.embossedName),
          phoneNumber: normalizeText(body.phoneNumber),
          address: asPlainObject(body.address),
          ...(Number(body.cardHolderProfileId) > 0 ? { cardHolderProfileId: Number(body.cardHolderProfileId) } : {}),
          ...(Number(body.lifetimeLimit) > 0 ? { lifetimeLimit: Number(body.lifetimeLimit) } : {}),
        });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(payload));
        return;
      } catch (error) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: firstNonEmpty(error && error.message, error, 'Failed to create Wise card order') }));
        return;
      }
    }

    const permissionsDataMatch = url.match(/^\/wise-cards\/permissions\/([^/?#]+)\/data(?:\?.*)?$/);
    if (permissionsDataMatch) {
      try {
        const [profileIdText, cardToken] = decodeURIComponent(permissionsDataMatch[1]).split(':');
        const settings = (await resolveWiseChannelContext('wise-cards')).settings;
        const payload = await fetchCardPermissions(settings, Number(profileIdText) || 0, cardToken);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(payload));
        return;
      } catch (error) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: firstNonEmpty(error && error.message, error, 'Failed to load Wise permissions') }));
        return;
      }
    }

    const permissionsEditorMatch = url.match(/^\/wise-cards\/permissions\/([^/?#]+)(?:\?.*)?$/);
    if (permissionsEditorMatch && String(req.method || 'GET').toUpperCase() === 'GET') {
      const cardId = decodeURIComponent(permissionsEditorMatch[1]);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(renderPermissionsEditorPage(cardId));
      return;
    }
    if (permissionsEditorMatch && String(req.method || 'GET').toUpperCase() === 'POST') {
      try {
        const [profileIdText, cardToken] = decodeURIComponent(permissionsEditorMatch[1]).split(':');
        const settings = (await resolveWiseChannelContext('wise-cards')).settings;
        const body = asPlainObject(req.body);
        const permissions = Array.isArray(body.permissions) ? body.permissions : [];
        const payload = await updateCardPermissions(settings, Number(profileIdText) || 0, cardToken, permissions);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(payload));
        return;
      } catch (error) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: firstNonEmpty(error && error.message, error, 'Failed to update Wise permissions') }));
        return;
      }
    }

    const keyMatch = url.match(/^\/wise-cards\/pan\/([^/?#]+)\/rsa-key(?:\?.*)?$/);
    if (keyMatch) {
      try {
        const payload = await fetchWiseRsaKey((await resolveWiseChannelContext('wise-cards')).settings);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(payload));
        return;
      } catch (error) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: firstNonEmpty(error && error.message, error, 'Failed to fetch Wise RSA key') }));
        return;
      }
    }

    const detailsMatch = url.match(/^\/wise-cards\/pan\/([^/?#]+)\/details(?:\?.*)?$/);
    if (detailsMatch && String(req.method || 'GET').toUpperCase() === 'POST') {
      try {
        const [profileIdText, cardToken] = decodeURIComponent(detailsMatch[1]).split(':');
        const body = asPlainObject(req.body);
        const settings = (await resolveWiseChannelContext('wise-cards')).settings;
        const payload = await fetchSensitiveCardDetails(
          settings,
          cardToken,
          body.encryptedPayload,
          body.keyVersion,
        );
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(payload));
        return;
      } catch (error) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: firstNonEmpty(error && error.message, error, 'Failed to fetch Wise sensitive card details') }));
        return;
      }
    }

    const pinMatch = url.match(/^\/wise-cards\/pan\/([^/?#]+)\/pin(?:\?.*)?$/);
    if (pinMatch && String(req.method || 'GET').toUpperCase() === 'POST') {
      try {
        const [profileIdText, cardToken] = decodeURIComponent(pinMatch[1]).split(':');
        const body = asPlainObject(req.body);
        const settings = (await resolveWiseChannelContext('wise-cards')).settings;
        const payload = await fetchSensitiveCardPin(
          settings,
          cardToken,
          body.encryptedPayload,
          body.keyVersion,
        );
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(payload));
        return;
      } catch (error) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: firstNonEmpty(error && error.message, error, 'Failed to fetch Wise PIN') }));
        return;
      }
    }

    const pageMatch = url.match(/^\/wise-cards\/pan\/([^/?#]+)(?:\?.*)?$/);
    if (pageMatch) {
      const cardId = decodeURIComponent(pageMatch[1]);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(renderSensitivePage(cardId));
      return;
    }

    return genericPagesMiddleware(req, res, next);
  };
}
