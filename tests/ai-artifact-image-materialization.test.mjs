import test from 'node:test';
import assert from 'node:assert/strict';

import {
  extractLocalArtifactIdFromImageUrl,
  materializeMetaCellsArtifactImagesForProvider,
} from '../imports/api/ai/index.js';

test('extractLocalArtifactIdFromImageUrl recognizes relative and hosted artifact routes', () => {
  assert.equal(
    extractLocalArtifactIdFromImageUrl('/artifacts/image-1?access_token=token'),
    'image-1',
  );
  assert.equal(
    extractLocalArtifactIdFromImageUrl(
      'https://app.metacells.dev/artifacts/image%202#preview',
    ),
    'image 2',
  );
  assert.equal(
    extractLocalArtifactIdFromImageUrl('/api/artifacts/image-3'),
    'image-3',
  );
  assert.equal(
    extractLocalArtifactIdFromImageUrl(
      'https://cdn.example.test/files/image.png',
    ),
    '',
  );
});

test('materializeMetaCellsArtifactImagesForProvider inlines artifact images and preserves external images', async () => {
  const messages = [
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Compare these images' },
        {
          type: 'image_url',
          image_url: { url: '/artifacts/local-image' },
        },
        {
          type: 'image_url',
          image_url: {
            url: 'https://app.metacells.dev/artifacts/hosted-image?access_token=token',
          },
        },
        {
          type: 'image_url',
          image_url: { url: 'https://images.example.test/public.png' },
        },
      ],
    },
  ];
  const seenArtifactIds = [];

  const result = await materializeMetaCellsArtifactImagesForProvider(messages, {
    resolveArtifactBinary(artifactId) {
      seenArtifactIds.push(artifactId);
      return Promise.resolve({
        mimeType: 'image/png',
        buffer: Buffer.from(`binary:${artifactId}`),
      });
    },
  });

  assert.deepEqual(seenArtifactIds, ['local-image', 'hosted-image']);
  assert.equal(result[0].content[0].text, 'Compare these images');
  assert.equal(
    result[0].content[1].image_url.url,
    `data:image/png;base64,${Buffer.from('binary:local-image').toString('base64')}`,
  );
  assert.equal(
    result[0].content[2].image_url.url,
    `data:image/png;base64,${Buffer.from('binary:hosted-image').toString('base64')}`,
  );
  assert.equal(
    result[0].content[3].image_url.url,
    'https://images.example.test/public.png',
  );
});

test('materializeMetaCellsArtifactImagesForProvider treats missing local artifacts as non-retryable', async () => {
  const messages = [
    {
      role: 'user',
      content: [
        {
          type: 'image_url',
          image_url: { url: '/artifacts/missing-image' },
        },
      ],
    },
  ];

  await assert.rejects(
    () =>
      materializeMetaCellsArtifactImagesForProvider(messages, {
        resolveArtifactBinary() {
          return Promise.resolve(null);
        },
      }),
    (error) => {
      assert.equal(error.retryable, false);
      assert.equal(error.reason, 'artifact_image_not_found');
      assert.equal(error.artifactId, 'missing-image');
      return true;
    },
  );
});
