import fs from 'node:fs/promises';
import path from 'node:path';

import { closeDatabase, connectToDatabase } from '../lib/db.js';
import { defineModel } from '../lib/orm.js';
import { AppUsers } from '../imports/api/auth/index.js';
import {
  buildArtifactPath,
  createBinaryArtifact,
} from '../imports/api/artifacts/index.js';
import { STORAGE_KEYS } from '../imports/engine/constants.js';
import {
  buildWorkbookFromFlatStorage,
  encodeWorkbookForDocument,
} from '../imports/api/sheets/workbook-codec.js';
import { buildAttachmentSourceValue } from '../imports/engine/attachment-source.js';

const Sheets = defineModel('sheets', { timestamps: false });

const APP_ORIGIN = process.env.METACELLS_APP_ORIGIN || 'http://localhost:3401';
const ROOT_DIR = path.resolve(new URL('..', import.meta.url).pathname, '..');
const WEBSITE_MEDIA_DIR = path.resolve(ROOT_DIR, 'website/generated-media');
const SHEET_TAB_ID = 'sheet-1';

function cellKey(cellId) {
  return `SHEET:${SHEET_TAB_ID}:CELL:${cellId}`;
}

function colWidthKey(index) {
  return `SHEET:${SHEET_TAB_ID}:COL_WIDTH:${index}`;
}

function rowHeightKey(index) {
  return `SHEET:${SHEET_TAB_ID}:ROW_HEIGHT:${index}`;
}

async function createAttachment({ filePath, mimeType, cellId, sheetId, ownerUserId }) {
  const base64Data = await fs.readFile(filePath, 'base64');
  const artifact = await createBinaryArtifact({
    base64Data,
    mimeType,
    fileName: path.basename(filePath),
    owner: {
      ownerType: 'workbook-cell',
      ownerId: sheetId,
      scope: `${SHEET_TAB_ID}:${cellId}`,
      ownerUserId,
    },
  });
  const artifactPath = buildArtifactPath(artifact._id);
  return buildAttachmentSourceValue({
    name: path.basename(filePath),
    type: mimeType,
    binaryArtifactId: artifact._id,
    previewUrl: artifactPath,
    downloadUrl: artifactPath,
    previewKind: mimeType.startsWith('image/') ? 'image' : 'video',
    generatedAs: 'ATTACHMENT',
  });
}

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is required.');
  }

  await connectToDatabase({ backend: 'postgres', databaseUrl: process.env.DATABASE_URL });

  const user = await AppUsers.findOneAsync({}, { sort: { createdAt: 1, _id: 1 } });
  if (!user || !user._id) {
    throw new Error('No local app user found. Sign in locally first, then rerun this script.');
  }

  const now = new Date();
  const sheetId = `homepage-video-workflow-${Date.now().toString(36)}`;
  const sourceVideoPath =
    process.env.HOMEPAGE_DEMO_SOURCE_VIDEO ||
    path.join(WEBSITE_MEDIA_DIR, 'homepage-carousel-01-source.mp4');
  const sourcePosterPath =
    process.env.HOMEPAGE_DEMO_SOURCE_POSTER ||
    path.join(WEBSITE_MEDIA_DIR, 'homepage-carousel-01-poster.png');
  const outputVideoPath =
    process.env.HOMEPAGE_DEMO_OUTPUT_VIDEO ||
    path.join(WEBSITE_MEDIA_DIR, 'homepage-carousel-01-reveal-voiced.mp4');

  const [sourceVideo, sourceFrame, generatedVideo] = await Promise.all([
    createAttachment({
      filePath: sourceVideoPath,
      mimeType: 'video/mp4',
      cellId: 'D2',
      sheetId,
      ownerUserId: user._id,
    }),
    createAttachment({
      filePath: sourcePosterPath,
      mimeType: 'image/png',
      cellId: 'E2',
      sheetId,
      ownerUserId: user._id,
    }),
    createAttachment({
      filePath: outputVideoPath,
      mimeType: 'video/mp4',
      cellId: 'H2',
      sheetId,
      ownerUserId: user._id,
    }),
  ]);

  const voiceoverText = 'The crazy part is... this video is generated inside the workflow.';

  const flatStorage = {
    [STORAGE_KEYS.tabs]: JSON.stringify([
      { id: SHEET_TAB_ID, name: 'Homepage Video', type: 'sheet' },
    ]),
    [STORAGE_KEYS.activeTab]: SHEET_TAB_ID,
    [STORAGE_KEYS.aiMode]: 'manual',
    [cellKey('A1')]: 'Date',
    [cellKey('B1')]: 'Social',
    [cellKey('C1')]: 'Theme',
    [cellKey('D1')]: 'Source video',
    [cellKey('E1')]: 'First frame',
    [cellKey('F1')]: 'Prompt',
    [cellKey('G1')]: 'Script',
    [cellKey('H1')]: 'Video preview',
    [cellKey('I1')]: 'Caption',
    [cellKey('J1')]: 'Approval',
    [cellKey('A2')]: '2026-06-01',
    [cellKey('B2')]: 'Instagram Reel',
    [cellKey('C2')]: 'AI workflow reveal',
    [cellKey('D2')]: sourceVideo,
    [cellKey('E2')]: sourceFrame,
    [cellKey('F2')]: 'Write a short reveal VO from the idea.',
    [cellKey('G2')]: '=INTERACT("Write a concise voiceover script from @F2")',
    [cellKey('H2')]: generatedVideo,
    [cellKey('I2')]: '=INTERACT("Write a caption for @C2")',
    [cellKey('J2')]: '=CONFIRM("Approve this Reel?", @H2)',
    [cellKey('A3')]: '2026-06-03',
    [cellKey('B3')]: 'TikTok',
    [cellKey('C3')]: 'One idea -> system',
    [cellKey('D3')]: '@D2',
    [cellKey('E3')]: '@E2',
    [cellKey('F3')]: 'Make the hook faster.',
    [cellKey('G3')]: '=INTERACT("Rewrite @F3 as a faster video hook")',
    [cellKey('H3')]: '=VIDEO(@G3, @E3, 8)',
    [cellKey('I3')]: '=INTERACT("Write a short caption for @C3")',
    [cellKey('J3')]: 'Draft',
    [cellKey('A4')]: '2026-06-05',
    [cellKey('B4')]: 'YouTube Short',
    [cellKey('C4')]: 'Behind the workflow',
    [cellKey('D4')]: '@D2',
    [cellKey('E4')]: '@E2',
    [cellKey('F4')]: 'Explain the content plan.',
    [cellKey('G4')]: '=INTERACT("Explain the content plan from @F4")',
    [cellKey('H4')]: '=VIDEO(@G4, @E4, 8)',
    [cellKey('I4')]: '=INTERACT("Write a YouTube Short description for @C4")',
    [cellKey('J4')]: '=RUN_AT("2026-06-05 09:00", @H4)',
    [cellKey('A5')]: '2026-06-07',
    [cellKey('B5')]: 'LinkedIn',
    [cellKey('C5')]: 'Creative systems',
    [cellKey('D5')]: '@D2',
    [cellKey('E5')]: '@E2',
    [cellKey('F5')]: 'Turn workflow into post.',
    [cellKey('G5')]: '=INTERACT("Turn @F5 into a professional post script")',
    [cellKey('H5')]: '=VIDEO(@G5, @E5, 8)',
    [cellKey('I5')]: '=INTERACT("Write a professional caption for @C5")',
    [cellKey('J5')]: '=CONFIRM("Approve LinkedIn post?", @I5)',
  };

  [96, 126, 160, 136, 136, 190, 150, 150, 170, 112].forEach((width, index) => {
    flatStorage[colWidthKey(index)] = String(width);
  });
  [44, 92, 78, 78, 78].forEach((height, index) => {
    flatStorage[rowHeightKey(index)] = String(height);
  });

  const workbook = buildWorkbookFromFlatStorage(flatStorage);
  await Sheets.insertAsync({
    _id: sheetId,
    name: 'Homepage video generation workflow',
    ownerUserId: user._id,
    workbook: encodeWorkbookForDocument(workbook),
    runtimeWorkbook: encodeWorkbookForDocument({}),
    createdAt: now,
    updatedAt: now,
    runtimeUpdatedAt: null,
  });

  console.log(`${APP_ORIGIN}/metacell/${sheetId}/${SHEET_TAB_ID}`);
}

main()
  .catch((error) => {
    console.error(error && error.stack ? error.stack : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDatabase().catch(() => {});
  });
