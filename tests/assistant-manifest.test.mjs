import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildAssistantManifestFromSettings,
} from '../imports/api/assistant/index.js';
import { getRegisteredFormulas } from '../imports/engine/formulas/index.js';

test('assistant manifest includes every registered formula from the formula registry', () => {
  const manifest = buildAssistantManifestFromSettings('assistant-test', {}, {});
  const assistantFormulaNames = new Set(
    manifest.formulas.map((formula) => String(formula.name || '').toUpperCase()),
  );
  const registeredFormulaNames = getRegisteredFormulas().map((formula) =>
    String(formula.name || '').toUpperCase(),
  );

  assert.ok(registeredFormulaNames.length > 0);
  assert.deepEqual(
    Array.from(assistantFormulaNames).sort(),
    Array.from(new Set(registeredFormulaNames)).sort(),
  );
});

test('assistant manifest advertises formula syntax, formats, reports, and media capabilities', () => {
  const manifest = buildAssistantManifestFromSettings('assistant-test', {}, {});

  assert.deepEqual(manifest.formulaLanguage.aiCellModel.resultModes, [
    'value',
    'list',
    'table',
  ]);
  assert.ok(
    manifest.formulaLanguage.mentions.some((item) => item.syntax === '@@brief'),
  );
  assert.ok(manifest.formatting.formats.includes('currency_usd'));
  assert.ok(manifest.formatting.presentationFields.includes('wrapText'));
  assert.ok(
    manifest.reports.syntaxGuidance.some((item) =>
      item.includes("Input:@'Sheet 1'!B2"),
    ),
  );
  assert.ok(
    manifest.reports.syntaxGuidance.some((item) =>
      item.includes("File:@'Sheet 1'!C6"),
    ),
  );
  assert.ok(
    manifest.media.formulas.some((formula) => formula.name === 'IMAGE'),
  );
  assert.ok(
    manifest.media.formulas.some((formula) => formula.name === 'PDF'),
  );
  assert.ok(manifest.media.generatedTypes.includes('video/mp4'));
});
