import crypto from 'node:crypto';
import { getPublicAppBaseUrl } from '../../../../../lib/service-defaults.js';
import {
  buildGenericCardOpsPageUrl,
  createGenericCardProviderPagesMiddleware,
} from '../card-provider/pages.js';
import {
  AppSettings,
  DEFAULT_SETTINGS_ID,
  ensureDefaultSettings,
} from '../../../settings/index.js';
import { normalizeChannelLabel } from '../../mentioning.js';

const REVOLUT_CONNECTOR_ID = 'revolut-cards';
const DEFAULT_PUBLIC_BASE_URL = getPublicAppBaseUrl();
const DEFAULT_SANDBOX_API_BASE_URL = 'https://sandbox-b2b.revolut.com/api/1.0';
const DEFAULT_PROD_API_BASE_URL = 'https://b2b.revolut.com/api/1.0';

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
  const environment = normalizeText(source.environment).toLowerCase() === 'sandbox'
    ? 'sandbox'
    : 'prod';
  const envPrefix = environment === 'sandbox' ? 'sandbox' : 'prod';
  return {
    environment,
    apiBaseUrl:
      normalizeText(source[`${envPrefix}ApiBaseUrl`]).replace(/\/+$/, '') ||
      (environment === 'sandbox' ? DEFAULT_SANDBOX_API_BASE_URL : DEFAULT_PROD_API_BASE_URL),
    apiToken:
      normalizeText(source[`${envPrefix}ApiToken`]) ||
      normalizeText(source[`${envPrefix}ApiKey`]) ||
      normalizeText(source.apiToken) ||
      normalizeText(source.apiKey),
    publicBaseUrl:
      normalizeText(source.publicBaseUrl).replace(/\/+$/, '') ||
      DEFAULT_PUBLIC_BASE_URL,
  };
}

function buildUrl(apiBaseUrl, apiPath, query = {}) {
  const url = new URL(apiBaseUrl);
  const basePath = normalizeText(url.pathname).replace(/\/+$/, '');
  url.pathname = `${basePath}/${normalizeText(apiPath).replace(/^\/+/, '')}`.replace(/\/+/g, '/');
  Object.keys(query || {}).forEach((key) => {
    const value = query[key];
    if (value == null || value === '') return;
    url.searchParams.set(key, String(value));
  });
  return url.toString();
}

async function callRevolutApi(settingsInput, method, apiPath, { query, body, headers } = {}) {
  const settings = normalizeSettings(settingsInput);
  if (!settings.apiBaseUrl) throw new Error('REVOLUT_CARDS API base URL is required');
  if (!settings.apiToken) throw new Error('REVOLUT_CARDS API token is required');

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
        text,
        response.statusText,
        'REVOLUT_CARDS API request failed',
      ),
    );
  }

  return payload;
}

async function loadRevolutChannels() {
  await ensureDefaultSettings();
  const settingsDoc = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
  return Array.isArray(settingsDoc && settingsDoc.communicationChannels)
    ? settingsDoc.communicationChannels.filter(
        (channel) =>
          channel &&
          channel.enabled !== false &&
          String(channel.connectorId || channel.type || '') === REVOLUT_CONNECTOR_ID,
      )
    : [];
}

async function findConfiguredRevolutChannel(preferredLabel = '') {
  const channels = await loadRevolutChannels();
  const normalizedPreferred = normalizeChannelLabel(preferredLabel);
  if (normalizedPreferred) {
    const matched = channels.find(
      (channel) => normalizeChannelLabel(channel.label) === normalizedPreferred,
    );
    if (matched) return matched;
  }
  return channels[0] || null;
}

async function resolveRevolutChannelContext(preferredLabel = '') {
  const channel = await findConfiguredRevolutChannel(preferredLabel);
  if (!channel) throw new Error('No enabled REVOLUT_CARDS channel is configured');
  return {
    channel,
    settings: normalizeSettings(channel.settings),
    channelLabel: normalizeChannelLabel(channel.label) || 'revolut-cards',
  };
}

function parseJsonInput(text, label, expected = 'object') {
  const normalized = normalizeText(text);
  if (!normalized) throw new Error(`${label} JSON is required`);
  let parsed;
  try {
    parsed = JSON.parse(normalized);
  } catch (error) {
    throw new Error(`${label} must be valid JSON: ${error && error.message ? error.message : error}`);
  }
  if (expected === 'array' && !Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON array`);
  }
  if (expected === 'object' && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) {
    throw new Error(`${label} must be a JSON object`);
  }
  return parsed;
}

async function listCards(settings) {
  let createdBefore = '';
  let page = 0;
  const results = [];
  while (page < 10) {
    const payload = await callRevolutApi(settings, 'GET', '/cards', {
      query: {
        limit: 100,
        ...(createdBefore ? { created_before: createdBefore } : {}),
      },
    });
    const items = Array.isArray(payload) ? payload : [];
    results.push(...items);
    if (!items.length || items.length < 100) break;
    const last = asPlainObject(items[items.length - 1]);
    createdBefore = normalizeText(last.created_at);
    if (!createdBefore) break;
    page += 1;
  }
  return results;
}

async function fetchCardDetails(settings, cardId) {
  return callRevolutApi(settings, 'GET', `/cards/${encodeURIComponent(cardId)}`);
}

async function fetchSensitiveCardDetails(settings, cardId) {
  return callRevolutApi(settings, 'GET', `/cards/${encodeURIComponent(cardId)}/sensitive-details`);
}

async function createCard(settings, payload) {
  const requestId = firstNonEmpty(payload.request_id, payload.requestId, crypto.randomUUID());
  return callRevolutApi(settings, 'POST', '/cards', {
    headers: { 'Idempotency-Key': requestId },
    body: {
      ...payload,
      request_id: requestId,
    },
  });
}

async function updateCard(settings, cardId, payload) {
  return callRevolutApi(settings, 'PATCH', `/cards/${encodeURIComponent(cardId)}`, {
    body: payload,
  });
}

async function updateCardContacts(settings, cardId, contactIds) {
  return callRevolutApi(settings, 'PUT', `/cards/${encodeURIComponent(cardId)}/contacts`, {
    body: contactIds,
  });
}

async function updateCardReferences(settings, cardId, references) {
  return callRevolutApi(settings, 'PUT', `/cards/${encodeURIComponent(cardId)}/references`, {
    body: references,
  });
}

async function postCardAction(settings, cardId, action) {
  return callRevolutApi(settings, 'POST', `/cards/${encodeURIComponent(cardId)}/${encodeURIComponent(action)}`);
}

async function terminateCard(settings, cardId) {
  return callRevolutApi(settings, 'DELETE', `/cards/${encodeURIComponent(cardId)}`);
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

function buildCardListMatrix(cards) {
  const items = Array.isArray(cards) ? cards : [];
  return [['Card ID', 'Holder', 'Card data', 'State']].concat(
    items.map((card) => {
      const source = asPlainObject(card);
      const spendingLimits = asPlainObject(source.spending_limits);
      const details = [
        firstNonEmpty(source.label),
        source.virtual === true ? 'VIRTUAL' : 'PHYSICAL',
        firstNonEmpty(source.last_digits),
        Object.keys(spendingLimits).length ? 'limits' : '',
      ]
        .filter(Boolean)
        .join(' | ');
      return [
        coerceValue(source.id),
        coerceValue(firstNonEmpty(source.holder_id, (source.contact_ids || []).join(', '))),
        coerceValue(details),
        coerceValue(source.state),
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
  return buildFieldValueMatrix([
    ['Card ID', coerceValue(source.id)],
    ['State', coerceValue(source.state)],
    ['Holder ID', coerceValue(source.holder_id)],
    ['Contacts', coerceValue(Array.isArray(source.contact_ids) ? source.contact_ids.join(', ') : '')],
    ['Label', coerceValue(source.label)],
    ['Virtual', coerceValue(source.virtual)],
    ['Last digits', coerceValue(source.last_digits)],
    ['Expiry', coerceValue(source.expiry)],
    ['Accounts', coerceValue(Array.isArray(source.accounts) ? source.accounts.join(', ') : '')],
    ['Categories', coerceValue(Array.isArray(source.categories) ? source.categories.join(', ') : '')],
    ['Merchant locks', coerceValue(source.merchant_locks)],
    ['Spending period', coerceValue(source.spending_period)],
    ['Spending limits', coerceValue(source.spending_limits)],
    ['References', coerceValue(source.references)],
    ['Created at', coerceValue(source.created_at)],
    ['Updated at', coerceValue(source.updated_at)],
  ]);
}

function buildCardStatusMatrix(card) {
  const source = asPlainObject(card);
  return buildFieldValueMatrix([
    ['Card ID', coerceValue(source.id)],
    ['State', coerceValue(source.state)],
    ['Label', coerceValue(source.label)],
    ['Virtual', coerceValue(source.virtual)],
    ['Last digits', coerceValue(source.last_digits)],
    ['Expiry', coerceValue(source.expiry)],
  ]);
}

function buildSensitiveMatrix(payload) {
  const source = asPlainObject(payload);
  return buildFieldValueMatrix([
    ['PAN', coerceValue(source.pan)],
    ['CVV', coerceValue(source.cvv)],
    ['Expiry', coerceValue(source.expiry)],
  ]);
}

function buildActionResultMatrix(payload, fallbackMessage = '') {
  const source = asPlainObject(payload);
  return buildFieldValueMatrix([
    ['Card ID', coerceValue(source.id)],
    ['State', coerceValue(source.state)],
    ['Message', coerceValue(firstNonEmpty(source.message, fallbackMessage))],
    ['Label', coerceValue(source.label)],
    ['Last digits', coerceValue(source.last_digits)],
  ]);
}

async function buildOpsState(settings, cardId) {
  const [details, sensitive] = await Promise.all([
    fetchCardDetails(settings, cardId),
    fetchSensitiveCardDetails(settings, cardId).catch((error) => ({
      error: firstNonEmpty(error && error.message, error, 'Failed to load sensitive details'),
    })),
  ]);
  const detailsSource = asPlainObject(details);
  const sensitiveSource = asPlainObject(sensitive);
  return {
    cardId: normalizeText(cardId),
    details: {
      ...detailsSource,
      cardUser: firstNonEmpty(detailsSource.holder_id, Array.isArray(detailsSource.contact_ids) ? detailsSource.contact_ids.join(', ') : ''),
      cardLabel: detailsSource.label,
      status: detailsSource.state,
      type: detailsSource.virtual === true ? 'VIRTUAL' : 'PHYSICAL',
      last4: detailsSource.last_digits,
      expiryDate: detailsSource.expiry,
      limits: detailsSource.spending_limits,
      currency: '',
    },
    balance: {
      balance: '',
      currency: '',
      updatedAt: detailsSource.updated_at,
      error: '',
    },
    forwarding: {
      status: sensitiveSource.error ? '' : 'Sensitive details ready',
      otpPhoneNumberDialCode: '',
      otpPhoneNumberNumber: '',
      error: normalizeText(sensitiveSource.error),
    },
    reviewItems: [],
    transactions: [],
    topupMethods: [],
  };
}

export async function testRevolutConnection(settingsInput) {
  const settings = normalizeSettings(settingsInput);
  const cards = await callRevolutApi(settings, 'GET', '/cards', { query: { limit: 1 } });
  return {
    ok: true,
    message: `Connected to Revolut Cards${Array.isArray(cards) && cards.length ? ' (cards visible)' : ''}`,
  };
}

export async function resolveRevolutCardsFormulaInvocation(input) {
  const source = asPlainObject(input);
  const kind = normalizeText(source.kind || 'list').toLowerCase();
  const preferredChannelLabel = normalizeText(source.channelLabel || 'revolut-cards');
  const { settings } = await resolveRevolutChannelContext(preferredChannelLabel);

  if (kind === 'list') {
    const cards = await listCards(settings);
    return makeResult('Revolut cards', buildCardListMatrix(cards));
  }

  if (kind === 'details') {
    const cardId = normalizeText(source.cardId);
    if (!cardId) return makeError('REVOLUT_CARD_DETAILS requires a card ID');
    const payload = await fetchCardDetails(settings, cardId);
    return makeResult('Revolut card details', buildCardDetailsMatrix(payload));
  }

  if (kind === 'status') {
    const cardId = normalizeText(source.cardId);
    if (!cardId) return makeError('REVOLUT_CARD_STATUS requires a card ID');
    const payload = await fetchCardDetails(settings, cardId);
    return makeResult('Revolut card status', buildCardStatusMatrix(payload));
  }

  if (kind === 'reveal') {
    const cardId = normalizeText(source.cardId);
    if (!cardId) return makeError('REVOLUT_CARD_REVEAL requires a card ID');
    const revealUrl = `${settings.publicBaseUrl}/revolut-cards/pan/${encodeURIComponent(cardId)}`;
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: `[Reveal Revolut details](${revealUrl})`,
      record: null,
    };
  }

  if (kind === 'sensitive') {
    const cardId = normalizeText(source.cardId);
    if (!cardId) return makeError('REVOLUT_CARD_SENSITIVE requires a card ID');
    const payload = await fetchSensitiveCardDetails(settings, cardId);
    return makeResult('Revolut sensitive details', buildSensitiveMatrix(payload));
  }

  if (kind === 'ops') {
    const cardId = normalizeText(source.cardId);
    if (!cardId) return makeError('REVOLUT_CARD_OPS requires a card ID');
    const opsUrl = buildGenericCardOpsPageUrl(settings, cardId, '/revolut-cards');
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: `[Open Revolut card ops](${opsUrl})`,
      record: null,
    };
  }

  if (kind === 'editor') {
    const cardId = normalizeText(source.cardId);
    const url = cardId
      ? `${settings.publicBaseUrl}/revolut-cards/editor/${encodeURIComponent(cardId)}`
      : `${settings.publicBaseUrl}/revolut-cards/editor`;
    return {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: '',
      displayValue: `[Open Revolut card editor](${url})`,
      record: null,
    };
  }

  if (kind === 'create-card') {
    const payload = parseJsonInput(source.payloadJson, 'Card payload', 'object');
    const result = await createCard(settings, payload);
    return makeResult('Revolut card created', buildCardDetailsMatrix(result));
  }

  if (kind === 'update-card') {
    const cardId = normalizeText(source.cardId);
    if (!cardId) return makeError('REVOLUT_UPDATE_CARD requires a card ID');
    const payload = parseJsonInput(source.payloadJson, 'Card payload', 'object');
    const result = await updateCard(settings, cardId, payload);
    return makeResult('Revolut card updated', buildCardDetailsMatrix(result));
  }

  if (kind === 'update-contacts') {
    const cardId = normalizeText(source.cardId);
    if (!cardId) return makeError('REVOLUT_UPDATE_CARD_CONTACTS requires a card ID');
    const payload = parseJsonInput(source.contactIdsJson, 'Contact IDs', 'array');
    const result = await updateCardContacts(settings, cardId, payload);
    return makeResult('Revolut card contacts updated', buildFieldValueMatrix([['Contacts', coerceValue(Array.isArray(result) ? result.join(', ') : '')]]));
  }

  if (kind === 'update-references') {
    const cardId = normalizeText(source.cardId);
    if (!cardId) return makeError('REVOLUT_UPDATE_CARD_REFERENCES requires a card ID');
    const payload = parseJsonInput(source.referencesJson, 'References', 'array');
    const result = await updateCardReferences(settings, cardId, payload);
    return makeResult('Revolut card references updated', buildFieldValueMatrix([['References', coerceValue(result)]]));
  }

  const actions = {
    'freeze-card': 'freeze',
    'unfreeze-card': 'unfreeze',
    'lock-card': 'lock',
    'unlock-card': 'unlock',
  };
  if (actions[kind]) {
    const cardId = normalizeText(source.cardId);
    if (!cardId) return makeError(`${String(source.kind || '').toUpperCase()} requires a card ID`);
    await postCardAction(settings, cardId, actions[kind]);
    const payload = await fetchCardDetails(settings, cardId);
    return makeResult('Revolut card updated', buildActionResultMatrix(payload, `Card action: ${actions[kind]}`));
  }

  if (kind === 'terminate-card') {
    const cardId = normalizeText(source.cardId);
    if (!cardId) return makeError('REVOLUT_TERMINATE_CARD requires a card ID');
    await terminateCard(settings, cardId);
    return makeResult('Revolut card terminated', buildFieldValueMatrix([
      ['Card ID', coerceValue(cardId)],
      ['State', 'terminated'],
      ['Message', 'Card terminated'],
    ]));
  }

  return makeError(`Unsupported REVOLUT_CARDS formula invocation: ${kind || 'unknown'}`);
}

export function createRevolutCardsMiddleware() {
  const genericPagesMiddleware = createGenericCardProviderPagesMiddleware({
    basePath: '/revolut-cards',
    async resolveRevealUrl() {
      return '';
    },
    async resolveOpsState({ cardId }) {
      const { settings } = await resolveRevolutChannelContext('revolut-cards');
      return buildOpsState(settings, cardId);
    },
    async executeOpsAction({ cardId, action }) {
      const { settings } = await resolveRevolutChannelContext('revolut-cards');
      const normalizedAction = normalizeText(action).toLowerCase();
      if (normalizedAction === 'refresh') return { ok: true };
      if (normalizedAction === 'freeze') return postCardAction(settings, cardId, 'freeze');
      if (normalizedAction === 'unfreeze') return postCardAction(settings, cardId, 'unfreeze');
      if (normalizedAction === 'block') return postCardAction(settings, cardId, 'lock');
      if (normalizedAction === 'unblock') return postCardAction(settings, cardId, 'unlock');
      if (normalizedAction === 'delete') return terminateCard(settings, cardId);
      if (normalizedAction === 'update-name') {
        throw new Error('Use REVOLUT_UPDATE_CARD(cardId, payloadJson) to update card settings');
      }
      if (normalizedAction === 'update-3ds-phone') {
        throw new Error('Revolut cards do not expose 3DS phone updates through this adapter');
      }
      throw new Error(`Unsupported Revolut ops action: ${normalizedAction || 'unknown'}`);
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
    <title>Revolut Sensitive Details</title>
    <style>
      body { font-family: ui-sans-serif, system-ui, sans-serif; background:linear-gradient(180deg,#f2f5f4 0%,#dce6e3 100%); color:#16322b; margin:0; }
      main { max-width:920px; margin:24px auto; background:white; border:1px solid #c7d8d1; border-radius:18px; padding:20px; box-shadow:0 12px 36px rgba(0,0,0,0.08); }
      h1 { margin:0 0 8px; }
      button { border:0; border-radius:999px; padding:11px 16px; background:#165c4a; color:white; font-weight:600; cursor:pointer; }
      .panel { background:#f7faf9; border:1px solid #d5e2de; border-radius:14px; padding:14px; margin-top:16px; }
      pre { white-space:pre-wrap; word-break:break-word; background:#0e1f19; color:#d7efe7; padding:14px; border-radius:12px; }
    </style>
  </head>
  <body>
    <main>
      <h1>Revolut Sensitive Details</h1>
      <p>This page fetches PAN, CVV, and expiry from the Revolut sensitive card details endpoint using the configured token.</p>
      <div class="panel"><strong>Card ID:</strong> ${cardId}</div>
      <div class="panel">
        <button id="loadButton" type="button">Load sensitive details</button>
        <pre id="output"></pre>
      </div>
    </main>
    <script>
      const output = document.getElementById('output');
      async function load() {
        const response = await fetch(window.location.pathname + '/data');
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || 'Failed to load sensitive details');
        output.textContent = JSON.stringify(payload, null, 2);
      }
      document.getElementById('loadButton').addEventListener('click', () => {
        load().catch((error) => {
          output.textContent = error && error.message ? error.message : String(error);
        });
      });
    </script>
  </body>
</html>`;
  }

  function renderEditorPage(cardId = '') {
    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>Revolut Card Editor</title>
    <style>
      body { font-family: ui-sans-serif, system-ui, sans-serif; background:linear-gradient(180deg,#f2f5f4 0%,#dce6e3 100%); color:#16322b; margin:0; }
      main { max-width:980px; margin:24px auto; background:white; border:1px solid #c7d8d1; border-radius:18px; padding:20px; box-shadow:0 12px 36px rgba(0,0,0,0.08); }
      h1 { margin:0 0 8px; } .grid { display:grid; grid-template-columns: repeat(auto-fit,minmax(220px,1fr)); gap:12px; }
      label { display:grid; gap:6px; font-weight:600; } input, textarea, select { width:100%; box-sizing:border-box; padding:10px 12px; border-radius:10px; border:1px solid #cfded9; font:inherit; }
      textarea { min-height:100px; } button { border:0; border-radius:999px; padding:11px 16px; background:#165c4a; color:white; font-weight:600; cursor:pointer; }
      .actions { margin-top:16px; display:flex; gap:12px; flex-wrap:wrap; } pre { white-space:pre-wrap; word-break:break-word; background:#0e1f19; color:#d7efe7; padding:14px; border-radius:12px; }
    </style>
  </head>
  <body>
    <main>
      <h1>Revolut Card Editor</h1>
      <p>Structured editor for creating or updating a Revolut card without hand-writing the full JSON payload.</p>
      <div class="grid">
        <label>Card ID<input id="cardId" type="text" value="${cardId}" placeholder="Leave empty to create" /></label>
        <label>Request ID<input id="requestId" type="text" placeholder="req-123" /></label>
        <label>Label<input id="label" type="text" /></label>
        <label>Holder ID<input id="holderId" type="text" /></label>
        <label>Virtual<select id="virtual"><option value="true">true</option><option value="false">false</option></select></label>
        <label>Spending period<select id="spendingPeriod"><option value="">none</option><option value="daily">daily</option><option value="weekly">weekly</option><option value="monthly">monthly</option></select></label>
        <label>Single limit<input id="singleLimit" type="number" step="0.01" /></label>
        <label>Daily limit<input id="dailyLimit" type="number" step="0.01" /></label>
        <label>Monthly limit<input id="monthlyLimit" type="number" step="0.01" /></label>
      </div>
      <div class="grid" style="margin-top:12px;">
        <label>Contact IDs JSON<textarea id="contactIds" placeholder='["contact-id"]'></textarea></label>
        <label>References JSON<textarea id="references" placeholder='[{"name":"Budget","value":"Ops"}]'></textarea></label>
        <label>Accounts JSON<textarea id="accounts" placeholder='["account-id"]'></textarea></label>
        <label>Categories JSON<textarea id="categories" placeholder='["travel"]'></textarea></label>
      </div>
      <div class="actions">
        <button id="saveButton" type="button">Save</button>
      </div>
      <pre id="output"></pre>
    </main>
    <script>
      const output = document.getElementById('output');
      function parseArray(id) {
        const raw = String(document.getElementById(id).value || '').trim();
        if (!raw) return [];
        return JSON.parse(raw);
      }
      document.getElementById('saveButton').addEventListener('click', async () => {
        const cardId = String(document.getElementById('cardId').value || '').trim();
        const payload = {
          request_id: String(document.getElementById('requestId').value || '').trim(),
          label: String(document.getElementById('label').value || '').trim(),
          holder_id: String(document.getElementById('holderId').value || '').trim(),
          virtual: document.getElementById('virtual').value === 'true',
          spending_period: String(document.getElementById('spendingPeriod').value || '').trim(),
          spending_limits: {
            single: Number(document.getElementById('singleLimit').value) || undefined,
            daily: Number(document.getElementById('dailyLimit').value) || undefined,
            monthly: Number(document.getElementById('monthlyLimit').value) || undefined,
          },
          contact_ids: parseArray('contactIds'),
          references: parseArray('references'),
          accounts: parseArray('accounts'),
          categories: parseArray('categories'),
        };
        Object.keys(payload.spending_limits).forEach((key) => {
          if (payload.spending_limits[key] == null) delete payload.spending_limits[key];
        });
        if (!Object.keys(payload.spending_limits).length) delete payload.spending_limits;
        try {
          const response = await fetch(cardId ? '/revolut-cards/editor/' + encodeURIComponent(cardId) : '/revolut-cards/editor', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || 'Failed to save card');
          output.textContent = JSON.stringify(result, null, 2);
        } catch (error) {
          output.textContent = error && error.message ? error.message : String(error);
        }
      });
    </script>
  </body>
</html>`;
  }

  return async (req, res, next) => {
    const url = normalizeText(req.url);
    const editorCreateMatch = url.match(/^\/revolut-cards\/editor(?:\?.*)?$/);
    if (editorCreateMatch && String(req.method || 'GET').toUpperCase() === 'GET') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(renderEditorPage(''));
      return;
    }
    if (editorCreateMatch && String(req.method || 'GET').toUpperCase() === 'POST') {
      try {
        const body = asPlainObject(req.body);
        const settings = (await resolveRevolutChannelContext('revolut-cards')).settings;
        const payload = await createCard(settings, body);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(payload));
        return;
      } catch (error) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: firstNonEmpty(error && error.message, error, 'Failed to create Revolut card') }));
        return;
      }
    }

    const editorCardMatch = url.match(/^\/revolut-cards\/editor\/([^/?#]+)(?:\?.*)?$/);
    if (editorCardMatch && String(req.method || 'GET').toUpperCase() === 'GET') {
      const cardId = decodeURIComponent(editorCardMatch[1]);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(renderEditorPage(cardId));
      return;
    }
    if (editorCardMatch && String(req.method || 'GET').toUpperCase() === 'POST') {
      try {
        const cardId = decodeURIComponent(editorCardMatch[1]);
        const body = asPlainObject(req.body);
        const settings = (await resolveRevolutChannelContext('revolut-cards')).settings;
        const payload = await updateCard(settings, cardId, body);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(payload));
        return;
      } catch (error) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: firstNonEmpty(error && error.message, error, 'Failed to update Revolut card') }));
        return;
      }
    }

    const dataMatch = url.match(/^\/revolut-cards\/pan\/([^/?#]+)\/data(?:\?.*)?$/);
    if (dataMatch) {
      try {
        const cardId = decodeURIComponent(dataMatch[1]);
        const { settings } = await resolveRevolutChannelContext('revolut-cards');
        const payload = await fetchSensitiveCardDetails(settings, cardId);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(payload));
        return;
      } catch (error) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: firstNonEmpty(error && error.message, error, 'Failed to fetch Revolut sensitive details') }));
        return;
      }
    }

    const pageMatch = url.match(/^\/revolut-cards\/pan\/([^/?#]+)(?:\?.*)?$/);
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
