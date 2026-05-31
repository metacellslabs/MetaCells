import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildAttachmentSourceValue,
  parseAttachmentSourceValue,
} from '../imports/engine/attachment-source.js';
import { FormulaEngine } from '../imports/engine/formula-engine.js';

function parseAttachmentValue(value) {
  const attachment = parseAttachmentSourceValue(value);
  assert.ok(attachment, 'expected attachment value');
  return attachment;
}

test('PDF embeds image attachments from range content as image blocks', () => {
  const imageAttachment = buildAttachmentSourceValue({
    name: 'chart.png',
    type: 'image/png',
    content: Buffer.from('image-bytes').toString('base64'),
    encoding: 'base64',
    generated: true,
  });
  const cells = {
    A1: 'Revenue chart',
    A2: imageAttachment,
    B1: '=PDF("report.pdf", @A1:A2)',
  };
  const storageService = {
    getCellValue(_sheetId, cellId) {
      return cells[cellId] || '';
    },
    getCellState() {
      return 'resolved';
    },
    resolveNamedCell() {
      return null;
    },
  };
  const formulaEngine = new FormulaEngine(
    storageService,
    {},
    () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    Object.keys(cells),
  );

  const result = formulaEngine.evaluateCell('sheet-1', 'B1', {});
  const pdfAttachment = parseAttachmentValue(result);
  assert.equal(pdfAttachment.name, 'report.pdf');
  assert.equal(pdfAttachment.type, 'application/pdf');
  assert.equal(pdfAttachment.generatedAs, 'PDF');
  assert.equal(pdfAttachment.contentFormat, 'metacells-pdf-document-v1');

  const documentContent = JSON.parse(pdfAttachment.content);
  assert.equal(documentContent.kind, 'metacells-pdf-document');
  assert.equal(documentContent.blocks[0].type, 'text');
  assert.equal(documentContent.blocks[0].text, 'Revenue chart');
  assert.equal(documentContent.blocks[1].type, 'image');
  assert.equal(documentContent.blocks[1].attachment.name, 'chart.png');
  assert.equal(documentContent.blocks[1].attachment.type, 'image/png');
});
