export function getWindowOrigin() {
  try {
    return String(window.location.origin || '');
  } catch (e) {
    return '';
  }
}

export function writeClipboardText(text) {
  try {
    if (
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      return navigator.clipboard
        .writeText(String(text == null ? '' : text))
        .catch(function () {});
    }
  } catch (e) {}
  return Promise.resolve();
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
