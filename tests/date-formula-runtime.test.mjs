import test from 'node:test';
import assert from 'node:assert/strict';

import { FormulaEngine } from '../imports/engine/formula-engine.js';

function createFormulaEngine(cells, { formats = {} } = {}) {
  const normalizedCells = {};
  const normalizedFormats = {};
  const cellIds = Object.keys(cells || {}).map((cellId) => String(cellId).toUpperCase());
  for (const cellId of cellIds) {
    normalizedCells[cellId] = String(cells[cellId] == null ? '' : cells[cellId]);
  }
  for (const [cellId, format] of Object.entries(formats || {})) {
    normalizedFormats[String(cellId).toUpperCase()] = String(format || 'text');
  }

  const storageService = {
    listAllCellIds() {
      return cellIds.map((cellId) => ({ sheetId: 'sheet-1', cellId }));
    },
    getCellValue(_sheetId, cellId) {
      return normalizedCells[String(cellId || '').toUpperCase()] || '';
    },
    getCellComputedValue(_sheetId, cellId) {
      return normalizedCells[String(cellId || '').toUpperCase()] || '';
    },
    getCellDisplayValue(_sheetId, cellId) {
      return normalizedCells[String(cellId || '').toUpperCase()] || '';
    },
    getCellState() {
      return 'resolved';
    },
    getCellMeta() {
      return null;
    },
    getCellFormat(_sheetId, cellId) {
      return normalizedFormats[String(cellId || '').toUpperCase()] || 'text';
    },
    getGeneratedCellSource() {
      return '';
    },
    resolveNamedCell() {
      return null;
    },
  };

  return new FormulaEngine(
    storageService,
    {
      getMode() {
        return 'auto';
      },
    },
    () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    cellIds,
  );
}

test('date-formatted mentions add numeric days like spreadsheet dates', () => {
  const engine = createFormulaEngine(
    {
      J5: '12/05/26',
      K5: '=@J5+12',
    },
    { formats: { J5: 'date' } },
  );

  assert.equal(engine.evaluateCell('sheet-1', 'K5', {}), '2026-05-24');
});

test('date-formatted direct cell references add numeric days', () => {
  const engine = createFormulaEngine(
    {
      J5: '12/05/26',
      K5: '=J5+12',
    },
    { formats: { J5: 'date' } },
  );

  assert.equal(engine.evaluateCell('sheet-1', 'K5', {}), '2026-05-24');
});

test('date-formatted mentions subtract to day differences', () => {
  const engine = createFormulaEngine(
    {
      A1: '2026-05-24',
      A2: '2026-05-12',
      A3: '=@A1-@A2',
    },
    { formats: { A1: 'date', A2: 'date' } },
  );

  assert.equal(engine.evaluateCell('sheet-1', 'A3', {}), 12);
});

test('plain text date-looking values still concatenate with plus', () => {
  const engine = createFormulaEngine({
    A1: '12/05/26',
    A2: '=@A1+12',
  });

  assert.equal(engine.evaluateCell('sheet-1', 'A2', {}), '12/05/2612');
});

test('DATE returns a spreadsheet date that participates in date arithmetic', () => {
  const engine = createFormulaEngine({
    A1: '=DATE(2026,5,12)',
    A2: '=DATE(2026,5,12)+12',
    A3: '=DATE(2026,13,1)',
  });

  assert.equal(engine.evaluateCell('sheet-1', 'A1', {}), '2026-05-12');
  assert.equal(engine.evaluateCell('sheet-1', 'A2', {}), '2026-05-24');
  assert.equal(engine.evaluateCell('sheet-1', 'A3', {}), '2027-01-01');
});

test('DATEVALUE returns spreadsheet serial numbers', () => {
  const engine = createFormulaEngine({
    A1: '=DATEVALUE("2026-05-12")',
    A2: '=DATEVALUE(DATE(2026,5,12))',
    A3: '=DATEVALUE("2026-05-24")-DATEVALUE("2026-05-12")',
  });

  assert.equal(engine.evaluateCell('sheet-1', 'A1', {}), 46154);
  assert.equal(engine.evaluateCell('sheet-1', 'A2', {}), 46154);
  assert.equal(engine.evaluateCell('sheet-1', 'A3', {}), 12);
});

test('YEAR MONTH and DAY extract date parts', () => {
  const engine = createFormulaEngine({
    A1: '=YEAR(DATE(2026,5,12))',
    A2: '=MONTH(DATE(2026,5,12))',
    A3: '=DAY(DATE(2026,5,12))',
  });

  assert.equal(engine.evaluateCell('sheet-1', 'A1', {}), 2026);
  assert.equal(engine.evaluateCell('sheet-1', 'A2', {}), 5);
  assert.equal(engine.evaluateCell('sheet-1', 'A3', {}), 12);
});

test('EDATE and EOMONTH handle month boundaries', () => {
  const engine = createFormulaEngine({
    A1: '=EDATE(DATE(2026,5,31),1)',
    A2: '=EOMONTH(DATE(2026,5,12),0)',
    A3: '=EOMONTH(DATE(2026,5,12),1)',
  });

  assert.equal(engine.evaluateCell('sheet-1', 'A1', {}), '2026-06-30');
  assert.equal(engine.evaluateCell('sheet-1', 'A2', {}), '2026-05-31');
  assert.equal(engine.evaluateCell('sheet-1', 'A3', {}), '2026-06-30');
});

test('WEEKDAY and WEEKNUM expose common spreadsheet calendar numbers', () => {
  const engine = createFormulaEngine({
    A1: '=WEEKDAY(DATE(2026,5,12))',
    A2: '=WEEKDAY(DATE(2026,5,12),2)',
    A3: '=WEEKNUM(DATE(2026,1,1))',
  });

  assert.equal(engine.evaluateCell('sheet-1', 'A1', {}), 3);
  assert.equal(engine.evaluateCell('sheet-1', 'A2', {}), 2);
  assert.equal(engine.evaluateCell('sheet-1', 'A3', {}), 1);
});

test('TIME and time part formulas use spreadsheet day fractions', () => {
  const engine = createFormulaEngine({
    A1: '=TIME(12,0,0)',
    A2: '=HOUR(TIME(13,30,45))',
    A3: '=MINUTE(TIME(13,30,45))',
    A4: '=SECOND(TIME(13,30,45))',
    A5: '=HOUR(TIMEVALUE("1:30 PM"))',
  });

  assert.equal(engine.evaluateCell('sheet-1', 'A1', {}), 0.5);
  assert.equal(engine.evaluateCell('sheet-1', 'A2', {}), 13);
  assert.equal(engine.evaluateCell('sheet-1', 'A3', {}), 30);
  assert.equal(engine.evaluateCell('sheet-1', 'A4', {}), 45);
  assert.equal(engine.evaluateCell('sheet-1', 'A5', {}), 13);
});

test('date comparisons use spreadsheet serial values', () => {
  const engine = createFormulaEngine({
    A1: '=DATE(2026,5,12)=DATE(2026,5,12)',
    A2: '=DATE(2026,5,12)<>DATE(2026,5,13)',
    A3: '=DATE(2026,5,12)+12>DATE(2026,5,20)',
    A4: '=DATE(2026,5,12)<=DATE(2026,5,12)',
  });

  assert.equal(engine.evaluateCell('sheet-1', 'A1', {}), true);
  assert.equal(engine.evaluateCell('sheet-1', 'A2', {}), true);
  assert.equal(engine.evaluateCell('sheet-1', 'A3', {}), true);
  assert.equal(engine.evaluateCell('sheet-1', 'A4', {}), true);
});

test('NOW returns a spreadsheet date-time serial accepted by date and time part formulas', () => {
  const engine = createFormulaEngine({
    A1: '=NOW()',
    A2: '=YEAR(NOW())',
    A3: '=HOUR(NOW())',
  });

  const nowSerial = engine.evaluateCell('sheet-1', 'A1', {});
  assert.equal(typeof nowSerial, 'number');
  assert.equal(nowSerial > 40000, true);
  assert.equal(engine.evaluateCell('sheet-1', 'A2', {}), new Date().getFullYear());
  const hour = engine.evaluateCell('sheet-1', 'A3', {});
  assert.equal(Number.isInteger(hour), true);
  assert.equal(hour >= 0 && hour <= 23, true);
});

test('COUNTIF SUMIF and FILTER compare date-formatted ranges as spreadsheet dates', () => {
  const engine = createFormulaEngine(
    {
      A1: '2026-05-10',
      A2: '2026-05-12',
      A3: '2026-05-24',
      B1: '10',
      B2: '20',
      B3: '30',
      C1: '=COUNTIF(A1:A3, ">=2026-05-12")',
      C2: '=SUMIF(A1:A3, ">=2026-05-12", B1:B3)',
      C3: '=FILTER(B1:B3, A1:A3, ">2026-05-12")',
    },
    { formats: { A1: 'date', A2: 'date', A3: 'date' } },
  );

  assert.equal(engine.evaluateCell('sheet-1', 'C1', {}), 2);
  assert.equal(engine.evaluateCell('sheet-1', 'C2', {}), 50);
  assert.equal(engine.evaluateCell('sheet-1', 'C3', {}), '30');
});

test('COUNTIF date criteria uses date-formatted slash dates without string ordering', () => {
  const engine = createFormulaEngine(
    {
      A1: '02/05/26',
      A2: '12/05/26',
      A3: '24/05/26',
      B1: '=COUNTIF(A1:A3, ">2026-05-10")',
    },
    { formats: { A1: 'date', A2: 'date', A3: 'date' } },
  );

  assert.equal(engine.evaluateCell('sheet-1', 'B1', {}), 2);
});
