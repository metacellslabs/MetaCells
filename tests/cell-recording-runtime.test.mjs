import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import {
  CELL_RECORDING_MODES,
  CELL_RECORDING_PHASES,
  collectCellRecordingUiState,
} from '../imports/ui/metacell/runtime/cell-recording-ui-state.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const recordingRuntimePath = resolve(
  __dirname,
  '../imports/ui/metacell/runtime/cell-recording-runtime.js',
);
const formatRowPath = resolve(
  __dirname,
  '../imports/ui/app/components/workbook/SheetFormulaBarFormatRow.jsx',
);

test('cell recording UI is menu-ready when a single unlocked cell is available', () => {
  const ui = collectCellRecordingUiState({ cellRecordingState: null }, false);

  assert.equal(ui.active, false);
  assert.equal(ui.canOpenMenu, true);
  assert.equal(ui.mode, '');
  assert.equal(ui.phase, CELL_RECORDING_PHASES.IDLE);
});

test('cell recording UI exposes stop controls and elapsed time while recording video', () => {
  const ui = collectCellRecordingUiState({
    cellRecordingState: {
      active: true,
      mode: CELL_RECORDING_MODES.VIDEO_SCREEN,
      label: 'Record screen',
      phase: CELL_RECORDING_PHASES.RECORDING,
      sheetId: 'sheet-1',
      cellId: 'b7',
      elapsedMs: 4250,
      elapsedLabel: '00:04',
    },
  }, false);

  assert.equal(ui.active, true);
  assert.equal(ui.mode, CELL_RECORDING_MODES.VIDEO_SCREEN);
  assert.equal(ui.cellId, 'B7');
  assert.equal(ui.canStop, true);
  assert.equal(ui.canCapture, false);
  assert.equal(ui.canCancel, true);
  assert.equal(ui.elapsedLabel, '00:04');
});

test('cell recording UI exposes capture control for camera image capture', () => {
  const ui = collectCellRecordingUiState({
    cellRecordingState: {
      active: true,
      mode: CELL_RECORDING_MODES.IMAGE_CAMERA,
      label: 'Camera image',
      phase: CELL_RECORDING_PHASES.PREVIEW,
      sheetId: 'sheet-1',
      cellId: 'C3',
      elapsedLabel: '00:01',
    },
  }, false);

  assert.equal(ui.canStop, false);
  assert.equal(ui.canCapture, true);
  assert.equal(ui.canCancel, true);
});

test('cell recording UI disables menu while toolbar target is unavailable', () => {
  const ui = collectCellRecordingUiState({ cellRecordingState: null }, true);

  assert.equal(ui.canOpenMenu, false);
});

test('camera video recording starts with live preview and final stop blob', () => {
  const source = readFileSync(recordingRuntimePath, 'utf8');

  assert.match(source, /setLivePreviewPhase\(app, state\);/);
  assert.match(source, /recorder\.start\(\);/);
  assert.doesNotMatch(source, /recorder\.start\(1000\)/);
  assert.match(source, /recorder\.requestData\(\);/);
  assert.match(source, /state\.phase = CELL_RECORDING_PHASES\.REVIEW;/);
  assert.match(source, /export async function saveCellRecording\(app\)/);
});

test('record menu lists camera image before screen capture modes and voice modes', () => {
  const source = readFileSync(formatRowPath, 'utf8');
  const videoCameraIndex = source.indexOf("mode: 'video_camera'");
  const imageCameraIndex = source.indexOf("mode: 'image_camera'");
  const videoScreenIndex = source.indexOf("mode: 'video_screen'");
  const imageScreenIndex = source.indexOf("mode: 'image_screen'");
  const voiceIndex = source.indexOf("mode: 'voice_audio'");
  const transcribeIndex = source.indexOf("mode: 'voice_transcribe'");

  assert.ok(videoCameraIndex !== -1);
  assert.ok(imageCameraIndex > videoCameraIndex);
  assert.ok(videoScreenIndex > imageCameraIndex);
  assert.ok(imageScreenIndex > videoScreenIndex);
  assert.ok(voiceIndex > imageScreenIndex);
  assert.ok(transcribeIndex > voiceIndex);
});

test('record menu uses compact options without description copy', () => {
  const source = readFileSync(formatRowPath, 'utf8');

  assert.match(source, /renderCellRecordingOptionIcon/);
  assert.match(source, /menuLabelKey/);
  assert.match(source, /option\.menuLabelKey \|\| option\.labelKey/);
  assert.doesNotMatch(source, /toolbar-cell-recording-option-copy/);
  assert.doesNotMatch(source, /descriptionKey/);
});

test('record menu stays open while moving from button to popover', () => {
  const source = readFileSync(formatRowPath, 'utf8');
  const marker = "className={`toolbar-cell-recording-menu";
  const start = source.indexOf(marker);
  assert.notEqual(start, -1);
  const slice = source.slice(start, start + 360);

  assert.doesNotMatch(slice, /onMouseLeave/);
  assert.match(source, /window\.addEventListener\('mousedown', handlePointerDown\)/);
});
