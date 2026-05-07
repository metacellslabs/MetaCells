import { humanizeAppError } from './app-error-messages.js';

export const APP_NOTIFICATION_EVENT = 'metacells:notify';

export function notifyAppMessage({
  tone = 'info',
  title = 'Notice',
  body = '',
  technicalText = '',
  actionLabel = '',
  actionHref = '',
  action = '',
} = {}) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') {
    return;
  }
  window.dispatchEvent(
    new CustomEvent(APP_NOTIFICATION_EVENT, {
      detail: {
        tone,
        title,
        body: String(body || ''),
        technicalText: String(technicalText || ''),
        actionLabel: String(actionLabel || ''),
        actionHref: String(actionHref || ''),
        action: String(action || ''),
      },
    }),
  );
}

export function notifyAppError(error, options = {}) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') {
    return;
  }
  window.dispatchEvent(
    new CustomEvent(APP_NOTIFICATION_EVENT, {
      detail: humanizeAppError(error, options),
    }),
  );
}
