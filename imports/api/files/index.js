import { AppError } from '../../../lib/app-error.js';
import { Match, check } from '../../../lib/check.js';
import { registerMethods } from '../../../lib/rpc.js';
import crypto from 'node:crypto';
import { execFile as execFileCallback } from 'node:child_process';
import util from 'node:util';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  enqueueDurableJob,
  enqueueDurableJobAndWait,
  isJobsWorkerStarted,
  registerJobHandler,
} from '../jobs/index.js';
import { getJobSettingsSync } from '../settings/index.js';
import {
  buildArtifactPath,
  createBinaryArtifact,
  createTextArtifact,
  getArtifactBinary,
} from '../artifacts/index.js';
import {
  describeImageWithAI,
  getAISettingsContextFromQueueMeta,
} from '../ai/index.js';
import { debugLog } from '../../lib/debug-log.js';
import { createImageAttachmentThumbnails } from './image-thumbnail-pipeline.js';
import {
  enqueueImageAttachmentThumbnailRepair,
  IMAGE_THUMBNAIL_REPAIR_JOB_TYPE,
} from './image-thumbnail-repair-queue.js';
import { normalizeAttachmentThumbnails } from '../../lib/attachment-thumbnails.js';

const execFile = util.promisify(execFileCallback);
const APP_ROOT =
  process.env.PWD || path.resolve(process.cwd(), '..', '..', '..', '..');
const FILE_CONVERTER_NPM_ROOT = path.resolve(
  APP_ROOT,
  process.env.FILE_CONVERTER_NPM_ROOT ||
    path.join('server', 'tools', 'file-converter-npm'),
);
const FILE_CONVERTER_CLI = path.join(
  FILE_CONVERTER_NPM_ROOT,
  'dist',
  'cli.js',
);
const PDFTOTEXT_CLI = path.join(
  APP_ROOT,
  'server',
  'tools',
  'converter',
  'bin',
  'pdftotext',
);
const FILE_CONVERTER_TIMEOUT_MS = 60_000;
const FILE_CONVERTER_MAX_BYTES = 20 * 1024 * 1024;
const queueMetaMatch = Match.Maybe({
  sheetDocumentId: String,
  activeSheetId: String,
  sourceCellId: String,
  attachmentRequestId: Match.Maybe(String),
  providerId: Match.Maybe(String),
  modelId: Match.Maybe(String),
  settingsUserId: Match.Maybe(String),
  ownerUserId: Match.Maybe(String),
  userId: Match.Maybe(String),
});
const extractOptionsMatch = Match.Maybe({
  queueMeta: queueMetaMatch,
});
let applyQueuedAttachmentResultHook = null;
let applyQueuedAttachmentFailureHook = null;

function buildAcceptedEnqueueResponse(job) {
  return {
    accepted: true,
    jobId: String(job && job._id ? job._id : ''),
  };
}

function logFilesConverter(event, payload) {
  debugLog('filesConverter', `[files] ${event}`, payload);
}

function logFilesExtract(event, payload) {
  debugLog('filesExtract', `[files] ${event}`, payload);
}

function sanitizeFilename(name) {
  const raw = String(name || 'attachment');
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'attachment';
  return cleaned;
}

function resolveLocalFilePath(input) {
  const raw = String(input || '').trim();
  if (!raw) {
    throw new AppError('files-invalid-path', 'Local file path is empty');
  }
  if (raw.startsWith('file://')) {
    try {
      return decodeURIComponent(new URL(raw).pathname || '');
    } catch (_error) {
      throw new AppError('files-invalid-path', 'Invalid local file URL');
    }
  }
  return raw;
}

function isTextLikeMime(type) {
  const mime = String(type || '').toLowerCase();
  return (
    mime.startsWith('text/') ||
    mime.includes('json') ||
    mime.includes('xml') ||
    mime.includes('javascript') ||
    mime.includes('yaml') ||
    mime.includes('csv') ||
    mime.includes('markdown')
  );
}

function isTextLikeFilename(name) {
  const normalized = String(name || '').toLowerCase();
  return /\.(txt|md|markdown|csv|tsv|json|xml|yaml|yml|js|jsx|ts|tsx|html|htm|css|sql|py|rb|java|c|cc|cpp|h|hpp)$/i.test(
    normalized,
  );
}

function decodeUtf8Fallback(buffer) {
  try {
    const text = Buffer.from(buffer || []).toString('utf8');
    return String(text || '')
      .replace(/\u0000/g, '')
      .trim();
  } catch (error) {
    return '';
  }
}

function normalizeQueueMeta(input) {
  const source = input && typeof input === 'object' ? input : null;
  if (!source) return null;
  const sheetDocumentId = String(source.sheetDocumentId || '').trim();
  const activeSheetId = String(source.activeSheetId || '').trim();
  const sourceCellId = String(source.sourceCellId || '').trim().toUpperCase();
  if (!sheetDocumentId || !activeSheetId || !sourceCellId) return null;
  return {
    sheetDocumentId,
    activeSheetId,
    sourceCellId,
    sourceVersion: Number(source.sourceVersion) || 0,
    attachmentRequestId: String(source.attachmentRequestId || '').trim(),
    providerId: String(source.providerId || '').trim(),
    modelId: String(source.modelId || '').trim(),
    settingsUserId: String(source.settingsUserId || '').trim(),
    ownerUserId: String(source.ownerUserId || '').trim(),
    userId: String(source.userId || '').trim(),
  };
}

function isImageLikeMime(type) {
  return String(type || '').trim().toLowerCase().indexOf('image/') === 0;
}

function getImageDescriptionProviderOverride(queueMeta) {
  const source = queueMeta && typeof queueMeta === 'object' ? queueMeta : {};
  const providerId = String(source.providerId || '').trim();
  const modelId = String(source.modelId || '').trim();
  if (!providerId && !modelId) return null;
  return { providerId, modelId };
}

async function describeImageWithVisionDefaultFallback(input, queueMeta) {
  const providerOverride = getImageDescriptionProviderOverride(queueMeta);
  const settingsContext = await getAISettingsContextFromQueueMeta(queueMeta);
  if (!providerOverride) {
    return describeImageWithAI(input, null, settingsContext);
  }
  try {
    const result = await describeImageWithAI(input, providerOverride, settingsContext);
    if (result && result.ok === true) return result;
    if (result && result.reason !== 'select_visual_model') return result;
  } catch (error) {
    logFilesExtract('image.describe.override_failed', {
      providerId: providerOverride.providerId,
      modelId: providerOverride.modelId,
      message: String(error && (error.reason || error.message) ? error.reason || error.message : error || '').slice(0, 300),
    });
    return {
      ok: false,
      reason: 'provider_error',
      message:
        error && error.message
          ? String(error.message)
          : 'The selected visual model could not describe this image.',
    };
  }
  return describeImageWithAI(input, null, settingsContext);
}

function buildAttachmentArtifactOwner(queueMeta, binaryArtifactId) {
  if (
    queueMeta &&
    queueMeta.sheetDocumentId &&
    queueMeta.activeSheetId &&
    queueMeta.sourceCellId
  ) {
    return {
      ownerType: 'workbook-cell',
      ownerId: [
        String(queueMeta.sheetDocumentId || ''),
        String(queueMeta.activeSheetId || ''),
        String(queueMeta.sourceCellId || '').toUpperCase(),
      ].join(':'),
    };
  }
  if (!String(binaryArtifactId || '').trim()) return null;
  return {
    ownerType: 'attachment-artifact',
    ownerId: String(binaryArtifactId || '').trim(),
  };
}

async function maybeCreateImageAttachmentThumbnails({
  fileName,
  mimeType,
  buffer,
  queueMeta,
  binaryArtifactId,
}) {
  if (!isImageLikeMime(mimeType)) return null;
  try {
    return await createImageAttachmentThumbnails({
      buffer,
      mimeType,
      fileName,
      owner: buildAttachmentArtifactOwner(queueMeta, binaryArtifactId),
    });
  } catch (error) {
    logFilesExtract('extract.thumbnail_error', {
      fileName: String(fileName || ''),
      mimeType: String(mimeType || ''),
      binaryArtifactId: String(binaryArtifactId || '').trim(),
      message: error && error.message ? error.message : String(error),
    });
    return null;
  }
}

async function buildImageThumbnailRepairResult({
  binaryArtifactId,
  fileName,
  mimeType,
  buffer,
  queueMeta,
}) {
  const normalizedBinaryArtifactId = String(binaryArtifactId || '').trim();
  const thumbnails = await maybeCreateImageAttachmentThumbnails({
    fileName,
    mimeType,
    buffer,
    queueMeta,
    binaryArtifactId: normalizedBinaryArtifactId,
  });
  return {
    binaryArtifactId: normalizedBinaryArtifactId,
    thumbnails: normalizeAttachmentThumbnails(thumbnails),
  };
}

function buildImageAttachmentInfoResult(
  fileName,
  mimeType,
  binaryArtifactId,
  message,
  thumbnails = null,
) {
  const normalizedThumbnails = normalizeAttachmentThumbnails(thumbnails);
  return {
    name: String(fileName || 'Attached image'),
    type: String(mimeType || '').trim(),
    content: '',
    contentArtifactId: '',
    binaryArtifactId: String(binaryArtifactId || '').trim(),
    downloadUrl: buildArtifactPath(binaryArtifactId),
    previewUrl: buildArtifactPath(binaryArtifactId),
    info: String(message || '').trim(),
    ...(normalizedThumbnails ? { thumbnails: normalizedThumbnails } : {}),
  };
}

async function buildMaterializedAttachmentExtractionResult({
  fileName,
  mimeType,
  extractedPayload,
  binaryArtifact,
  owner = null,
}) {
  const payload =
    extractedPayload && typeof extractedPayload === 'object'
      ? extractedPayload
      : { content: String(extractedPayload == null ? '' : extractedPayload), info: '' };
  const content = String(payload.content || '');
  const info = String(payload.info || '').trim();
  const thumbnails = normalizeAttachmentThumbnails(payload.thumbnails);
  const normalizedBinaryArtifactId = String(
    (binaryArtifact && binaryArtifact._id) || '',
  ).trim();
  const normalizedFileName = String(
    fileName || (binaryArtifact && binaryArtifact.fileName) || 'attachment',
  ).trim();
  const normalizedMimeType = String(
    mimeType || (binaryArtifact && binaryArtifact.mimeType) || '',
  ).trim();
  const contentArtifact = content
    ? await createTextArtifact({
        text: content,
        mimeType: 'text/plain; charset=utf-8',
        fileName: `${normalizedFileName || 'attachment'}.txt`,
        owner,
      })
    : null;

  return {
    name: normalizedFileName,
    type: normalizedMimeType,
    content,
    binaryArtifactId: normalizedBinaryArtifactId,
    contentArtifactId: String((contentArtifact && contentArtifact._id) || '').trim(),
    downloadUrl: buildArtifactPath(normalizedBinaryArtifactId),
    previewUrl:
      normalizedMimeType.toLowerCase().indexOf('image/') === 0
        ? buildArtifactPath(normalizedBinaryArtifactId)
        : '',
    info,
    ...(thumbnails ? { thumbnails } : {}),
  };
}

async function extractAttachmentContent({
  fileName,
  mimeType,
  buffer,
  queueMeta,
  binaryArtifactId,
}) {
  if (isImageLikeMime(mimeType)) {
    const thumbnails = await maybeCreateImageAttachmentThumbnails({
      fileName,
      mimeType,
      buffer,
      queueMeta,
      binaryArtifactId,
    });
    const description = await describeImageWithVisionDefaultFallback(
      {
        fileName,
        mimeType,
        buffer,
      },
      queueMeta,
    );
    if (!description || description.ok !== true) {
      return buildImageAttachmentInfoResult(
        fileName,
        mimeType,
        binaryArtifactId,
        description && description.message
          ? description.message
          : 'Choose a visual model to describe this image.',
        thumbnails,
      );
    }
    return {
      content: String(description.content || '').trim(),
      info: '',
      ...(thumbnails ? { thumbnails } : {}),
    };
  }

  return {
    content: await extractFileContentWithConverter({
      fileName: String(fileName || ''),
      mimeType: String(mimeType || ''),
      buffer,
    }),
    info: '',
  };
}

export async function describeImageAttachmentArtifact(binaryArtifactId, options = {}) {
  const normalizedBinaryArtifactId = String(binaryArtifactId || '').trim();
  if (!normalizedBinaryArtifactId) {
    throw new AppError('files-missing', 'Attached file artifact not found');
  }
  const binary = await getArtifactBinary(normalizedBinaryArtifactId);
  if (!binary || !binary.buffer || !binary.buffer.length) {
    throw new AppError('files-missing', 'Attached file artifact not found');
  }
  const queueMeta = normalizeQueueMeta(options && options.queueMeta);
  const extracted = await extractAttachmentContent({
    fileName: String(binary.fileName || 'Attached image'),
    mimeType: String(binary.mimeType || ''),
    buffer: binary.buffer,
    queueMeta,
    binaryArtifactId: normalizedBinaryArtifactId,
  });
  const extractedPayload =
    extracted && typeof extracted === 'object'
      ? extracted
      : { content: String(extracted == null ? '' : extracted), info: '' };
  const content = String(extractedPayload.content || '').trim();
  const info = String(extractedPayload.info || '').trim();
  const thumbnails = normalizeAttachmentThumbnails(extractedPayload.thumbnails);
  let contentArtifactId = '';
  if (content) {
    const contentArtifact = await createTextArtifact({
      text: content,
      mimeType: 'text/plain; charset=utf-8',
      fileName: `${String(binary.fileName || 'attachment')}.txt`,
      owner: queueMeta
        ? {
            ownerType: 'workbook-cell',
            ownerId: [
              String(queueMeta.sheetDocumentId || ''),
              String(queueMeta.activeSheetId || ''),
              String(queueMeta.sourceCellId || '').toUpperCase(),
            ].join(':'),
          }
        : {
            ownerType: 'attachment-artifact',
            ownerId: normalizedBinaryArtifactId,
          },
    });
    contentArtifactId = String((contentArtifact && contentArtifact._id) || '').trim();
  }
  return {
    name: String(binary.fileName || 'Attached image'),
    type: String(binary.mimeType || '').trim(),
    content,
    contentArtifactId,
    binaryArtifactId: normalizedBinaryArtifactId,
    downloadUrl: buildArtifactPath(normalizedBinaryArtifactId),
    previewUrl: isImageLikeMime(binary.mimeType)
      ? buildArtifactPath(normalizedBinaryArtifactId)
      : '',
    info,
    ...(thumbnails ? { thumbnails } : {}),
  };
}

export function registerFileQueueSheetRuntimeHooks(hooks = {}) {
  const nextHooks = hooks && typeof hooks === 'object' ? hooks : {};
  applyQueuedAttachmentResultHook =
    typeof nextHooks.applyQueuedAttachmentResult === 'function'
      ? nextHooks.applyQueuedAttachmentResult
      : applyQueuedAttachmentResultHook;
  applyQueuedAttachmentFailureHook =
    typeof nextHooks.applyQueuedAttachmentFailure === 'function'
      ? nextHooks.applyQueuedAttachmentFailure
      : applyQueuedAttachmentFailureHook;
}

async function runFileConverter(tempFilePath) {
  try {
    await fs.access(FILE_CONVERTER_CLI);
    const { stdout } = await execFile(
      process.execPath,
      [FILE_CONVERTER_CLI, tempFilePath, '--stdout'],
      {
        cwd: FILE_CONVERTER_NPM_ROOT,
        timeout: FILE_CONVERTER_TIMEOUT_MS,
        maxBuffer: 20 * 1024 * 1024,
      },
    );
    const markdown = String(stdout || '').trim();
    if (markdown) {
      return markdown;
    }
  } catch (error) {
    logFilesConverter('converter.cli_error', {
      cliPath: FILE_CONVERTER_CLI,
      message: error && error.message ? error.message : String(error),
    });
  }

  return '';
}

async function runPdfToTextFallback(tempFilePath) {
  try {
    const { stdout } = await execFile(
      PDFTOTEXT_CLI,
      ['-layout', '-enc', 'UTF-8', tempFilePath, '-'],
      {
        cwd: APP_ROOT,
        timeout: FILE_CONVERTER_TIMEOUT_MS,
        maxBuffer: 20 * 1024 * 1024,
      },
    );
    return String(stdout || '').trim();
  } catch (error) {
    logFilesConverter('converter.pdftotext_error', {
      message: error && error.message ? error.message : String(error),
    });
    return '';
  }
}

function isPdfFile(name, mimeType) {
  var normalizedName = String(name || '').toLowerCase();
  var normalizedType = String(mimeType || '').toLowerCase();
  return normalizedType === 'application/pdf' || /\.pdf$/i.test(normalizedName);
}

export async function extractFileContentWithConverter({
  fileName,
  mimeType,
  buffer,
}) {
  const normalizedName = String(fileName || 'attachment');
  const decoded = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (!decoded.length) {
    throw new AppError('files-empty', 'Attached file is empty');
  }
  if (decoded.length > FILE_CONVERTER_MAX_BYTES) {
    throw new AppError('files-too-large', 'Attached file exceeds 20 MB');
  }

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'metacells-file-'));
  const tempFilePath = path.join(
    tempDir,
    `${crypto.randomUUID()}-${sanitizeFilename(fileName)}`,
  );

  try {
    await fs.writeFile(tempFilePath, decoded);

    const converted = await runFileConverter(tempFilePath);
    if (converted) {
      logFilesConverter('converter.content', {
        name: normalizedName,
        type: String(mimeType || ''),
        length: converted.length,
        preview: converted.slice(0, 1000),
      });
      return converted;
    }

    if (isPdfFile(normalizedName, mimeType)) {
      const pdfText = await runPdfToTextFallback(tempFilePath);
      if (pdfText) {
        logFilesConverter('converter.pdftotext_content', {
          name: normalizedName,
          type: String(mimeType || ''),
          length: pdfText.length,
          preview: pdfText.slice(0, 1000),
        });
        return pdfText;
      }
    }

    if (isTextLikeMime(mimeType) || isTextLikeFilename(normalizedName)) {
      const textFallback = decodeUtf8Fallback(decoded);
      if (textFallback) {
        logFilesConverter('converter.fallback_text', {
          name: normalizedName,
          type: String(mimeType || ''),
          length: textFallback.length,
          preview: textFallback.slice(0, 1000),
        });
        return textFallback;
      }
    }

    logFilesConverter('converter.fallback_placeholder', {
      name: normalizedName,
      type: String(mimeType || ''),
    });
    return `[Attached file: ${normalizedName}]`;
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

registerJobHandler('files.extract_content', {
  description: 'Durable file content extraction via converter module',
  concurrency: () => getJobSettingsSync().fileExtractConcurrency,
  retryPolicy: {
    maxAttempts: () => getJobSettingsSync().fileExtractMaxAttempts,
    retryDelayMs: () => getJobSettingsSync().fileExtractRetryDelayMs,
  },
  timeoutMs: () => getJobSettingsSync().fileExtractTimeoutMs,
  leaseTimeoutMs: () => getJobSettingsSync().fileExtractLeaseTimeoutMs,
  heartbeatIntervalMs: () =>
    getJobSettingsSync().fileExtractHeartbeatIntervalMs,
  payloadSchema: {
    binaryArtifactId: String,
    queueMeta: queueMetaMatch,
  },
  payloadSchemaDescription: 'Object with binaryArtifactId and optional queueMeta',
  idempotencyStrategy: 'dedupeKey is the binary artifact id',
  run: async (job) => {
    const payload = job && job.payload ? job.payload : {};
    const binary = await getArtifactBinary(String(payload.binaryArtifactId || ''));
    if (!binary || !binary.buffer || !binary.buffer.length) {
      throw new AppError('files-missing', 'Attached file artifact not found');
    }
    const extracted = await extractAttachmentContent({
      fileName: binary.fileName,
      mimeType: binary.mimeType,
      buffer: binary.buffer,
      queueMeta: normalizeQueueMeta(payload.queueMeta),
      binaryArtifactId: String(payload.binaryArtifactId || '').trim(),
    });
    return buildMaterializedAttachmentExtractionResult({
      fileName: String(binary.fileName || ''),
      mimeType: String(binary.mimeType || ''),
      extractedPayload: extracted,
      binaryArtifact: {
        _id: String(payload.binaryArtifactId || '').trim(),
        fileName: String(binary.fileName || ''),
        mimeType: String(binary.mimeType || ''),
      },
      owner: buildAttachmentArtifactOwner(
        normalizeQueueMeta(payload.queueMeta),
        String(payload.binaryArtifactId || '').trim(),
      ),
    });
  },
});

registerJobHandler(IMAGE_THUMBNAIL_REPAIR_JOB_TYPE, {
  description: 'Durable image thumbnail generation for attachment fallback repair',
  concurrency: () => getJobSettingsSync().fileExtractConcurrency,
  retryPolicy: {
    maxAttempts: () => getJobSettingsSync().fileExtractMaxAttempts,
    retryDelayMs: () => getJobSettingsSync().fileExtractRetryDelayMs,
  },
  timeoutMs: () => getJobSettingsSync().fileExtractTimeoutMs,
  leaseTimeoutMs: () => getJobSettingsSync().fileExtractLeaseTimeoutMs,
  heartbeatIntervalMs: () =>
    getJobSettingsSync().fileExtractHeartbeatIntervalMs,
  payloadSchema: {
    binaryArtifactId: String,
    queueMeta: queueMetaMatch,
  },
  payloadSchemaDescription:
    'Object with binaryArtifactId and optional queueMeta for thumbnail repair',
  idempotencyStrategy:
    'dedupeKey is the workbook cell or binary artifact id for thumbnail repair',
  run: async (job) => {
    const payload = job && job.payload ? job.payload : {};
    const normalizedBinaryArtifactId = String(
      payload.binaryArtifactId || '',
    ).trim();
    const binary = await getArtifactBinary(normalizedBinaryArtifactId);
    if (!binary || !binary.buffer || !binary.buffer.length) {
      throw new AppError('files-missing', 'Attached file artifact not found');
    }
    return buildImageThumbnailRepairResult({
      binaryArtifactId: normalizedBinaryArtifactId,
      fileName: String(binary.fileName || 'Attached image'),
      mimeType: String(binary.mimeType || ''),
      buffer: binary.buffer,
      queueMeta: normalizeQueueMeta(payload.queueMeta),
    });
  },
});

async function extractContentFromBase64(fileName, mimeType, base64Data, options = null) {
  const queueMeta = normalizeQueueMeta(options && options.queueMeta);
  logFilesExtract('extract.request', {
    fileName: String(fileName || ''),
    mimeType: String(mimeType || ''),
    base64Length: String(base64Data || '').length,
    queueMeta,
  });
  const dedupeHash = crypto
    .createHash('sha256')
    .update(
      `${String(fileName || '')}\n${String(mimeType || '')}\n${String(base64Data || '')}`,
    )
    .digest('hex');

  const owner = queueMeta
    ? {
        ownerType: 'workbook-cell',
        ownerId: [
          String(queueMeta.sheetDocumentId || ''),
          String(queueMeta.activeSheetId || ''),
          String(queueMeta.sourceCellId || '').toUpperCase(),
        ].join(':'),
      }
    : {
        ownerType: 'workbook-attachment',
        ownerId: crypto
          .createHash('sha256')
          .update(
            `${String(fileName || '')}\n${String(mimeType || '')}\n${String(base64Data || '')}`,
          )
          .digest('hex'),
      };

  const binaryArtifact = await createBinaryArtifact({
    base64Data,
    mimeType,
    fileName,
    owner,
  });
  logFilesExtract('extract.binary_artifact', {
    fileName: String(fileName || ''),
    mimeType: String(mimeType || ''),
    binaryArtifactId: String((binaryArtifact && binaryArtifact._id) || ''),
  });

  try {
    let extracted = null;
    if (isJobsWorkerStarted()) {
      extracted = await enqueueDurableJobAndWait(
        {
          type: 'files.extract_content',
          payload: {
            binaryArtifactId: String((binaryArtifact && binaryArtifact._id) || ''),
            queueMeta,
          },
          dedupeKey: `files.extract_content:${dedupeHash}`,
          maxAttempts: 3,
          retryDelayMs: 1_000,
        },
        {
          timeoutMs: 180_000,
        },
      );
    } else {
      logFilesExtract('extract.inline_fallback', {
        fileName: String(fileName || ''),
        mimeType: String(mimeType || ''),
        binaryArtifactId: String((binaryArtifact && binaryArtifact._id) || ''),
      });
      extracted = await extractAttachmentContent({
        fileName: String(fileName || ''),
        mimeType: String(mimeType || ''),
        buffer: Buffer.from(base64Data || '', 'base64'),
        queueMeta,
        binaryArtifactId: String((binaryArtifact && binaryArtifact._id) || ''),
      });
    }
    logFilesExtract('extract.job_complete', {
      fileName: String(fileName || ''),
      mimeType: String(mimeType || ''),
      contentLength: String(
        extracted && extracted.content != null ? extracted.content : '',
      ).length,
    });
    const result = await buildMaterializedAttachmentExtractionResult({
      fileName,
      mimeType,
      extractedPayload: extracted,
      binaryArtifact,
      owner,
    });

    if (queueMeta && typeof applyQueuedAttachmentResultHook === 'function') {
      try {
        await applyQueuedAttachmentResultHook(queueMeta, result);
      } catch (hookError) {
        logFilesExtract('extract.apply_result.error', {
          message:
            hookError && hookError.message
              ? hookError.message
              : String(hookError),
          queueMeta,
        });
      }
    }

    return result;
  } catch (error) {
    if (queueMeta && typeof applyQueuedAttachmentFailureHook === 'function') {
      try {
        await applyQueuedAttachmentFailureHook(queueMeta, {
          message:
            error && error.message ? String(error.message) : String(error || ''),
          binaryArtifactId: String((binaryArtifact && binaryArtifact._id) || ''),
          fileName: String(fileName || ''),
          mimeType: String(mimeType || ''),
        });
      } catch (hookError) {
        logFilesExtract('extract.apply_failure.error', {
          message:
            hookError && hookError.message
              ? hookError.message
              : String(hookError),
          queueMeta,
        });
      }
    }
    throw error;
  }
}

async function enqueueAttachmentExtractionAccepted(
  fileName,
  mimeType,
  base64Data,
  options = null,
) {
  const queueMeta = normalizeQueueMeta(options && options.queueMeta);
  const dedupeHash = crypto
    .createHash('sha256')
    .update(
      `${String(fileName || '')}\n${String(mimeType || '')}\n${String(base64Data || '')}`,
    )
    .digest('hex');

  const owner = queueMeta
    ? {
        ownerType: 'workbook-cell',
        ownerId: [
          String(queueMeta.sheetDocumentId || ''),
          String(queueMeta.activeSheetId || ''),
          String(queueMeta.sourceCellId || '').toUpperCase(),
        ].join(':'),
      }
    : {
        ownerType: 'workbook-attachment',
        ownerId: crypto
          .createHash('sha256')
          .update(
            `${String(fileName || '')}\n${String(mimeType || '')}\n${String(base64Data || '')}`,
          )
          .digest('hex'),
      };

  const binaryArtifact = await createBinaryArtifact({
    base64Data,
    mimeType,
    fileName,
    owner,
  });
  const job = await enqueueDurableJob({
    type: 'files.extract_content',
    payload: {
      binaryArtifactId: String((binaryArtifact && binaryArtifact._id) || ''),
      queueMeta,
    },
    dedupeKey: `files.extract_content:${dedupeHash}`,
    stalePolicy: 'cell-latest',
    maxAttempts: 3,
    retryDelayMs: 1_000,
  });
  return buildAcceptedEnqueueResponse(job);
}

async function readAttachmentFileFromPath(filePathOrUrl) {
  logFilesExtract('extract.path_request', {
    filePathOrUrl: String(filePathOrUrl || ''),
  });
  const localPath = resolveLocalFilePath(filePathOrUrl);
  const stat = await fs.stat(localPath);
  if (!stat || !stat.isFile()) {
    throw new AppError('files-invalid-path', 'Local path is not a file');
  }
  const binary = await fs.readFile(localPath);
  const fileName = path.basename(localPath) || 'Attached file';
  const ext = String(path.extname(fileName) || '').toLowerCase();
  const mimeType =
    ext === '.pdf'
      ? 'application/pdf'
      : ext === '.png'
        ? 'image/png'
        : ext === '.jpg' || ext === '.jpeg'
          ? 'image/jpeg'
          : ext === '.gif'
            ? 'image/gif'
            : ext === '.webp'
              ? 'image/webp'
              : ext === '.txt'
                ? 'text/plain'
                : ext === '.md' || ext === '.markdown'
                  ? 'text/markdown'
                  : ext === '.csv'
                    ? 'text/csv'
                    : 'application/octet-stream';
  return {
    fileName,
    mimeType,
    base64Data: Buffer.from(binary).toString('base64'),
  };
}

registerMethods({
    async 'files.describeImageAttachment'(binaryArtifactId, options) {
      check(binaryArtifactId, String);
      check(options, extractOptionsMatch);
      return describeImageAttachmentArtifact(binaryArtifactId, options);
    },
    async 'files.extractContent'(fileName, mimeType, base64Data, options) {
      check(fileName, String);
      check(mimeType, String);
      check(base64Data, String);
      check(options, extractOptionsMatch);
      try {
        return await extractContentFromBase64(fileName, mimeType, base64Data, options);
      } catch (error) {
        logFilesExtract('extract.rpc_error', {
          fileName: String(fileName || ''),
          mimeType: String(mimeType || ''),
          message: error && error.message ? error.message : String(error),
        });
        throw error;
      }
    },
    async 'files.extractContentFromPath'(filePathOrUrl, options) {
      check(filePathOrUrl, String);
      check(options, extractOptionsMatch);
      const { fileName, mimeType, base64Data } =
        await readAttachmentFileFromPath(filePathOrUrl);
      try {
        return await extractContentFromBase64(fileName, mimeType, base64Data, options);
      } catch (error) {
        logFilesExtract('extract.path_error', {
          filePathOrUrl: String(filePathOrUrl || ''),
          fileName,
          mimeType,
          message: error && error.message ? error.message : String(error),
        });
        throw error;
      }
    },
    async 'files.extractContentAccepted'(fileName, mimeType, base64Data, options) {
      check(fileName, String);
      check(mimeType, String);
      check(base64Data, String);
      check(options, extractOptionsMatch);
      if (!isJobsWorkerStarted()) {
        return extractContentFromBase64(fileName, mimeType, base64Data, options);
      }
      return enqueueAttachmentExtractionAccepted(
        fileName,
        mimeType,
        base64Data,
        options,
      );
    },
    async 'files.extractContentFromPathAccepted'(filePathOrUrl, options) {
      check(filePathOrUrl, String);
      check(options, extractOptionsMatch);
      if (!isJobsWorkerStarted()) {
        const { fileName, mimeType, base64Data } =
          await readAttachmentFileFromPath(filePathOrUrl);
        return extractContentFromBase64(fileName, mimeType, base64Data, options);
      }
      const { fileName, mimeType, base64Data } =
        await readAttachmentFileFromPath(filePathOrUrl);
      return enqueueAttachmentExtractionAccepted(
        fileName,
        mimeType,
        base64Data,
        options,
      );
    },
  });
