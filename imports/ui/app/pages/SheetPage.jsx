import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { rpc } from '../../../../lib/rpc-client.js';
import { subscribeServerEvents } from '../../../../lib/transport/ws-client.js';
import { createCellContentStore } from '../../metacell/runtime/cell-content-store.js';
import { requestRecompute } from '../../metacell/runtime/command-recompute-facade.js';
import { WorkbookPublishDialog } from '../components/workbook/WorkbookPublishDialog.jsx';
import { VirtualFormulaPublishDialog } from '../components/workbook/VirtualFormulaPublishDialog.jsx';
import {
  canPublishToHub,
  getHubPublishBlockedReason,
  useAuth,
} from '../auth.jsx';
import { applyWorkbookThemeFromSettings } from './ui-data-cache.js';
import { Link, useNavigate, useParams } from '../router.jsx';
import { LucideIcon } from '../components/icons/LucideIcon.jsx';
import { ActionRequestCard } from '../components/actions/ActionRequestCard.jsx';
import {
  InteractRequestThread,
  buildInteractRequestCardSummary,
  buildInteractRequestOriginLabel,
} from '../components/actions/InteractRequestThread.jsx';

const SheetFormulaBarMainRow = lazy(() =>
  import('../components/workbook/SheetFormulaBarMainRow.jsx').then((module) => ({
    default: module.SheetFormulaBarMainRow,
  })),
);
const SheetFormulaBarFormatRow = lazy(() =>
  import('../components/workbook/SheetFormulaBarFormatRow.jsx').then((module) => ({
    default: module.SheetFormulaBarFormatRow,
  })),
);
const SheetWorkbookViewport = lazy(() =>
  import('../components/workbook/SheetWorkbookViewport.jsx').then((module) => ({
    default: module.SheetWorkbookViewport,
  })),
);
const WorkbookTabBar = lazy(() =>
  import('../components/workbook/WorkbookShellBits.jsx').then((module) => ({
    default: module.WorkbookTabBar,
  })),
);

let workbookRuntimeDepsPromise = null;
let publishPreviewDepsPromise = null;
const publishPreviewGifWorkerUrl = new URL(
  '../../../../node_modules/gif.js/dist/gif.worker.js',
  import.meta.url,
).toString();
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

function isNewFormulaDefinitionRaw(rawValue) {
  return /^=\s*NEWFORMULA\s*\(/i.test(String(rawValue || '').trim());
}

function parseAttachmentSource(rawValue) {
  const raw = String(rawValue || '');
  const prefix = raw.startsWith('__ATTACHMENT__:')
    ? '__ATTACHMENT__:'
    : (raw.startsWith('ATTACHMENT:') ? 'ATTACHMENT:' : '');
  if (!prefix) return null;
  try {
    const parsed = JSON.parse(raw.slice(prefix.length));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_error) {
    return null;
  }
}

function attachmentCompletenessScore(attachment) {
  const meta = attachment && typeof attachment === 'object' ? attachment : null;
  if (!meta) return -1;
  let score = 0;
  if (meta.pending === true) score -= 2;
  if (meta.converting === true) score -= 2;
  if (String(meta.binaryArtifactId || '').trim()) score += 4;
  if (String(meta.contentArtifactId || '').trim()) score += 3;
  if (String(meta.downloadUrl || meta.url || '').trim()) score += 3;
  if (String(meta.previewUrl || '').trim()) score += 2;
  if (String(meta.content || '').trim()) score += 2;
  if (String(meta.name || '').trim()) score += 1;
  if (String(meta.type || '').trim()) score += 1;
  return score;
}

function preserveMoreCompleteLocalAttachments(storage, nextWorkbook) {
  if (
    !storage ||
    typeof storage.snapshot !== 'function' ||
    !nextWorkbook ||
    typeof nextWorkbook !== 'object'
  ) {
    return nextWorkbook;
  }
  const localWorkbook = storage.snapshot();
  const localSheets =
    localWorkbook && localWorkbook.sheets && typeof localWorkbook.sheets === 'object'
      ? localWorkbook.sheets
      : {};
  const mergedWorkbook = {
    ...nextWorkbook,
    sheets:
      nextWorkbook && nextWorkbook.sheets && typeof nextWorkbook.sheets === 'object'
        ? { ...nextWorkbook.sheets }
        : {},
  };
  const resolveCellAttachment = (cell) => {
    const source = cell && typeof cell === 'object' ? cell : null;
    if (!source) return null;
    return (
      parseAttachmentSource(source.source) ||
      parseAttachmentSource(source.value) ||
      parseAttachmentSource(source.displayValue)
    );
  };

  Object.keys(localSheets).forEach((sheetId) => {
    const localSheet = localSheets[sheetId];
    const localCells =
      localSheet && localSheet.cells && typeof localSheet.cells === 'object'
        ? localSheet.cells
        : {};
    Object.keys(localCells).forEach((cellId) => {
      const localCell = localCells[cellId];
      const localAttachment = resolveCellAttachment(localCell);
      if (!localAttachment) return;
      const remoteSheet = mergedWorkbook.sheets[sheetId];
      const remoteCells =
        remoteSheet && remoteSheet.cells && typeof remoteSheet.cells === 'object'
          ? remoteSheet.cells
          : {};
      const remoteCell = remoteCells[cellId];
      const remoteAttachment = resolveCellAttachment(remoteCell);
      if (
        attachmentCompletenessScore(localAttachment) <=
        attachmentCompletenessScore(remoteAttachment)
      ) {
        return;
      }
      mergedWorkbook.sheets[sheetId] = {
        ...(mergedWorkbook.sheets[sheetId] || {}),
        cells: {
          ...remoteCells,
          [cellId]: {
            ...(remoteCell || {}),
            ...(localCell && typeof localCell === 'object' ? localCell : {}),
          },
        },
      };
    });
  });

  return mergedWorkbook;
}

function mergeSheetRuntimeWorkbook(documentWorkbookValue, runtimeWorkbookValue) {
  const documentWorkbook =
    documentWorkbookValue && typeof documentWorkbookValue === 'object'
      ? JSON.parse(JSON.stringify(documentWorkbookValue))
      : {};
  const runtimeWorkbook =
    runtimeWorkbookValue && typeof runtimeWorkbookValue === 'object'
      ? runtimeWorkbookValue
      : {};
  const mergedWorkbook = JSON.parse(JSON.stringify(documentWorkbook));
  const runtimeSheets =
    runtimeWorkbook && runtimeWorkbook.sheets && typeof runtimeWorkbook.sheets === 'object'
      ? runtimeWorkbook.sheets
      : {};

  Object.keys(runtimeSheets).forEach((sheetId) => {
    const runtimeSheet = runtimeSheets[sheetId];
    const runtimeCells =
      runtimeSheet && runtimeSheet.cells && typeof runtimeSheet.cells === 'object'
        ? runtimeSheet.cells
        : {};
    if (!mergedWorkbook.sheets || typeof mergedWorkbook.sheets !== 'object') {
      mergedWorkbook.sheets = {};
    }
    const previousSheet =
      mergedWorkbook.sheets[sheetId] && typeof mergedWorkbook.sheets[sheetId] === 'object'
        ? mergedWorkbook.sheets[sheetId]
        : {};
    const previousCells =
      previousSheet.cells && typeof previousSheet.cells === 'object'
        ? previousSheet.cells
        : {};
    const nextCells = { ...previousCells };

    Object.keys(runtimeCells).forEach((cellId) => {
      const runtimeCell =
        runtimeCells[cellId] && typeof runtimeCells[cellId] === 'object'
          ? runtimeCells[cellId]
          : {};
      const runtimeCellWithoutSource = { ...runtimeCell };
      if (!String(runtimeCell.generatedBy || '').trim()) {
        delete runtimeCellWithoutSource.source;
      }
      const previousCell =
        previousCells[cellId] && typeof previousCells[cellId] === 'object'
          ? previousCells[cellId]
          : {};
      const previousCellWithoutRuntimeFields = { ...previousCell };
      delete previousCellWithoutRuntimeFields.value;
      delete previousCellWithoutRuntimeFields.displayValue;
      delete previousCellWithoutRuntimeFields.state;
      delete previousCellWithoutRuntimeFields.error;
      delete previousCellWithoutRuntimeFields.generatedBy;
      delete previousCellWithoutRuntimeFields.computedVersion;
      delete previousCellWithoutRuntimeFields.dependencyVersion;
      delete previousCellWithoutRuntimeFields.dependencySignature;
      nextCells[cellId] = {
        ...previousCellWithoutRuntimeFields,
        ...runtimeCellWithoutSource,
        runtime: {
          ...runtimeCellWithoutSource,
        },
      };
    });

    mergedWorkbook.sheets[sheetId] = {
      ...previousSheet,
      ...runtimeSheet,
      cells: nextCells,
    };
  });

  mergedWorkbook.caches = {
    ...((documentWorkbook && documentWorkbook.caches) || {}),
    ...((runtimeWorkbook && runtimeWorkbook.caches) || {}),
  };
  mergedWorkbook.globals = {
    ...((documentWorkbook && documentWorkbook.globals) || {}),
    ...((runtimeWorkbook && runtimeWorkbook.globals) || {}),
  };
  if (runtimeWorkbook.dependencyGraph && typeof runtimeWorkbook.dependencyGraph === 'object') {
    mergedWorkbook.dependencyGraph = runtimeWorkbook.dependencyGraph;
  }
  return mergedWorkbook;
}

function normalizeSheetPayload(sheetData) {
  const source = sheetData && typeof sheetData === 'object' ? sheetData : null;
  if (!source) return null;
  const workbook =
    source.workbook && typeof source.workbook === 'object' ? source.workbook : null;
  const runtimeWorkbook =
    source.runtimeWorkbook && typeof source.runtimeWorkbook === 'object'
      ? source.runtimeWorkbook
      : null;
  if (!workbook || !runtimeWorkbook) return source;
  return {
    ...source,
    workbook: mergeSheetRuntimeWorkbook(workbook, runtimeWorkbook),
  };
}

function loadWorkbookRuntimeDeps() {
  if (!workbookRuntimeDepsPromise) {
    workbookRuntimeDepsPromise = Promise.all([
      import('../../../api/sheets/workbook-codec.js'),
      import('../../metacell/sheetDocStorage.js'),
      import('../../metacell/runtime/index.js'),
      import('../../metacell/runtime/workbook-sync-controller.js'),
    ]).then(([codecModule, storageModule, runtimeModule, syncModule]) => ({
      decodeWorkbookDocument: codecModule.decodeWorkbookDocument,
      createSheetDocStorage: storageModule.createSheetDocStorage,
      mountSpreadsheetApp: runtimeModule.mountSpreadsheetApp,
      createWorkbookSyncController: syncModule.createWorkbookSyncController,
    }));
  }
  return workbookRuntimeDepsPromise;
}

function loadPublishPreviewDeps() {
  if (!publishPreviewDepsPromise) {
    publishPreviewDepsPromise = Promise.all([
      import('html2canvas'),
      import('gif.js'),
    ]).then(([html2canvasModule, gifModule]) => ({
      html2canvas:
        html2canvasModule && html2canvasModule.default
          ? html2canvasModule.default
          : html2canvasModule,
      GIF: gifModule && gifModule.default ? gifModule.default : gifModule,
    }));
  }
  return publishPreviewDepsPromise;
}

function readBlobAsDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Failed to read blob'));
    reader.readAsDataURL(blob);
  });
}

async function createWorkbookPublishPreviewImage(app) {
  if (
    !app ||
    !app.tableWrap ||
    typeof window === 'undefined' ||
    (typeof app.isReportActive === 'function' && app.isReportActive())
  ) {
    return null;
  }
  const width = Math.max(1, Math.round(app.tableWrap.clientWidth || 0));
  const height = Math.max(1, Math.round(app.tableWrap.clientHeight || 0));
  if (!(width > 0) || !(height > 0)) {
    return null;
  }
  const bounds = {
    captureLeft: Math.max(0, Math.round(app.tableWrap.scrollLeft || 0)),
    captureTop: Math.max(0, Math.round(app.tableWrap.scrollTop || 0)),
    width,
    height,
  };
  const libs = await loadPublishPreviewDeps();
  const frameCanvas = await libs.html2canvas(app.tableWrap, {
    backgroundColor: '#ffffff',
    logging: false,
    scale: 1,
    useCORS: true,
    x: bounds.captureLeft,
    y: bounds.captureTop,
    width: bounds.width,
    height: bounds.height,
    scrollX: 0,
    scrollY: 0,
  });
  const blob = await new Promise((resolve, reject) => {
    const gif = new libs.GIF({
      workerScript: publishPreviewGifWorkerUrl,
      workers: 2,
      quality: 10,
      width,
      height,
      repeat: 0,
      background: '#ffffff',
    });
    gif.on('finished', resolve);
    gif.on('abort', () => reject(new Error('Preview render aborted')));
    gif.addFrame(frameCanvas, {
      delay: 1200,
      copy: true,
    });
    gif.render();
  });
  return {
    name: 'sheet-preview.gif',
    type: 'image/gif',
    dataUrl: await readBlobAsDataUrl(blob),
  };
}

function isWorkbookHostReady() {
  if (typeof document === 'undefined') return false;
  return !!(
    document.querySelector('.table-wrap table')
  );
}

export function SheetPage({
  sheetId: sheetIdProp,
  initialTabId: initialTabIdProp,
  onOpenHelp,
  publishedMode = false,
  onAppReady,
  onWorkbookUiStateChange,
  syncRouteWithActiveSheet = true,
}) {
  const auth = useAuth();
  const navigate = useNavigate();
  const params = useParams();
  const sheetId = String(sheetIdProp || params.sheetId || '');
  const initialTabId = String(initialTabIdProp || params.tabId || '');
  const appRef = useRef(null);
  const formulaBarRef = useRef(null);
  const cellContentStoreRef = useRef(null);
  const storageRef = useRef(null);
  const syncControllerRef = useRef(null);
  const channelRefreshTimerRef = useRef(null);
  const approvalListRef = useRef(null);
  const approvalCardRefs = useRef({});
  const previousApprovalRequestIdsRef = useRef(null);
  const pendingApprovalScrollRequestIdRef = useRef('');
  const [workbookName, setWorkbookName] = useState('');
  const [workbookUiState, setWorkbookUiState] = useState(null);
  const [isRenaming, setIsRenaming] = useState(false);
  const [bgColorCustomValue, setBgColorCustomValue] = useState('#fff7cc');
  const [isLoading, setIsLoading] = useState(true);
  const [sheet, setSheet] = useState(null);
  const [settings, setSettings] = useState(null);
  const [loadErrorText, setLoadErrorText] = useState('');
  const [isPublishDialogOpen, setIsPublishDialogOpen] = useState(false);
  const [isPublishingWorkbook, setIsPublishingWorkbook] = useState(false);
  const [isPreparingPublishDialog, setIsPreparingPublishDialog] = useState(false);
  const [isPreparingVirtualFormulaPublishDialog, setIsPreparingVirtualFormulaPublishDialog] =
    useState(false);
  const [publishDialogInitialImages, setPublishDialogInitialImages] = useState([]);
  const [publishSuccessResult, setPublishSuccessResult] = useState(null);
  const [virtualFormulaPublishDialogState, setVirtualFormulaPublishDialogState] =
    useState(null);
  const [isPublishingVirtualFormula, setIsPublishingVirtualFormula] = useState(false);
  const [approvalRequests, setApprovalRequests] = useState([]);
  const [approvalArchiveRequests, setApprovalArchiveRequests] = useState([]);
  const [isApprovalSidebarOpen, setIsApprovalSidebarOpen] = useState(false);
  const [approvalSidebarMode, setApprovalSidebarMode] = useState('pending');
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
  const canPublishCurrentSessionToHub = canPublishToHub(auth);
  const hubPublishBlockedReason = getHubPublishBlockedReason(auth);

  if (!cellContentStoreRef.current) {
    cellContentStoreRef.current = createCellContentStore();
  }

  const redirectToHubSignIn = () => {
    window.alert(hubPublishBlockedReason);
    navigate('/hub');
  };

  const canApplyRemoteWorkbook = () => {
    if (!appRef.current || !storageRef.current) return false;
    if (
      !syncControllerRef.current ||
      typeof syncControllerRef.current.getState !== 'function'
    ) {
      return false;
    }
    const syncState = syncControllerRef.current.getState();
    if (!syncState || typeof syncState !== 'object') {
      return false;
    }
    if (syncState.localEditActive === true) return false;
    if (
      typeof syncControllerRef.current.hasPendingPersistence === 'function' &&
      syncControllerRef.current.hasPendingPersistence()
    ) {
      return false;
    }
    return true;
  };

  const applyRemoteWorkbookDocument = (workbookDocument, revisions) => {
    if (!appRef.current || !storageRef.current) return false;
    const revisionInfo =
      revisions && typeof revisions === 'object'
        ? revisions
        : {
            documentRevision: '',
            runtimeRevision: String(revisions || ''),
          };
    const decodeWorkbookDocument = storageRef.current.decodeWorkbookDocument;
    if (typeof decodeWorkbookDocument !== 'function') return false;
    const nextWorkbook = preserveMoreCompleteLocalAttachments(
      storageRef.current,
      decodeWorkbookDocument(workbookDocument),
    );
    if (
      typeof storageRef.current.setDocumentRevision === 'function' &&
      revisionInfo.documentRevision
    ) {
      storageRef.current.setDocumentRevision(String(revisionInfo.documentRevision || ''));
    }
    if (appRef.current && revisionInfo.runtimeRevision) {
      appRef.current.serverWorkbookRevision = String(revisionInfo.runtimeRevision || '');
    }
    storageRef.current.replaceAll(nextWorkbook);
    if (typeof appRef.current.renderCurrentSheetFromStorage === 'function') {
      appRef.current.renderCurrentSheetFromStorage();
    } else {
      requestRecompute(appRef.current, {
        reason: 'remote-sync',
        preferServerRefresh: true,
        computeOptions: {
          forceRefreshAI: false,
        },
      });
    }
    if (
      typeof appRef.current.hasUncomputedCells === 'function' &&
      appRef.current.hasUncomputedCells()
    ) {
      requestRecompute(appRef.current, {
        reason: 'remote-sync',
        preferServerRefresh: true,
        computeOptions: {
          bypassPendingEdit: true,
          forceRefreshAI: false,
          skipExpectedRevision: true,
        },
      });
    }
    return true;
  };

  const applyRemoteSheetDataToRuntime = (sheetData) => {
    const nextSheet = normalizeSheetPayload(sheetData);
    if (!nextSheet) return false;
    const nextWorkbookDocument =
      nextSheet.workbook && typeof nextSheet.workbook === 'object'
        ? nextSheet.workbook
        : null;
    const nextDocumentRevision = String(
      (nextSheet && nextSheet.documentRevision) ||
        (nextSheet &&
        nextSheet.updatedAt &&
        typeof nextSheet.updatedAt.getTime === 'function'
          ? nextSheet.updatedAt.getTime()
          : nextSheet && nextSheet.updatedAt
            ? nextSheet.updatedAt
            : ''),
    );
    const nextRuntimeRevision = String(
      (nextSheet && nextSheet.runtimeRevision) ||
        (nextSheet &&
        nextSheet.runtimeUpdatedAt &&
        typeof nextSheet.runtimeUpdatedAt.getTime === 'function'
          ? nextSheet.runtimeUpdatedAt.getTime()
          : nextSheet && nextSheet.runtimeUpdatedAt
            ? nextSheet.runtimeUpdatedAt
            : ''),
    );
    if (
      storageRef.current &&
      typeof storageRef.current.setDocumentRevision === 'function' &&
      nextDocumentRevision
    ) {
      storageRef.current.setDocumentRevision(nextDocumentRevision);
    }
    if (appRef.current && nextRuntimeRevision) {
      appRef.current.serverWorkbookRevision = nextRuntimeRevision;
    }
    if (!nextWorkbookDocument) return false;
    return applyRemoteWorkbookDocument(
      nextWorkbookDocument,
      {
        documentRevision: nextDocumentRevision,
        runtimeRevision: nextRuntimeRevision || nextDocumentRevision,
      },
    );
  };

  useEffect(() => {
    document.body.classList.add(
      publishedMode ? 'route-published-report' : 'route-sheet',
    );
    document.body.classList.remove('route-home');
    document.body.classList.remove('route-settings');

    return () => {
      document.body.style.removeProperty('--sheet-toolbar-clearance');
      document.body.classList.remove('route-sheet');
      document.body.classList.remove('route-published-report');
    };
  }, [publishedMode]);

  useEffect(() => {
    if (publishedMode || typeof window === 'undefined' || typeof document === 'undefined') {
      document.body.style.removeProperty('--sheet-toolbar-clearance');
      return undefined;
    }
    const formulaBar = formulaBarRef.current;
    if (!formulaBar) return undefined;

    let frameId = 0;
    const updateToolbarClearance = () => {
      frameId = 0;
      const rect = formulaBar.getBoundingClientRect();
      const nextClearance = Math.max(0, Math.ceil(rect.bottom));
      document.body.style.setProperty('--sheet-toolbar-clearance', `${nextClearance}px`);
    };
    const scheduleUpdate = () => {
      if (frameId) return;
      frameId = window.requestAnimationFrame(updateToolbarClearance);
    };

    scheduleUpdate();
    window.addEventListener('resize', scheduleUpdate);

    let resizeObserver = null;
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => {
        scheduleUpdate();
      });
      resizeObserver.observe(formulaBar);
    }

    return () => {
      if (frameId) window.cancelAnimationFrame(frameId);
      window.removeEventListener('resize', scheduleUpdate);
      if (resizeObserver) resizeObserver.disconnect();
      document.body.style.removeProperty('--sheet-toolbar-clearance');
    };
  }, [publishedMode, workbookUiState]);

  useEffect(() => {
    setIsLoading(true);
    setLoadErrorText('');
    Promise.allSettled([
      rpc('sheets.one', sheetId),
      rpc('settings.get'),
    ])
      .then(([sheetResult, settingsResult]) => {
        if (sheetResult.status === 'fulfilled') {
          setSheet(normalizeSheetPayload(sheetResult.value));
        } else {
          console.error('Failed to load sheet data', sheetResult.reason);
          setSheet(null);
          setLoadErrorText(
            sheetResult.reason &&
              (sheetResult.reason.reason || sheetResult.reason.message)
              ? String(sheetResult.reason.reason || sheetResult.reason.message)
              : 'Failed to load metacell',
          );
        }

        if (settingsResult.status === 'fulfilled') {
          setSettings(settingsResult.value);
          applyWorkbookThemeFromSettings(settingsResult.value);
        } else {
          console.error('Failed to load settings for sheet page', settingsResult.reason);
        }

        setIsLoading(false);
      })
      .catch((err) => {
        console.error('Failed to resolve sheet page bootstrap', err);
        setSheet(null);
        setLoadErrorText(
          err && (err.reason || err.message)
            ? String(err.reason || err.message)
            : 'Failed to load metacell',
        );
        setIsLoading(false);
      });
  }, [sheetId]);

  const loadApprovalRequests = useMemo(
    () => () => {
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
    },
    [sheetId],
  );

  const loadApprovalArchivePage = useMemo(
    () => ({ offset = 0, append = false } = {}) => {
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
        status: 'confirmed',
        offset,
        limit: APPROVAL_ARCHIVE_PAGE_SIZE,
      })
        .then((result) => {
          const items = normalizeActionRequests(result && result.items);
          setApprovalArchiveRequests((current) => {
            if (!append) return items;
            const seen = new Set(current.map((item) => String(item && item._id ? item._id : '')));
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
    loadApprovalRequests();
  }, [loadApprovalRequests]);

  useEffect(() => {
    setApprovalArchiveRequests([]);
    setApprovalArchiveHasMore(false);
    setApprovalArchiveErrorText('');
  }, [sheetId]);

  useEffect(() => {
    if (approvalSidebarMode !== 'archive' || !isApprovalSidebarOpen) return;
    if (approvalArchiveRequests.length) return;
    loadApprovalArchivePage({ offset: 0, append: false });
  }, [
    approvalArchiveRequests.length,
    approvalSidebarMode,
    isApprovalSidebarOpen,
    loadApprovalArchivePage,
  ]);

  useEffect(() => {
    if (!isApprovalSidebarOpen || approvalSidebarMode === 'archive') {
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

    if (!isApprovalSidebarOpen || approvalSidebarMode === 'archive') return;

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
      const node = approvalCardRefs.current[requestId];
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
      pendingApprovalScrollRequestIdRef.current = '';
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [isApprovalSidebarOpen, approvalRequests]);

  useEffect(() => {
    return () => {
      if (channelRefreshTimerRef.current) {
        window.clearTimeout(channelRefreshTimerRef.current);
        channelRefreshTimerRef.current = null;
      }
    };
  }, []);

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
      const payload =
        event.payload && typeof event.payload === 'object' ? event.payload : {};

      if (String(event.scope || '') === 'channels') {
        if (
          String(event.type || '') === 'channels.event.received' &&
          appRef.current
        ) {
          if (channelRefreshTimerRef.current) {
            window.clearTimeout(channelRefreshTimerRef.current);
          }
          channelRefreshTimerRef.current = window.setTimeout(() => {
            channelRefreshTimerRef.current = null;
            if (!appRef.current) {
              return;
            }
            requestRecompute(appRef.current, {
              reason: 'channel-event',
              preferServerRefresh: true,
              computeOptions: {
                bypassPendingEdit: true,
                forceRefreshAI: true,
                skipExpectedRevision: true,
              },
            });
          }, 120);
        }
        return;
      }

      if (String(event.scope || '') === 'actions') {
        const request =
          payload.request && typeof payload.request === 'object'
            ? payload.request
            : null;
        if (
          request &&
          String(request.sheetDocumentId || '') === String(sheetId || '')
        ) {
          setApprovalRequests((current) => mergePendingActionRequest(current, request));
          if (approvalSidebarMode === 'archive') {
            loadApprovalArchivePage({ offset: 0, append: false });
          }
        }
        return;
      }

      if (String(event.scope || '') !== 'sheets') return;

      const type = String(event.type || '');
      const eventSheetId = String(event.sheetId || payload.sheetId || '');
      if (!eventSheetId || eventSheetId !== String(sheetId || '')) return;

      if (type === 'sheets.removed') {
        setSheet(null);
        navigate('/', { replace: true });
        return;
      }

      if (type === 'sheets.renamed') {
        setSheet((current) =>
          !current
            ? current
            : {
                ...current,
                name: String(payload.name || current.name || ''),
                updatedAt: payload.updatedAt || current.updatedAt || null,
              },
        );
      }
    });
    return unsubscribe;
  }, [approvalSidebarMode, loadApprovalArchivePage, navigate, sheetId]);

  const handleRespondToApprovalRequest = async (request, decision) => {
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
    } catch (error) {
      console.error('Failed to respond to approval request', error);
      setApprovalPendingErrorText(
        error.reason || error.message || 'Failed to send approval response',
      );
    } finally {
      setBusyApprovalRequestId('');
    }
  };

  const handleSendInteractionMessage = async (request) => {
    const requestId = String(request && request._id ? request._id : '').trim();
    const message = String(interactionDraft || '').trim();
    if (!requestId || !message) return;
    setBusyApprovalRequestId(requestId);
    setInteractionErrorText('');
    try {
      await rpc('actions.respond', {
        requestId,
        actorId: DEFAULT_ACTION_ACTOR_ID,
        decision: 'message',
        message,
        channel: 'desktop',
      });
      setInteractionDraft('');
      await loadApprovalRequests();
    } catch (error) {
      console.error('Failed to send interact message', error);
      setInteractionErrorText(
        error.reason || error.message || 'Failed to send message',
      );
    } finally {
      setBusyApprovalRequestId('');
    }
  };

  const handleOpenApprovalOrigin = (request) => {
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
  };

  const handleOpenApprovalRequestForCell = (targetSheetId, targetCellId) => {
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
    }
    setApprovalSidebarMode('pending');
    setIsApprovalSidebarOpen(true);
  };

  const handleToggleApprovalArchive = () => {
    const nextMode = approvalSidebarMode === 'archive' ? 'pending' : 'archive';
    setApprovalSidebarMode(nextMode);
    setIsApprovalSidebarOpen(true);
    setActiveInteractionRequestId('');
    setInteractionDraft('');
    setInteractionErrorText('');
  };

  const handleLoadMoreApprovalArchive = () => {
    if (isLoadingApprovalArchive || isLoadingMoreApprovalArchive || !approvalArchiveHasMore) {
      return;
    }
    loadApprovalArchivePage({
      offset: approvalArchiveRequests.length,
      append: true,
    });
  };

  const visibleApprovalRequests =
    approvalSidebarMode === 'archive' ? approvalArchiveRequests : approvalRequests;
  const activeInteractionRequest =
    approvalSidebarMode === 'pending' && activeInteractionRequestId
      ? approvalRequests.find(
          (item) =>
            String(item && item._id ? item._id : '') === activeInteractionRequestId,
        ) || null
      : null;
  const isLoadingVisibleApprovalRequests =
    approvalSidebarMode === 'archive'
      ? isLoadingApprovalArchive
      : isLoadingApprovalRequests;
  const visibleApprovalErrorText =
    approvalSidebarMode === 'archive'
      ? approvalArchiveErrorText
      : approvalPendingErrorText;
  const approvalSidebarSubtitle =
    activeInteractionRequest
      ? buildInteractRequestOriginLabel(activeInteractionRequest)
      : approvalSidebarMode === 'archive'
      ? visibleApprovalRequests.length
        ? `${visibleApprovalRequests.length} confirmed`
        : 'No confirmed approvals'
      : approvalRequests.length
        ? `${approvalRequests.length} pending`
        : 'No pending approvals';

  const availableChannels = useMemo(
    () =>
      Array.isArray(settings && settings.communicationChannels)
        ? settings.communicationChannels
            .filter((channel) => channel && channel.enabled !== false)
            .map((channel) => ({
              id: String(channel.id || ''),
              label: String(channel.label || '').trim(),
            }))
            .filter((channel) => channel.label)
        : [],
    [settings],
  );
  const availableChannelsSignature = useMemo(
    () =>
      availableChannels
        .map((channel) => `${String(channel.id || '')}:${String(channel.label || '')}`)
        .join('|'),
    [availableChannels],
  );
  const availableAIProviders = useMemo(
    () =>
      Array.isArray(settings && settings.aiProviders)
        ? settings.aiProviders
            .filter((provider) => provider && provider.enabled !== false)
            .map((provider) => ({
              id: String(provider.id || '').trim(),
              name: String(provider.name || provider.id || '').trim(),
              model: String(
                provider.model || provider.defaultModelId || '',
              ).trim(),
              defaultModelId: String(
                provider.defaultModelId || provider.model || '',
              ).trim(),
              availableModels: Array.isArray(provider.availableModels)
                ? provider.availableModels.map((item) =>
                    item && typeof item === 'object' ? { ...item } : item,
                  )
                : [],
              capabilities:
                provider.capabilities && typeof provider.capabilities === 'object'
                  ? JSON.parse(JSON.stringify(provider.capabilities))
                  : {},
            }))
            .filter((provider) => provider.id)
        : [],
    [settings],
  );
  const availableAIProviderSignature = useMemo(
    () =>
      availableAIProviders
        .map((provider) => {
          const capabilityKeys = Object.keys(
            provider.capabilities && typeof provider.capabilities === 'object'
              ? provider.capabilities
              : {},
          ).sort();
          return [
            provider.id,
            provider.model,
            JSON.stringify(capabilityKeys),
          ].join(':');
        })
        .join('|'),
    [availableAIProviders],
  );
  const activeAIProviderId = String(
    (settings && settings.activeAIProviderId) || '',
  ).trim();
  const defaultAIProviders =
    settings && settings.defaultAIProviders && typeof settings.defaultAIProviders === 'object'
      ? settings.defaultAIProviders
      : null;
  const defaultAIProviderSignature = useMemo(
    () => JSON.stringify(defaultAIProviders || {}),
    [defaultAIProviders],
  );

  useEffect(() => {
    if (!sheet) return;
    setWorkbookName(String(sheet.name || ''));
  }, [sheet && sheet.name]);

  const commitWorkbookRename = () => {
    if (!sheet || isRenaming) return;
    const nextName = String(workbookName || '').trim();
    const currentName = String(sheet.name || '');

    if (!nextName) {
      setWorkbookName(currentName);
      return;
    }

    if (nextName === currentName) return;

    setIsRenaming(true);
    rpc('sheets.rename', sheetId, nextName)
      .then(() => {
        setIsRenaming(false);
      })
      .catch((error) => {
        setIsRenaming(false);
        setWorkbookName(currentName);
        window.alert(
          error.reason || error.message || 'Failed to rename metacell',
        );
      });
  };

  useEffect(() => {
    if (isLoading || !sheet || appRef.current) return;
    let cancelled = false;
    let mountRetryFrame = null;

    loadWorkbookRuntimeDeps()
      .then(
        ({
          decodeWorkbookDocument,
          createSheetDocStorage,
          mountSpreadsheetApp,
          createWorkbookSyncController,
        }) => {
          if (cancelled || appRef.current) return;
          const tryMountRuntime = () => {
            if (cancelled || appRef.current) return;
            if (!isWorkbookHostReady()) {
              mountRetryFrame = window.requestAnimationFrame(tryMountRuntime);
              return;
            }
            const workbookDocument = sheet.workbook || {};
            const workbook = decodeWorkbookDocument(workbookDocument);
            const initialDocumentRevision = String(
              (sheet && sheet.documentRevision) ||
                (sheet && sheet.updatedAt && typeof sheet.updatedAt.getTime === 'function'
                  ? sheet.updatedAt.getTime()
                  : sheet && sheet.updatedAt
                    ? sheet.updatedAt
                    : ''),
            );
            const initialRuntimeRevision = String(
              (sheet && sheet.runtimeRevision) ||
                (sheet &&
                sheet.runtimeUpdatedAt &&
                typeof sheet.runtimeUpdatedAt.getTime === 'function'
                  ? sheet.runtimeUpdatedAt.getTime()
                  : sheet && sheet.runtimeUpdatedAt
                    ? sheet.runtimeUpdatedAt
                    : ''),
            );
            const storage = createSheetDocStorage(sheetId, workbook, {
              initialDocumentRevision: initialDocumentRevision,
              hasPendingPersistence: () =>
                !!(
                  syncControllerRef.current &&
                  typeof syncControllerRef.current.hasPendingPersistence === 'function' &&
                  syncControllerRef.current.hasPendingPersistence()
                ),
              onLocalMutation: () => {
                if (syncControllerRef.current) {
                  syncControllerRef.current.dispatch({
                    type: 'LOCAL_MUTATION_APPLIED',
                  });
                }
              },
            });
            storage.decodeWorkbookDocument = decodeWorkbookDocument;
            storageRef.current = storage;
            appRef.current = mountSpreadsheetApp({
              storage: storageRef.current,
              cellContentStore: cellContentStoreRef.current,
              sheetDocumentId: sheetId,
              initialWorkbookRevision: initialRuntimeRevision,
              initialSheetId: initialTabId,
              availableChannels,
              availableAIProviders,
              activeAIProviderId,
              defaultAIProviders,
              onUiStateChange: setWorkbookUiState,
              onActiveSheetChange: (nextTabId) => {
                if (!syncRouteWithActiveSheet) return;
                const nextPath = publishedMode
                  ? `/report/${encodeURIComponent(sheetId)}/${encodeURIComponent(nextTabId || initialTabId || '')}`
                  : nextTabId
                    ? `/metacell/${encodeURIComponent(sheetId)}/${encodeURIComponent(nextTabId)}`
                    : `/metacell/${encodeURIComponent(sheetId)}`;
                if (window.location.pathname !== nextPath) {
                  navigate(nextPath, { replace: true });
                }
              },
            });
            syncControllerRef.current = createWorkbookSyncController({
              sheetId,
              storage: storageRef.current,
              app: appRef.current,
              documentRevision: initialDocumentRevision,
              runtimeRevision: initialRuntimeRevision,
              appliedSyncKey: initialRuntimeRevision || initialDocumentRevision,
              canApplyRemoteWorkbook: () => canApplyRemoteWorkbook(),
              applyRemoteSheetData: (sheetData) =>
                applyRemoteSheetDataToRuntime(sheetData),
              fetchRemoteSheetData: () =>
                rpc('sheets.one', sheetId),
              onStateChange: () => {
                if (!appRef.current) return;
                if (typeof appRef.current.syncEditorOverlay === 'function') {
                  appRef.current.syncEditorOverlay();
                }
                if (typeof appRef.current.publishUiState === 'function') {
                  appRef.current.publishUiState({ immediate: true });
                }
              },
            });
            syncControllerRef.current.dispatch({
              type: 'BOOTSTRAP_LOADED',
              documentRevision: initialDocumentRevision,
              runtimeRevision: initialRuntimeRevision,
            });
            appRef.current.syncController = syncControllerRef.current;
            window.__debugApp = appRef.current;
            window.__debugStorage = storageRef.current;
            window.__debugSyncController = syncControllerRef.current;
            if (typeof onAppReady === 'function') {
              onAppReady(appRef.current);
            }
          };

          tryMountRuntime();
        },
      )
      .catch((error) => {
        if (!cancelled) {
          console.error('Failed to load workbook runtime', error);
        }
      });

    return () => {
      cancelled = true;
      if (mountRetryFrame) {
        window.cancelAnimationFrame(mountRetryFrame);
        mountRetryFrame = null;
      }
      if (appRef.current && typeof appRef.current.destroy === 'function') {
        appRef.current.destroy();
      }
      if (typeof onAppReady === 'function') {
        onAppReady(null);
      }
      appRef.current = null;
      if (syncControllerRef.current) {
        syncControllerRef.current.destroy();
        syncControllerRef.current = null;
      }
      storageRef.current = null;
      if (
        cellContentStoreRef.current &&
        typeof cellContentStoreRef.current.clear === 'function'
      ) {
        cellContentStoreRef.current.clear();
      }
      setWorkbookUiState(null);
      window.__debugSyncController = null;
    };
  }, [
    isLoading,
    sheetId,
    publishedMode,
    sheet,
    onAppReady,
    syncRouteWithActiveSheet,
  ]);

  useEffect(() => {
    if (typeof onWorkbookUiStateChange === 'function') {
      onWorkbookUiStateChange(workbookUiState);
    }
  }, [workbookUiState, onWorkbookUiStateChange]);

  useEffect(() => {
    if (syncControllerRef.current) {
      syncControllerRef.current.dispatch({
        type: 'RETRY_DEFERRED_SNAPSHOT',
      });
    }
  }, [workbookUiState]);

  useEffect(() => {
    if (
      !appRef.current ||
      typeof appRef.current.setAvailableChannels !== 'function'
    ) {
      return;
    }
    appRef.current.setAvailableChannels(availableChannels);
  }, [availableChannels, availableChannelsSignature]);

  useEffect(() => {
    if (
      !appRef.current ||
      typeof appRef.current.setAvailableAIProviders !== 'function'
    ) {
      return;
    }
    appRef.current.setAvailableAIProviders(
      availableAIProviders,
      activeAIProviderId,
      defaultAIProviders,
    );
  }, [
    availableAIProviders,
    availableAIProviderSignature,
    activeAIProviderId,
    defaultAIProviders,
    defaultAIProviderSignature,
  ]);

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
  }, [handleOpenApprovalRequestForCell]);

  useEffect(() => {
    const handleOpenRequestTrigger = (event) => {
      const target = event && event.target && typeof event.target.closest === 'function'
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
  }, [approvalRequests]);

  useEffect(() => {
    if (!appRef.current || !initialTabId) return;
    if (typeof appRef.current.switchToSheet !== 'function') return;
    if (
      !(
        typeof appRef.current.activeSheetId === 'string' &&
        appRef.current.activeSheetId === initialTabId
      )
    ) {
      appRef.current.switchToSheet(initialTabId);
    }
    if (publishedMode && typeof appRef.current.setReportMode === 'function') {
      appRef.current.setReportMode('view');
    }
  }, [initialTabId, publishedMode]);

  useEffect(() => {
    if (isLoading || !sheet || !appRef.current || !storageRef.current) return;
    if (syncControllerRef.current) {
      syncControllerRef.current.dispatch({
        type: 'REMOTE_SNAPSHOT_RECEIVED',
        sheetData: sheet,
        reason: 'react-sheet-update',
      });
    }
  }, [isLoading, sheet]);

  if (isLoading) {
    return <main className="sheet-loading">Loading metacell...</main>;
  }

  if (!sheet) {
    return (
      <main className="sheet-loading">
        <p>{loadErrorText || 'Metacell not found.'}</p>
        <Link to="/">← Back</Link>
      </main>
    );
  }

  const handlePublishReport = () => {
    if (
      !appRef.current ||
      typeof appRef.current.publishCurrentReport !== 'function'
    ) {
      return;
    }
    appRef.current.publishCurrentReport();
  };

  const handleUpdateAI = () => {
    if (
      !appRef.current ||
      typeof appRef.current.runManualAIUpdate !== 'function'
    ) {
      return;
    }
    appRef.current.runManualAIUpdate();
  };

  const handleExportPdf = () => {
    if (
      !appRef.current ||
      typeof appRef.current.exportCurrentReportPdf !== 'function'
    ) {
      return;
    }
    appRef.current.exportCurrentReportPdf();
  };

  const handleToolbarAttachFileClick = () => {
    if (
      !appRef.current ||
      typeof appRef.current.prepareActiveCellAttachmentSelection !== 'function'
    ) {
      return;
    }
    appRef.current.prepareActiveCellAttachmentSelection();
  };

  const handleToggleNamedCellJumpPicker = () => {
    if (
      !appRef.current ||
      typeof appRef.current.toggleNamedCellJumpPicker !== 'function'
    ) {
      return;
    }
    appRef.current.toggleNamedCellJumpPicker();
  };

  const handleNavigateToNamedCell = (name) => {
    if (
      !appRef.current ||
      typeof appRef.current.navigateToNamedCell !== 'function'
    ) {
      return;
    }
    appRef.current.navigateToNamedCell(name);
  };

  const handleToggleAIModePicker = () => {
    if (
      !appRef.current ||
      typeof appRef.current.toggleAIModePicker !== 'function'
    ) {
      return;
    }
    appRef.current.toggleAIModePicker();
  };

  const handleApplyAIMode = (mode) => {
    if (!appRef.current || typeof appRef.current.applyAIMode !== 'function') {
      return;
    }
    appRef.current.applyAIMode(mode);
  };

  const handleToggleDisplayModePicker = () => {
    if (
      !appRef.current ||
      typeof appRef.current.toggleDisplayModePicker !== 'function'
    ) {
      return;
    }
    appRef.current.toggleDisplayModePicker();
  };

  const handleApplyDisplayMode = (mode) => {
    if (
      !appRef.current ||
      typeof appRef.current.applyDisplayMode !== 'function'
    ) {
      return;
    }
    appRef.current.applyDisplayMode(mode);
  };

  const handleUndo = () => {
    if (!appRef.current || typeof appRef.current.undo !== 'function') return;
    appRef.current.undo();
  };

  const handleRedo = () => {
    if (!appRef.current || typeof appRef.current.redo !== 'function') return;
    appRef.current.redo();
  };

  const handleToggleCellFormatPicker = () => {
    if (
      !appRef.current ||
      typeof appRef.current.toggleCellFormatPicker !== 'function'
    ) {
      return;
    }
    appRef.current.toggleCellFormatPicker();
  };

  const handleApplyCellFormat = (format) => {
    if (
      !appRef.current ||
      typeof appRef.current.applyCellFormat !== 'function'
    ) {
      return;
    }
    appRef.current.applyCellFormat(format);
  };

  const handleAdjustDecimalPlaces = (delta) => {
    if (
      !appRef.current ||
      typeof appRef.current.adjustDecimalPlaces !== 'function'
    ) {
      return;
    }
    appRef.current.adjustDecimalPlaces(delta);
  };

  const handleApplyCellAlign = (align) => {
    if (
      !appRef.current ||
      typeof appRef.current.applyCellAlign !== 'function'
    ) {
      return;
    }
    appRef.current.applyCellAlign(align);
  };

  const handleToggleCellBordersPicker = () => {
    if (
      !appRef.current ||
      typeof appRef.current.toggleCellBordersPicker !== 'function'
    ) {
      return;
    }
    appRef.current.toggleCellBordersPicker();
  };

  const handleApplyCellBordersPreset = (preset) => {
    if (
      !appRef.current ||
      typeof appRef.current.applyCellBordersPreset !== 'function'
    ) {
      return;
    }
    appRef.current.applyCellBordersPreset(preset);
  };

  const handleToggleBgColorPicker = () => {
    if (
      !appRef.current ||
      typeof appRef.current.toggleBgColorPicker !== 'function'
    ) {
      return;
    }
    appRef.current.toggleBgColorPicker();
  };

  const handleApplyCellBgColor = (color) => {
    if (
      !appRef.current ||
      typeof appRef.current.applyCellBgColor !== 'function'
    ) {
      return;
    }
    appRef.current.applyCellBgColor(color);
  };

  const handleAdjustFontSize = (delta) => {
    if (
      !appRef.current ||
      typeof appRef.current.adjustFontSize !== 'function'
    ) {
      return;
    }
    appRef.current.adjustFontSize(delta);
  };

  const handleToggleCellFontFamilyPicker = () => {
    if (
      !appRef.current ||
      typeof appRef.current.toggleCellFontFamilyPicker !== 'function'
    ) {
      return;
    }
    appRef.current.toggleCellFontFamilyPicker();
  };

  const handleApplyCellFontFamily = (fontFamily) => {
    if (
      !appRef.current ||
      typeof appRef.current.applyCellFontFamily !== 'function'
    ) {
      return;
    }
    appRef.current.applyCellFontFamily(fontFamily);
  };

  const handleToggleCellWrap = () => {
    if (
      !appRef.current ||
      typeof appRef.current.toggleCellWrap !== 'function'
    ) {
      return;
    }
    appRef.current.toggleCellWrap();
  };

  const handleToggleCellBold = () => {
    if (
      !appRef.current ||
      typeof appRef.current.toggleCellBold !== 'function'
    ) {
      return;
    }
    appRef.current.toggleCellBold();
  };

  const handleToggleCellItalic = () => {
    if (
      !appRef.current ||
      typeof appRef.current.toggleCellItalic !== 'function'
    ) {
      return;
    }
    appRef.current.toggleCellItalic();
  };

  const handleToggleSelectionLock = () => {
    if (
      !appRef.current ||
      typeof appRef.current.getSelectionLockState !== 'function' ||
      typeof appRef.current.toggleSelectionLock !== 'function'
    ) {
      return;
    }
    const lockState = appRef.current.getSelectionLockState();
    if (lockState.disabled) return;
    appRef.current.toggleSelectionLock(!lockState.allLocked);
  };

  const handlePaintFormat = () => {
    if (
      !appRef.current ||
      typeof appRef.current.paintActiveCellFormatToSelection !== 'function'
    ) {
      return;
    }
    appRef.current.paintActiveCellFormatToSelection();
  };

  const handlePrint = () => {
    if (appRef.current && typeof appRef.current.printWindow === 'function') {
      appRef.current.printWindow();
      return;
    }
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print();
    }
  };

  const handleToggleAssistantPanel = () => {
    if (
      !appRef.current ||
      typeof appRef.current.toggleAssistantPanel !== 'function'
    ) {
      return;
    }
    appRef.current.toggleAssistantPanel();
  };

  const handleToggleFormulaTrackerPanel = () => {
    if (
      !appRef.current ||
      typeof appRef.current.toggleFormulaTrackerPanel !== 'function'
    ) {
      return;
    }
    appRef.current.toggleFormulaTrackerPanel();
  };

  const activeVirtualFormulaUi =
    workbookUiState &&
    isNewFormulaDefinitionRaw(workbookUiState.formulaValue) &&
    String(workbookUiState.activeCellId || '').trim() &&
    String(workbookUiState.visibleSheetId || '').trim()
      ? {
          available: true,
          cellId: String(workbookUiState.activeCellId || '').toUpperCase(),
          sheetId: String(workbookUiState.visibleSheetId || ''),
          raw: String(workbookUiState.formulaValue || ''),
        }
      : { available: false, cellId: '', sheetId: '', raw: '' };

  const exportActiveVirtualFormulaPackage = async () => {
    if (!activeVirtualFormulaUi.available) return null;
    const pkg = await rpc(
      'sheets.exportRuntimeVirtualFormulaPackage',
      sheetId,
      activeVirtualFormulaUi.sheetId,
      activeVirtualFormulaUi.cellId,
    );
    if (appRef.current) {
      appRef.current.formulaTrackerLastExportedPackage = pkg;
    }
    try {
      if (
        typeof navigator !== 'undefined' &&
        navigator.clipboard &&
        typeof navigator.clipboard.writeText === 'function'
      ) {
        await navigator.clipboard.writeText(JSON.stringify(pkg, null, 2));
      }
    } catch (_error) {
      // Keep export usable even if clipboard is unavailable.
    }
    return pkg;
  };

  const handlePublishActiveVirtualFormula = async () => {
    if (!activeVirtualFormulaUi.available || isPreparingVirtualFormulaPublishDialog) return;
    if (!canPublishCurrentSessionToHub) {
      redirectToHubSignIn();
      return;
    }
    setIsPreparingVirtualFormulaPublishDialog(true);
    try {
      const preview = await rpc(
        'sheets.previewRuntimeVirtualFormulaPackageExport',
        sheetId,
        activeVirtualFormulaUi.sheetId,
        activeVirtualFormulaUi.cellId,
      );
      const pkg = preview && preview.package ? preview.package : null;
      const manifest =
        pkg && typeof pkg === 'object' && pkg.manifest && typeof pkg.manifest === 'object'
          ? pkg.manifest
          : {};
      const definition =
        pkg && typeof pkg === 'object' && pkg.definition && typeof pkg.definition === 'object'
          ? pkg.definition
          : {};
      setVirtualFormulaPublishDialogState({
        sheetId: String(activeVirtualFormulaUi.sheetId || ''),
        cellId: String(activeVirtualFormulaUi.cellId || '').toUpperCase(),
        initialFormulaName: String(definition.name || '').trim(),
        initialTitle: String(
          manifest.title || manifest.id || activeVirtualFormulaUi.cellId || '',
        ).trim(),
        initialDescription: String(
          manifest.description || definition.description || '',
        ).trim(),
        initialTags:
          Array.isArray(manifest.tags) && manifest.tags.length
            ? manifest.tags
            : ['virtual-formula'],
        initialInputs: Array.isArray(definition.inputs) ? definition.inputs : [],
        initialOutputs: Array.isArray(definition.outputs) ? definition.outputs : [],
        fileDependencies: Array.isArray(preview && preview.fileDependencies)
          ? preview.fileDependencies
          : [],
      });
    } catch (error) {
      window.alert(
        error && (error.reason || error.message)
          ? error.reason || error.message
          : 'Failed to prepare formula publish dialog',
      );
    } finally {
      setIsPreparingVirtualFormulaPublishDialog(false);
    }
  };

  const handleSubmitVirtualFormulaPublishDialog = async (values) => {
    if (!virtualFormulaPublishDialogState) return;
    if (!canPublishCurrentSessionToHub) {
      redirectToHubSignIn();
      return;
    }
    setIsPublishingVirtualFormula(true);
    try {
      const formulaName = String((values && values.formulaName) || '').trim().toUpperCase();
      const title = String((values && values.title) || '').trim();
      const description = String((values && values.description) || '').trim();
      const tags = Array.isArray(values && values.tags)
        ? values.tags.map((item) => String(item || '').trim()).filter(Boolean)
        : [];
      const pkg = await rpc(
        'sheets.exportRuntimeVirtualFormulaPackage',
        sheetId,
        String(virtualFormulaPublishDialogState.sheetId || ''),
        String(virtualFormulaPublishDialogState.cellId || '').toUpperCase(),
        {
          fileDependencies: Array.isArray(values && values.fileDependencies)
            ? values.fileDependencies
            : [],
          publishMetadata: {
            formulaName,
            title,
            description,
            inputs: Array.isArray(values && values.inputs) ? values.inputs : [],
            outputs: Array.isArray(values && values.outputs) ? values.outputs : [],
          },
        },
      );
      const result = await rpc('hub.publishVirtualFormulaPackage', {
        package: pkg,
        title,
        description,
        tags,
        images: [],
      });
      setVirtualFormulaPublishDialogState(null);
      setPublishSuccessResult({
        title,
        dashboardUrl: String((result && result.dashboardUrl) || '').trim(),
      });
    } catch (error) {
      window.alert(
        error && error.message ? error.message : 'Failed to publish virtual formula',
      );
    } finally {
      setIsPublishingVirtualFormula(false);
    }
  };

  const handleApplyChannelBindingSelection = (channelId, mode) => {
    if (
      !appRef.current ||
      typeof appRef.current.applyChannelBindingSelection !== 'function'
    ) {
      return;
    }
    appRef.current.applyChannelBindingSelection(channelId, mode);
  };

  const handleClearChannelBindingSelection = () => {
    if (
      !appRef.current ||
      typeof appRef.current.clearChannelBindingSelection !== 'function'
    ) {
      return;
    }
    appRef.current.clearChannelBindingSelection();
  };

  const handleApplyAIResultMode = (mode) => {
    if (
      !appRef.current ||
      typeof appRef.current.applyAIResultMode !== 'function'
    ) {
      return;
    }
    appRef.current.applyAIResultMode(mode);
  };

  const handleApplyAttachmentProviderSelection = (providerId) => {
    if (
      !appRef.current ||
      typeof appRef.current.applyAttachmentProviderSelection !== 'function'
    ) {
      return;
    }
    appRef.current.applyAttachmentProviderSelection(providerId);
  };

  const handleApplyAttachmentModelSelection = (modelId) => {
    if (
      !appRef.current ||
      typeof appRef.current.applyAttachmentModelSelection !== 'function'
    ) {
      return;
    }
    appRef.current.applyAttachmentModelSelection(modelId);
  };

  const handleRegionRecording = () => {
    if (
      !appRef.current ||
      typeof appRef.current.toggleRegionRecordingControl !== 'function'
    ) {
      return;
    }
    appRef.current.toggleRegionRecordingControl();
  };

  const handleDownloadRegionRecording = () => {
    if (
      !appRef.current ||
      typeof appRef.current.downloadRegionRecording !== 'function'
    ) {
      return;
    }
    appRef.current.downloadRegionRecording();
  };

  const handleSubmitPublishDialog = async (payload) => {
    if (isPublishingWorkbook) return;
    if (!canPublishCurrentSessionToHub) {
      redirectToHubSignIn();
      return;
    }
    setIsPublishingWorkbook(true);
    try {
      const result = await rpc('hub.publishWorkbook', {
        sheetId,
        title: String(payload && payload.title ? payload.title : '').trim(),
        description: String(
          payload && payload.description ? payload.description : '',
        ).trim(),
        tags: Array.isArray(payload && payload.tags) ? payload.tags : [],
        images: Array.isArray(payload && payload.images) ? payload.images : [],
      });
      setIsPublishingWorkbook(false);
      setIsPublishDialogOpen(false);
      const dashboardUrl = String((result && result.dashboardUrl) || '').trim();
      setPublishSuccessResult({
        title: String(payload && payload.title ? payload.title : '').trim(),
        dashboardUrl,
      });
    } catch (error) {
      setIsPublishingWorkbook(false);
      window.alert(
        error.reason || error.message || 'Failed to publish workbook to hub',
      );
    }
  };

  const handleOpenPublishDialog = async () => {
    if (isPreparingPublishDialog || isPublishingWorkbook) return;
    if (!canPublishCurrentSessionToHub) {
      redirectToHubSignIn();
      return;
    }
    setIsPreparingPublishDialog(true);
    try {
      const previewImage = await createWorkbookPublishPreviewImage(appRef.current);
      setPublishDialogInitialImages(previewImage ? [previewImage] : []);
    } catch (error) {
      setPublishDialogInitialImages([]);
      window.alert(
        error.message || 'Failed to generate the current sheet preview GIF',
      );
    } finally {
      setIsPreparingPublishDialog(false);
      setIsPublishDialogOpen(true);
    }
  };

  return (
    <Suspense
      fallback={
        <main className="sheet-loading">Loading workbook UI...</main>
      }
    >
      <div
        className={`sheet-page-shell${publishedMode ? ' is-published-report' : ''}`}
      >
        <div className="formula-bar" ref={formulaBarRef}>
          <SheetFormulaBarMainRow
            workbookName={workbookName}
            currentWorkbookName={sheet && sheet.name ? sheet.name : ''}
            setWorkbookName={setWorkbookName}
            commitWorkbookRename={commitWorkbookRename}
            isRenaming={isRenaming}
            sheetName={sheet && sheet.name ? sheet.name : ''}
            workbookUiState={workbookUiState}
            onUpdateAI={handleUpdateAI}
            onOpenHelp={onOpenHelp}
            onToggleNamedCellJumpPicker={handleToggleNamedCellJumpPicker}
            onNavigateToNamedCell={handleNavigateToNamedCell}
            onToggleAIModePicker={handleToggleAIModePicker}
            onApplyAIMode={handleApplyAIMode}
            onToggleDisplayModePicker={handleToggleDisplayModePicker}
            onApplyDisplayMode={handleApplyDisplayMode}
            onToggleAssistantPanel={handleToggleAssistantPanel}
            onToggleFormulaTrackerPanel={handleToggleFormulaTrackerPanel}
            activeVirtualFormulaUi={activeVirtualFormulaUi}
            onOpenApprovals={() => setIsApprovalSidebarOpen((current) => !current)}
            approvalsCount={approvalRequests.length}
            approvalsPulseKey={approvalBadgePulseKey}
          />
          <SheetFormulaBarFormatRow
            workbookUiState={workbookUiState}
            bgColorCustomValue={bgColorCustomValue}
            setBgColorCustomValue={setBgColorCustomValue}
            onAttachFileClick={handleToolbarAttachFileClick}
            onUndo={handleUndo}
            onRedo={handleRedo}
            onPaintFormat={handlePaintFormat}
            onPrint={handlePrint}
            onToggleCellFormatPicker={handleToggleCellFormatPicker}
            onApplyCellFormat={handleApplyCellFormat}
            onAdjustDecimalPlaces={handleAdjustDecimalPlaces}
            onApplyCellAlign={handleApplyCellAlign}
            onToggleCellBordersPicker={handleToggleCellBordersPicker}
            onApplyCellBordersPreset={handleApplyCellBordersPreset}
            onToggleBgColorPicker={handleToggleBgColorPicker}
            onApplyCellBgColor={handleApplyCellBgColor}
            onAdjustFontSize={handleAdjustFontSize}
            onToggleCellFontFamilyPicker={handleToggleCellFontFamilyPicker}
            onApplyCellFontFamily={handleApplyCellFontFamily}
            onToggleCellWrap={handleToggleCellWrap}
            onToggleCellBold={handleToggleCellBold}
            onToggleCellItalic={handleToggleCellItalic}
            onToggleSelectionLock={handleToggleSelectionLock}
            onToggleFormulaTrackerPanel={handleToggleFormulaTrackerPanel}
            onApplyAIResultMode={handleApplyAIResultMode}
            onApplyAttachmentProviderSelection={
              handleApplyAttachmentProviderSelection
            }
            onApplyAttachmentModelSelection={handleApplyAttachmentModelSelection}
            onApplyChannelBindingSelection={handleApplyChannelBindingSelection}
            onClearChannelBindingSelection={handleClearChannelBindingSelection}
            onHandleRegionRecording={handleRegionRecording}
            onDownloadRegionRecording={handleDownloadRegionRecording}
          />
        </div>
        <SheetWorkbookViewport
          workbookUiState={workbookUiState}
          settings={settings}
          appRef={appRef}
          cellContentStore={cellContentStoreRef.current}
          approvalRequests={approvalRequests}
          onOpenApprovalRequest={handleOpenApprovalRequestForCell}
          onPublishReport={handlePublishReport}
          onExportPdf={handleExportPdf}
        />
        <aside
          className={`sheet-approvals-sidebar${
            isApprovalSidebarOpen ? ' is-open' : ''
          }`}
          aria-hidden={isApprovalSidebarOpen ? 'false' : 'true'}
        >
          <div className="sheet-approvals-sidebar__header">
            <div>
              <h2 className="sheet-approvals-sidebar__title">
                {activeInteractionRequest ? 'Review' : 'Approvals'}
              </h2>
              <p className="sheet-approvals-sidebar__subtitle">
                {approvalSidebarSubtitle}
              </p>
            </div>
            <div className="sheet-approvals-sidebar__header-actions">
              {activeInteractionRequest ? (
                <button
                  type="button"
                  className="sheet-approvals-sidebar__archive"
                  onClick={() => {
                    setActiveInteractionRequestId('');
                    setInteractionDraft('');
                    setInteractionErrorText('');
                  }}
                >
                  Back
                </button>
              ) : (
                <button
                  type="button"
                  className="sheet-approvals-sidebar__archive"
                  onClick={handleToggleApprovalArchive}
                >
                  {approvalSidebarMode === 'archive' ? 'Pending' : 'Archive'}
                </button>
              )}
              <button
                type="button"
                className="sheet-approvals-sidebar__close"
                aria-label="Close approvals"
                onClick={() => setIsApprovalSidebarOpen(false)}
              >
                <LucideIcon size={18}>
                  <path d="M18 6 6 18" />
                  <path d="m6 6 12 12" />
                </LucideIcon>
              </button>
            </div>
          </div>
          <div
            className={`sheet-approvals-sidebar__body${
              activeInteractionRequest ? ' sheet-approvals-sidebar__body--interact' : ''
            }`}
          >
            {visibleApprovalErrorText ? (
              <div className="sheet-approvals-sidebar__error">
                {visibleApprovalErrorText}
              </div>
            ) : null}
            {isLoadingVisibleApprovalRequests ? (
              <div className="sheet-approvals-sidebar__empty">Loading...</div>
            ) : activeInteractionRequest ? (
              <InteractRequestThread
                request={activeInteractionRequest}
                draft={interactionDraft}
                onDraftChange={setInteractionDraft}
                onSend={() => handleSendInteractionMessage(activeInteractionRequest)}
                onResolve={(decision) =>
                  handleRespondToApprovalRequest(activeInteractionRequest, decision)
                }
                onOpenOrigin={handleOpenApprovalOrigin}
                busy={busyApprovalRequestId === String(activeInteractionRequest._id || '')}
                errorText={interactionErrorText}
              />
            ) : visibleApprovalRequests.length ? (
              <div
                className="sheet-approvals-sidebar__list"
                ref={approvalListRef}
              >
                {visibleApprovalRequests.map((request) => (
                  <div
                    key={String(request && request._id ? request._id : '')}
                    ref={(node) => {
                      const requestId = String(request && request._id ? request._id : '');
                      if (!requestId) return;
                      if (node) {
                        approvalCardRefs.current[requestId] = node;
                        return;
                      }
                      delete approvalCardRefs.current[requestId];
                    }}
                  >
                    {approvalSidebarMode !== 'archive' &&
                    request &&
                    request.payload &&
                    request.payload.interaction ? (
                      (() => {
                        const summary = buildInteractRequestCardSummary(request);
                        return (
                          <button
                            type="button"
                            className="interact-panel__request-item"
                            onClick={() =>
                              setActiveInteractionRequestId(
                                String(request && request._id ? request._id : ''),
                              )
                            }
                          >
                            <div className="interact-panel__request-main">
                              <div className="interact-panel__request-top">
                                <div className="interact-panel__request-title">
                                  {buildInteractRequestOriginLabel(request)}
                                </div>
                                {summary.kindLabel ? (
                                  <span className="interact-panel__request-kind">
                                    {summary.kindLabel}
                                  </span>
                                ) : null}
                              </div>
                              <div className="interact-panel__request-headline">
                                {summary.headline || 'Waiting for review'}
                              </div>
                              {summary.detail ? (
                                <div className="interact-panel__request-detail">
                                  {summary.detail}
                                </div>
                              ) : null}
                            </div>
                            <div className="interact-panel__request-meta">
                              <span className="interact-panel__status">
                                {String(request && request.statusText ? request.statusText : 'Waiting for review')}
                              </span>
                            </div>
                          </button>
                        );
                      })()
                    ) : (
                      <ActionRequestCard
                        request={request}
                        busy={busyApprovalRequestId === String(request._id || '')}
                        onRespond={handleRespondToApprovalRequest}
                        onOpenOrigin={handleOpenApprovalOrigin}
                        showRespondActions={approvalSidebarMode !== 'archive'}
                      />
                    )}
                  </div>
                ))}
                {approvalSidebarMode === 'archive' && approvalArchiveHasMore ? (
                  <button
                    type="button"
                    className="sheet-approvals-sidebar__load-more"
                    onClick={handleLoadMoreApprovalArchive}
                    disabled={isLoadingMoreApprovalArchive}
                  >
                    {isLoadingMoreApprovalArchive ? 'Loading...' : 'Load more'}
                  </button>
                ) : null}
              </div>
            ) : (
              <div className="sheet-approvals-sidebar__empty">
                {approvalSidebarMode === 'archive'
                  ? 'No confirmed approvals.'
                  : 'No pending approvals.'}
              </div>
            )}
          </div>
        </aside>
        {isApprovalSidebarOpen ? (
          <button
            type="button"
            className="sheet-approvals-sidebar__backdrop"
            aria-label="Close approvals"
            onClick={() => setIsApprovalSidebarOpen(false)}
          ></button>
        ) : null}
        <WorkbookTabBar
          workbookUiState={workbookUiState}
          appRef={appRef}
          publishedMode={publishedMode}
          isPreparingPublishDialog={
            isPreparingPublishDialog || isPreparingVirtualFormulaPublishDialog
          }
          onOpenPublishDialog={handleOpenPublishDialog}
          onPublishActiveVirtualFormula={handlePublishActiveVirtualFormula}
          activeVirtualFormulaUi={activeVirtualFormulaUi}
        />
        <WorkbookPublishDialog
          isOpen={isPublishDialogOpen}
          initialTitle={workbookName || (sheet && sheet.name) || ''}
          initialImages={publishDialogInitialImages}
          submitting={isPublishingWorkbook}
          onClose={() => setIsPublishDialogOpen(false)}
          onSubmit={handleSubmitPublishDialog}
        />
        <VirtualFormulaPublishDialog
          isOpen={!!virtualFormulaPublishDialogState}
          initialFormulaName={
            virtualFormulaPublishDialogState
              ? virtualFormulaPublishDialogState.initialFormulaName
              : ''
          }
          initialTitle={
            virtualFormulaPublishDialogState
              ? virtualFormulaPublishDialogState.initialTitle
              : ''
          }
          initialDescription={
            virtualFormulaPublishDialogState
              ? virtualFormulaPublishDialogState.initialDescription
              : ''
          }
          initialTags={
            virtualFormulaPublishDialogState
              ? virtualFormulaPublishDialogState.initialTags
              : []
          }
          initialInputs={
            virtualFormulaPublishDialogState
              ? virtualFormulaPublishDialogState.initialInputs
              : []
          }
          initialOutputs={
            virtualFormulaPublishDialogState
              ? virtualFormulaPublishDialogState.initialOutputs
              : []
          }
          initialFileDependencies={
            virtualFormulaPublishDialogState
              ? virtualFormulaPublishDialogState.fileDependencies
              : []
          }
          submitting={isPublishingVirtualFormula}
          onClose={() => {
            if (!isPublishingVirtualFormula) {
              setVirtualFormulaPublishDialogState(null);
            }
          }}
          onSubmit={handleSubmitVirtualFormulaPublishDialog}
        />
        {publishSuccessResult ? (
          <div
            className="app-dialog-overlay"
            role="presentation"
            onClick={(event) => {
              if (event.target === event.currentTarget) {
                setPublishSuccessResult(null);
              }
            }}
          >
            <div
              className="app-dialog-modal workbook-publish-result-dialog"
              role="dialog"
              aria-modal="true"
              aria-labelledby="workbook-publish-result-title"
            >
              <div className="app-dialog-header">
                <div className="workbook-publish-result-badge">Submitted</div>
                <h2
                  id="workbook-publish-result-title"
                  className="app-dialog-title"
                >
                  Workbook sent to hub review
                </h2>
                <p className="app-dialog-description">
                  {publishSuccessResult.title
                    ? `"${publishSuccessResult.title}" is now waiting for moderation in the hub.`
                    : 'Your workbook is now waiting for moderation in the hub.'}
                </p>
              </div>
              <div className="app-dialog-body workbook-publish-result-body">
                {publishSuccessResult.dashboardUrl ? (
                  <a
                    className="workbook-publish-result-link"
                    href={publishSuccessResult.dashboardUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open hub dashboard
                  </a>
                ) : null}
              </div>
              <div className="app-dialog-actions">
                <button
                  type="button"
                  className="app-dialog-button"
                  onClick={() => setPublishSuccessResult(null)}
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </Suspense>
  );
}
