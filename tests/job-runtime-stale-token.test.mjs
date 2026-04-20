import test from 'node:test';
import assert from 'node:assert/strict';

import {
  clearRuntimeCellJobTokensForTest,
  findStaleCellJobByRuntimeToken,
  registerLatestCellJobToken,
} from '../imports/api/jobs/runtime/stale-check.js';

function buildCellJob({
  id,
  dedupeKey,
  createdAt,
  sourceVersion,
  sourceCellId = 'C3',
}) {
  return {
    _id: id,
    dedupeKey,
    stalePolicy: 'cell-latest',
    createdAt: new Date(createdAt),
    payload: {
      queueMeta: {
        sheetDocumentId: 'doc-1',
        activeSheetId: 'sheet-1',
        sourceCellId,
        sourceVersion,
        formulaKind: 'ask',
      },
    },
  };
}

test('runtime cell job token skips older queued job before long-running execution', () => {
  clearRuntimeCellJobTokensForTest();
  const older = buildCellJob({
    id: 'job-old',
    dedupeKey: 'ask:old',
    createdAt: '2026-04-20T10:00:00.000Z',
    sourceVersion: 1,
  });
  const newer = buildCellJob({
    id: 'job-new',
    dedupeKey: 'ask:new',
    createdAt: '2026-04-20T10:00:01.000Z',
    sourceVersion: 2,
  });

  registerLatestCellJobToken(older);
  assert.equal(findStaleCellJobByRuntimeToken(older), null);

  registerLatestCellJobToken(newer);
  const stale = findStaleCellJobByRuntimeToken(older);

  assert.ok(stale);
  assert.equal(stale._id, 'job-new');
  assert.equal(stale.reason, 'runtime-cell-token-superseded');
  assert.equal(stale.sourceVersion, 2);
  assert.equal(findStaleCellJobByRuntimeToken(newer), null);
});

test('runtime cell job token keeps newer token when an older job is registered later', () => {
  clearRuntimeCellJobTokensForTest();
  const newer = buildCellJob({
    id: 'job-new',
    dedupeKey: 'ask:new',
    createdAt: '2026-04-20T10:00:05.000Z',
    sourceVersion: 3,
  });
  const older = buildCellJob({
    id: 'job-old',
    dedupeKey: 'ask:old',
    createdAt: '2026-04-20T10:00:04.000Z',
    sourceVersion: 2,
  });

  registerLatestCellJobToken(newer);
  registerLatestCellJobToken(older);

  const stale = findStaleCellJobByRuntimeToken(older);
  assert.ok(stale);
  assert.equal(stale._id, 'job-new');
  assert.equal(findStaleCellJobByRuntimeToken(newer), null);
});

