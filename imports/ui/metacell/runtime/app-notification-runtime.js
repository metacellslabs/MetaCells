const APP_NOTIFICATION_EVENT = 'metacells:notify';

export function notifyRuntimeMessage({
  tone = 'info',
  title = 'Notice',
  body = '',
  technicalText = '',
} = {}) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  window.dispatchEvent(
    new CustomEvent(APP_NOTIFICATION_EVENT, {
      detail: {
        tone,
        title,
        body: String(body || ''),
        technicalText: String(technicalText || ''),
      },
    }),
  );
}

export function notifyRuntimeError(error, fallbackMessage = 'Action could not finish') {
  const message = String(
    (error && (error.reason || error.message)) || error || fallbackMessage,
  ).trim();
  notifyRuntimeMessage({
    tone: 'error',
    title: fallbackMessage,
    body: message || fallbackMessage,
    technicalText: message || fallbackMessage,
  });
}
