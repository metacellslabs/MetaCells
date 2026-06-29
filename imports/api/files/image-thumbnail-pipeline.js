import path from 'node:path';
import os from 'node:os';
import { promises as fs } from 'node:fs';
import { execFile as execFileCallback } from 'node:child_process';
import util from 'node:util';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import {
  buildArtifactPath,
  createBinaryArtifact,
} from '../artifacts/index.js';
import {
  ATTACHMENT_IMAGE_THUMBNAIL_VARIANTS,
  normalizeAttachmentThumbnails,
} from '../../lib/attachment-thumbnails.js';

const execFile = util.promisify(execFileCallback);

function isJpegMime(mimeType) {
  const normalized = String(mimeType || '').trim().toLowerCase();
  return normalized === 'image/jpeg' || normalized === 'image/jpg';
}

function isPngMime(mimeType) {
  return String(mimeType || '').trim().toLowerCase() === 'image/png';
}

function isVideoMime(mimeType) {
  return String(mimeType || '').trim().toLowerCase().indexOf('video/') === 0;
}

function decodeRasterImage(buffer, mimeType) {
  const source = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (!source.length) return null;
  if (isPngMime(mimeType)) {
    const decoded = PNG.sync.read(source);
    return {
      width: Number(decoded.width) || 0,
      height: Number(decoded.height) || 0,
      data: Buffer.from(decoded.data || []),
      outputMimeType: 'image/png',
      outputExtension: 'png',
    };
  }
  if (isJpegMime(mimeType)) {
    const decoded = jpeg.decode(source, {
      useTArray: true,
    });
    return {
      width: Number(decoded.width) || 0,
      height: Number(decoded.height) || 0,
      data: Buffer.from(decoded.data || []),
      outputMimeType: 'image/jpeg',
      outputExtension: 'jpg',
    };
  }
  return null;
}

function fitWithinBox(width, height, maxWidth, maxHeight) {
  const safeWidth = Math.max(1, Number(width) || 1);
  const safeHeight = Math.max(1, Number(height) || 1);
  const scale = Math.min(
    Number(maxWidth) / safeWidth,
    Number(maxHeight) / safeHeight,
    1,
  );
  return {
    width: Math.max(1, Math.round(safeWidth * scale)),
    height: Math.max(1, Math.round(safeHeight * scale)),
  };
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function resizeRgbaImage(source, targetWidth, targetHeight) {
  const sourceWidth = Math.max(1, Number(source.width) || 1);
  const sourceHeight = Math.max(1, Number(source.height) || 1);
  const input = Buffer.isBuffer(source.data)
    ? source.data
    : Buffer.from(source.data || []);
  const output = Buffer.alloc(targetWidth * targetHeight * 4);
  const scaleX = sourceWidth / targetWidth;
  const scaleY = sourceHeight / targetHeight;

  for (let y = 0; y < targetHeight; y += 1) {
    const srcY = clamp(((y + 0.5) * scaleY) - 0.5, 0, sourceHeight - 1);
    const y0 = clamp(Math.floor(srcY), 0, sourceHeight - 1);
    const y1 = clamp(y0 + 1, 0, sourceHeight - 1);
    const yWeight = srcY - y0;
    for (let x = 0; x < targetWidth; x += 1) {
      const srcX = clamp(((x + 0.5) * scaleX) - 0.5, 0, sourceWidth - 1);
      const x0 = clamp(Math.floor(srcX), 0, sourceWidth - 1);
      const x1 = clamp(x0 + 1, 0, sourceWidth - 1);
      const xWeight = srcX - x0;
      const topLeft = (y0 * sourceWidth + x0) * 4;
      const topRight = (y0 * sourceWidth + x1) * 4;
      const bottomLeft = (y1 * sourceWidth + x0) * 4;
      const bottomRight = (y1 * sourceWidth + x1) * 4;
      const outputOffset = (y * targetWidth + x) * 4;

      for (let channel = 0; channel < 4; channel += 1) {
        const top =
          input[topLeft + channel] * (1 - xWeight) +
          input[topRight + channel] * xWeight;
        const bottom =
          input[bottomLeft + channel] * (1 - xWeight) +
          input[bottomRight + channel] * xWeight;
        output[outputOffset + channel] = Math.round(
          top * (1 - yWeight) + bottom * yWeight,
        );
      }
    }
  }

  return output;
}

function encodeRasterImage(buffer, width, height, mimeType) {
  if (isJpegMime(mimeType)) {
    return {
      buffer: Buffer.from(
        jpeg.encode(
          {
            data: buffer,
            width,
            height,
          },
          82,
        ).data,
      ),
      mimeType: 'image/jpeg',
      extension: 'jpg',
    };
  }
  return {
    buffer: Buffer.from(
      PNG.sync.write({
        width,
        height,
        data: buffer,
      }),
    ),
    mimeType: 'image/png',
    extension: 'png',
  };
}

function buildVariantFileName(fileName, variantKey, extension) {
  const parsed = path.parse(String(fileName || 'attachment'));
  const baseName = String(parsed.name || 'attachment').trim() || 'attachment';
  return `${baseName}.${String(variantKey || 'thumbnail')}.${String(extension || 'png')}`;
}

function buildInputFileName(fileName, mimeType) {
  const parsed = path.parse(String(fileName || 'attachment'));
  const baseName = String(parsed.name || 'attachment').trim() || 'attachment';
  const ext = String(parsed.ext || '').trim().toLowerCase();
  if (ext) return `${baseName}${ext}`;
  const normalizedMimeType = String(mimeType || '').trim().toLowerCase();
  if (normalizedMimeType === 'image/webp') return `${baseName}.webp`;
  if (normalizedMimeType === 'image/gif') return `${baseName}.gif`;
  if (normalizedMimeType === 'image/svg+xml') return `${baseName}.svg`;
  if (normalizedMimeType === 'image/png') return `${baseName}.png`;
  if (isJpegMime(normalizedMimeType)) return `${baseName}.jpg`;
  if (normalizedMimeType === 'video/mp4') return `${baseName}.mp4`;
  if (normalizedMimeType === 'video/webm') return `${baseName}.webm`;
  if (normalizedMimeType === 'video/quicktime') return `${baseName}.mov`;
  if (normalizedMimeType.indexOf('video/') === 0) return `${baseName}.mp4`;
  return `${baseName}.img`;
}

export function buildExternalThumbnailCommands(
  inputPath,
  outputPath,
  maxWidth,
  maxHeight,
) {
  const normalizedInputPath = String(inputPath || '');
  const normalizedOutputPath = String(outputPath || '');
  const width = Math.max(1, Number(maxWidth) || 1);
  const height = Math.max(1, Number(maxHeight) || 1);
  const maxDimension = Math.max(width, height);
  return [
    {
      command: 'magick',
      args: [
        `${normalizedInputPath}[0]`,
        '-auto-orient',
        '-thumbnail',
        `${width}x${height}>`,
        '-strip',
        normalizedOutputPath,
      ],
    },
    {
      command: 'convert',
      args: [
        `${normalizedInputPath}[0]`,
        '-auto-orient',
        '-thumbnail',
        `${width}x${height}>`,
        '-strip',
        normalizedOutputPath,
      ],
    },
    {
      command: 'sips',
      args: [
        '-s',
        'format',
        'png',
        '-Z',
        String(maxDimension),
        normalizedInputPath,
        '--out',
        normalizedOutputPath,
      ],
    },
  ];
}

export function buildVideoThumbnailCommands(
  inputPath,
  outputPath,
  maxWidth,
  maxHeight,
) {
  const normalizedInputPath = String(inputPath || '');
  const normalizedOutputPath = String(outputPath || '');
  const width = Math.max(1, Number(maxWidth) || 1);
  const height = Math.max(1, Number(maxHeight) || 1);
  const commandCandidates = [
    process.env.FFMPEG_PATH,
    'ffmpeg',
    '/opt/homebrew/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
    '/usr/bin/ffmpeg',
  ]
    .map((value) => String(value || '').trim())
    .filter(Boolean);
  const seenCommands = new Set();
  return [
    ...commandCandidates
      .filter((command) => {
        if (seenCommands.has(command)) return false;
        seenCommands.add(command);
        return true;
      })
      .map((command) => ({
        command,
        args: [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-ss',
          '0.1',
          '-i',
          normalizedInputPath,
          '-frames:v',
          '1',
          '-vf',
          `scale=${width}:${height}:force_original_aspect_ratio=decrease`,
          normalizedOutputPath,
        ],
      })),
  ];
}

async function runExternalThumbnailCommand(command, args) {
  try {
    await execFile(command, args, {
      timeout: 30_000,
      maxBuffer: 10 * 1024 * 1024,
    });
    return true;
  } catch (_error) {
    return false;
  }
}

async function buildImageThumbnailVariantsWithExternalTool({
  buffer,
  mimeType,
  fileName,
}) {
  const sourceBuffer = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (!sourceBuffer.length) return null;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'metacells-image-thumb-'));
  const inputPath = path.join(
    tempDir,
    buildInputFileName(fileName, mimeType),
  );

  try {
    await fs.writeFile(inputPath, sourceBuffer);
    const variants = {};
    for (const [variantKey, variantSize] of Object.entries(
      ATTACHMENT_IMAGE_THUMBNAIL_VARIANTS,
    )) {
      const outputPath = path.join(
        tempDir,
        buildVariantFileName(fileName, variantKey, 'png'),
      );
      const commands = buildExternalThumbnailCommands(
        inputPath,
        outputPath,
        variantSize.maxWidth,
        variantSize.maxHeight,
      );
      let success = false;
      for (const tool of commands) {
        if (await runExternalThumbnailCommand(tool.command, tool.args)) {
          success = true;
          break;
        }
      }
      if (!success) continue;
      const outputBuffer = await fs.readFile(outputPath).catch(() => null);
      if (!outputBuffer || !outputBuffer.length) continue;
      const decoded = PNG.sync.read(outputBuffer);
      variants[variantKey] = {
        buffer: outputBuffer,
        width: Number(decoded.width) || 0,
        height: Number(decoded.height) || 0,
        mimeType: 'image/png',
        fileName: buildVariantFileName(fileName, variantKey, 'png'),
      };
    }
    return Object.keys(variants).length ? variants : null;
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

async function buildVideoThumbnailVariantsWithExternalTool({
  buffer,
  mimeType,
  fileName,
}) {
  const sourceBuffer = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (!sourceBuffer.length) return null;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'metacells-video-thumb-'));
  const inputPath = path.join(
    tempDir,
    buildInputFileName(fileName, mimeType),
  );

  try {
    await fs.writeFile(inputPath, sourceBuffer);
    const variants = {};
    for (const [variantKey, variantSize] of Object.entries(
      ATTACHMENT_IMAGE_THUMBNAIL_VARIANTS,
    )) {
      const outputPath = path.join(
        tempDir,
        buildVariantFileName(fileName, variantKey, 'png'),
      );
      const commands = buildVideoThumbnailCommands(
        inputPath,
        outputPath,
        variantSize.maxWidth,
        variantSize.maxHeight,
      );
      let success = false;
      for (const tool of commands) {
        if (await runExternalThumbnailCommand(tool.command, tool.args)) {
          success = true;
          break;
        }
      }
      if (!success) continue;
      const outputBuffer = await fs.readFile(outputPath).catch(() => null);
      if (!outputBuffer || !outputBuffer.length) continue;
      const decoded = PNG.sync.read(outputBuffer);
      variants[variantKey] = {
        buffer: outputBuffer,
        width: Number(decoded.width) || 0,
        height: Number(decoded.height) || 0,
        mimeType: 'image/png',
        fileName: buildVariantFileName(fileName, variantKey, 'png'),
      };
    }
    return Object.keys(variants).length ? variants : null;
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

export function buildImageThumbnailVariants({ buffer, mimeType, fileName }) {
  const decoded = decodeRasterImage(buffer, mimeType);
  if (!decoded || !decoded.width || !decoded.height) return null;
  const variants = {};
  Object.entries(ATTACHMENT_IMAGE_THUMBNAIL_VARIANTS).forEach(
    ([variantKey, variantSize]) => {
      const target = fitWithinBox(
        decoded.width,
        decoded.height,
        variantSize.maxWidth,
        variantSize.maxHeight,
      );
      if (
        target.width >= decoded.width &&
        target.height >= decoded.height
      ) {
        return;
      }
      const resized = resizeRgbaImage(decoded, target.width, target.height);
      const encoded = encodeRasterImage(
        resized,
        target.width,
        target.height,
        decoded.outputMimeType,
      );
      variants[variantKey] = {
        buffer: encoded.buffer,
        width: target.width,
        height: target.height,
        mimeType: encoded.mimeType,
        fileName: buildVariantFileName(fileName, variantKey, encoded.extension),
      };
    },
  );
  return Object.keys(variants).length ? variants : null;
}

export async function createImageAttachmentThumbnails({
  buffer,
  mimeType,
  fileName,
  owner = null,
}) {
  let variants = null;
  try {
    variants = isVideoMime(mimeType)
      ? await buildVideoThumbnailVariantsWithExternalTool({
          buffer,
          mimeType,
          fileName,
        })
      : buildImageThumbnailVariants({
          buffer,
          mimeType,
          fileName,
        });
  } catch (_error) {
    variants = null;
  }
  if (!variants && !isVideoMime(mimeType)) {
    try {
      variants = await buildImageThumbnailVariantsWithExternalTool({
        buffer,
        mimeType,
        fileName,
      });
    } catch (_error) {
      variants = null;
    }
  }
  if (!variants) return null;
  const thumbnails = {};
  for (const [variantKey, variant] of Object.entries(variants)) {
    const artifact = await createBinaryArtifact({
      base64Data: Buffer.from(variant.buffer).toString('base64'),
      mimeType: variant.mimeType,
      fileName: variant.fileName,
      owner,
    });
    thumbnails[variantKey] = {
      binaryArtifactId: String((artifact && artifact._id) || '').trim(),
      url: buildArtifactPath(artifact && artifact._id),
      width: variant.width,
      height: variant.height,
      type: variant.mimeType,
      name: variant.fileName,
    };
  }
  return normalizeAttachmentThumbnails(thumbnails);
}
