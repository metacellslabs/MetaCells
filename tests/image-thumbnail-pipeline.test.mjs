import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';

import {
  buildExternalThumbnailCommands,
  buildImageThumbnailVariants,
  buildVideoThumbnailCommands,
  createImageAttachmentThumbnails,
} from '../imports/api/files/image-thumbnail-pipeline.js';

function buildPngBuffer(width, height) {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      data[offset] = (x * 255) / width;
      data[offset + 1] = (y * 255) / height;
      data[offset + 2] = 180;
      data[offset + 3] = 255;
    }
  }
  return Buffer.from(
    PNG.sync.write({
      width,
      height,
      data,
    }),
  );
}

test('buildImageThumbnailVariants creates bounded cell and preview variants for PNG images', () => {
  const variants = buildImageThumbnailVariants({
    buffer: buildPngBuffer(400, 300),
    mimeType: 'image/png',
    fileName: 'poster.png',
  });

  assert.ok(variants);
  assert.equal(variants.cell.width, 128);
  assert.equal(variants.cell.height, 96);
  assert.equal(variants.cell.mimeType, 'image/png');
  assert.match(variants.cell.fileName, /poster\.cell\.png$/);
  assert.ok(Buffer.isBuffer(variants.cell.buffer));

  assert.equal(variants.preview.width, 200);
  assert.equal(variants.preview.height, 150);
  assert.equal(variants.preview.mimeType, 'image/png');
  assert.match(variants.preview.fileName, /poster\.preview\.png$/);
  assert.ok(Buffer.isBuffer(variants.preview.buffer));
});

test('buildImageThumbnailVariants skips unsupported image formats', () => {
  const variants = buildImageThumbnailVariants({
    buffer: Buffer.from('demo'),
    mimeType: 'image/webp',
    fileName: 'poster.webp',
  });

  assert.equal(variants, null);
});

test('createImageAttachmentThumbnails treats decoder failures as optional thumbnails', async () => {
  const thumbnails = await createImageAttachmentThumbnails({
    buffer: Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d,
    ]),
    mimeType: 'image/png',
    fileName: 'truncated.png',
  });

  assert.equal(thumbnails, null);
});

test('buildExternalThumbnailCommands rasterizes the first frame and writes PNG output', () => {
  const commands = buildExternalThumbnailCommands(
    '/tmp/source.gif',
    '/tmp/thumb.preview.png',
    200,
    200,
  );

  assert.deepEqual(commands[0], {
    command: 'magick',
    args: [
      '/tmp/source.gif[0]',
      '-auto-orient',
      '-thumbnail',
      '200x200>',
      '-strip',
      '/tmp/thumb.preview.png',
    ],
  });
  assert.deepEqual(commands[1], {
    command: 'convert',
    args: [
      '/tmp/source.gif[0]',
      '-auto-orient',
      '-thumbnail',
      '200x200>',
      '-strip',
      '/tmp/thumb.preview.png',
    ],
  });
  assert.deepEqual(commands[2], {
    command: 'sips',
    args: [
      '-s',
      'format',
      'png',
      '-Z',
      '200',
      '/tmp/source.gif',
      '--out',
      '/tmp/thumb.preview.png',
    ],
  });
});

test('buildVideoThumbnailCommands extracts a bounded first-frame PNG with ffmpeg', () => {
  const commands = buildVideoThumbnailCommands(
    '/tmp/source.mp4',
    '/tmp/thumb.preview.png',
    200,
    200,
  );

  assert.deepEqual(commands[0], {
    command: 'ffmpeg',
    args: [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-ss',
      '0.1',
      '-i',
      '/tmp/source.mp4',
      '-frames:v',
      '1',
      '-vf',
      'scale=200:200:force_original_aspect_ratio=decrease',
      '/tmp/thumb.preview.png',
    ],
  });
  assert.ok(
    commands.some((entry) => entry.command === '/opt/homebrew/bin/ffmpeg'),
  );
});
