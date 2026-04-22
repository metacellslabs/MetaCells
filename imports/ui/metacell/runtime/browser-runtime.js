function getTauriInvoke() {
  try {
    if (typeof window === 'undefined' || !window) return null;
    if (
      window.__TAURI__ &&
      window.__TAURI__.core &&
      typeof window.__TAURI__.core.invoke === 'function'
    ) {
      return window.__TAURI__.core.invoke.bind(window.__TAURI__.core);
    }
    if (
      window.__TAURI_INTERNALS__ &&
      typeof window.__TAURI_INTERNALS__.invoke === 'function'
    ) {
      return window.__TAURI_INTERNALS__.invoke.bind(window.__TAURI_INTERNALS__);
    }
  } catch (e) {}
  return null;
}

export function hasTauriClipboardBridge() {
  return !!getTauriInvoke();
}

export function canReadClipboardText() {
  if (getTauriInvoke()) return true;
  try {
    return !!(
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.readText === 'function'
    );
  } catch (e) {}
  return false;
}

export function getWindowOrigin() {
  try {
    return String(window.location.origin || '');
  } catch (e) {
    return '';
  }
}

export function writeClipboardText(text) {
  var normalized = String(text == null ? '' : text);
  try {
    var tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      return tauriInvoke('clipboard_write_text', { text: normalized })
        .then(function () {
          return true;
        })
        .catch(function () {
          return false;
        });
    }
  } catch (e) {}
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard
        .writeText(normalized)
        .then(function () {
          return true;
        })
        .catch(function () {
          return false;
        });
    }
  } catch (e) {}
  return Promise.resolve(false);
}

export function readClipboardText() {
  try {
    var tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      return tauriInvoke('clipboard_read_text')
        .then(function (value) {
          return String(value == null ? '' : value);
        })
        .catch(function () {
          return '';
        });
    }
  } catch (e) {}
  try {
    if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      return navigator.clipboard
        .readText()
        .then(function (value) {
          return String(value == null ? '' : value);
        })
        .catch(function () {
          return '';
        });
    }
  } catch (e) {}
  return Promise.resolve('');
}

export function openExternalWindow(url) {
  try {
    window.open(String(url || ''), '_blank', 'noopener,noreferrer');
  } catch (e) {}
}

export function printWindow() {
  try {
    window.print();
  } catch (e) {}
}

export function speakText(text) {
  try {
    if (
      typeof window === 'undefined' ||
      !window.speechSynthesis ||
      typeof window.SpeechSynthesisUtterance !== 'function'
    ) {
      return false;
    }
    var normalized = String(text == null ? '' : text).trim();
    if (!normalized) return false;
    var utterance = new window.SpeechSynthesisUtterance(normalized);
    window.speechSynthesis.speak(utterance);
    return true;
  } catch (e) {}
  return false;
}
