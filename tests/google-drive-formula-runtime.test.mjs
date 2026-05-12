import test from 'node:test';
import assert from 'node:assert/strict';

import { googleDriveChannelFormulaDefinitions } from '../imports/api/channels/extensions/googledrive/formulas.js';

function firstScalar(value) {
  return Array.isArray(value) ? value[0] : value;
}

function executeFormula(name, args) {
  const formula = googleDriveChannelFormulaDefinitions.find(
    (definition) => String(definition && definition.name) === name,
  );
  assert.ok(formula, `expected ${name} formula`);
  const runtimeMeta = {};
  const dependencies = [];
  const result = formula.execute({
    args,
    helpers: { firstScalar },
    engine: {
      recordDependencyChannel(_options, connectorId) {
        dependencies.push(connectorId);
      },
      getRuntimeMeta() {
        return runtimeMeta;
      },
    },
    options: {},
  });
  return { result, runtimeMeta, dependencies };
}

test('DRIVE_SEARCH treats a numeric second argument as limit', () => {
  const { result, runtimeMeta, dependencies } = executeFormula('DRIVE_SEARCH', [
    'invoice',
    25,
  ]);

  assert.equal(result, '...');
  assert.deepEqual(dependencies, ['google-drive']);
  assert.deepEqual(runtimeMeta.channelFormulaInvocation, {
    pending: true,
    connectorId: 'google-drive',
    kind: 'search',
    channelLabel: 'drive',
    query: 'invoice',
    limit: 25,
    statusText: 'Searching Google Drive...',
  });
});

test('DRIVE_SEARCH keeps explicit channel label and limit', () => {
  const { runtimeMeta } = executeFormula('DRIVE_SEARCH', [
    'invoice',
    'drive-2',
    10,
  ]);

  assert.equal(runtimeMeta.channelFormulaInvocation.channelLabel, 'drive-2');
  assert.equal(runtimeMeta.channelFormulaInvocation.limit, 10);
});
