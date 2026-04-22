import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildAttachmentHref,
  buildAttachmentPreviewHref,
  renderAttachmentValue,
} from '../imports/ui/metacell/runtime/attachment-render-runtime.js';
import { writeStoredAuthSession } from '../lib/auth-client.js';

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

test('buildAttachmentHref appends the auth token for protected artifact URLs', () => {
  const storage = new Map();
  global.window = {
    location: {
      origin: 'https://app.metacells.test',
    },
    localStorage: {
      getItem(key) {
        return storage.has(key) ? storage.get(key) : null;
      },
      setItem(key, value) {
        storage.set(key, String(value));
      },
      removeItem(key) {
        storage.delete(key);
      },
    },
  };
  try {
    writeStoredAuthSession({
      accessToken: 'user-access-token',
      refreshToken: 'refresh-token',
    });
    assert.strictEqual(
      buildAttachmentHref(null, {
        name: 'poster.png',
        type: 'image/png',
        downloadUrl: '/artifacts/art-123',
      }),
      '/artifacts/art-123?access_token=user-access-token',
    );
  } finally {
    delete global.window;
  }
});

test('buildAttachmentPreviewHref prefers the requested thumbnail variant', () => {
  const storage = new Map();
  global.window = {
    location: {
      origin: 'https://app.metacells.test',
    },
    localStorage: {
      getItem(key) {
        return storage.has(key) ? storage.get(key) : null;
      },
      setItem(key, value) {
        storage.set(key, String(value));
      },
      removeItem(key) {
        storage.delete(key);
      },
    },
  };
  try {
    writeStoredAuthSession({
      accessToken: 'user-access-token',
      refreshToken: 'refresh-token',
    });
    assert.equal(
      buildAttachmentPreviewHref(
        null,
        {
          name: 'poster.png',
          type: 'image/png',
          downloadUrl: '/artifacts/original-art',
          previewUrl: '/artifacts/original-art',
          thumbnails: {
            cell: {
              url: '/artifacts/cell-art',
            },
            preview: {
              url: '/artifacts/preview-art',
            },
          },
        },
        'cell',
      ),
      '/artifacts/cell-art?access_token=user-access-token',
    );
    assert.equal(
      buildAttachmentPreviewHref(
        null,
        {
          name: 'poster.png',
          type: 'image/png',
          downloadUrl: '/artifacts/original-art',
          previewUrl: '/artifacts/original-art',
          thumbnails: {
            preview: {
              url: '/artifacts/preview-art',
            },
          },
        },
        'preview',
      ),
      '/artifacts/preview-art?access_token=user-access-token',
    );
  } finally {
    delete global.window;
  }
});

test('renderAttachmentValue uses cell thumbnails inline and preview thumbnails for hover state', () => {
  const storage = new Map();
  global.window = {
    location: {
      origin: 'https://app.metacells.test',
    },
    localStorage: {
      getItem(key) {
        return storage.has(key) ? storage.get(key) : null;
      },
      setItem(key, value) {
        storage.set(key, String(value));
      },
      removeItem(key) {
        storage.delete(key);
      },
    },
  };
  try {
    writeStoredAuthSession({
      accessToken: 'user-access-token',
      refreshToken: 'refresh-token',
    });
    const html = renderAttachmentValue(
      {
        escapeHtml(value) {
          return String(value);
        },
      },
      {
        name: 'poster.png',
        type: 'image/png',
        downloadUrl: '/artifacts/original-art',
        previewUrl: '/artifacts/original-art',
        thumbnails: {
          cell: {
            url: '/artifacts/cell-art',
          },
          preview: {
            url: '/artifacts/preview-art',
          },
        },
      },
    );

    assert.match(html, /background-image:url\('\/artifacts\/cell-art\?access_token=user-access-token'\)/);
    assert.match(html, /data-preview-url='\/artifacts\/preview-art\?access_token=user-access-token'/);
    assert.match(html, /data-preview-source-url='\/artifacts\/original-art\?access_token=user-access-token'/);
    assert.match(html, /<img src='\/artifacts\/preview-art\?access_token=user-access-token'/);
  } finally {
    delete global.window;
  }
});
