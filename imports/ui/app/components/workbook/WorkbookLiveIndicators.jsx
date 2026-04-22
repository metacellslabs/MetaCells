import { useEffect, useState } from 'react';
import { subscribeServerEvents } from '../../../../../lib/transport/ws-client.js';

function buildLiveIndicatorFromEvent(event) {
  const payload =
    event && event.payload && typeof event.payload === 'object'
      ? event.payload
      : {};
  const type = String((event && event.type) || '');
  const timestamp = Number((event && event.timestamp) || Date.now());

  if (type === 'channels.event.received') {
    return {
      id: `channel:${timestamp}:${event.sequence || 0}`,
      tone: 'info',
      title: String(event.channelLabel || 'Channel event'),
      text: `New ${String(payload.eventType || 'event')} received`,
      timestamp,
    };
  }

  if (type === 'jobs.failed') {
    return {
      id: `job-failed:${timestamp}:${event.sequence || 0}`,
      tone: 'error',
      title: String(event.jobType || 'Job failed'),
      text: String(payload.message || 'Background job failed'),
      timestamp,
    };
  }

  if (type === 'jobs.completed') {
    return {
      id: `job-completed:${timestamp}:${event.sequence || 0}`,
      tone: 'success',
      title: String(event.jobType || 'Job completed'),
      text: 'Background task finished',
      timestamp,
    };
  }

  if (type === 'jobs.retrying') {
    return {
      id: `job-retrying:${timestamp}:${event.sequence || 0}`,
      tone: 'warn',
      title: String(event.jobType || 'Job retrying'),
      text: payload.delayMs
        ? `Retry scheduled in ${Number(payload.delayMs) || 0}ms`
        : 'Retry scheduled',
      timestamp,
    };
  }

  return null;
}

export function WorkbookLiveIndicators({
  showTechnicalNotifications = false,
  showMissingAIProviderNotice = false,
}) {
  const [items, setItems] = useState([]);

  useEffect(() => {
    if (!showTechnicalNotifications) return undefined;

    const unsubscribe = subscribeServerEvents((message) => {
      const event =
        message &&
        message.type === 'server.event' &&
        message.event &&
        typeof message.event === 'object'
          ? message.event
          : null;
      if (!event) return;

      const indicator = buildLiveIndicatorFromEvent(event);
      if (!indicator) return;

      setItems((current) => [indicator, ...current].slice(0, 4));

      window.setTimeout(() => {
        setItems((current) =>
          current.filter((entry) => entry && entry.id !== indicator.id),
        );
      }, indicator.tone === 'error' ? 6000 : 3600);
    });
    return unsubscribe;
  }, [showTechnicalNotifications]);

  const visibleItems = showTechnicalNotifications ? items : [];

  if (!visibleItems.length && !showMissingAIProviderNotice) return null;

  return (
    <div className="workbook-live-indicators" aria-live="polite" aria-atomic="false">
      {showMissingAIProviderNotice ? (
        <div className="workbook-live-indicator workbook-live-indicator-warn workbook-live-indicator-actionable">
          <div className="workbook-live-indicator-title">Connect an AI provider</div>
          <div className="workbook-live-indicator-text">
            AI formulas and assistant actions are unavailable because no text provider is
            configured yet.
          </div>
          <a className="workbook-live-indicator-link" href="/settings?tab=ai">
            Open AI settings
          </a>
        </div>
      ) : null}
      {visibleItems.map((item) => (
        <div
          key={item.id}
          className={`workbook-live-indicator workbook-live-indicator-${item.tone}`}
        >
          <div className="workbook-live-indicator-title">{item.title}</div>
          <div className="workbook-live-indicator-text">{item.text}</div>
        </div>
      ))}
    </div>
  );
}
