import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildInteractAttachmentMedia,
  buildInteractArtifactPreviewDescriptor,
  buildInteractPreviewMediaUrl,
  isInteractPreviewPending,
} from '../imports/ui/app/components/actions/interact-preview-helpers.js';

test('interact artifact preview descriptor opens materialized video attachment', () => {
  const descriptor = buildInteractArtifactPreviewDescriptor(
    {
      value:
        '__ATTACHMENT__:{"name":"clip.mp4","type":"video/mp4","generated":true,"generatedAs":"VIDEO","pending":false,"binaryArtifactId":"bin-1","downloadUrl":"/artifacts/bin-1"}',
    },
    {
      authorizeUrl(value) {
        return `auth:${value}`;
      },
    },
  );

  assert.equal(descriptor.kind, 'video');
  assert.equal(descriptor.pending, false);
  assert.equal(descriptor.url, 'auth:/artifacts/bin-1');
});

test('interact artifact preview descriptor accepts legacy attachment markers', () => {
  const descriptor = buildInteractArtifactPreviewDescriptor(
    {
      value:
        'ATTACHMENT:{"name":"legacy.png","type":"image/png","binaryArtifactId":"bin-legacy","downloadUrl":"/artifacts/bin-legacy"}',
    },
    {
      authorizeUrl(value) {
        return `auth:${value}`;
      },
    },
  );

  assert.equal(descriptor.kind, 'image');
  assert.equal(descriptor.pending, false);
  assert.equal(descriptor.url, 'auth:/artifacts/bin-legacy');
});

test('interact artifact preview descriptor keeps generating attachment pending even with artifact url', () => {
  const descriptor = buildInteractArtifactPreviewDescriptor(
    {
      kind: 'video',
      value:
        '__ATTACHMENT__:{"name":"clip.mp4","type":"video/mp4","generated":true,"generatedAs":"VIDEO","pending":false,"artifactStatus":"generating","binaryArtifactId":"bin-1","downloadUrl":"/artifacts/bin-1"}',
    },
    {
      authorizeUrl(value) {
        return `auth:${value}`;
      },
    },
  );

  assert.equal(descriptor.kind, 'video');
  assert.equal(descriptor.pending, true);
  assert.equal(descriptor.url, '');
});

test('interact artifact preview descriptor keeps manual generated attachment intent pending', () => {
  const descriptor = buildInteractArtifactPreviewDescriptor({
    kind: 'image',
    value:
      '__ATTACHMENT__:{"name":"poster.png","type":"image/png","generated":true,"generatedAs":"IMAGE","pending":false,"artifactStatus":"manual_wait"}',
  });

  assert.equal(descriptor.kind, 'image');
  assert.equal(descriptor.pending, true);
  assert.equal(descriptor.url, '');
});

test('interact preview media url ignores pending generated attachment URLs', () => {
  const url = buildInteractPreviewMediaUrl(
    {
      kind: 'video',
      value:
        '__ATTACHMENT__:{"name":"clip.mp4","type":"video/mp4","generated":true,"generatedAs":"VIDEO","pending":false,"artifactStatus":"generating","binaryArtifactId":"bin-1","downloadUrl":"/artifacts/bin-1"}',
    },
    {
      authorizeUrl(value) {
        return `auth:${value}`;
      },
    },
  );

  assert.equal(url, '');
});

test('interact artifact preview descriptor suppresses preview urls while preview is pending', () => {
  const descriptor = buildInteractArtifactPreviewDescriptor(
    {
      kind: 'image',
      pending: true,
      previewUrl: '/artifacts/stale-preview',
      url: '/artifacts/stale-url',
    },
    {
      authorizeUrl(value) {
        return `auth:${value}`;
      },
    },
  );

  assert.equal(isInteractPreviewPending({ pending: true, previewUrl: '/artifacts/stale-preview' }), true);
  assert.equal(descriptor.kind, 'image');
  assert.equal(descriptor.pending, true);
  assert.equal(descriptor.url, '');
});

test('interact preview pending derives from attachment lifecycle', () => {
  assert.equal(
    isInteractPreviewPending({
      kind: 'video',
      value:
        '__ATTACHMENT__:{"name":"clip.mp4","type":"video/mp4","generated":true,"generatedAs":"VIDEO","pending":false,"artifactStatus":"generating","previewUrl":"/artifacts/stale"}',
    }),
    true,
  );
});

test('interact slot media requires materialized attachments', () => {
  assert.equal(
    buildInteractAttachmentMedia(
      {
        name: 'draft.png',
        type: 'image/png',
        generated: true,
        pending: false,
        artifactStatus: 'generating',
        previewUrl: '/artifacts/draft',
      },
      {
        authorizeUrl(value) {
          return `auth:${value}`;
        },
      },
    ),
    null,
  );

  assert.deepEqual(
    buildInteractAttachmentMedia(
      {
        name: 'ready.png',
        type: 'image/png',
        generated: true,
        pending: false,
        previewUrl: '/artifacts/ready',
      },
      {
        authorizeUrl(value) {
          return `auth:${value}`;
        },
      },
    ),
    { kind: 'image', url: 'auth:/artifacts/ready' },
  );
});
