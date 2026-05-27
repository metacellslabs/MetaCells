import { defineFormula } from './definition.js';
import {
  buildSelectDisplayValue,
  normalizeSelectOptionItems,
} from './select-runtime.js';

function readExistingSelection(engine, sheetId, cellId) {
  if (
    !engine ||
    !engine.storageService ||
    typeof engine.storageService.getCellComputedValue !== 'function'
  ) {
    return '';
  }
  return String(engine.storageService.getCellComputedValue(sheetId, cellId) || '');
}

function parseAttachment(engine, value) {
  return engine && typeof engine.parseAttachmentSource === 'function'
    ? engine.parseAttachmentSource(value)
    : null;
}

function attachmentLabel(attachment, fallback) {
  if (!attachment || typeof attachment !== 'object') return String(fallback || '').trim();
  return (
    String(attachment.name || '').trim() ||
    String(attachment.title || '').trim() ||
    String(attachment.generatedAs || '').trim() ||
    String(attachment.type || attachment.mimeType || '').trim() ||
    String(fallback || '').trim() ||
    'Attached file'
  );
}

function attachmentKind(attachment) {
  if (!attachment || typeof attachment !== 'object') return 'file';
  const generatedAs = String(attachment.generatedAs || '').trim().toLowerCase();
  const type = String(attachment.type || attachment.mimeType || '').trim().toLowerCase();
  const name = String(attachment.name || '').trim().toLowerCase();
  if (generatedAs === 'image' || type.indexOf('image/') === 0 || /\.(png|jpe?g|gif|webp|svg)$/i.test(name)) return 'image';
  if (generatedAs === 'video' || type.indexOf('video/') === 0 || /\.(mp4|mov|webm|m4v)$/i.test(name)) return 'video';
  if (generatedAs === 'audio' || type.indexOf('audio/') === 0 || /\.(mp3|wav|m4a|ogg)$/i.test(name)) return 'audio';
  if (generatedAs === 'pdf' || type === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf';
  if (generatedAs || type || attachment.artifactId || attachment.binaryArtifactId) return 'artifact';
  return 'file';
}

function serializeAttachment(attachment) {
  return '__ATTACHMENT__:' + JSON.stringify(attachment || {});
}

function readCellText(engine, sheetId, cellId, methodName) {
  if (
    !engine ||
    !engine.storageService ||
    typeof engine.storageService[methodName] !== 'function' ||
    !sheetId ||
    !cellId
  ) {
    return '';
  }
  return String(engine.storageService[methodName](sheetId, cellId) || '');
}

function parseSingleSelectNamedReference(raw) {
  const match = /^\s*=\s*SELECT\s*\(\s*@([A-Za-z_][A-Za-z0-9_]*)\s*\)\s*$/i.exec(
    String(raw || ''),
  );
  return match ? String(match[1] || '').trim() : '';
}

function buildOptionFromItem(item, engine, helpers) {
  const value = helpers.unwrapFormulaValue(item);
  const sheetId = item && item.sheetId ? String(item.sheetId || '') : '';
  const cellId = item && item.ref ? String(item.ref || '').toUpperCase() : '';
  const raw = readCellText(engine, sheetId, cellId, 'getCellValue');
  const computed = readCellText(engine, sheetId, cellId, 'getCellComputedValue');
  const display = readCellText(engine, sheetId, cellId, 'getCellDisplayValue');
  const valueText = String(value == null ? '' : value);
  const attachment =
    parseAttachment(engine, raw) ||
    parseAttachment(engine, computed) ||
    parseAttachment(engine, display) ||
    parseAttachment(engine, valueText) ||
    (item && item.attachment && typeof item.attachment === 'object'
      ? item.attachment
      : null);
  if (attachment) {
    const attachmentValue =
      parseAttachment(engine, raw)
        ? raw
        : parseAttachment(engine, computed)
          ? computed
          : parseAttachment(engine, display)
            ? display
            : parseAttachment(engine, valueText)
              ? valueText
              : serializeAttachment(attachment);
    return {
      label: attachmentLabel(attachment, display || computed || raw || valueText),
      value: attachmentValue,
      kind: attachmentKind(attachment),
      attachment,
    };
  }
  const optionValue = valueText.trim();
  const optionLabel = String(display || computed || valueText || raw || '').trim();
  return {
    label: optionLabel || optionValue,
    value: optionValue || optionLabel,
    kind: 'text',
  };
}

function buildReferencedSelectOptionItems(engine, sheetId, cellId, helpers, runtimeOptions) {
  if (
    !engine ||
    !engine.storageService ||
    typeof engine.storageService.resolveNamedCell !== 'function' ||
    typeof engine.regionToMultiValue !== 'function'
  ) {
    return [];
  }
  const raw = readCellText(engine, sheetId, cellId, 'getCellValue');
  const name = parseSingleSelectNamedReference(raw);
  if (!name) return [];
  const ref = engine.storageService.resolveNamedCell(name);
  if (!ref || !ref.sheetId) return [];
  const startCellId = String(ref.startCellId || ref.cellId || '').toUpperCase();
  const endCellId = String(ref.endCellId || ref.cellId || '').toUpperCase();
  if (!startCellId || !endCellId) return [];
  const multiValue = engine.regionToMultiValue(
    ref.sheetId,
    startCellId,
    endCellId,
    {},
    runtimeOptions || {},
    { source: '@' + name },
  );
  return normalizeSelectOptionItems(
    (Array.isArray(multiValue.items) ? multiValue.items : []).map((item) =>
      buildOptionFromItem(item, engine, helpers),
    ),
  );
}

function buildSelectOptionItems(args, engine, helpers, sheetId, cellId, runtimeOptions) {
  const referencedItems = buildReferencedSelectOptionItems(
    engine,
    sheetId,
    cellId,
    helpers,
    runtimeOptions,
  );
  if (referencedItems.length) return referencedItems;
  const multiValue = helpers.normalizeMultiValueArg(args, { empty: 'ignore' });
  const items = Array.isArray(multiValue.items) ? multiValue.items : [];
  if (!items.length) {
    return normalizeSelectOptionItems(helpers.flattenValues(args));
  }
  return normalizeSelectOptionItems(
    items.map((item) => buildOptionFromItem(item, engine, helpers)),
  );
}

export default defineFormula({
  name: 'SELECT',
  signature: 'SELECT(options)',
  summary:
    'Renders a dropdown in the cell and returns the selected option as the cell value.',
  examples: ['`=SELECT(@region)`', '`=SELECT(A1:A5)`'],
  execute: ({ args, engine, helpers, sheetId, cellId, options: runtimeOptions }) => {
    const selectOptions = buildSelectOptionItems(
      args,
      engine,
      helpers,
      sheetId,
      cellId,
      runtimeOptions,
    );
    const existingSelection = readExistingSelection(engine, sheetId, cellId);
    const selectedOption =
      selectOptions.find((option) => option.value === existingSelection) ||
      selectOptions.find((option) => option.label === existingSelection) ||
      selectOptions[0] ||
      null;
    const selected = selectedOption ? selectedOption.value : '';

    if (engine && typeof engine.setDisplayPlaceholder === 'function') {
      engine.setDisplayPlaceholder(
        runtimeOptions,
        buildSelectDisplayValue(selectOptions, selected),
      );
    }

    return selected;
  },
});
