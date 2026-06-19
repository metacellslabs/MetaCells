import { t } from '../../i18n/index.js';
import { notifyRuntimeError } from './app-notification-runtime.js';
import { getActiveSourceCellId } from './selection-source-runtime.js';
import {
  CELL_RECORDING_MODES,
  CELL_RECORDING_PHASES,
} from './cell-recording-ui-state.js';

const MODE_LABEL_KEYS = Object.freeze({
  [CELL_RECORDING_MODES.VIDEO_CAMERA]: 'toolbar.recordVideo',
  [CELL_RECORDING_MODES.VIDEO_SCREEN]: 'toolbar.recordScreen',
  [CELL_RECORDING_MODES.IMAGE_CAMERA]: 'toolbar.captureImageFromCamera',
  [CELL_RECORDING_MODES.IMAGE_SCREEN]: 'toolbar.captureFullscreenScreenshot',
  [CELL_RECORDING_MODES.VOICE_AUDIO]: 'toolbar.recordVoice',
  [CELL_RECORDING_MODES.VOICE_TRANSCRIBE]: 'toolbar.transcribeVoice',
});

const MODE_FILE_PREFIXES = Object.freeze({
  [CELL_RECORDING_MODES.VIDEO_CAMERA]: 'camera-video',
  [CELL_RECORDING_MODES.VIDEO_SCREEN]: 'screen-recording',
  [CELL_RECORDING_MODES.IMAGE_CAMERA]: 'camera-image',
  [CELL_RECORDING_MODES.IMAGE_SCREEN]: 'fullscreen-screenshot',
  [CELL_RECORDING_MODES.VOICE_AUDIO]: 'voice',
});

let attachmentUploadRuntimePromise = null;

function loadAttachmentUploadRuntime() {
  if (!attachmentUploadRuntimePromise) {
    attachmentUploadRuntimePromise = import('./attachment-upload-runtime.js');
  }
  return attachmentUploadRuntimePromise;
}

function getVisibleSheetId(app) {
  return typeof app.getVisibleSheetId === 'function'
    ? String(app.getVisibleSheetId() || '')
    : String(app.activeSheetId || '');
}

function normalizeMode(mode) {
  var value = String(mode || '').trim();
  return Object.prototype.hasOwnProperty.call(MODE_LABEL_KEYS, value) ? value : '';
}

function getModeLabel(mode) {
  var key = MODE_LABEL_KEYS[mode];
  return key ? t(key) : t('toolbar.recordIntoCell');
}

function isImageMode(mode) {
  return (
    mode === CELL_RECORDING_MODES.IMAGE_CAMERA ||
    mode === CELL_RECORDING_MODES.IMAGE_SCREEN
  );
}

function isTranscriptMode(mode) {
  return mode === CELL_RECORDING_MODES.VOICE_TRANSCRIBE;
}

function getTargetCellContext(app) {
  if (!app || (app.isReportActive && app.isReportActive())) return null;
  if (
    typeof app.hasSingleSelectedCell === 'function' &&
    !app.hasSingleSelectedCell()
  ) {
    return null;
  }
  var cellId = '';
  if (typeof app.getSelectionActiveCellId === 'function') {
    cellId = String(app.getSelectionActiveCellId() || '').toUpperCase();
  }
  if (!cellId) cellId = String(getActiveSourceCellId(app) || '').toUpperCase();
  if (!cellId && app.activeInput && app.activeInput.id) {
    cellId = String(app.activeInput.id || '').toUpperCase();
  }
  if (!cellId) cellId = String(app.activeCellId || '').toUpperCase();
  var sheetId = getVisibleSheetId(app);
  if (!sheetId || !cellId) return null;
  return {
    sheetId: sheetId,
    cellId: cellId,
    previousValue:
      typeof app.getRawCellValue === 'function'
        ? String(app.getRawCellValue(cellId) || '')
        : '',
  };
}

function publish(app) {
  if (app && typeof app.publishUiState === 'function') app.publishUiState();
}

function formatElapsed(ms) {
  var totalSeconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  var minutes = Math.floor(totalSeconds / 60);
  var seconds = totalSeconds % 60;
  return (
    String(minutes).padStart(2, '0') +
    ':' +
    String(seconds).padStart(2, '0')
  );
}

function stopStream(stream) {
  if (!stream || typeof stream.getTracks !== 'function') return;
  stream.getTracks().forEach(function (track) {
    try {
      track.stop();
    } catch (_error) {}
  });
}

function clearTimer(app) {
  if (app && app.cellRecordingTimer) {
    window.clearInterval(app.cellRecordingTimer);
    app.cellRecordingTimer = null;
  }
}

function updateElapsed(app) {
  var state = app && app.cellRecordingState ? app.cellRecordingState : null;
  if (!state || !state.active || !state.startedAtMs) return;
  if (state.phase !== CELL_RECORDING_PHASES.RECORDING) return;
  state.elapsedMs =
    Number(state.accumulatedMs || 0) + Date.now() - Number(state.startedAtMs);
  state.elapsedLabel = formatElapsed(state.elapsedMs);
  renderPreviewOverlay(app);
  publish(app);
}

function startTimer(app) {
  clearTimer(app);
  if (typeof window === 'undefined') return;
  app.cellRecordingTimer = window.setInterval(function () {
    updateElapsed(app);
  }, 500);
}

function chooseMimeType(candidates) {
  if (
    typeof MediaRecorder === 'undefined' ||
    typeof MediaRecorder.isTypeSupported !== 'function'
  ) {
    return '';
  }
  for (var i = 0; i < candidates.length; i++) {
    var candidate = candidates[i];
    if (MediaRecorder.isTypeSupported(candidate)) return candidate;
  }
  return '';
}

function extensionForMime(mimeType, fallback) {
  var type = String(mimeType || '').toLowerCase();
  if (type.indexOf('audio/mp4') === 0) return 'm4a';
  if (type.indexOf('audio/mpeg') === 0) return 'mp3';
  if (type.indexOf('audio/ogg') === 0) return 'ogg';
  if (type.indexOf('audio/webm') === 0) return 'webm';
  if (type.indexOf('image/png') === 0) return 'png';
  if (type.indexOf('image/jpeg') === 0) return 'jpg';
  if (type.indexOf('video/mp4') === 0) return 'mp4';
  if (type.indexOf('video/webm') === 0) return 'webm';
  return fallback || 'bin';
}

function buildRecordedFile(blob, mode, fallbackType) {
  var type = String((blob && blob.type) || fallbackType || 'application/octet-stream');
  var extension = extensionForMime(
    type,
    isImageMode(mode) ? 'png' : mode === CELL_RECORDING_MODES.VOICE_AUDIO ? 'webm' : 'webm',
  );
  var name =
    (MODE_FILE_PREFIXES[mode] || 'recording') +
    '-' +
    new Date().toISOString().replace(/[:.]/g, '-') +
    '.' +
    extension;
  try {
    return new File([blob], name, { type: type });
  } catch (_error) {
    blob.name = name;
    blob.lastModified = Date.now();
    return blob;
  }
}

function setButton(button, text, onClick, className) {
  button.type = 'button';
  button.className = className || 'cell-recording-preview-button';
  button.textContent = text;
  button.addEventListener('click', onClick);
  return button;
}

function createPreviewOverlay(app, stream, mode) {
  if (typeof document === 'undefined') return null;
  removePreviewOverlay(app);
  var overlay = document.createElement('div');
  overlay.className = 'cell-recording-preview-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-label', getModeLabel(mode));

  var panel = document.createElement('div');
  panel.className = 'cell-recording-preview-panel';

  var head = document.createElement('div');
  head.className = 'cell-recording-preview-head';
  var title = document.createElement('strong');
  title.textContent = getModeLabel(mode);
  var time = document.createElement('span');
  time.className = 'cell-recording-preview-time';
  time.textContent = '00:00';
  head.appendChild(title);
  head.appendChild(time);

  var stage = document.createElement('div');
  stage.className = 'cell-recording-preview-stage';

  var video = null;
  if (stream && (mode !== CELL_RECORDING_MODES.VOICE_AUDIO && mode !== CELL_RECORDING_MODES.VOICE_TRANSCRIBE)) {
    video = document.createElement('video');
    video.className = 'cell-recording-preview-video';
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    stage.appendChild(video);
  } else {
    var audioStage = document.createElement('div');
    audioStage.className = 'cell-recording-preview-audio-stage';
    audioStage.textContent = isTranscriptMode(mode)
      ? t('toolbar.voiceRecognition')
      : t('toolbar.voice');
    stage.appendChild(audioStage);
  }

  var transcript = document.createElement('div');
  transcript.className = 'cell-recording-preview-transcript';
  transcript.hidden = !isTranscriptMode(mode);

  var controls = document.createElement('div');
  controls.className = 'cell-recording-preview-controls';

  panel.appendChild(head);
  panel.appendChild(stage);
  panel.appendChild(transcript);
  panel.appendChild(controls);
  overlay.appendChild(panel);
  document.body.appendChild(overlay);

  app.cellRecordingPreviewOverlay = overlay;
  app.cellRecordingPreviewVideo = video;
  app.cellRecordingPreviewStage = stage;
  app.cellRecordingPreviewControls = controls;
  app.cellRecordingPreviewTime = time;
  app.cellRecordingPreviewTranscript = transcript;
  renderPreviewOverlay(app);
  return video;
}

function removePreviewOverlay(app) {
  if (!app) return;
  if (
    app.cellRecordingPreviewOverlay &&
    app.cellRecordingPreviewOverlay.parentNode
  ) {
    app.cellRecordingPreviewOverlay.parentNode.removeChild(
      app.cellRecordingPreviewOverlay,
    );
  }
  app.cellRecordingPreviewOverlay = null;
  app.cellRecordingPreviewVideo = null;
  app.cellRecordingPreviewStage = null;
  app.cellRecordingPreviewControls = null;
  app.cellRecordingPreviewTime = null;
  app.cellRecordingPreviewTranscript = null;
}

function renderPreviewMedia(app, state) {
  var stage = app && app.cellRecordingPreviewStage;
  if (!stage || !state) return;
  if (state.phase !== CELL_RECORDING_PHASES.REVIEW) return;
  stage.textContent = '';
  if (state.recordedUrl && isImageMode(state.mode)) {
    var image = document.createElement('img');
    image.className = 'cell-recording-preview-image';
    image.alt = getModeLabel(state.mode);
    image.src = state.recordedUrl;
    stage.appendChild(image);
    return;
  }
  if (state.recordedUrl && state.mode !== CELL_RECORDING_MODES.VOICE_TRANSCRIBE) {
    if (state.mode === CELL_RECORDING_MODES.VOICE_AUDIO) {
      var audio = document.createElement('audio');
      audio.className = 'cell-recording-preview-audio';
      audio.controls = true;
      audio.src = state.recordedUrl;
      stage.appendChild(audio);
      return;
    }
    var video = document.createElement('video');
    video.className = 'cell-recording-preview-video';
    video.controls = true;
    video.src = state.recordedUrl;
    stage.appendChild(video);
    return;
  }
  if (isTranscriptMode(state.mode)) {
    var review = document.createElement('div');
    review.className = 'cell-recording-preview-audio-stage';
    review.textContent = t('toolbar.voiceRecognition');
    stage.appendChild(review);
  }
}

function renderPreviewOverlay(app) {
  var state = app && app.cellRecordingState ? app.cellRecordingState : null;
  if (!state || !app.cellRecordingPreviewControls) return;
  if (app.cellRecordingPreviewTime) {
    app.cellRecordingPreviewTime.textContent = state.elapsedLabel || '00:00';
  }
  if (app.cellRecordingPreviewTranscript) {
    var text = [state.transcript || '', state.interimTranscript || '']
      .filter(Boolean)
      .join(' ')
      .trim();
    app.cellRecordingPreviewTranscript.textContent =
      text || t('toolbar.transcriptWaiting');
  }
  renderPreviewMedia(app, state);
  var controls = app.cellRecordingPreviewControls;
  controls.textContent = '';
  if (state.phase === CELL_RECORDING_PHASES.PREVIEW) {
    if (isImageMode(state.mode)) {
      controls.appendChild(setButton(document.createElement('button'), t('toolbar.captureImage'), function () {
        void captureCellRecordingImage(app);
      }, 'cell-recording-preview-button cell-recording-preview-button-primary'));
    } else {
      controls.appendChild(setButton(document.createElement('button'), t('toolbar.record'), function () {
        void beginCellRecording(app);
      }, 'cell-recording-preview-button cell-recording-preview-button-primary'));
    }
    controls.appendChild(setButton(document.createElement('button'), t('toolbar.cancel'), function () {
      cancelCellRecording(app);
    }));
    return;
  }
  if (state.phase === CELL_RECORDING_PHASES.RECORDING) {
    controls.appendChild(setButton(document.createElement('button'), t('toolbar.pauseRecording'), function () {
      pauseCellRecording(app);
    }));
    controls.appendChild(setButton(document.createElement('button'), t('toolbar.stopRecording'), function () {
      void stopCellRecording(app);
    }, 'cell-recording-preview-button cell-recording-preview-button-danger'));
    return;
  }
  if (state.phase === CELL_RECORDING_PHASES.PAUSED) {
    controls.appendChild(setButton(document.createElement('button'), t('toolbar.resumeRecording'), function () {
      resumeCellRecording(app);
    }, 'cell-recording-preview-button cell-recording-preview-button-primary'));
    controls.appendChild(setButton(document.createElement('button'), t('toolbar.stopRecording'), function () {
      void stopCellRecording(app);
    }, 'cell-recording-preview-button cell-recording-preview-button-danger'));
    return;
  }
  if (state.phase === CELL_RECORDING_PHASES.REVIEW) {
    controls.appendChild(setButton(document.createElement('button'), t('toolbar.save'), function () {
      void saveCellRecording(app);
    }, 'cell-recording-preview-button cell-recording-preview-button-primary'));
    controls.appendChild(setButton(document.createElement('button'), t('toolbar.recapture'), function () {
      void recaptureCellRecording(app);
    }));
    controls.appendChild(setButton(document.createElement('button'), t('toolbar.cancel'), function () {
      cancelCellRecording(app);
    }));
    return;
  }
  if (state.phase === CELL_RECORDING_PHASES.SAVING) {
    var saving = document.createElement('span');
    saving.className = 'cell-recording-preview-status';
    saving.textContent = t('state.saving');
    controls.appendChild(saving);
  }
}

async function waitForVideoReady(video) {
  if (!video) throw new Error('Camera preview is unavailable');
  if (video.videoWidth && video.videoHeight) return;
  await new Promise(function (resolve, reject) {
    var settled = false;
    var timeout = window.setTimeout(function () {
      if (settled) return;
      settled = true;
      reject(new Error('Camera preview timed out'));
    }, 8000);
    function done() {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      resolve();
    }
    video.addEventListener('loadedmetadata', done, { once: true });
    video.addEventListener('canplay', done, { once: true });
  });
}

async function captureImageFromStream(stream, video) {
  await waitForVideoReady(video);
  var width = Math.max(1, Number(video.videoWidth || 0));
  var height = Math.max(1, Number(video.videoHeight || 0));
  var canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  var ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Image capture is unavailable');
  ctx.drawImage(video, 0, 0, width, height);
  return await new Promise(function (resolve, reject) {
    canvas.toBlob(function (blob) {
      if (blob) resolve(blob);
      else reject(new Error('Failed to capture image'));
    }, 'image/png');
  });
}

async function saveBlobToCell(app, state, blob, fallbackType) {
  if (!app || !state || !blob) return false;
  state.phase = CELL_RECORDING_PHASES.SAVING;
  renderPreviewOverlay(app);
  publish(app);
  var file = buildRecordedFile(blob, state.mode, fallbackType);
  var upload = await loadAttachmentUploadRuntime();
  return upload.applyAttachmentFileToCell(
    app,
    {
      sheetId: state.sheetId,
      cellId: state.cellId,
      previousValue: state.previousValue,
      startedAt: state.startedAt,
      renderMode: 'sheet',
    },
    file,
  );
}

function saveTranscriptToCell(app, state) {
  var text = String(state.transcript || state.interimTranscript || '').trim();
  if (!text) throw new Error('No speech was recognized');
  state.phase = CELL_RECORDING_PHASES.SAVING;
  renderPreviewOverlay(app);
  publish(app);
  if (typeof app.applyRawCellUpdate === 'function') {
    app.applyRawCellUpdate(state.sheetId, state.cellId, text);
  } else {
    if (app.storage && typeof app.storage.setCellValue === 'function') {
      app.storage.setCellValue(state.sheetId, state.cellId, text);
    }
    if (typeof app.renderCurrentSheetFromStorage === 'function') {
      app.renderCurrentSheetFromStorage();
    }
  }
  return true;
}

function resetRecordingState(app) {
  if (!app) return;
  clearTimer(app);
  var state = app.cellRecordingState;
  if (state) {
    stopRecognition(state);
    stopStream(state.stream);
    if (state.recordedUrl && typeof URL !== 'undefined') {
      try {
        URL.revokeObjectURL(state.recordedUrl);
      } catch (_error) {}
    }
  }
  removePreviewOverlay(app);
  app.cellRecordingState = null;
  publish(app);
}

function setErrorState(app, error) {
  var message = error && error.message ? error.message : String(error || '');
  if (app && app.cellRecordingState) {
    app.cellRecordingState.phase = CELL_RECORDING_PHASES.ERROR;
    app.cellRecordingState.error = message;
  }
  clearTimer(app);
  publish(app);
  notifyRuntimeError(error, 'Recording failed');
}

function stopRecognition(state) {
  if (!state || !state.recognition) return;
  try {
    state.recognition.stop();
  } catch (_error) {}
}

function createRecognition(app, state) {
  var ctor =
    typeof window !== 'undefined' &&
    (window.SpeechRecognition || window.webkitSpeechRecognition);
  if (!ctor) {
    throw new Error('Speech recognition is not supported in this browser');
  }
  var recognition = new ctor();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.lang =
    (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
  recognition.onresult = function (event) {
    var finalText = state.transcript || '';
    var interim = '';
    for (var i = event.resultIndex || 0; i < event.results.length; i++) {
      var result = event.results[i];
      var text = result && result[0] ? String(result[0].transcript || '') : '';
      if (result && result.isFinal) finalText = (finalText + ' ' + text).trim();
      else interim = (interim + ' ' + text).trim();
    }
    state.transcript = finalText;
    state.interimTranscript = interim;
    renderPreviewOverlay(app);
    publish(app);
  };
  recognition.onerror = function (event) {
    state.error = event && event.error ? String(event.error) : '';
    publish(app);
  };
  return recognition;
}

async function requestStreamForMode(mode) {
  var media =
    typeof navigator !== 'undefined' && navigator ? navigator.mediaDevices : null;
  if (!media) throw new Error('Media capture is not supported in this browser');
  if (mode === CELL_RECORDING_MODES.VIDEO_CAMERA) {
    return media.getUserMedia({ video: true, audio: true });
  }
  if (mode === CELL_RECORDING_MODES.VIDEO_SCREEN) {
    return media.getDisplayMedia({ video: true, audio: true });
  }
  if (mode === CELL_RECORDING_MODES.IMAGE_CAMERA) {
    return media.getUserMedia({ video: true, audio: false });
  }
  if (mode === CELL_RECORDING_MODES.IMAGE_SCREEN) {
    return media.getDisplayMedia({ video: true, audio: false });
  }
  if (
    mode === CELL_RECORDING_MODES.VOICE_AUDIO ||
    mode === CELL_RECORDING_MODES.VOICE_TRANSCRIBE
  ) {
    return media.getUserMedia({ audio: true, video: false });
  }
  throw new Error('Unknown recording mode');
}

function createRecorderForMode(stream, mode) {
  var candidates =
    mode === CELL_RECORDING_MODES.VOICE_AUDIO ||
    mode === CELL_RECORDING_MODES.VOICE_TRANSCRIBE
      ? ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
      : [
          'video/webm;codecs=vp9,opus',
          'video/webm;codecs=vp8,opus',
          'video/webm',
          'video/mp4',
        ];
  var mimeType = chooseMimeType(candidates);
  var recorder = mimeType
    ? new MediaRecorder(stream, { mimeType: mimeType })
    : new MediaRecorder(stream);
  return {
    recorder: recorder,
    mimeType:
      mimeType ||
      String(
        recorder.mimeType ||
          (mode === CELL_RECORDING_MODES.VOICE_AUDIO ? 'audio/webm' : 'video/webm'),
      ),
  };
}

function setLivePreviewPhase(app, state) {
  state.phase = CELL_RECORDING_PHASES.PREVIEW;
  state.startedAtMs = 0;
  state.accumulatedMs = 0;
  state.elapsedMs = 0;
  state.elapsedLabel = '00:00';
  createPreviewOverlay(app, state.stream, state.mode);
  publish(app);
}

export async function startCellRecording(app, modeValue) {
  var mode = normalizeMode(modeValue);
  if (!app || !mode) return false;
  if (app.cellRecordingState && app.cellRecordingState.active) return false;
  var target = getTargetCellContext(app);
  if (!target) {
    notifyRuntimeError(
      new Error('Select one cell before recording into it'),
      'Recording unavailable',
    );
    return false;
  }
  var state = {
    active: true,
    mode: mode,
    label: getModeLabel(mode),
    phase: CELL_RECORDING_PHASES.REQUESTING,
    sheetId: target.sheetId,
    cellId: target.cellId,
    previousValue: target.previousValue,
    startedAt: new Date().toISOString(),
    startedAtMs: 0,
    accumulatedMs: 0,
    elapsedMs: 0,
    elapsedLabel: '00:00',
    transcript: '',
    interimTranscript: '',
    error: '',
  };
  app.cellRecordingState = state;
  publish(app);
  try {
    state.stream = await requestStreamForMode(mode);
    if (isTranscriptMode(mode)) state.recognition = createRecognition(app, state);
    setLivePreviewPhase(app, state);
    state.stream.getTracks().forEach(function (track) {
      track.addEventListener('ended', function () {
        if (
          app.cellRecordingState &&
          app.cellRecordingState.mode === state.mode &&
          (app.cellRecordingState.phase === CELL_RECORDING_PHASES.RECORDING ||
            app.cellRecordingState.phase === CELL_RECORDING_PHASES.PAUSED)
        ) {
          void stopCellRecording(app);
        }
      });
    });
    return true;
  } catch (error) {
    resetRecordingState(app);
    setErrorState(app, error);
    return false;
  }
}

export async function beginCellRecording(app) {
  var state = app && app.cellRecordingState ? app.cellRecordingState : null;
  if (!state || !state.active || state.phase !== CELL_RECORDING_PHASES.PREVIEW) {
    return false;
  }
  if (isImageMode(state.mode)) return captureCellRecordingImage(app);
  try {
    var recorderSpec = createRecorderForMode(state.stream, state.mode);
    var chunks = [];
    recorderSpec.recorder.addEventListener('dataavailable', function (event) {
      if (event && event.data && event.data.size) chunks.push(event.data);
    });
    state.recorder = recorderSpec.recorder;
    state.chunks = chunks;
    state.mimeType = recorderSpec.mimeType;
    state.phase = CELL_RECORDING_PHASES.RECORDING;
    state.startedAtMs = Date.now();
    state.accumulatedMs = 0;
    state.elapsedMs = 0;
    state.elapsedLabel = '00:00';
    if (state.recognition) {
      try {
        state.recognition.start();
      } catch (_error) {}
    }
    startTimer(app);
    renderPreviewOverlay(app);
    publish(app);
    recorderSpec.recorder.start();
    return true;
  } catch (error) {
    setErrorState(app, error);
    return false;
  }
}

export function pauseCellRecording(app) {
  var state = app && app.cellRecordingState ? app.cellRecordingState : null;
  if (!state || state.phase !== CELL_RECORDING_PHASES.RECORDING) return false;
  state.accumulatedMs =
    Number(state.accumulatedMs || 0) + Date.now() - Number(state.startedAtMs);
  state.elapsedMs = state.accumulatedMs;
  state.elapsedLabel = formatElapsed(state.elapsedMs);
  state.startedAtMs = 0;
  if (state.recorder && state.recorder.state === 'recording') {
    try {
      state.recorder.pause();
    } catch (_error) {}
  }
  stopRecognition(state);
  clearTimer(app);
  state.phase = CELL_RECORDING_PHASES.PAUSED;
  renderPreviewOverlay(app);
  publish(app);
  return true;
}

export function resumeCellRecording(app) {
  var state = app && app.cellRecordingState ? app.cellRecordingState : null;
  if (!state || state.phase !== CELL_RECORDING_PHASES.PAUSED) return false;
  if (state.recorder && state.recorder.state === 'paused') {
    try {
      state.recorder.resume();
    } catch (_error) {}
  }
  if (state.recognition) {
    try {
      state.recognition.start();
    } catch (_error) {}
  }
  state.startedAtMs = Date.now();
  state.phase = CELL_RECORDING_PHASES.RECORDING;
  startTimer(app);
  renderPreviewOverlay(app);
  publish(app);
  return true;
}

export async function stopCellRecording(app) {
  var state = app && app.cellRecordingState ? app.cellRecordingState : null;
  if (!state || !state.active) return false;
  if (isImageMode(state.mode)) return captureCellRecordingImage(app);
  var recorder = state.recorder;
  if (!recorder || recorder.state === 'inactive') return false;
  if (state.phase === CELL_RECORDING_PHASES.RECORDING) {
    state.accumulatedMs =
      Number(state.accumulatedMs || 0) + Date.now() - Number(state.startedAtMs);
  }
  state.elapsedMs = Number(state.accumulatedMs || state.elapsedMs || 0);
  state.elapsedLabel = formatElapsed(state.elapsedMs);
  clearTimer(app);
  stopRecognition(state);
  state.phase = CELL_RECORDING_PHASES.REVIEW;
  publish(app);
  return await new Promise(function (resolve) {
    recorder.addEventListener(
      'stop',
      function () {
        var blob = new Blob(state.chunks || [], {
          type: state.mimeType || 'video/webm',
        });
        state.recordedBlob = blob;
        if (typeof URL !== 'undefined') {
          state.recordedUrl = URL.createObjectURL(blob);
        }
        stopStream(state.stream);
        state.stream = null;
        state.recorder = null;
        renderPreviewOverlay(app);
        publish(app);
        resolve(true);
      },
      { once: true },
    );
    try {
      if (typeof recorder.requestData === 'function') {
        try {
          recorder.requestData();
        } catch (_requestError) {}
      }
      recorder.stop();
    } catch (error) {
      resetRecordingState(app);
      setErrorState(app, error);
      resolve(false);
    }
  });
}

export async function captureCellRecordingImage(app) {
  var state = app && app.cellRecordingState ? app.cellRecordingState : null;
  if (!state || !state.active || !state.stream) return false;
  try {
    clearTimer(app);
    var video = app.cellRecordingPreviewVideo;
    var blob = await captureImageFromStream(state.stream, video);
    state.recordedBlob = blob;
    state.mimeType = 'image/png';
    state.phase = CELL_RECORDING_PHASES.REVIEW;
    state.elapsedMs = 0;
    state.elapsedLabel = '00:00';
    if (typeof URL !== 'undefined') state.recordedUrl = URL.createObjectURL(blob);
    stopStream(state.stream);
    state.stream = null;
    renderPreviewOverlay(app);
    publish(app);
    return true;
  } catch (error) {
    resetRecordingState(app);
    setErrorState(app, error);
    return false;
  }
}

export async function saveCellRecording(app) {
  var state = app && app.cellRecordingState ? app.cellRecordingState : null;
  if (!state || !state.active || state.phase !== CELL_RECORDING_PHASES.REVIEW) {
    return false;
  }
  try {
    var result = isTranscriptMode(state.mode)
      ? saveTranscriptToCell(app, state)
      : await saveBlobToCell(app, state, state.recordedBlob, state.mimeType);
    resetRecordingState(app);
    return result;
  } catch (error) {
    resetRecordingState(app);
    setErrorState(app, error);
    return false;
  }
}

export async function recaptureCellRecording(app) {
  var state = app && app.cellRecordingState ? app.cellRecordingState : null;
  if (!state || !state.active) return false;
  var mode = state.mode;
  var target = {
    sheetId: state.sheetId,
    cellId: state.cellId,
    previousValue: state.previousValue,
  };
  resetRecordingState(app);
  app.cellRecordingState = {
    active: true,
    mode: mode,
    label: getModeLabel(mode),
    phase: CELL_RECORDING_PHASES.REQUESTING,
    sheetId: target.sheetId,
    cellId: target.cellId,
    previousValue: target.previousValue,
    startedAt: new Date().toISOString(),
    startedAtMs: 0,
    accumulatedMs: 0,
    elapsedMs: 0,
    elapsedLabel: '00:00',
    transcript: '',
    interimTranscript: '',
    error: '',
  };
  publish(app);
  try {
    app.cellRecordingState.stream = await requestStreamForMode(mode);
    if (isTranscriptMode(mode)) {
      app.cellRecordingState.recognition = createRecognition(
        app,
        app.cellRecordingState,
      );
    }
    setLivePreviewPhase(app, app.cellRecordingState);
    return true;
  } catch (error) {
    resetRecordingState(app);
    setErrorState(app, error);
    return false;
  }
}

export function cancelCellRecording(app) {
  resetRecordingState(app);
  return true;
}
