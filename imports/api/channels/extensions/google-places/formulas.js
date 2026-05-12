import { defineFormula } from '../../../../engine/formulas/definition.js';

const GOOGLE_PLACES_CONNECTOR_ID = 'google-places';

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
    connectorId: GOOGLE_PLACES_CONNECTOR_ID,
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
      engine.recordDependencyChannel(options, GOOGLE_PLACES_CONNECTOR_ID);
    }
    const runtimeMeta =
      engine && typeof engine.getRuntimeMeta === 'function'
        ? engine.getRuntimeMeta(options)
        : null;
    withChannelRuntimeMeta(runtimeMeta, payload);
    return '...';
  };
}

export const googlePlacesChannelFormulaDefinitions = [
  defineFormula({
    name: 'PLACES',
    aliases: ['GOOGLE_PLACES', 'GOOGLE_MAP', 'GOOGLE_MAPS'],
    signature: 'PLACES(request, [channelLabel])',
    summary:
      'Finds nearby organizations from Google Places and spills `phone`, `address`, `name`, `website`, and `rating` rows.',
    effectPolicy: {
      operation: 'channel:google-places:places',
      oncePerInput: true,
    },
    examples: [
      '`=PLACES("10 dentists within 5 km of Kamppi Helsinki")`',
      '`=PLACES("coffee shops near 1600 Amphitheatre Parkway")`',
      '`=PLACES("аптеки рядом с метро Арбатская")`',
    ],
    execute: buildFormulaExecute(({ args, helpers }) => {
      const request = scalarText(args, helpers, 0);
      const channelLabel = scalarText(args, helpers, 1) || 'places';
      if (!request) return null;
      return {
        kind: 'places',
        channelLabel,
        request,
        statusText: 'Searching Google Places...',
      };
    }),
  }),
];
