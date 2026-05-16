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

function stripPhoneDigits(value) {
  return normalizeText(value).replace(/\D/g, '');
}

function resolveReferencedRawPhone({
  phone,
  engine,
  sheetId,
  formulaSource,
  argIndex,
}) {
  const source = normalizeText(formulaSource);
  const match =
    /^sms\s*\(([\s\S]*)\)\s*$/i.exec(source) ||
    /^call\s*\(([\s\S]*)\)\s*$/i.exec(source);
  if (!match || !engine || typeof engine.splitTopLevelArgs !== 'function') {
    return phone;
  }

  const rawArgs = engine.splitTopLevelArgs(match[1]);
  const rawArg = normalizeText(rawArgs[argIndex]);
  const localCellMatch = /^@([A-Za-z]+[0-9]+)$/i.exec(rawArg);
  if (!localCellMatch || typeof engine.getMentionRawValue !== 'function') {
    return phone;
  }

  const rawPhone = normalizeText(
    engine.getMentionRawValue(sheetId, localCellMatch[1].toUpperCase()),
  );
  if (
    rawPhone.charAt(0) === '+' &&
    stripPhoneDigits(rawPhone) &&
    stripPhoneDigits(rawPhone) === stripPhoneDigits(phone)
  ) {
    return rawPhone;
  }
  return phone;
}

function phoneArgText(runtime) {
  const phone = scalarText(runtime.args, runtime.helpers, 0);
  if (!phone || phone.charAt(0) === '+') return phone;
  return resolveReferencedRawPhone({
    phone,
    engine: runtime.engine,
    sheetId: runtime.sheetId,
    formulaSource: runtime.formulaSource,
    argIndex: 0,
  });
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
  return (runtime) => {
    const { engine, options } = runtime;
    const payload =
      typeof buildPayload === 'function'
        ? buildPayload(runtime)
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
    execute: buildFormulaExecute((runtime) => {
      const { args, helpers } = runtime;
      const phone = phoneArgText(runtime);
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
    execute: buildFormulaExecute((runtime) => {
      const { args, helpers } = runtime;
      const phone = phoneArgText(runtime);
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
