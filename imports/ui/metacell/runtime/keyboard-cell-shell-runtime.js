import {
  closeAllCellActionMenus,
  hideFloatingCellActions,
  performCellActionMenuItem,
  requestFloatingCellActionsHover,
  scheduleFloatingCellActionsHide,
  showFloatingCellActions,
  syncFloatingCellActionsPosition,
  toggleCellActionMenu,
} from './cell-actions-runtime.js';
import {
  resolveGridCellBodyInputFromEvent,
  resolveGridCellInputFromTarget,
} from './grid-pointer-hit-test-runtime.js';

export const AUDIO_PLAYBACK_STATES = Object.freeze({
  IDLE: 'idle',
  PLAYING: 'playing',
  LOADING: 'loading',
});

function isCellOutputLinkTarget(target) {
  return !!(
    target &&
    target.closest &&
    (target.closest('.cell-output a[href]') ||
      target.closest('.cell-output .cell-call-recording-toggle'))
  );
}

export function isViewportNavigationFocus(app, input) {
  if (!app || !input) return false;
  return !!(
    app.activeInput === input &&
    String(app.viewportNavigationActiveCellId || '').toUpperCase() ===
      String(input.id || '').toUpperCase()
  );
}

var activeCallRecordingAudio = null;
var activeCallRecordingButton = null;

function getCallRecordingPlayIcon() {
  return "<svg viewBox='0 0 24 24' aria-hidden='true'><polygon points='8 5 19 12 8 19 8 5'></polygon></svg>";
}

function getCallRecordingPauseIcon() {
  return "<svg viewBox='0 0 24 24' aria-hidden='true'><rect x='6' y='5' width='4' height='14' rx='1'></rect><rect x='14' y='5' width='4' height='14' rx='1'></rect></svg>";
}

function getCallRecordingLoadingIcon() {
  return "<svg viewBox='0 0 24 24' aria-hidden='true'><circle cx='12' cy='12' r='8'></circle></svg>";
}

function resetCallRecordingButton(button) {
  if (!button) return;
  button.dataset.playState = AUDIO_PLAYBACK_STATES.IDLE;
  button.innerHTML = getCallRecordingPlayIcon();
  button.setAttribute('aria-label', 'Play audio recording');
  button.setAttribute('title', 'Play audio recording');
  var overlay =
    button.closest && button.closest('.cell-call-recording-overlay');
  if (overlay) overlay.classList.remove('is-active');
}

function setCallRecordingButtonPlaying(button) {
  if (!button) return;
  button.dataset.playState = AUDIO_PLAYBACK_STATES.PLAYING;
  button.innerHTML = getCallRecordingPauseIcon();
  button.setAttribute('aria-label', 'Pause audio recording');
  button.setAttribute('title', 'Pause audio recording');
  var overlay =
    button.closest && button.closest('.cell-call-recording-overlay');
  if (overlay) overlay.classList.add('is-active');
}

function handleCallRecordingToggleClick(e) {
  var button =
    e.target &&
    e.target.closest &&
    e.target.closest('.cell-call-recording-toggle');
  if (!button) return false;
  e.preventDefault();
  e.stopPropagation();

  var recordingUrl = String(
    button.getAttribute('data-recording-url') ||
      (button.parentElement && button.parentElement.getAttribute('data-recording-url')) ||
      '',
  ).trim();
  if (!recordingUrl) return true;

  if (activeCallRecordingAudio && activeCallRecordingButton === button) {
    if (activeCallRecordingAudio.paused) {
      activeCallRecordingAudio.play().then(function () {
        setCallRecordingButtonPlaying(button);
      }).catch(function () {
        resetCallRecordingButton(button);
      });
    } else {
      activeCallRecordingAudio.pause();
      resetCallRecordingButton(button);
    }
    return true;
  }

  if (activeCallRecordingAudio) {
    activeCallRecordingAudio.pause();
  }
  resetCallRecordingButton(activeCallRecordingButton);

  var audio = new Audio(recordingUrl);
  activeCallRecordingAudio = audio;
  activeCallRecordingButton = button;
  button.dataset.playState = AUDIO_PLAYBACK_STATES.LOADING;
  button.innerHTML = getCallRecordingLoadingIcon();
  button.setAttribute('aria-label', 'Loading audio recording');
  button.setAttribute('title', 'Loading audio recording');
  var overlay =
    button.closest && button.closest('.cell-call-recording-overlay');
  if (overlay) overlay.classList.add('is-active');
  audio.addEventListener('ended', function () {
    if (activeCallRecordingAudio === audio) {
      resetCallRecordingButton(button);
    }
  });
  audio.addEventListener('pause', function () {
    if (activeCallRecordingAudio === audio && !audio.ended) {
      resetCallRecordingButton(button);
    }
  });
  audio.play().then(function () {
    if (activeCallRecordingAudio === audio) {
      setCallRecordingButtonPlaying(button);
    }
  }).catch(function () {
    if (activeCallRecordingAudio === audio) {
      resetCallRecordingButton(button);
    }
  });
  return true;
}

function handleCellShellClick(app, input, e) {
  if (app.selectionDragJustFinished) {
    app.selectionDragJustFinished = false;
    return;
  }
  if (e.target === input) {
    var isFocusedEditor = !!(
      app &&
      typeof app.isEditingCell === 'function' &&
      app.isEditingCell(input) &&
      app.activeInput === input &&
      document.activeElement === input
    );
    if (isFocusedEditor) return;
    if (app && app.grid && typeof app.grid.setEditing === 'function') {
      app.grid.setEditing(input, false);
    }
  }
  if (e.target.closest && e.target.closest('.fill-handle')) return;
  if (e.target.closest && e.target.closest('.cell-actions')) return;
  var output = e.target.closest && e.target.closest('.cell-output');
  if (output) {
    var canScroll =
      output.scrollHeight > output.clientHeight ||
      output.scrollWidth > output.clientWidth;
    if (canScroll) return;
  }
  if (
    app &&
    typeof app.hideFloatingAttachmentPreview === 'function' &&
    !(e.target.closest && e.target.closest('.floating-attachment-preview'))
  ) {
    app.hideFloatingAttachmentPreview();
  }
  app.setActiveInput(input);
  if (e.shiftKey) {
    var rangeAnchor =
      (typeof app.getSelectionAnchorCellId === 'function'
        ? app.getSelectionAnchorCellId()
        : app.selectionAnchorId) || input.id;
    app.setSelectionRange(rangeAnchor, input.id);
  } else {
    app.setSelectionAnchor(input.id);
    app.clearSelectionRange();
  }
  if (typeof app.focusCellProxy === 'function') {
    app.focusCellProxy(input);
  } else if (typeof input.focus === 'function') {
    input.focus();
  }
}

function handleCellShellDoubleClick(app, input, e) {
  if (e.target.closest && e.target.closest('.fill-handle')) return;
  if (e.target.closest && e.target.closest('.cell-actions')) return;
  if (typeof e.preventDefault === 'function') e.preventDefault();
  app.setActiveInput(input);
  if (e.shiftKey && typeof app.openFullscreenCell === 'function') {
    app.openFullscreenCell(input);
    return;
  }
  app.startEditingCell(input, { forceOverlay: true });
  if (typeof app.syncEditorOverlay === 'function') {
    app.syncEditorOverlay();
  }
}

function rememberCellOpenGesture(app, input, e) {
  if (!app || !input) return;
  app.lastCellOpenGesture = {
    cellId: String(input.id || '').toUpperCase(),
    shiftKey: !!(e && e.shiftKey),
    timeStamp: e && typeof e.timeStamp === 'number' ? Number(e.timeStamp) : Date.now(),
  };
}

function wasCellOpenGestureRecentlyHandled(app, input, e) {
  var last = app && app.lastCellOpenGesture;
  if (!last || !input) return false;
  if (String(last.cellId || '') !== String(input.id || '').toUpperCase()) {
    return false;
  }
  if (!!last.shiftKey !== !!(e && e.shiftKey)) return false;
  var timeStamp =
    e && typeof e.timeStamp === 'number' ? Number(e.timeStamp) : Date.now();
  return Math.abs(timeStamp - Number(last.timeStamp || 0)) < 500;
}

function handleCellShellMouseDown(app, input, e) {
  if (e.button !== 0) return;
  if (e.target.closest && e.target.closest('.fill-handle')) return;
  if (e.target.closest && e.target.closest('.cell-actions')) return;
  if (app && app.aiSpillDrag) return;
  app.startSelectionDrag(input, e);
}

function handleCellActionClick(app, input, e) {
  var btn = e.target.closest && e.target.closest('.cell-action-trigger');
  if (!btn) return;
  e.preventDefault();
  e.stopPropagation();
  toggleCellActionMenu(app, input, btn);
}

function handleCellActionMenuItemClick(app, input, e) {
  var btn = e.target.closest && e.target.closest('.cell-action-menu-item');
  if (!btn) return;
  if (!btn.dataset || !btn.dataset.menuAction) return;
  e.preventDefault();
  e.stopPropagation();
  performCellActionMenuItem(app, input, btn.dataset.menuAction);
}

function handleCellFillHandleMouseDown(app, input, e) {
  e.preventDefault();
  e.stopPropagation();
  app.startFillDrag(input, e);
}

export function bindDelegatedCellShellEvents(app) {
  if (!app || !app.table || app.table.dataset.delegatedShellBound === 'true') {
    return;
  }
  app.table.dataset.delegatedShellBound = 'true';

  app.table.addEventListener('click', function (e) {
    if (handleCallRecordingToggleClick(e)) return;
    if (isCellOutputLinkTarget(e.target)) return;
    if (
      e.target.closest &&
      e.target.closest('.cell-action-menu-item') &&
      e.target.closest('.cell-action-menu-item').dataset &&
      e.target.closest('.cell-action-menu-item').dataset.menuAction
    ) {
      var menuInput = resolveGridCellInputFromTarget(app, e.target);
      var input = menuInput;
      if (!input) return;
      handleCellActionMenuItemClick(app, input, e);
      return;
    }
    if (e.target.closest && e.target.closest('.cell-action-trigger')) {
      var triggerInput = resolveGridCellInputFromTarget(app, e.target);
      var input = triggerInput;
      if (!input) return;
      handleCellActionClick(app, input, e);
      return;
    }
    closeAllCellActionMenus(app.table);
    var input = resolveGridCellBodyInputFromEvent(app, e);
    if (!input) return;
    if (e.detail >= 2) {
      handleCellShellDoubleClick(app, input, e);
      rememberCellOpenGesture(app, input, e);
      return;
    }
    handleCellShellClick(app, input, e);
  });

  app.table.addEventListener('dblclick', function (e) {
    if (isCellOutputLinkTarget(e.target)) return;
    var input = resolveGridCellBodyInputFromEvent(app, e);
    if (!input) return;
    if (wasCellOpenGestureRecentlyHandled(app, input, e)) return;
    handleCellShellDoubleClick(app, input, e);
    rememberCellOpenGesture(app, input, e);
  });

  app.table.addEventListener('mousedown', function (e) {
    if (isCellOutputLinkTarget(e.target)) return;
    if (!(e.target.closest && e.target.closest('.cell-actions'))) {
      closeAllCellActionMenus(app.table);
    }
    if (e.target.closest && e.target.closest('.fill-handle')) {
      var fillInput = resolveGridCellInputFromTarget(app, e.target);
      var input = fillInput;
      if (!input) return;
      handleCellFillHandleMouseDown(app, input, e);
      return;
    }
    var input = resolveGridCellBodyInputFromEvent(app, e);
    if (!input) return;
    handleCellShellMouseDown(app, input, e);
  });

  app.table.addEventListener('mouseover', function (e) {
    if (isCellOutputLinkTarget(e.target)) return;
    if (e.target.closest && e.target.closest('.cell-actions')) return;
    var input = resolveGridCellBodyInputFromEvent(app, e);
    if (!input) return;
    requestFloatingCellActionsHover(app, input);
  });

  app.table.addEventListener('focusin', function (e) {
    if (isCellOutputLinkTarget(e.target)) return;
    var input = resolveGridCellBodyInputFromEvent(app, e);
    if (!input) return;
    if (isViewportNavigationFocus(app, input)) return;
    app.setActiveInput(input);
    app.syncAIDraftLock();
    showFloatingCellActions(app, input);
  });

  if (app.tableWrap) {
    app.tableWrap.addEventListener('mouseleave', function (e) {
      var floatingRoot = app.floatingCellActionsRoot;
      if (
        floatingRoot &&
        e.relatedTarget &&
        floatingRoot.contains &&
        floatingRoot.contains(e.relatedTarget)
      ) {
        return;
      }
      if (
        e.relatedTarget &&
        app.tableWrap.contains &&
        app.tableWrap.contains(e.relatedTarget)
      ) {
        return;
      }
      scheduleFloatingCellActionsHide(app, 140);
    });

    app.tableWrap.addEventListener('scroll', function () {
      syncFloatingCellActionsPosition(app);
    });
  }

  document.addEventListener('mousedown', function (e) {
    var floatingRoot = app.floatingCellActionsRoot;
    if (
      floatingRoot &&
      e.target &&
      floatingRoot.contains &&
      floatingRoot.contains(e.target)
    ) {
      return;
    }
    if (e.target && e.target.closest && e.target.closest('td')) {
      return;
    }
    hideFloatingCellActions(app, { force: true });
  });
}
