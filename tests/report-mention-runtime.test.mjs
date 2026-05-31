import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveReportMention } from '../imports/ui/metacell/runtime/report-mention-runtime.js';
import { parseAttachmentSourceValue } from '../imports/engine/attachment-source.js';

function createReportMentionApp({ raw = '', computed = '', display = '' } = {}) {
  return {
    findSheetIdByName(name) {
      return String(name || '') === 'Manual' ? 'sheet-1' : '';
    },
    readCellMentionValue(sheetId, cellId) {
      return sheetId === 'sheet-1' && cellId === 'B3'
        ? String(display || computed || raw || '')
        : '';
    },
    parseAttachmentSource(value) {
      return parseAttachmentSourceValue(value);
    },
    storage: {
      resolveNamedCell(name) {
        return String(name || '') === 'policy_file'
          ? { sheetId: 'sheet-1', cellId: 'B3' }
          : null;
      },
      getCellValue(sheetId, cellId) {
        return sheetId === 'sheet-1' && cellId === 'B3' ? String(raw || '') : '';
      },
      getCellComputedValue(sheetId, cellId) {
        return sheetId === 'sheet-1' && cellId === 'B3' ? String(computed || '') : '';
      },
      getCellDisplayValue(sheetId, cellId) {
        return sheetId === 'sheet-1' && cellId === 'B3' ? String(display || '') : '';
      },
      getCellMeta() {
        return null;
      },
    },
    formulaEngine: {
      parseListShortcutPrompt() {
        return null;
      },
      parseTablePromptSpec() {
        return null;
      },
    },
  };
}

test('report mention resolves materialized attachment cells as attachments', () => {
  const attachment =
    '__ATTACHMENT__:{"name":"policy.pdf","type":"application/pdf","generated":true,"binaryArtifactId":"bin-1","downloadUrl":"/artifacts/bin-1"}';
  const resolved = resolveReportMention(
    createReportMentionApp({
      raw: '=PDF("policy")',
      computed: attachment,
      display: 'policy.pdf',
    }),
    '@policy_file',
  );

  assert.equal(resolved.type, 'attachment');
  assert.equal(resolved.sheetId, 'sheet-1');
  assert.equal(resolved.cellId, 'B3');
});

test('report mention does not resolve pending generated attachment placeholders as attachments', () => {
  const pendingAttachment =
    '__ATTACHMENT__:{"name":"policy.pdf","type":"application/pdf","generated":true,"pending":false,"artifactStatus":"generating","binaryArtifactId":"bin-1","downloadUrl":"/artifacts/bin-1"}';
  const resolved = resolveReportMention(
    createReportMentionApp({
      raw: '=PDF("policy")',
      computed: pendingAttachment,
      display: 'Generating PDF...',
    }),
    '@policy_file',
  );

  assert.notEqual(resolved.type, 'attachment');
  assert.equal(resolved.value, 'Generating PDF...');
});
