import test from 'node:test';
import assert from 'node:assert/strict';

import { buildAttachmentHref } from '../imports/ui/metacell/runtime/attachment-render-runtime.js';

function decodeGeneratedPayload(href) {
  const url = new URL(String(href || ''), 'http://localhost');
  const payload = url.searchParams.get('payload') || '';
  return JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
}

test('buildAttachmentHref uses server download route for compact generated DOCX attachments', () => {
  global.window = {
    btoa(value) {
      return Buffer.from(String(value), 'binary').toString('base64');
    },
  };
  try {
    const href = buildAttachmentHref(null, {
      name: 'brief.docx',
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      content: '',
      contentArtifactId: 'artifact-docx-1',
      generated: true,
      generatedAs: 'DOCX_MD',
    });

    assert.match(
      href,
      /^\/api\/generated-attachments\/download\?payload=/,
    );
    assert.deepEqual(decodeGeneratedPayload(href), {
      name: 'brief.docx',
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      content: '',
      contentArtifactId: 'artifact-docx-1',
      encoding: 'utf8',
      generated: true,
      generatedAs: 'DOCX_MD',
    });
  } finally {
    delete global.window;
  }
});

test('buildAttachmentHref uses server download route for compact generated PDF attachments', () => {
  global.window = {
    btoa(value) {
      return Buffer.from(String(value), 'binary').toString('base64');
    },
  };
  try {
    const href = buildAttachmentHref(null, {
      name: 'brief.pdf',
      type: 'application/pdf',
      content: '',
      contentArtifactId: 'artifact-pdf-1',
      generated: true,
      generatedAs: 'PDF',
    });

    assert.match(
      href,
      /^\/api\/generated-attachments\/download\?payload=/,
    );
    assert.deepEqual(decodeGeneratedPayload(href), {
      name: 'brief.pdf',
      type: 'application/pdf',
      content: '',
      contentArtifactId: 'artifact-pdf-1',
      encoding: 'utf8',
      generated: true,
      generatedAs: 'PDF',
    });
  } finally {
    delete global.window;
  }
});
