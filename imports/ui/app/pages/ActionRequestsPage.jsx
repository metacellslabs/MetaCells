import { useCallback, useEffect, useMemo, useState } from 'react';
import { rpc } from '../../../../lib/rpc-client.js';
import { subscribeServerEvents } from '../../../../lib/transport/ws-client.js';
import { Link, useNavigate } from '../router.jsx';
import { AccountDropdown } from '../components/AccountDropdown.jsx';
import { AppPageTemplate } from '../components/AppPageTemplate.jsx';
import { AppPageHeader } from '../components/AppPageHeader.jsx';
import { MetaCellsLogo } from '../components/MetaCellsLogo.jsx';
import { ActionRequestCard } from '../components/actions/ActionRequestCard.jsx';
import './actions-page.css';

const DEFAULT_ACTOR_ID = 'local-user';

function normalizeRequests(items) {
  return Array.isArray(items) ? items : [];
}

function getActionRequestId(request) {
  return String(request && request._id ? request._id : '').trim();
}

function isPendingActionRequest(request) {
  const status = String(request && request.status ? request.status : '')
    .trim()
    .toLowerCase();
  return status === 'pending' || status === 'partially-approved';
}

function mergePendingActionRequest(currentRequests, request) {
  const requestId = getActionRequestId(request);
  if (!requestId) return currentRequests;
  const nextRequests = Array.isArray(currentRequests) ? currentRequests.slice() : [];
  const existingIndex = nextRequests.findIndex((item) => getActionRequestId(item) === requestId);

  if (!isPendingActionRequest(request)) {
    if (existingIndex === -1) return currentRequests;
    nextRequests.splice(existingIndex, 1);
    return nextRequests;
  }

  if (existingIndex === -1) {
    return [request].concat(nextRequests);
  }
  nextRequests[existingIndex] = request;
  return nextRequests;
}

export function ActionRequestsPage() {
  const navigate = useNavigate();
  const [requests, setRequests] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorText, setErrorText] = useState('');
  const [busyRequestId, setBusyRequestId] = useState('');

  const loadRequests = useCallback(() => {
    setIsLoading(true);
    setErrorText('');
    return rpc('actions.listPending', {
      actorId: DEFAULT_ACTOR_ID,
    })
      .then((items) => {
        setRequests(normalizeRequests(items));
        setIsLoading(false);
      })
      .catch((error) => {
        console.error('Failed to load action requests', error);
        setRequests([]);
        setErrorText(error.reason || error.message || 'Failed to load requests');
        setIsLoading(false);
      });
  }, []);

  useEffect(() => {
    document.body.classList.add('route-home');
    document.body.classList.remove('route-sheet');
    return () => {
      document.body.classList.remove('route-home');
    };
  }, []);

  useEffect(() => {
    loadRequests();
  }, [loadRequests]);

  useEffect(() => {
    const unsubscribe = subscribeServerEvents((message) => {
      const event =
        message &&
        message.type === 'server.event' &&
        message.event &&
        typeof message.event === 'object'
          ? message.event
          : null;
      if (!event || String(event.scope || '') !== 'actions') return;
      const eventType = String(event.type || '');
      if (
        eventType === 'actions.request.created' ||
        eventType === 'actions.request.updated' ||
        eventType === 'actions.request.resolved'
      ) {
        const request =
          event.payload &&
          typeof event.payload === 'object' &&
          event.payload.request &&
          typeof event.payload.request === 'object'
            ? event.payload.request
            : null;
        if (request) {
          setRequests((current) => mergePendingActionRequest(current, request));
        }
      }
    });
    return unsubscribe;
  }, []);

  const handleRespond = useCallback((request, decision) => {
    const requestId = String(request && request._id ? request._id : '').trim();
    if (!requestId) return;
    setBusyRequestId(requestId);
    setErrorText('');
    rpc('actions.respond', {
      requestId,
      actorId: DEFAULT_ACTOR_ID,
      decision,
      channel: 'desktop',
    })
      .then((updatedRequest) => {
        setRequests((current) => mergePendingActionRequest(current, updatedRequest));
      })
      .catch((error) => {
        console.error('Failed to respond to action request', error);
        setErrorText(error.reason || error.message || 'Failed to send response');
      })
      .finally(() => {
        setBusyRequestId('');
      });
  }, [loadRequests]);

  const requestCountText = useMemo(() => {
    if (isLoading) return 'Loading...';
    return `${requests.length} pending`;
  }, [isLoading, requests.length]);

  const handleOpenOrigin = useCallback((request) => {
    const sheetDocumentId = String(
      request && request.sheetDocumentId ? request.sheetDocumentId : '',
    ).trim();
    const targetSheetId = String(request && request.sheetId ? request.sheetId : '').trim();
    if (!sheetDocumentId) return;
    navigate(
      targetSheetId
        ? `/metacell/${encodeURIComponent(sheetDocumentId)}/${encodeURIComponent(targetSheetId)}`
        : `/metacell/${encodeURIComponent(sheetDocumentId)}`,
    );
  }, [navigate]);

  return (
    <AppPageTemplate
      className="home-page actions-page"
      headerClassName="home-card actions-page__header app-page-shell-header"
      bodyClassName="home-card app-page-shell-body home-workspace-card--single-column actions-page__body"
      sidebarClassName="home-layout-sidebar--hidden"
      contentClassName="app-page-shell-content actions-page__content"
      header={
        <AppPageHeader
          className="actions-page__page-header"
          showLogo={false}
          showAccountMenu={false}
          top={
            <div className="actions-page__topbar">
              <Link className="app-page-header__brand actions-page__brand" to="/" aria-label="Go to home">
                <MetaCellsLogo
                  className="app-page-header__logo actions-page__logo"
                  decorative
                />
              </Link>
              <div className="actions-page__topbar-actions">
                <span className="actions-page__count">{requestCountText}</span>
                <Link className="home-secondary-link app-page-back-link" to="/">
                  ← Back
                </Link>
                <AccountDropdown />
              </div>
            </div>
          }
          title="Approvals"
          subtitle="Review and resolve requests created by formula evaluation."
        />
      }
      sidebar={null}
      content={
        <section className="actions-page__panel">
          {errorText ? <div className="actions-page__error">{errorText}</div> : null}
          {isLoading ? <p className="home-empty-note">Loading requests...</p> : null}
          {!isLoading && !requests.length ? (
            <p className="home-empty-note">No pending requests.</p>
          ) : null}
          {!isLoading && requests.length ? (
            <div className="actions-page__list">
              {requests.map((request) => (
                <ActionRequestCard
                  key={String(request._id || '')}
                  request={request}
                  busy={busyRequestId === String(request._id || '')}
                  onRespond={handleRespond}
                  onOpenOrigin={handleOpenOrigin}
                />
              ))}
            </div>
          ) : null}
        </section>
      }
    />
  );
}
