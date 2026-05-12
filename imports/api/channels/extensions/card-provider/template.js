import { defineFormula } from '../../../../engine/formulas/definition.js';
import { getPublicAppBaseUrl } from '../../../../../lib/service-defaults.js';

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeList(values) {
  return Array.isArray(values)
    ? values.map((item) => normalizeText(item)).filter(Boolean)
    : [];
}

function normalizeBoolean(value, fallback = false) {
  return typeof value === 'boolean' ? value : fallback;
}

function normalizeCardProviderFeatures(input) {
  const source = asPlainObject(input);
  return {
    supportsKyc: normalizeBoolean(source.supportsKyc, false),
    supportsVirtualCards: normalizeBoolean(source.supportsVirtualCards, true),
    supportsPhysicalCards: normalizeBoolean(source.supportsPhysicalCards, false),
    supportsSensitiveReveal: normalizeBoolean(source.supportsSensitiveReveal, true),
    supportsInlinePan: normalizeBoolean(source.supportsInlinePan, false),
    supportsPinRead: normalizeBoolean(source.supportsPinRead, false),
    supportsPinUpdate: normalizeBoolean(source.supportsPinUpdate, false),
    supportsActivation: normalizeBoolean(source.supportsActivation, false),
    supportsTopup: normalizeBoolean(source.supportsTopup, false),
    supportsLimits: normalizeBoolean(source.supportsLimits, false),
    supportsPermissions: normalizeBoolean(source.supportsPermissions, false),
    supportsReferences: normalizeBoolean(source.supportsReferences, false),
    supportsContacts: normalizeBoolean(source.supportsContacts, false),
    supportsSpendPeriod: normalizeBoolean(source.supportsSpendPeriod, false),
    supportsRelayedAuthorisation: normalizeBoolean(source.supportsRelayedAuthorisation, false),
    supportsPush3DS: normalizeBoolean(source.supportsPush3DS, false),
    supportsSandbox: normalizeBoolean(source.supportsSandbox, true),
    requiresUserToken: normalizeBoolean(source.requiresUserToken, false),
    requiresClientToken: normalizeBoolean(source.requiresClientToken, false),
    requiresJweSensitiveData: normalizeBoolean(source.requiresJweSensitiveData, false),
    supportsCardOrders: normalizeBoolean(source.supportsCardOrders, false),
    supportsPrograms: normalizeBoolean(source.supportsPrograms, false),
    supportsCardholderValidation: normalizeBoolean(source.supportsCardholderValidation, true),
  };
}

export function defineCardProviderAdapter(definition) {
  const source = asPlainObject(definition);
  const connectorId = normalizeText(source.connectorId || source.id);
  if (!connectorId) {
    throw new Error('Card provider adapter requires connectorId');
  }
  return {
    connectorId,
    name: normalizeText(source.name || connectorId),
    provider: normalizeText(source.provider || source.name || connectorId),
    summary: normalizeText(source.summary),
    docs: normalizeList(source.docs),
    popularMethods: normalizeList(source.popularMethods),
    entities: normalizeList(source.entities).length
      ? normalizeList(source.entities)
      : ['card', 'transaction', 'cardholder'],
    features: normalizeCardProviderFeatures(source.features),
    capabilities: {
      test: true,
      send: false,
      receive: true,
      subscribe: false,
      poll: true,
      normalizeEvent: true,
      search: true,
      attachments: false,
      oauth: false,
      actions: ['test', 'poll', 'search'],
      entities: normalizeList(source.entities).length
        ? normalizeList(source.entities)
        : ['card', 'transaction', 'cardholder'],
      ...(asPlainObject(source.capabilities)),
    },
    middlewareFactory:
      typeof source.middlewareFactory === 'function' ? source.middlewareFactory : null,
    formulaDefinitions: Array.isArray(source.formulaDefinitions)
      ? source.formulaDefinitions.slice()
      : [],
    resolveFormulaInvocation:
      typeof source.resolveFormulaInvocation === 'function'
        ? source.resolveFormulaInvocation
        : null,
    testConnection:
      typeof source.testConnection === 'function' ? source.testConnection : null,
    poll:
      typeof source.poll === 'function' ? source.poll : null,
    normalizeEvent:
      typeof source.normalizeEvent === 'function' ? source.normalizeEvent : null,
  };
}

function withChannelRuntimeMeta(runtimeMeta, connectorId, payload) {
  if (!runtimeMeta || typeof runtimeMeta !== 'object') return;
  runtimeMeta.displayValue = String(payload.statusText || '').trim();
  runtimeMeta.channelFormulaInvocation = {
    pending: true,
    connectorId,
    ...payload,
  };
}

function createFormulaDefinition(connectorId, definition) {
  const source = asPlainObject(definition);
  return defineFormula({
    name: normalizeText(source.name),
    signature: normalizeText(source.signature),
    summary: normalizeText(source.summary),
    examples: normalizeList(source.examples),
    effectPolicy: {
      operation: `channel:${connectorId}:${normalizeText(source.name).toLowerCase()}`,
      oncePerInput: true,
      ...(source.effectPolicy && typeof source.effectPolicy === 'object'
        ? source.effectPolicy
        : {}),
    },
    execute: ({ args, helpers, engine, options }) => {
      const buildPayload =
        typeof source.buildPayload === 'function' ? source.buildPayload : null;
      const payload = buildPayload ? buildPayload({ args, helpers }) : null;
      if (!payload) return '';
      if (engine && typeof engine.recordDependencyChannel === 'function') {
        engine.recordDependencyChannel(options, connectorId);
      }
      const runtimeMeta =
        engine && typeof engine.getRuntimeMeta === 'function'
          ? engine.getRuntimeMeta(options)
          : null;
      withChannelRuntimeMeta(runtimeMeta, connectorId, payload);
      return '...';
    },
  });
}

export function createGenericCardProviderFormulaDefinitions({
  connectorId,
  formulas = [],
} = {}) {
  const normalizedConnectorId = normalizeText(connectorId);
  if (!normalizedConnectorId) {
    throw new Error('createGenericCardProviderFormulaDefinitions requires connectorId');
  }
  return formulas
    .map((definition) => createFormulaDefinition(normalizedConnectorId, definition))
    .filter(Boolean);
}

export function buildGenericCardProviderSettingsFields(options = {}) {
  const source = asPlainObject(options);
  const providerName = normalizeText(source.providerName || 'Card provider');
  const sandboxApiBaseUrl = normalizeText(source.sandboxApiBaseUrl);
  const publicBaseUrl = normalizeText(source.publicBaseUrl || getPublicAppBaseUrl());
  const extraFields = Array.isArray(source.extraFields) ? source.extraFields : [];
  return [
    {
      key: 'label',
      label: 'Channel label',
      type: 'text',
      placeholder: normalizeText(source.defaultLabel || 'cards'),
      defaultValue: normalizeText(source.defaultLabel || 'cards'),
    },
    { key: 'enabled', label: 'Enabled', type: 'checkbox', defaultValue: true },
    {
      key: 'environment',
      label: 'Environment',
      type: 'select',
      defaultValue: 'sandbox',
      options: [
        { value: 'sandbox', label: 'Sandbox' },
        { value: 'prod', label: 'Production' },
      ],
    },
    {
      key: 'sandboxApiBaseUrl',
      label: 'Sandbox API base URL',
      type: 'text',
      placeholder: sandboxApiBaseUrl || `${providerName} sandbox API base URL`,
      defaultValue: sandboxApiBaseUrl,
    },
    {
      key: 'sandboxApiKey',
      label: 'Sandbox API key',
      type: 'password',
      placeholder: 'sandbox key',
      defaultValue: '',
    },
    {
      key: 'sandboxApiSecret',
      label: 'Sandbox API secret',
      type: 'password',
      placeholder: 'sandbox secret',
      defaultValue: '',
    },
    {
      key: 'sandboxWebhookSecret',
      label: 'Sandbox webhook secret',
      type: 'password',
      placeholder: 'optional sandbox shared secret',
      defaultValue: '',
    },
    {
      key: 'prodApiBaseUrl',
      label: 'Production API base URL',
      type: 'text',
      placeholder: `${providerName} production API base URL`,
      defaultValue: '',
    },
    {
      key: 'prodApiKey',
      label: 'Production API key',
      type: 'password',
      placeholder: 'production key',
      defaultValue: '',
    },
    {
      key: 'prodApiSecret',
      label: 'Production API secret',
      type: 'password',
      placeholder: 'production secret',
      defaultValue: '',
    },
    {
      key: 'prodWebhookSecret',
      label: 'Production webhook secret',
      type: 'password',
      placeholder: 'optional production shared secret',
      defaultValue: '',
    },
    {
      key: 'publicBaseUrl',
      label: 'Public app base URL',
      type: 'text',
      placeholder: publicBaseUrl,
      defaultValue: publicBaseUrl,
    },
  ].concat(extraFields);
}

export function buildGenericCardProviderHelp(options = {}) {
  const source = asPlainObject(options);
  const providerName = normalizeText(source.providerName || 'Card provider');
  const extraHelp = normalizeList(source.extraHelp);
  return [
    `Choose \`sandbox\` or \`prod\` in \`Environment\`, then fill credentials for that environment only in settings.`,
    `Use dedicated operator pages for sensitive reveal, operational review, and side-effectful card actions.`,
    `${providerName} adapters should expose normalized capabilities for cards, cardholders, transactions, controls, and review flows.`,
    'Do not persist large exports, generated documents, or fetched provider payloads inline in workbook/runtimeWorkbook; persist refs and hydrate the content only when preview or server compute needs it.',
  ].concat(extraHelp);
}
