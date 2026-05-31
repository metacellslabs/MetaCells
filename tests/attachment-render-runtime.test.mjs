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

test('renderAttachmentValue shows generation icons without filename or paperclip for pending videos', () => {
  const html = renderAttachmentValue(
    {
      escapeHtml(value) {
        return String(value);
      },
    },
    {
      name: 'g10.mp4',
      type: 'video/mp4',
      generated: true,
      generatedAs: 'VIDEO',
      pending: true,
      artifactStatus: 'generating',
    },
  );

  assert.match(html, /attachment-chip pending generated-pending generated-pending-status-only full/);
  assert.match(html, /class='attachment-select' disabled aria-disabled='true'/);
  assert.match(html, /Generating video\.\.\./);
  assert.match(
    html,
    /<path d='M15 4V2'.*<rect x='3' y='6' width='12' height='12' rx='2'/,
  );
  assert.doesNotMatch(html, /g10\.mp4/);
  assert.doesNotMatch(html, /m21\.44 11\.05/);
  assert.doesNotMatch(html, /data-full-name/);
});

test('renderAttachmentValue treats generating artifact status as pending even with artifact urls', () => {
  const html = renderAttachmentValue(
    {
      escapeHtml(value) {
        return String(value);
      },
    },
    {
      name: 'g10.mp4',
      type: 'video/mp4',
      generated: true,
      generatedAs: 'VIDEO',
      pending: false,
      artifactStatus: 'generating',
      downloadUrl: '/artifacts/video',
      previewUrl: '/artifacts/video',
    },
  );

  assert.match(html, /attachment-chip pending generated-pending generated-pending-status-only full/);
  assert.match(html, /Generating video\.\.\./);
  assert.doesNotMatch(html, /g10\.mp4/);
  assert.doesNotMatch(html, /data-preview-url/);
  assert.doesNotMatch(html, /m21\.44 11\.05/);
});

test('renderAttachmentValue shows generation icons without filename or paperclip for pending images', () => {
  const html = renderAttachmentValue(
    {
      escapeHtml(value) {
        return String(value);
      },
    },
    {
      name: 'poster.png',
      type: 'image/png',
      generated: true,
      generatedAs: 'IMAGE',
      pending: true,
      artifactStatus: 'generating',
    },
  );

  assert.match(html, /attachment-chip pending generated-pending generated-pending-status-only full/);
  assert.match(html, /class='attachment-select' disabled aria-disabled='true'/);
  assert.match(html, /Generating image\.\.\./);
  assert.match(
    html,
    /<path d='M15 4V2'.*<circle cx='8\.5' cy='10' r='1\.5'/,
  );
  assert.doesNotMatch(html, /poster\.png/);
  assert.doesNotMatch(html, /m21\.44 11\.05/);
  assert.doesNotMatch(html, /data-full-name/);
});

test('renderAttachmentValue shows only media intent for manual generated video waits', () => {
  const html = renderAttachmentValue(
    {
      escapeHtml(value) {
        return String(value);
      },
    },
    {
      name: 'clip.mp4',
      type: 'video/mp4',
      generated: true,
      generatedAs: 'VIDEO',
      pending: true,
      artifactStatus: 'manual_wait',
    },
  );

  assert.match(html, /manual-generated-pending media-intent/);
  assert.match(html, /Video will be generated after Run/);
  assert.match(
    html,
    /<path d='M15 4V2'.*<rect x='3' y='6' width='12' height='12' rx='2'/,
  );
  assert.match(html, /<rect x='3' y='6' width='12' height='12' rx='2'/);
  assert.doesNotMatch(html, /clip\.mp4/);
  assert.doesNotMatch(html, /manual: click Update/);
  assert.doesNotMatch(html, /data-full-name/);
  assert.doesNotMatch(html, /attachment-select-label/);
  assert.doesNotMatch(html, /attachment-select-status/);
});

test('renderAttachmentValue shows only media intent for manual generated image waits', () => {
  const html = renderAttachmentValue(
    {
      escapeHtml(value) {
        return String(value);
      },
    },
    {
      name: 'poster.png',
      type: 'image/png',
      generated: true,
      generatedAs: 'IMAGE',
      pending: true,
      artifactStatus: 'manual_wait',
    },
  );

  assert.match(html, /manual-generated-pending media-intent/);
  assert.match(html, /Image will be generated after Run/);
  assert.match(
    html,
    /<path d='M15 4V2'.*<circle cx='8\.5' cy='10' r='1\.5'/,
  );
  assert.match(html, /<circle cx='8\.5' cy='10' r='1\.5'/);
  assert.doesNotMatch(html, /poster\.png/);
  assert.doesNotMatch(html, /manual: click Update/);
  assert.doesNotMatch(html, /data-full-name/);
  assert.doesNotMatch(html, /attachment-select-label/);
  assert.doesNotMatch(html, /attachment-select-status/);
});

test('renderAttachmentValue shows media intent before manual generated prompt text', () => {
  const html = renderAttachmentValue(
    {
      escapeHtml(value) {
        return String(value);
      },
    },
    {
      name: 'clip.mp4',
      type: 'video/mp4',
      generated: true,
      generatedAs: 'VIDEO',
      pending: true,
      artifactStatus: 'manual_wait',
      manualIntentText: 'Camera pan prompt',
    },
  );

  assert.match(html, /manual-generated-pending media-intent has-intent-text/);
  assert.match(
    html,
    /<path d='M15 4V2'.*<rect x='3' y='6' width='12' height='12' rx='2'/,
  );
  assert.match(html, /manual-generated-prompt'>Camera pan prompt<\/span>/);
  assert.doesNotMatch(html, /clip\.mp4/);
});

test('renderAttachmentValue keeps upload pending attachments selectable', () => {
  const html = renderAttachmentValue(
    {
      escapeHtml(value) {
        return String(value);
      },
    },
    {
      name: 'upload.png',
      type: 'image/png',
      pending: true,
      statusText: 'Choose file',
    },
  );

  assert.match(html, /attachment-chip pending full/);
  assert.doesNotMatch(html, /generated-pending/);
  assert.doesNotMatch(html, /disabled aria-disabled='true'/);
});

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

test('buildAttachmentHref uses server download route for generated XLSX attachments', () => {
  global.window = {
    btoa(value) {
      return Buffer.from(value, 'binary').toString('base64');
    },
  };
  writeStoredAuthSession({ token: 'test-token' });

  const href = buildAttachmentHref(null, {
    name: 'report.xlsx',
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    content: '{"version":1,"blocks":[]}',
    encoding: 'utf8',
    generated: true,
    generatedAs: 'XLSX',
  });
  assert.match(
    href,
    /^\/api\/generated-attachments\/download\?payload=/,
  );
  const payload = decodeGeneratedPayload(href);
  assert.equal(payload.name, 'report.xlsx');
  assert.equal(payload.generatedAs, 'XLSX');
  assert.equal(payload.content, '{"version":1,"blocks":[]}');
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

    assert.match(html, /class='attachment-inline-thumbnail'/);
    assert.match(html, /<img src='\/artifacts\/cell-art\?access_token=user-access-token'/);
    assert.match(html, /data-preview-url='\/artifacts\/preview-art\?access_token=user-access-token'/);
    assert.match(html, /data-preview-source-url='\/artifacts\/original-art\?access_token=user-access-token'/);
    assert.doesNotMatch(html, /background-image:url/);
  } finally {
    delete global.window;
  }
});

test('renderAttachmentValue uses video cell thumbnails inline while keeping video preview target', () => {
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
        name: 'clip.mp4',
        type: 'video/mp4',
        downloadUrl: '/artifacts/video-art',
        previewUrl: '/artifacts/video-art',
        thumbnails: {
          cell: {
            url: '/artifacts/video-cell-thumb',
          },
          preview: {
            url: '/artifacts/video-preview-thumb',
          },
        },
      },
    );

    assert.match(html, /has-image-preview has-inline-image/);
    assert.match(html, /class='attachment-inline-thumbnail'/);
    assert.match(html, /<img src='\/artifacts\/video-cell-thumb\?access_token=user-access-token'/);
    assert.match(html, /data-preview-kind='video'/);
    assert.match(html, /data-preview-url='\/artifacts\/video-art\?access_token=user-access-token'/);
    assert.doesNotMatch(html, /background-image:url/);
  } finally {
    delete global.window;
  }
});

test('renderAttachmentValue falls back to inline video preview when video has no thumbnail', () => {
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
        name: 'clip.mp4',
        type: 'video/mp4',
        downloadUrl: '/artifacts/video-art',
        previewUrl: '/artifacts/video-art',
      },
    );

    assert.match(html, /has-image-preview has-inline-image/);
    assert.match(html, /class='attachment-video-inline-preview'/);
    assert.match(html, /<video src='\/artifacts\/video-art\?access_token=user-access-token#t=0\.1'/);
    assert.match(html, /data-preview-kind='video'/);
    assert.doesNotMatch(html, /background-image:url/);
  } finally {
    delete global.window;
  }
});
