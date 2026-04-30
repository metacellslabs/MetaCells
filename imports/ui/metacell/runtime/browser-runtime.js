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

function getTauriEventListen() {
  try {
    if (typeof window === 'undefined' || !window) return null;
    if (
      window.__TAURI__ &&
      window.__TAURI__.event &&
      typeof window.__TAURI__.event.listen === 'function'
    ) {
      return window.__TAURI__.event.listen.bind(window.__TAURI__.event);
    }
  } catch (e) {}
  return null;
}

export function isTauriDesktopApp() {
  return !!getTauriInvoke();
}

export function hasTauriClipboardBridge() {
  return !!getTauriInvoke();
}

export function checkDesktopUpdate() {
  var tauriInvoke = getTauriInvoke();
  if (!tauriInvoke) {
    return Promise.reject(new Error('Desktop updater is only available in the desktop app'));
  }
  return tauriInvoke('desktop_check_for_update');
}

export function installDesktopUpdate() {
  var tauriInvoke = getTauriInvoke();
  if (!tauriInvoke) {
    return Promise.reject(new Error('Desktop updater is only available in the desktop app'));
  }
  return tauriInvoke('desktop_install_update');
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

export function buildDesktopOauthReturnUrl(providerId) {
  var provider = String(providerId == null ? '' : providerId).trim();
  var suffix = provider ? '?provider=' + encodeURIComponent(provider) : '';
  return 'metacells://oauth' + suffix;
}

export function openExternalUrl(url) {
  var normalized = String(url == null ? '' : url).trim();
  if (!normalized) return Promise.reject(new Error('URL is required'));
  var tauriInvoke = getTauriInvoke();
  if (tauriInvoke) {
    return tauriInvoke('desktop_open_url', { url: normalized });
  }
  openExternalWindow(normalized);
  return Promise.resolve();
}

function normalizeDeepLinkPayload(value) {
  if (Array.isArray(value)) {
    return value.map(function (item) {
      return String(item == null ? '' : item).trim();
    }).filter(Boolean);
  }
  if (value && typeof value === 'object' && Array.isArray(value.payload)) {
    return normalizeDeepLinkPayload(value.payload);
  }
  var text = String(value == null ? '' : value).trim();
  return text ? [text] : [];
}

export function getCurrentDesktopDeepLinks() {
  var tauriInvoke = getTauriInvoke();
  if (!tauriInvoke) return Promise.resolve([]);
  return tauriInvoke('plugin:deep-link|get_current')
    .then(normalizeDeepLinkPayload)
    .catch(function () {
      return [];
    });
}

export function subscribeDesktopDeepLinks(handler) {
  var listen = getTauriEventListen();
  if (!listen || typeof handler !== 'function') {
    return function () {};
  }
  var disposed = false;
  var unlisten = null;
  listen('deep-link://new-url', function (event) {
    if (disposed) return;
    handler(normalizeDeepLinkPayload(event));
  })
    .then(function (nextUnlisten) {
      if (disposed && typeof nextUnlisten === 'function') {
        nextUnlisten();
        return;
      }
      unlisten = nextUnlisten;
    })
    .catch(function () {});
  return function () {
    disposed = true;
    if (typeof unlisten === 'function') {
      try {
        unlisten();
      } catch (e) {}
    }
  };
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
