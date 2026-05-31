import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildCellRenderModel,
  formatCellDisplay,
} from '../imports/ui/metacell/runtime/cell-render-model.js';

function createApp({
  format = 'text',
  displayValue = '',
  locale = 'en-US',
  cellState = 'resolved',
} = {}) {
  return {
    workbookLocale: locale,
    getCellMeta() {
      return null;
    },
    storage: {
      getCellValue() {
        return '=A1';
      },
      getCellDisplayValue() {
        return displayValue;
      },
      getCellComputedValue() {
        return displayValue;
      },
      getCellState() {
        return cellState;
      },
      getCellError() {
        return '';
      },
      getGeneratedCellSource() {
        return '';
      },
      getCellSchedule() {
        return null;
      },
      getCellPresentation() {
        return { format };
      },
      getCellFormat() {
        return format;
      },
    },
    aiService: {
      getMode() {
        return 'auto';
      },
    },
  };
}

test('date format renders spreadsheet serials as dates', () => {
  const app = createApp({ format: 'date', displayValue: '46154' });

  assert.equal(
    formatCellDisplay(app, 'sheet-1', 'A1', '46154', {}),
    '05/12/2026',
  );
});

test('time and datetime formats render spreadsheet serial fractions', () => {
  const timeApp = createApp({ format: 'time', displayValue: '46154.5' });
  const dateTimeApp = createApp({ format: 'datetime', displayValue: '46154.5' });

  assert.match(
    formatCellDisplay(timeApp, 'sheet-1', 'A1', '46154.5', {}),
    /12:00:00\s?(PM)?/i,
  );
  assert.match(
    formatCellDisplay(dateTimeApp, 'sheet-1', 'A1', '46154.5', {}),
    /05\/12\/2026.*12:00:00/i,
  );
});

test('render model applies date formatting to computed formula serials', () => {
  const app = createApp({ format: 'date', displayValue: '46154' });

  const model = buildCellRenderModel(app, 'sheet-1', 'A1', {});

  assert.equal(model.displayValue, '05/12/2026');
  assert.equal(model.formatMeta.format, 'date');
});

test('render model canonicalizes numeric cell status codes', () => {
  const app = createApp({ displayValue: 'done', cellState: 6 });

  const model = buildCellRenderModel(app, 'sheet-1', 'A1', {});

  assert.equal(model.cellState, 'resolved');
  assert.equal(model.displayValue, 'done');
});
