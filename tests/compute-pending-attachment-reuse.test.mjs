import test from 'node:test';
import assert from 'node:assert/strict';

import {
  canReuseComputedCell,
  inferComputedCellState,
} from '../imports/api/sheets/server/compute.js';

test('inferComputedCellState keeps async attachment formula values pending', () => {
  const pendingValue =
    '__ATTACHMENT__:{"name":"clip.mp4","type":"video/mp4","generated":true,"pending":true,"statusText":"Generating video..."}';

  assert.equal(
    inferComputedCellState('=VIDEO(@B1)', pendingValue, null),
    'pending',
  );
});

test('canReuseComputedCell rejects pending attachment placeholders', () => {
  const pendingValue =
    '__ATTACHMENT__:{"name":"clip.mp4","type":"video/mp4","generated":true,"pending":true,"statusText":"Generating video..."}';
  const storageService = {
    getGeneratedCellSource() {
      return '';
    },
    getCellMeta() {
      return null;
    },
    getCellDisplayValue() {
      return 'clip.mp4';
    },
    getCellState() {
      return 'resolved';
    },
    getCellComputedValue() {
      return pendingValue;
    },
    getCellVersionInfo() {
      return { dependencySignature: 'sig-1' };
    },
  };

  assert.equal(
    canReuseComputedCell(
      storageService,
      'sheet-1',
      'C1',
      '=VIDEO(@B1)',
      'sig-1',
      false,
      false,
    ),
    false,
  );
});
