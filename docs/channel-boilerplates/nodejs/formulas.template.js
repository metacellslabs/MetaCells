import { defineFormula } from '../../../imports/engine/formulas/definition.js';

const __PROVIDER_CONSTANT__CONNECTOR_ID = '__CHANNEL_ID__';
const __PROVIDER_CONSTANT__DEFAULT_LABEL = '__PROVIDER_SLUG__';

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function scalarText(args, helpers, index) {
  return normalizeText(
    helpers.firstScalar(args[index]) == null ? '' : helpers.firstScalar(args[index]),
  );
}

function withChannelRuntimeMeta(runtimeMeta, payload) {
  if (!runtimeMeta || typeof runtimeMeta !== 'object') return;
  runtimeMeta.displayValue = normalizeText(payload.statusText);
  runtimeMeta.channelFormulaInvocation = {
    pending: true,
    connectorId: __PROVIDER_CONSTANT__CONNECTOR_ID,
    ...payload,
  };
}

function buildFormulaExecute(buildPayload) {
  return ({ args, helpers, engine, options }) => {
    const payload =
      typeof buildPayload === 'function'
        ? buildPayload({ args, helpers, engine, options })
        : null;
    if (!payload) return '';
    if (engine && typeof engine.recordDependencyChannel === 'function') {
      engine.recordDependencyChannel(options, __PROVIDER_CONSTANT__CONNECTOR_ID);
    }
    const runtimeMeta =
      engine && typeof engine.getRuntimeMeta === 'function'
        ? engine.getRuntimeMeta(options)
        : null;
    withChannelRuntimeMeta(runtimeMeta, payload);
    return '...';
  };
}

export const __PROVIDER_CONSTANT__formulaDefinitions = [
  defineFormula({
    name: '__PROVIDER_FUNCTION__SEARCH',
    signature: '__PROVIDER_FUNCTION__SEARCH(query, [channelLabel], [limit])',
    summary: 'Searches the provider and spills normalized rows.',
    examples: ['`=__PROVIDER_FUNCTION__SEARCH("invoice")`'],
    execute: buildFormulaExecute(({ args, helpers }) => {
      const query = scalarText(args, helpers, 0);
      const channelLabel = scalarText(args, helpers, 1) || __PROVIDER_CONSTANT__DEFAULT_LABEL;
      const limit = Math.max(1, Math.min(100, parseInt(scalarText(args, helpers, 2), 10) || 20));
      if (!query) return null;
      return {
        kind: 'search',
        channelLabel,
        query,
        limit,
        statusText: 'Searching __PROVIDER_NAME__...',
      };
    }),
  }),
];
