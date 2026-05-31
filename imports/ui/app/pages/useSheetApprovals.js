import { useCallback, useEffect, useRef, useState } from 'react';
import { rpc } from '../../../../lib/rpc-client.js';
import { subscribeServerEvents } from '../../../../lib/transport/ws-client.js';
import {
  ACTION_REQUEST_STATUSES,
  APPROVAL_SIDEBAR_MODES,
} from '../../../lib/cell-state.js';

const DEFAULT_ACTION_ACTOR_ID = 'local-user';
const APPROVAL_ARCHIVE_PAGE_SIZE = 20;

function normalizeActionRequests(items) {
  return Array.isArray(items) ? items : [];
}

function getActionRequestId(request) {
  return String(request && request._id ? request._id : '').trim();
}

function isPendingActionRequest(request) {
  const status = String(request && request.status ? request.status : '')
    .trim()
    .toLowerCase();
  return (
    status === ACTION_REQUEST_STATUSES.PENDING ||
    status === ACTION_REQUEST_STATUSES.PARTIALLY_APPROVED
  );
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

function findInteractionRequestToKeepOpen(requests, previousRequest) {
  const items = normalizeActionRequests(requests);
  const previousId = getActionRequestId(previousRequest);
  const previousSheetId = String(previousRequest && previousRequest.sheetId ? previousRequest.sheetId : '');
  const previousCellId = String(previousRequest && previousRequest.cellId ? previousRequest.cellId : '')
    .trim()
    .toUpperCase();
  return (
    items.find(
      (item) =>
        getActionRequestId(item) === previousId &&
        item &&
        item.payload &&
        item.payload.interaction,
    ) ||
    items.find((item) => {
      const source = item && typeof item === 'object' ? item : {};
      return !!(
        source.payload &&
        source.payload.interaction &&
        String(source.sheetId || '') === previousSheetId &&
        String(source.cellId || '').trim().toUpperCase() === previousCellId
      );
    }) ||
    null
  );
}

export function useSheetApprovals({
  sheetId,
  workbookUiState,
  appRef,
  deferInitialLoad = false,
}) {
  const approvalListRef = useRef(null);
  const approvalCardRefs = useRef({});
  const previousApprovalRequestIdsRef = useRef(null);
  const pendingApprovalScrollRequestIdRef = useRef('');
  const [approvalRequests, setApprovalRequests] = useState([]);
  const [approvalArchiveRequests, setApprovalArchiveRequests] = useState([]);
  const [isApprovalSidebarOpen, setIsApprovalSidebarOpen] = useState(false);
  const [approvalSidebarMode, setApprovalSidebarMode] = useState(APPROVAL_SIDEBAR_MODES.PENDING);
  const [approvalBadgePulseKey, setApprovalBadgePulseKey] = useState(0);
  const [isLoadingApprovalRequests, setIsLoadingApprovalRequests] = useState(false);
  const [isLoadingApprovalArchive, setIsLoadingApprovalArchive] = useState(false);
  const [isLoadingMoreApprovalArchive, setIsLoadingMoreApprovalArchive] = useState(false);
  const [approvalArchiveHasMore, setApprovalArchiveHasMore] = useState(false);
  const [approvalPendingErrorText, setApprovalPendingErrorText] = useState('');
  const [approvalArchiveErrorText, setApprovalArchiveErrorText] = useState('');
  const [busyApprovalRequestId, setBusyApprovalRequestId] = useState('');
  const [activeInteractionRequestId, setActiveInteractionRequestId] = useState('');
  const [interactionDraft, setInteractionDraft] = useState('');
  const [interactionErrorText, setInteractionErrorText] = useState('');

  const scrollApprovalRequestIntoView = useCallback((requestId) => {
    const normalizedRequestId = String(requestId || '').trim();
    if (!normalizedRequestId || typeof window === 'undefined') return;
    window.requestAnimationFrame(() => {
      const node = approvalCardRefs.current[normalizedRequestId];
      if (node && typeof node.scrollIntoView === 'function') {
        node.scrollIntoView({
          behavior: 'smooth',
          block: 'nearest',
          inline: 'nearest',
        });
      } else if (
        approvalListRef.current &&
        typeof approvalListRef.current.scrollTo === 'function'
      ) {
        approvalListRef.current.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });
  }, []);

  const loadApprovalRequests = useCallback(() => {
    if (!sheetId) {
      setApprovalRequests([]);
      setIsLoadingApprovalRequests(false);
      return Promise.resolve([]);
    }
    setIsLoadingApprovalRequests(true);
    setApprovalPendingErrorText('');
    return rpc('actions.listPending', {
      actorId: DEFAULT_ACTION_ACTOR_ID,
      sheetDocumentId: sheetId,
    })
      .then((items) => {
        const normalized = normalizeActionRequests(items);
        setApprovalRequests(normalized);
        setIsLoadingApprovalRequests(false);
        return normalized;
      })
      .catch((error) => {
        console.error('Failed to load approval requests', error);
        setApprovalRequests([]);
        setApprovalPendingErrorText(
          error.reason || error.message || 'Failed to load approvals',
        );
        setIsLoadingApprovalRequests(false);
        return [];
      });
  }, [sheetId]);

  const loadApprovalArchivePage = useCallback(
    ({ offset = 0, append = false } = {}) => {
      if (!sheetId) {
        setApprovalArchiveRequests([]);
        setApprovalArchiveHasMore(false);
        setIsLoadingApprovalArchive(false);
        setIsLoadingMoreApprovalArchive(false);
        return Promise.resolve({ items: [], hasMore: false });
      }
      if (append) {
        setIsLoadingMoreApprovalArchive(true);
      } else {
        setIsLoadingApprovalArchive(true);
      }
      setApprovalArchiveErrorText('');
      return rpc('actions.listHistory', {
        actorId: DEFAULT_ACTION_ACTOR_ID,
        sheetDocumentId: sheetId,
        statuses: [
          ACTION_REQUEST_STATUSES.CONFIRMED,
          ACTION_REQUEST_STATUSES.CANCELLED,
        ],
        offset,
        limit: APPROVAL_ARCHIVE_PAGE_SIZE,
      })
        .then((result) => {
          const items = normalizeActionRequests(result && result.items);
          setApprovalArchiveRequests((current) => {
            if (!append) return items;
            const seen = new Set(
              current.map((item) => String(item && item._id ? item._id : '')),
            );
            return current.concat(
              items.filter((item) => {
                const requestId = String(item && item._id ? item._id : '');
                if (!requestId || seen.has(requestId)) return false;
                seen.add(requestId);
                return true;
              }),
            );
          });
          setApprovalArchiveHasMore(result && result.hasMore === true);
          setIsLoadingApprovalArchive(false);
          setIsLoadingMoreApprovalArchive(false);
          return {
            items,
            hasMore: result && result.hasMore === true,
          };
        })
        .catch((error) => {
          console.error('Failed to load approval archive', error);
          if (!append) {
            setApprovalArchiveRequests([]);
          }
          setApprovalArchiveErrorText(
            error.reason || error.message || 'Failed to load approval archive',
          );
          setApprovalArchiveHasMore(false);
          setIsLoadingApprovalArchive(false);
          setIsLoadingMoreApprovalArchive(false);
          return { items: [], hasMore: false };
        });
    },
    [sheetId],
  );

  useEffect(() => {
    var cancelled = false;
    var timeoutId = null;
    var idleCallbackId = null;
    var startLoad = function () {
      if (cancelled) return;
      loadApprovalRequests();
    };
    if (deferInitialLoad) {
      if (
        typeof window !== 'undefined' &&
        typeof window.requestIdleCallback === 'function'
      ) {
        idleCallbackId = window.requestIdleCallback(startLoad, { timeout: 400 });
      } else if (typeof window !== 'undefined') {
        timeoutId = window.setTimeout(startLoad, 120);
      } else {
        startLoad();
      }
    } else {
      startLoad();
    }
    return () => {
      cancelled = true;
      if (
        idleCallbackId != null &&
        typeof window !== 'undefined' &&
        typeof window.cancelIdleCallback === 'function'
      ) {
        window.cancelIdleCallback(idleCallbackId);
      }
      if (timeoutId != null && typeof window !== 'undefined') {
        window.clearTimeout(timeoutId);
      }
    };
  }, [deferInitialLoad, loadApprovalRequests]);

  useEffect(() => {
    setApprovalArchiveRequests([]);
    setApprovalArchiveHasMore(false);
    setApprovalArchiveErrorText('');
  }, [sheetId]);

  useEffect(() => {
    if (approvalSidebarMode !== APPROVAL_SIDEBAR_MODES.ARCHIVE || !isApprovalSidebarOpen) return;
    if (approvalArchiveRequests.length) return;
    loadApprovalArchivePage({ offset: 0, append: false });
  }, [
    approvalArchiveRequests.length,
    approvalSidebarMode,
    isApprovalSidebarOpen,
    loadApprovalArchivePage,
  ]);

  useEffect(() => {
    if (!isApprovalSidebarOpen || approvalSidebarMode === APPROVAL_SIDEBAR_MODES.ARCHIVE) {
      setActiveInteractionRequestId('');
      setInteractionDraft('');
      setInteractionErrorText('');
    }
  }, [approvalSidebarMode, isApprovalSidebarOpen]);

  useEffect(() => {
    const previousIds = previousApprovalRequestIdsRef.current;
    const nextIds = approvalRequests.map((item) => String(item && item._id ? item._id : ''));
    previousApprovalRequestIdsRef.current = nextIds;
    if (!previousIds) return;

    const previousIdSet = new Set(previousIds);
    const addedRequests = approvalRequests.filter((item) => {
      const requestId = String(item && item._id ? item._id : '');
      return requestId && !previousIdSet.has(requestId);
    });
    if (!addedRequests.length) return;

    const activeCellId = String(
      workbookUiState && workbookUiState.activeCellId
        ? workbookUiState.activeCellId
        : '',
    )
      .trim()
      .toUpperCase();
    const preferredRequest =
      addedRequests.find(
        (item) =>
          String(item && item.cellId ? item.cellId : '').trim().toUpperCase() ===
          activeCellId,
      ) || addedRequests[0];
    const requestId = String(preferredRequest && preferredRequest._id ? preferredRequest._id : '');
    if (!requestId) return;
    setApprovalBadgePulseKey((current) => current + 1);
    pendingApprovalScrollRequestIdRef.current = requestId;

    if (!isApprovalSidebarOpen || approvalSidebarMode === APPROVAL_SIDEBAR_MODES.ARCHIVE) return;

    if (preferredRequest && preferredRequest.payload && preferredRequest.payload.interaction) {
      setActiveInteractionRequestId(requestId);
    }
  }, [approvalRequests, approvalSidebarMode, isApprovalSidebarOpen, workbookUiState]);

  useEffect(() => {
    if (!activeInteractionRequestId) return;
    const exists = approvalRequests.some(
      (item) => String(item && item._id ? item._id : '') === activeInteractionRequestId,
    );
    if (!exists) {
      setActiveInteractionRequestId('');
      setInteractionDraft('');
    }
  }, [activeInteractionRequestId, approvalRequests]);

  useEffect(() => {
    if (!isApprovalSidebarOpen) return;
    const requestId = String(pendingApprovalScrollRequestIdRef.current || '').trim();
    if (!requestId) return;
    const frameId = window.requestAnimationFrame(() => {
      scrollApprovalRequestIntoView(requestId);
      pendingApprovalScrollRequestIdRef.current = '';
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [
    approvalArchiveRequests,
    approvalRequests,
    isApprovalSidebarOpen,
    scrollApprovalRequestIntoView,
  ]);

  useEffect(() => {
    const unsubscribe = subscribeServerEvents((message) => {
      const event =
        message &&
        message.type === 'server.event' &&
        message.event &&
        typeof message.event === 'object'
          ? message.event
          : null;
      if (!event) return;
      if (String(event.scope || '') !== 'actions') return;

      const payload =
        event.payload && typeof event.payload === 'object' ? event.payload : {};
      const request =
        payload.request && typeof payload.request === 'object'
          ? payload.request
          : null;
      if (
        request &&
        String(request.sheetDocumentId || '') === String(sheetId || '')
      ) {
        setApprovalRequests((current) => mergePendingActionRequest(current, request));
        if (approvalSidebarMode === APPROVAL_SIDEBAR_MODES.ARCHIVE) {
          loadApprovalArchivePage({ offset: 0, append: false });
        }
      }
    });
    return unsubscribe;
  }, [approvalSidebarMode, loadApprovalArchivePage, sheetId]);

  const handleRespondToApprovalRequest = useCallback(async (request, decision) => {
    const requestId = String(request && request._id ? request._id : '').trim();
    if (!requestId) return;
    setBusyApprovalRequestId(requestId);
    setApprovalPendingErrorText('');
    try {
      const updatedRequest = await rpc('actions.respond', {
        requestId,
        actorId: DEFAULT_ACTION_ACTOR_ID,
        decision,
        channel: 'desktop',
      });
      setApprovalRequests((current) => mergePendingActionRequest(current, updatedRequest));
      if (approvalSidebarMode === APPROVAL_SIDEBAR_MODES.ARCHIVE) {
        loadApprovalArchivePage({ offset: 0, append: false });
      }
    } catch (error) {
      console.error('Failed to respond to approval request', error);
      setApprovalPendingErrorText(
        error.reason || error.message || 'Failed to send approval response',
      );
    } finally {
      setBusyApprovalRequestId('');
    }
  }, [approvalSidebarMode, loadApprovalArchivePage]);

  const handleSendInteractionMessage = useCallback(
    async (request) => {
      const requestId = String(request && request._id ? request._id : '').trim();
      const message = String(interactionDraft || '').trim();
      if (!requestId || !message) return;
      setBusyApprovalRequestId(requestId);
      setInteractionErrorText('');
      try {
        const updatedRequest = await rpc('actions.respond', {
          requestId,
          actorId: DEFAULT_ACTION_ACTOR_ID,
          decision: 'message',
          message,
          channel: 'desktop',
        });
        setInteractionDraft('');
        setApprovalRequests((current) =>
          mergePendingActionRequest(current, updatedRequest),
        );
        const refreshedRequests = await loadApprovalRequests();
        const requestToKeepOpen =
          findInteractionRequestToKeepOpen(refreshedRequests, updatedRequest) ||
          findInteractionRequestToKeepOpen(refreshedRequests, request);
        if (requestToKeepOpen) {
          setActiveInteractionRequestId(getActionRequestId(requestToKeepOpen));
        }
      } catch (error) {
        console.error('Failed to send interact message', error);
        setInteractionErrorText(
          error.reason || error.message || 'Failed to send message',
        );
      } finally {
        setBusyApprovalRequestId('');
      }
    },
    [interactionDraft, loadApprovalRequests],
  );

  const handleOpenApprovalOrigin = useCallback(
    (request) => {
      const targetSheetId = String(request && request.sheetId ? request.sheetId : '').trim();
      const targetCellId = String(request && request.cellId ? request.cellId : '')
        .trim()
        .toUpperCase();
      if (!appRef.current || !targetSheetId || !targetCellId) return;
      if (typeof appRef.current.switchToSheet === 'function') {
        appRef.current.switchToSheet(targetSheetId);
      }
      window.requestAnimationFrame(() => {
        if (!appRef.current) return;
        if (typeof appRef.current.ensureGridCapacityForCellIds === 'function') {
          appRef.current.ensureGridCapacityForCellIds([targetCellId]);
        }
        const input =
          typeof appRef.current.getCellInput === 'function'
            ? appRef.current.getCellInput(targetCellId)
            : null;
        const cell =
          typeof appRef.current.getCellElement === 'function'
            ? appRef.current.getCellElement(targetCellId)
            : null;
        if (cell && typeof cell.scrollIntoView === 'function') {
          cell.scrollIntoView({
            behavior: 'smooth',
            block: 'center',
            inline: 'center',
          });
        } else if (input && typeof input.scrollIntoView === 'function') {
          input.scrollIntoView({
            behavior: 'smooth',
            block: 'center',
            inline: 'center',
          });
        }
        if (input) {
          appRef.current.activeInput = input;
          appRef.current.activeCellId = targetCellId;
          if (typeof appRef.current.focusCellProxy === 'function') {
            appRef.current.focusCellProxy(input);
          } else if (typeof input.focus === 'function') {
            input.focus();
          }
        }
      });
    },
    [appRef],
  );

  const handleOpenApprovalRequestForCell = useCallback(
    async (targetSheetId, targetCellId) => {
      const normalizedSheetId = String(targetSheetId || '').trim();
      const normalizedCellId = String(targetCellId || '').trim().toUpperCase();
      if (!normalizedCellId) return;
      const matchingRequest = approvalRequests.find(
        (item) =>
          String(item && item.sheetId ? item.sheetId : '').trim() === normalizedSheetId &&
          String(item && item.cellId ? item.cellId : '').trim().toUpperCase() ===
            normalizedCellId,
      );
      if (matchingRequest && matchingRequest._id) {
        pendingApprovalScrollRequestIdRef.current = String(matchingRequest._id || '');
        if (matchingRequest.payload && matchingRequest.payload.interaction) {
          setActiveInteractionRequestId(String(matchingRequest._id || ''));
        }
        setApprovalSidebarMode(APPROVAL_SIDEBAR_MODES.PENDING);
        setIsApprovalSidebarOpen(true);
        return;
      }
      setApprovalSidebarMode(APPROVAL_SIDEBAR_MODES.ARCHIVE);
      setIsApprovalSidebarOpen(true);
      setActiveInteractionRequestId('');
      const archiveItems = approvalArchiveRequests.length
        ? approvalArchiveRequests
        : (await loadApprovalArchivePage({ offset: 0, append: false })).items;
      const matchingArchivedRequest = normalizeActionRequests(archiveItems).find(
        (item) =>
          String(item && item.sheetId ? item.sheetId : '').trim() === normalizedSheetId &&
          String(item && item.cellId ? item.cellId : '').trim().toUpperCase() ===
            normalizedCellId,
      );
      if (matchingArchivedRequest && matchingArchivedRequest._id) {
        const requestId = String(matchingArchivedRequest._id || '');
        pendingApprovalScrollRequestIdRef.current = requestId;
        scrollApprovalRequestIntoView(requestId);
      }
    },
    [
      approvalArchiveRequests,
      approvalRequests,
      loadApprovalArchivePage,
      scrollApprovalRequestIntoView,
    ],
  );

  const handleToggleApprovalArchive = useCallback(() => {
    const nextMode =
      approvalSidebarMode === APPROVAL_SIDEBAR_MODES.ARCHIVE
        ? APPROVAL_SIDEBAR_MODES.PENDING
        : APPROVAL_SIDEBAR_MODES.ARCHIVE;
    setApprovalSidebarMode(nextMode);
    setIsApprovalSidebarOpen(true);
    setActiveInteractionRequestId('');
    setInteractionDraft('');
    setInteractionErrorText('');
  }, [approvalSidebarMode]);

  const handleLoadMoreApprovalArchive = useCallback(() => {
    if (isLoadingApprovalArchive || isLoadingMoreApprovalArchive || !approvalArchiveHasMore) {
      return;
    }
    loadApprovalArchivePage({
      offset: approvalArchiveRequests.length,
      append: true,
    });
  }, [
    approvalArchiveHasMore,
    approvalArchiveRequests.length,
    isLoadingApprovalArchive,
    isLoadingMoreApprovalArchive,
    loadApprovalArchivePage,
  ]);

  const handleToggleApprovalSidebar = useCallback(() => {
    setIsApprovalSidebarOpen((current) => {
      const nextOpen = !current;
      if (
        nextOpen &&
        !approvalRequests.length &&
        !isLoadingApprovalRequests &&
        !approvalPendingErrorText
      ) {
        loadApprovalRequests();
      }
      return nextOpen;
    });
  }, [
    approvalPendingErrorText,
    approvalRequests.length,
    isLoadingApprovalRequests,
    loadApprovalRequests,
  ]);

  const handleCloseApprovalSidebar = useCallback(() => {
    setIsApprovalSidebarOpen(false);
  }, []);

  const handleBackFromInteraction = useCallback(() => {
    setActiveInteractionRequestId('');
    setInteractionDraft('');
    setInteractionErrorText('');
  }, []);

  useEffect(() => {
    if (!appRef.current) return undefined;
    appRef.current.openConfirmationRequestForCell = handleOpenApprovalRequestForCell;
    if (typeof window !== 'undefined') {
      window.__metacellsOpenConfirmationRequest = (
        targetSheetId,
        targetCellId,
      ) => {
        handleOpenApprovalRequestForCell(targetSheetId, targetCellId);
      };
    }
    return () => {
      if (appRef.current) {
        delete appRef.current.openConfirmationRequestForCell;
      }
      if (typeof window !== 'undefined') {
        delete window.__metacellsOpenConfirmationRequest;
      }
    };
  }, [appRef, handleOpenApprovalRequestForCell]);

  useEffect(() => {
    const handleOpenRequestTrigger = (event) => {
      const target =
        event && event.target && typeof event.target.closest === 'function'
          ? event.target.closest('.cell-confirmation-request-link')
          : null;
      if (!target) return;
      event.preventDefault();
      if (typeof event.stopPropagation === 'function') {
        event.stopPropagation();
      }
      handleOpenApprovalRequestForCell(
        String(target.getAttribute('data-sheet-id') || ''),
        String(target.getAttribute('data-cell-id') || ''),
      );
    };
    document.addEventListener('pointerdown', handleOpenRequestTrigger, true);
    document.addEventListener('click', handleOpenRequestTrigger, true);
    return () => {
      document.removeEventListener('pointerdown', handleOpenRequestTrigger, true);
      document.removeEventListener('click', handleOpenRequestTrigger, true);
    };
  }, [handleOpenApprovalRequestForCell]);

  const visibleApprovalRequests =
    approvalSidebarMode === APPROVAL_SIDEBAR_MODES.ARCHIVE ? approvalArchiveRequests : approvalRequests;
  const activeInteractionRequest =
    approvalSidebarMode === APPROVAL_SIDEBAR_MODES.PENDING && activeInteractionRequestId
      ? approvalRequests.find(
          (item) =>
            String(item && item._id ? item._id : '') === activeInteractionRequestId,
        ) || null
      : null;
  const isLoadingVisibleApprovalRequests =
    approvalSidebarMode === APPROVAL_SIDEBAR_MODES.ARCHIVE
      ? isLoadingApprovalArchive
      : isLoadingApprovalRequests;
  const visibleApprovalErrorText =
    approvalSidebarMode === APPROVAL_SIDEBAR_MODES.ARCHIVE
      ? approvalArchiveErrorText
      : approvalPendingErrorText;

  return {
    approvalRequests,
    approvalBadgePulseKey,
    isApprovalSidebarOpen,
    approvalSidebarMode,
    approvalArchiveHasMore,
    isLoadingMoreApprovalArchive,
    busyApprovalRequestId,
    interactionDraft,
    interactionErrorText,
    activeInteractionRequest,
    visibleApprovalRequests,
    isLoadingVisibleApprovalRequests,
    visibleApprovalErrorText,
    approvalListRef,
    approvalCardRefs,
    setInteractionDraft,
    setActiveInteractionRequestId,
    handleRespondToApprovalRequest,
    handleSendInteractionMessage,
    handleOpenApprovalOrigin,
    handleOpenApprovalRequestForCell,
    handleToggleApprovalArchive,
    handleLoadMoreApprovalArchive,
    handleToggleApprovalSidebar,
    handleCloseApprovalSidebar,
    handleBackFromInteraction,
  };
}
