import { useEffect, useMemo, useState } from 'react';
import { humanizeAppError } from '../app-error-messages.js';
import {
  APP_NOTIFICATION_EVENT,
  notifyAppError,
} from '../notifications.js';
import './app-notification-center.css';

function normalizeNotification(detail) {
  if (detail && typeof detail === 'object' && detail.title && detail.body) {
    return {
      tone: detail.tone || 'error',
      title: String(detail.title || 'Action could not finish'),
      body: String(detail.body || ''),
      actionLabel: detail.actionLabel ? String(detail.actionLabel) : '',
      actionHref: detail.actionHref ? String(detail.actionHref) : '',
      action: detail.action ? String(detail.action) : '',
      technicalText: detail.technicalText ? String(detail.technicalText) : '',
    };
  }
  return humanizeAppError(detail);
}

export function AppNotificationCenter() {
  const [notification, setNotification] = useState(null);
  const [showDetails, setShowDetails] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const originalAlert = window.alert;
    const handleNotify = (event) => {
      setShowDetails(false);
      setNotification(normalizeNotification(event && event.detail));
    };
    const handleWindowError = (event) => {
      notifyAppError(event && (event.error || event.message), { source: 'uncaught-error' });
    };
    const handleUnhandledRejection = (event) => {
      notifyAppError(event && event.reason, { source: 'unhandled-rejection' });
    };

    window.alert = (message) => {
      notifyAppError(message, { source: 'alert' });
    };
    window.addEventListener(APP_NOTIFICATION_EVENT, handleNotify);
    window.addEventListener('error', handleWindowError);
    window.addEventListener('unhandledrejection', handleUnhandledRejection);

    return () => {
      if (window.alert === originalAlert || window.alert) {
        window.alert = originalAlert;
      }
      window.removeEventListener(APP_NOTIFICATION_EVENT, handleNotify);
      window.removeEventListener('error', handleWindowError);
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
    };
  }, []);

  const technicalText = useMemo(
    () => String((notification && notification.technicalText) || '').trim(),
    [notification],
  );
  const kickerText = notification && notification.tone === 'success' ? 'Done' : 'Needs attention';

  if (!notification) return null;

  const close = () => {
    setShowDetails(false);
    setNotification(null);
  };
  const handleAction = () => {
    if (notification.action === 'reload' && typeof window !== 'undefined') {
      window.location.reload();
      return;
    }
    close();
  };

  return (
    <div className="app-notification-overlay" role="presentation" onClick={close}>
      <section
        className={`app-notification-modal app-notification-modal--${notification.tone || 'error'}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="app-notification-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="app-notification-header">
          <div>
            <p className="app-notification-kicker">{kickerText}</p>
            <h2 id="app-notification-title">{notification.title}</h2>
          </div>
          <button
            type="button"
            className="app-notification-close"
            onClick={close}
            aria-label="Close message"
          >
            x
          </button>
        </div>
        <p className="app-notification-body">{notification.body}</p>
        {technicalText ? (
          <details
            className="app-notification-details"
            open={showDetails}
            onToggle={(event) => setShowDetails(event.currentTarget.open)}
          >
            <summary>Technical details</summary>
            <pre>{technicalText}</pre>
          </details>
        ) : null}
        <div className="app-notification-actions">
          {notification.actionHref ? (
            <a
              className="app-dialog-button app-dialog-button-primary"
              href={notification.actionHref}
              onClick={close}
            >
              {notification.actionLabel || 'Open'}
            </a>
          ) : notification.action ? (
            <button
              type="button"
              className="app-dialog-button app-dialog-button-primary"
              onClick={handleAction}
            >
              {notification.actionLabel || 'Continue'}
            </button>
          ) : null}
          <button type="button" className="app-dialog-button" onClick={close}>
            OK
          </button>
        </div>
      </section>
    </div>
  );
}
