import test from 'node:test';
import assert from 'node:assert/strict';

import {
  backfillImageAttachmentThumbnails,
  backfillWorkbookImageAttachmentThumbnails,
} from '../imports/api/sheets/attachment-thumbnail-backfill.js';
import {
  buildAttachmentSourceValue,
  parseAttachmentSourceValue,
} from '../imports/api/artifacts/index.js';

function buildThumbnailSet() {
  return {
    cell: {
      binaryArtifactId: 'thumb-cell',
      url: '/artifacts/thumb-cell',
      width: 64,
      height: 48,
      type: 'image/png',
      name: 'poster.cell.png',
    },
    preview: {
      binaryArtifactId: 'thumb-preview',
      url: '/artifacts/thumb-preview',
      width: 200,
      height: 150,
      type: 'image/png',
      name: 'poster.preview.png',
    },
  };
}

test('backfillImageAttachmentThumbnails enriches image attachments that only have a binary artifact', async () => {
  const rawValue = buildAttachmentSourceValue({
    name: 'poster.png',
    type: 'image/png',
    content: '',
    contentArtifactId: '',
    binaryArtifactId: 'binary-1',
    downloadUrl: '/artifacts/binary-1',
    previewUrl: '/artifacts/binary-1',
  });

  const nextValue = await backfillImageAttachmentThumbnails(
    rawValue,
    {
      sheetDocumentId: 'sheet-doc-1',
      sheetId: 'sheet-1',
      cellId: 'A13',
    },
    {
      enqueueThumbnailRepair: async () => ({
        status: 'completed',
        result: {
          binaryArtifactId: 'binary-1',
          thumbnails: buildThumbnailSet(),
        },
      }),
    },
  );

  const attachment = parseAttachmentSourceValue(nextValue);
  assert.ok(attachment);
  assert.deepEqual(attachment.thumbnails, buildThumbnailSet());
});

test('backfillImageAttachmentThumbnails leaves full-image fallback in place while thumbnail job is still queued', async () => {
  const rawValue = buildAttachmentSourceValue({
    name: 'poster.png',
    type: 'image/png',
    content: '',
    contentArtifactId: '',
    binaryArtifactId: 'binary-1',
    downloadUrl: '/artifacts/binary-1',
    previewUrl: '/artifacts/binary-1',
  });

  const nextValue = await backfillImageAttachmentThumbnails(
    rawValue,
    {
      sheetDocumentId: 'sheet-doc-1',
      sheetId: 'sheet-1',
      cellId: 'A13',
    },
    {
      enqueueThumbnailRepair: async () => ({
        status: 'queued',
      }),
    },
  );

  assert.equal(nextValue, rawValue);
});

test('backfillWorkbookImageAttachmentThumbnails updates workbook cells without touching non-image attachments', async () => {
  const workbook = {
    sheets: {
      'sheet-1': {
        cells: {
          A13: {
            value: buildAttachmentSourceValue({
              name: 'poster.png',
              type: 'image/png',
              binaryArtifactId: 'binary-1',
              downloadUrl: '/artifacts/binary-1',
              previewUrl: '/artifacts/binary-1',
            }),
          },
          B2: {
            value: buildAttachmentSourceValue({
              name: 'notes.txt',
              type: 'text/plain',
              content: 'hello',
            }),
          },
        },
      },
    },
  };

  const nextWorkbook = await backfillWorkbookImageAttachmentThumbnails(
    workbook,
    {
      sheetDocumentId: 'sheet-doc-1',
      enqueueThumbnailRepair: async () => ({
        status: 'completed',
        result: {
          binaryArtifactId: 'binary-1',
          thumbnails: buildThumbnailSet(),
        },
      }),
    },
  );

  const imageAttachment = parseAttachmentSourceValue(
    nextWorkbook.sheets['sheet-1'].cells.A13.value,
  );
  const textAttachment = parseAttachmentSourceValue(
    nextWorkbook.sheets['sheet-1'].cells.B2.value,
  );

  assert.deepEqual(imageAttachment.thumbnails, buildThumbnailSet());
  assert.equal(textAttachment.thumbnails, undefined);
});
