import { defineFormula } from './definition.js';

function normalizeName(value, helpers) {
  const scalar = helpers.firstScalar(value);
  return String(scalar == null ? '' : scalar).trim();
}

function normalizeTarget(value) {
  const target = value && typeof value === 'object' ? value : null;
  if (!target || target.kind !== 'set-name-target') {
    throw new Error('First argument must be a cell or range reference.');
  }
  return target;
}

function buildTargetKey(target) {
  if (target.startCellId && target.endCellId) {
    return [
      String(target.sheetId || ''),
      String(target.startCellId || '').toUpperCase(),
      String(target.endCellId || '').toUpperCase(),
    ].join(':');
  }
  return [
    String(target.sheetId || ''),
    String(target.cellId || '').toUpperCase(),
  ].join(':');
}

function assertSetNameClaim({ options, target, name, cellId }) {
  const opts = options && typeof options === 'object' ? options : {};
  const claims =
    opts.setNameFormulaClaims && typeof opts.setNameFormulaClaims === 'object'
      ? opts.setNameFormulaClaims
      : null;
  if (!claims) return;

  const key = buildTargetKey(target);
  const nextName = String(name || '').trim();
  const ownerCellId = String(cellId || '').toUpperCase();
  const existing = claims[key] && typeof claims[key] === 'object' ? claims[key] : null;
  if (
    existing &&
    String(existing.name || '') !== nextName &&
    String(existing.ownerCellId || '').toUpperCase() !== ownerCellId
  ) {
    throw new Error('Another SET_NAME formula already targets this cell.');
  }
  claims[key] = {
    name: nextName,
    ownerCellId,
  };
}

export default defineFormula({
  name: 'SET_NAME',
  signature: 'SET_NAME(cell_ref, name)',
  summary: 'Assigns or clears a workbook name for a target cell or range.',
  effectPolicy: {
    operation: 'set-name',
    oncePerInput: true,
  },
  examples: [
    '`=SET_NAME(@C4, "customer_total")`',
    '`=SET_NAME(@C4, @A4)`',
    '`=SET_NAME(@B2:D8, "forecast_inputs")`',
  ],
  execute: ({ args, engine, helpers, options, cellId }) => {
    const target = normalizeTarget(args[0]);
    const name = normalizeName(args[1], helpers);
    assertSetNameClaim({ options, target, name, cellId });

    if (
      !engine ||
      !engine.storageService ||
      typeof engine.storageService.setCellName !== 'function'
    ) {
      throw new Error('Named-cell storage is unavailable.');
    }

    const result = engine.storageService.setCellName(
      target.sheetId,
      target.cellId || target.startCellId,
      name,
      target.startCellId && target.endCellId
        ? {
            startCellId: target.startCellId,
            endCellId: target.endCellId,
          }
        : null,
    );

    if (!result || result.ok !== true) {
      throw new Error((result && result.error) || 'Unable to set cell name.');
    }

    return String(result.name || '');
  },
});
