import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildVirtualFormulaPackageRevision,
} from '../imports/api/virtual-formulas/index.js';

test('virtual formula package revision is stable for identical exports', () => {
  const pkg = {
    manifest: { title: 'Revision Smoke' },
    definition: {
      name: 'Revision Smoke',
      inputs: [{ name: 'topic', type: 'string' }],
      outputs: [{ name: 'script', type: 'string' }],
      executionGraph: {
        version: 1,
        nodes: [{ id: 'finalize', kind: 'finalize' }],
      },
    },
  };

  const first = buildVirtualFormulaPackageRevision(pkg);
  const second = buildVirtualFormulaPackageRevision(first.package, first.revision);

  assert.equal(second.revision.revisionId, first.revision.revisionId);
  assert.equal(second.revision.formulaVersion, first.revision.formulaVersion);
  assert.equal(second.revision.previousRevisionId, '');
});

test('virtual formula package revision bumps and links on re-export change', () => {
  const pkg = {
    manifest: { title: 'Revision Smoke' },
    definition: {
      name: 'Revision Smoke',
      inputs: [{ name: 'topic', type: 'string' }],
      outputs: [{ name: 'script', type: 'string' }],
      executionGraph: {
        version: 1,
        nodes: [{ id: 'finalize', kind: 'finalize' }],
      },
    },
  };
  const first = buildVirtualFormulaPackageRevision(pkg);
  const changed = buildVirtualFormulaPackageRevision(
    {
      ...pkg,
      definition: {
        ...pkg.definition,
        executionGraph: {
          version: 1,
          nodes: [
            { id: 'capture-inputs', kind: 'capture-inputs' },
            { id: 'finalize', kind: 'finalize', dependsOn: ['capture-inputs'] },
          ],
        },
      },
    },
    first.revision,
  );

  assert.notEqual(changed.revision.revisionId, first.revision.revisionId);
  assert.equal(changed.revision.previousRevisionId, first.revision.revisionId);
  assert.equal(changed.revision.changeKind, 'patch');
  assert.equal(changed.revision.compatibility, 'compatible');
  assert.equal(changed.revision.formulaVersion, '1.0.1');
  assert.equal(changed.package.definition.packageRevisionId, changed.revision.revisionId);
});
