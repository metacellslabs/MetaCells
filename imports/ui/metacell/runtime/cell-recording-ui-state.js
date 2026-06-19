export const CELL_RECORDING_MODES = Object.freeze({
  VIDEO_CAMERA: 'video_camera',
  VIDEO_SCREEN: 'video_screen',
  IMAGE_CAMERA: 'image_camera',
  IMAGE_SCREEN: 'image_screen',
  VOICE_AUDIO: 'voice_audio',
  VOICE_TRANSCRIBE: 'voice_transcribe',
});

export const CELL_RECORDING_PHASES = Object.freeze({
  IDLE: 'idle',
  REQUESTING: 'requesting_permission',
  PREVIEW: 'preview',
  RECORDING: 'recording',
  PAUSED: 'paused',
  CAPTURING: 'capturing',
  REVIEW: 'review',
  SAVING: 'saving',
  ERROR: 'error',
});

export function collectCellRecordingUiState(app, disabled) {
  var state = app && app.cellRecordingState ? app.cellRecordingState : null;
  var active = !!(state && state.active);
  return {
    active: active,
    mode: active ? String(state.mode || '') : '',
    label: active ? String(state.label || 'Record') : '',
    phase: active
      ? String(state.phase || CELL_RECORDING_PHASES.IDLE)
      : CELL_RECORDING_PHASES.IDLE,
    sheetId: active ? String(state.sheetId || '') : '',
    cellId: active ? String(state.cellId || '').toUpperCase() : '',
    elapsedMs: active ? Number(state.elapsedMs || 0) : 0,
    elapsedLabel: active ? String(state.elapsedLabel || '00:00') : '00:00',
    error: active ? String(state.error || '') : '',
    canOpenMenu: !active && disabled !== true,
    canStop:
      active &&
      (state.phase === CELL_RECORDING_PHASES.RECORDING ||
        state.phase === CELL_RECORDING_PHASES.PAUSED),
    canCapture:
      active &&
      state.phase === CELL_RECORDING_PHASES.PREVIEW &&
      (state.mode === CELL_RECORDING_MODES.IMAGE_CAMERA ||
        state.mode === CELL_RECORDING_MODES.IMAGE_SCREEN),
    canCancel: active && state.phase !== CELL_RECORDING_PHASES.SAVING,
    saving: active && state.phase === CELL_RECORDING_PHASES.SAVING,
  };
}
