import { defineFormula } from './definition.js';

function parseQuotedStringLiteral(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  if (
    (raw.charAt(0) === '"' && raw.charAt(raw.length - 1) === '"') ||
    (raw.charAt(0) === "'" && raw.charAt(raw.length - 1) === "'")
  ) {
    try {
      if (raw.charAt(0) === '"') return JSON.parse(raw);
    } catch (_error) {}
    return raw.slice(1, -1);
  }
  return raw;
}

function formatNextRun(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  return date.toLocaleString();
}

function readExistingDisplayValue(engine, sheetId, cellId) {
  if (
    !engine ||
    !engine.storageService ||
    typeof engine.storageService.getCellDisplayValue !== 'function'
  ) {
    return '';
  }
  return String(engine.storageService.getCellDisplayValue(sheetId, cellId) || '').trim();
}

function readCurrentFormulaArgs(engine, sheetId, cellId, options) {
  if (
    !engine ||
    typeof engine.getCellSourceValue !== 'function' ||
    typeof engine.splitFormulaArgumentList !== 'function'
  ) {
    return [];
  }
  const formulaSource = String(
    engine.getCellSourceValue(sheetId, cellId, options) || '',
  ).trim();
  const match = /^=\s*RUN_AT\s*\(([\s\S]*)\)\s*$/i.exec(formulaSource);
  if (!match) return [];
  return engine.splitFormulaArgumentList(String(match[1] || ''));
}

function validateTargetRaw(targetRaw) {
  const text = String(targetRaw == null ? '' : targetRaw).trim();
  if (!text) {
    throw new Error('RUN_AT target is required');
  }
  const mentionMatch = /^@(?:'[^']+'|[A-Za-z][A-Za-z0-9 _-]*)![A-Za-z]+[0-9]+$|^@[A-Za-z]+[0-9]+$/i.test(
    text,
  );
  if (mentionMatch) return;
  if (/^[A-Za-z_][A-Za-z0-9_]*\s*\(/.test(text)) return;
  throw new Error('RUN_AT target must be an @cell reference or a formula call');
}

export default defineFormula({
  name: 'RUN_AT',
  signature: 'RUN_AT(when, target, [with_confirmation])',
  summary:
    'Registers an explicit scheduled invocation at a specific date/time without executing the target during formula evaluation.',
  effectPolicy: {
    operation: 'schedule-run-at',
    oncePerInput: true,
  },
  examples: [
    '`=RUN_AT("2026-04-20 09:00", @A1)`',
    '`=RUN_AT("2026-04-20T09:00:00+03:00", @A1, false)`',
    '`=RUN_AT("2026-04-20 09:00", INSTAGRAM_POST(@B1, C1))`',
  ],
  execute: ({ args, engine, helpers, options, sheetId, cellId }) => {
    const whenValue =
      helpers && typeof helpers.firstScalar === 'function'
        ? helpers.firstScalar(args[0])
        : args[0];
    const whenText = String(whenValue == null ? '' : whenValue).trim();
    if (!whenText) {
      throw new Error('RUN_AT requires a date/time value');
    }
    const parsed = new Date(whenText);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error(
        'RUN_AT accepts explicit date/time values only. Use RUN_ON for natural-language schedules.',
      );
    }

    const rawArgs = readCurrentFormulaArgs(engine, sheetId, cellId, options);
    const targetRaw =
      rawArgs.length >= 2
        ? rawArgs[1]
        : typeof args[1] === 'undefined'
          ? ''
          : args[1];
    validateTargetRaw(targetRaw);

    const withConfirmationRaw =
      rawArgs.length >= 3
        ? parseQuotedStringLiteral(rawArgs[2]).trim().toLowerCase()
        : '';
    const withConfirmation = withConfirmationRaw
      ? !['false', '0', 'no', 'off'].includes(withConfirmationRaw)
      : true;

    const existingDisplayValue = readExistingDisplayValue(engine, sheetId, cellId);
    const displayValue =
      existingDisplayValue.indexOf('Next run on ') === 0 ||
      existingDisplayValue.indexOf('No future runs') === 0 ||
      existingDisplayValue.indexOf('Schedule ') === 0 ||
      existingDisplayValue.indexOf('Paused.') === 0 ||
      existingDisplayValue.indexOf('Removed.') === 0
        ? existingDisplayValue
        : `Next run on ${formatNextRun(parsed)}`;

    const runtimeMeta =
      engine && typeof engine.getRuntimeMeta === 'function'
        ? engine.getRuntimeMeta(options)
        : null;
    if (runtimeMeta && typeof runtimeMeta === 'object') {
      runtimeMeta.displayValue = displayValue;
      runtimeMeta.scheduleFormulaInvocation = {
        pending: false,
        formulaName: 'RUN_AT',
        when: parsed.toISOString(),
        targetRaw: String(targetRaw == null ? '' : targetRaw).trim(),
        withConfirmation,
      };
    }
    return displayValue;
  },
});
