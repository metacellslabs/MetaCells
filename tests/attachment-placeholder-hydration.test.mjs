import test from 'node:test';
import assert from 'node:assert/strict';

import { FormulaEngine } from '../imports/engine/formula-engine.js';

test('attachment references prefer artifact text over inline attachment placeholder', () => {
  const storageService = {
    getCellValue(sheetId, cellId) {
      if (sheetId === 'sheet-1' && cellId === 'A1') {
        return '__ATTACHMENT__:{"name":"policy.pdf","type":"application/pdf","content":"- [Attached file: policy.pdf]","contentArtifactId":"txt-artifact"}';
      }
      return '';
    },
    getCellComputedValue() {
      return '';
    },
    getCellState() {
      return 'resolved';
    },
    getCellDisplayValue(sheetId, cellId) {
      if (sheetId === 'sheet-1' && cellId === 'A1') return 'policy.pdf';
      return '';
    },
    resolveNamedCell() {
      return null;
    },
  };

  const formulaEngine = new FormulaEngine(
    storageService,
    {},
    () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    ['A1'],
  );
  formulaEngine.resolveAttachmentArtifactText = function (artifactId) {
    return artifactId === 'txt-artifact' ? 'Policy body' : '';
  };

  assert.equal(formulaEngine.evaluateCell('sheet-1', 'A1', {}), 'Policy body');
});
