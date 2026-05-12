import { defineFormula } from '../../../../engine/formulas/definition.js';

const VOICE_CONNECTOR_ID = 'voice';
const VOICE_CHANNEL_LABEL = 'voice';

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
    connectorId: VOICE_CONNECTOR_ID,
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
      engine.recordDependencyChannel(options, VOICE_CONNECTOR_ID);
    }
    const runtimeMeta =
      engine && typeof engine.getRuntimeMeta === 'function'
        ? engine.getRuntimeMeta(options)
        : null;
    withChannelRuntimeMeta(runtimeMeta, payload);
    return '...';
  };
}

export const voiceChannelFormulaDefinitions = [
  defineFormula({
    name: 'SMS',
    signature: 'sms(phone, text, [channelLabel])',
    summary: 'Sends an SMS through the configured voice channel and returns the message status.',
    effectPolicy: {
      operation: 'channel:voice:sms',
      oncePerInput: true,
    },
    examples: [
      '`=sms(A2, "Thanks. Confirming Tuesday at 14:00.")`',
      '`=SMS("+15551234567", B2, "voice")`',
    ],
    execute: buildFormulaExecute(({ args, helpers }) => {
      const phone = scalarText(args, helpers, 0);
      const text = scalarText(args, helpers, 1);
      const channelLabel = scalarText(args, helpers, 2) || VOICE_CHANNEL_LABEL;
      if (!phone || !text) return null;
      return {
        kind: 'sms',
        channelLabel,
        phone,
        text,
        statusText: 'Sending SMS...',
      };
    }),
  }),
  defineFormula({
    name: 'CALL',
    signature: 'call(phone, task, [channelLabel])',
    summary: 'Places an outbound voice call that speaks the task text.',
    effectPolicy: {
      operation: 'channel:voice:call',
      oncePerInput: true,
    },
    examples: [
      '`=call(A2, "Ask whether they can meet this week.")`',
      '`=CALL("+15551234567", B2, "voice")`',
    ],
    execute: buildFormulaExecute(({ args, helpers }) => {
      const phone = scalarText(args, helpers, 0);
      const task = scalarText(args, helpers, 1);
      const channelLabel = scalarText(args, helpers, 2) || VOICE_CHANNEL_LABEL;
      if (!phone || !task) return null;
      return {
        kind: 'call',
        channelLabel,
        phone,
        task,
        statusText: 'Starting call...',
      };
    }),
  }),
];
