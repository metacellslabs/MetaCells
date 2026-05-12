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
  const match = /^=\s*RUN_ON\s*\(([\s\S]*)\)\s*$/i.exec(formulaSource);
  if (!match) return [];
  return engine.splitFormulaArgumentList(String(match[1] || ''));
}

function validateTargetRaw(targetRaw) {
  const text = String(targetRaw == null ? '' : targetRaw).trim();
  if (!text) {
    throw new Error('RUN_ON target is required');
  }
  const mentionMatch = /^@(?:'[^']+'|[A-Za-z][A-Za-z0-9 _-]*)![A-Za-z]+[0-9]+$|^@[A-Za-z]+[0-9]+$/i.test(
    text,
  );
  if (mentionMatch) return;
  if (/^[A-Za-z_][A-Za-z0-9_]*\s*\(/.test(text)) return;
  throw new Error('RUN_ON target must be an @cell reference or a formula call');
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

export default defineFormula({
  name: 'RUN_ON',
  signature: 'RUN_ON(description, target, [with_confirmation])',
  summary:
    'Registers an explicit scheduled invocation from a natural-language schedule description without executing the target during formula evaluation.',
  effectPolicy: {
    operation: 'schedule-run-on',
    oncePerInput: true,
  },
  examples: [
    '`=RUN_ON("every weekday at 09:00", @A1)`',
    '`=RUN_ON("tomorrow at 14:30", @A1, false)`',
    '`=RUN_ON("every monday at 08:00", INSTAGRAM_POST(@B1, C1))`',
  ],
  execute: ({ args, engine, helpers, options, sheetId, cellId }) => {
    const descriptionValue =
      helpers && typeof helpers.firstScalar === 'function'
        ? helpers.firstScalar(args[0])
        : args[0];
    const descriptionText = String(descriptionValue == null ? '' : descriptionValue).trim();
    if (!descriptionText) {
      throw new Error('RUN_ON requires a schedule description');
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
        : 'Resolving schedule...';

    const runtimeMeta =
      engine && typeof engine.getRuntimeMeta === 'function'
        ? engine.getRuntimeMeta(options)
        : null;
    if (runtimeMeta && typeof runtimeMeta === 'object') {
      runtimeMeta.displayValue = displayValue;
      runtimeMeta.scheduleFormulaInvocation = {
        pending: true,
        formulaName: 'RUN_ON',
        description: descriptionText,
        targetRaw: String(targetRaw == null ? '' : targetRaw).trim(),
        withConfirmation,
      };
    }
    return displayValue;
  },
});
