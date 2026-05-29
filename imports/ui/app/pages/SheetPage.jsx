import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { rpc } from '../../../../lib/rpc-client.js';
import { subscribeServerEvents } from '../../../../lib/transport/ws-client.js';
import { createCellContentStore } from '../../metacell/runtime/cell-content-store.js';
import { requestRecompute } from '../../metacell/runtime/command-recompute-facade.js';
import '../../../../client/styles/shell.css';
import '../../../../client/styles/toolbar.css';
import '../../../../client/styles/workbook.css';
import '../../../../client/styles/fullscreen.css';
import '../../../../client/styles/pages/sheet-page.css';
import '../../../../client/styles/pages/toolbar-integrations.css';
import '../../../../client/styles/pages/approvals.css';
import { WorkbookPublishDialog } from '../components/workbook/WorkbookPublishDialog.jsx';
import { WorkbookPublishSuccessDialog } from '../components/workbook/WorkbookPublishSuccessDialog.jsx';
import { VirtualFormulaPublishDialog } from '../components/workbook/VirtualFormulaPublishDialog.jsx';
import {
  canPublishToHub,
  getHubPublishBlockedReason,
  useAuth,
} from '../auth.jsx';
import { Link, useLocation, useNavigate, useParams } from '../router.jsx';
import {
  preserveMoreCompleteLocalAttachments,
} from './sheetPageWorkbookHelpers.js';
import {
  notifyAppError,
  notifyAppMessage,
} from '../notifications.js';
import { useSheetDocumentLoader } from './useSheetDocumentLoader.js';
import { useSheetApprovals } from './useSheetApprovals.js';
import { useSheetPublishFlow } from './useSheetPublishFlow.js';
import { SheetApprovalsSidebar } from '../components/workbook/SheetApprovalsSidebar.jsx';
import { WorkbookCellInspectorSidebar } from '../components/workbook/WorkbookCellInspectorSidebar.jsx';

const SheetFormulaBarMainRow = lazy(() =>
  import('../components/workbook/SheetFormulaBarMainRow.jsx').then((module) => ({
    default: module.SheetFormulaBarMainRow,
  })),
);
const SheetFormulaBarGridInputRow = lazy(() =>
  import('../components/workbook/SheetFormulaBarMainRow.jsx').then((module) => ({
    default: module.SheetFormulaBarGridInputRow,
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
const WorkbookAssistantPanel = lazy(() =>
  import('../components/workbook/WorkbookAssistantPanel.jsx').then((module) => ({
    default: module.WorkbookAssistantPanel,
  })),
);
const WorkbookTabBar = lazy(() =>
  import('../components/workbook/WorkbookShellBits.jsx').then((module) => ({
    default: module.WorkbookTabBar,
  })),
);

let workbookBootstrapDepsPromise = null;
let workbookInteractiveDepsPromise = null;
const RETRY_STUCK_CHECK_INTERVAL_MS = 3000;
const RETRY_STUCK_MAX_CHECKS = 20;

function loadWorkbookBootstrapDeps() {
  if (!workbookBootstrapDepsPromise) {
    workbookBootstrapDepsPromise = Promise.all([
      import('../../../api/sheets/workbook-codec.js'),
      import('../../metacell/sheetDocStorage.js'),
      import('../../metacell/runtime/bootstrap.js'),
    ]).then(([codecModule, storageModule, runtimeModule]) => ({
      decodeWorkbookDocument: codecModule.decodeWorkbookDocument,
      createSheetDocStorage: storageModule.createSheetDocStorage,
      mountSpreadsheetAppBootstrap: runtimeModule.mountSpreadsheetAppBootstrap,
    }));
  }
  return workbookBootstrapDepsPromise;
}

function loadWorkbookInteractiveDeps() {
  if (!workbookInteractiveDepsPromise) {
    workbookInteractiveDepsPromise = Promise.all([
      import('../../metacell/runtime/index.js'),
      import('../../metacell/runtime/workbook-sync-controller.js'),
    ]).then(([runtimeModule, syncModule]) => ({
      enhanceSpreadsheetApp: runtimeModule.enhanceSpreadsheetApp,
      createWorkbookSyncController: syncModule.createWorkbookSyncController,
    }));
  }
  return workbookInteractiveDepsPromise;
}

function isWorkbookHostReady() {
  if (typeof document === 'undefined') return false;
  return !!(
    document.querySelector('.table-wrap table')
  );
}

function normalizeCellLinkTarget(value) {
  const cellId = String(value || '').trim().toUpperCase();
  return /^[A-Z]+[1-9][0-9]*$/.test(cellId) ? cellId : '';
}

function focusWorkbookCell(app, cellId, behavior = 'smooth') {
  const targetCellId = normalizeCellLinkTarget(cellId);
  if (!app || !targetCellId) return false;
  if (typeof app.ensureGridCapacityForCellIds === 'function') {
    app.ensureGridCapacityForCellIds([targetCellId]);
  }
  const input =
    typeof app.getCellInput === 'function'
      ? app.getCellInput(targetCellId)
      : app.inputById
        ? app.inputById[targetCellId]
        : null;
  const cell =
    typeof app.getCellElement === 'function'
      ? app.getCellElement(targetCellId)
      : null;
  if (cell && typeof cell.scrollIntoView === 'function') {
    cell.scrollIntoView({
      behavior,
      block: 'center',
      inline: 'center',
    });
  } else if (input && typeof input.scrollIntoView === 'function') {
    input.scrollIntoView({
      behavior,
      block: 'center',
      inline: 'center',
    });
  }
  if (input) {
    app.activeInput = input;
    app.activeCellId = targetCellId;
    if (typeof app.focusCellProxy === 'function') app.focusCellProxy(input);
    else if (typeof input.focus === 'function') input.focus();
  }
  return !!(input || cell);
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
  const location = useLocation();
  const navigate = useNavigate();
  const params = useParams();
  const sheetId = String(sheetIdProp || params.sheetId || '');
  const initialTabId = String(initialTabIdProp || params.tabId || '');
  const linkedCellId = useMemo(() => {
    return normalizeCellLinkTarget(new URLSearchParams(location.search || '').get('cell') || '');
  }, [location.search]);
  const appRef = useRef(null);
  const cellContentStoreRef = useRef(null);
  const storageRef = useRef(null);
  const syncControllerRef = useRef(null);
  const channelRefreshTimerRef = useRef(null);
  const retryStuckTimerRef = useRef(null);
  const retryStuckRunIdRef = useRef(0);
  const sidebarOpenStateRef = useRef({
    assistant: false,
    approvals: false,
    inspector: false,
  });
  const [workbookName, setWorkbookName] = useState('');
  const [workbookUiState, setWorkbookUiState] = useState(null);
  const [isCellInspectorOpen, setIsCellInspectorOpen] = useState(false);
  const [activeWorkbookSidebar, setActiveWorkbookSidebar] = useState('');
  const [isRenaming, setIsRenaming] = useState(false);
  const [bgColorCustomValue, setBgColorCustomValue] = useState('#fff7cc');
  const [retryStuckUiState, setRetryStuckUiState] = useState({
    active: false,
    progress: 0,
    remainingCount: 0,
    totalCount: 0,
    checkCount: 0,
    statusText: '',
  });
  const { isLoading, sheet, settings, loadErrorText, setSheet } =
    useSheetDocumentLoader(sheetId);
  const canPublishCurrentSessionToHub = canPublishToHub(auth);
  const hubPublishBlockedReason = getHubPublishBlockedReason(auth);

  if (!cellContentStoreRef.current) {
    cellContentStoreRef.current = createCellContentStore();
  }

  const redirectToHubSignIn = () => {
    notifyAppMessage({
      tone: 'info',
      title: 'Hub sign-in required',
      body: hubPublishBlockedReason,
    });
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
    if (
      typeof storageRef.current.setPersistedClientWorkbookSnapshot === 'function'
    ) {
      storageRef.current.setPersistedClientWorkbookSnapshot(nextWorkbook);
    }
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
    const nextSheet = sheetData && typeof sheetData === 'object' ? sheetData : null;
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
      document.body.classList.remove('route-sheet');
      document.body.classList.remove('route-published-report');
    };
  }, [publishedMode]);
  const approvals = useSheetApprovals({
    sheetId,
    workbookUiState,
    appRef,
    deferInitialLoad: true,
  });
  const assistantUi =
    workbookUiState && workbookUiState.assistantUi
      ? workbookUiState.assistantUi
      : null;
  const isAssistantPanelOpen = assistantUi ? assistantUi.open === true : false;
  const publishFlow = useSheetPublishFlow({
    sheetId,
    workbookName,
    sheet,
    workbookUiState,
    appRef,
    canPublishCurrentSessionToHub,
    redirectToHubSignIn,
  });

  useEffect(() => {
    return () => {
      if (channelRefreshTimerRef.current) {
        window.clearTimeout(channelRefreshTimerRef.current);
        channelRefreshTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const nextOpenState = {
      assistant: isAssistantPanelOpen,
      approvals: approvals.isApprovalSidebarOpen,
      inspector: isCellInspectorOpen,
    };
    const previousOpenState = sidebarOpenStateRef.current;
    const newlyOpened = ['assistant', 'approvals', 'inspector'].filter(
      (sidebar) => nextOpenState[sidebar] && !previousOpenState[sidebar],
    );
    sidebarOpenStateRef.current = nextOpenState;

    if (newlyOpened.length) {
      setActiveWorkbookSidebar(newlyOpened[newlyOpened.length - 1]);
      return;
    }
    if (!activeWorkbookSidebar || !nextOpenState[activeWorkbookSidebar]) {
      setActiveWorkbookSidebar(
        ['assistant', 'approvals', 'inspector'].find(
          (sidebar) => nextOpenState[sidebar],
        ) || '',
      );
    }
  }, [
    activeWorkbookSidebar,
    approvals.isApprovalSidebarOpen,
    isAssistantPanelOpen,
    isCellInspectorOpen,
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
  }, [navigate, sheetId]);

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
              type: String(provider.type || '').trim(),
              baseUrl: String(provider.baseUrl || '').trim(),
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
              liveModelCatalog:
                provider.liveModelCatalog && typeof provider.liveModelCatalog === 'object'
                  ? JSON.parse(JSON.stringify(provider.liveModelCatalog))
                  : null,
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
            provider.type,
            provider.model,
            JSON.stringify(capabilityKeys),
            JSON.stringify(provider.liveModelCatalog || null),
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
  const loadedSheetKey = sheet
    ? String((sheet && (sheet._id || sheet.sheetId)) || sheetId || '')
    : '';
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
        notifyAppError(error.reason || error.message || 'Failed to rename metacell');
      });
  };

  useEffect(() => {
    if (isLoading || !sheet || appRef.current) return;
    let cancelled = false;
    let mountRetryFrame = null;
    let interactiveBootstrapFrame = null;

    loadWorkbookBootstrapDeps()
      .then(
        ({
          decodeWorkbookDocument,
          createSheetDocStorage,
          mountSpreadsheetAppBootstrap,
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
            appRef.current = mountSpreadsheetAppBootstrap({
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
            window.__debugApp = appRef.current;
            window.__debugStorage = storageRef.current;
            window.__debugSyncController = null;
            if (typeof onAppReady === 'function') {
              onAppReady(appRef.current);
            }
            interactiveBootstrapFrame = window.requestAnimationFrame(() => {
              interactiveBootstrapFrame = null;
              loadWorkbookInteractiveDeps()
                .then(
                  ({
                    enhanceSpreadsheetApp,
                    createWorkbookSyncController,
                  }) => {
                    if (
                      cancelled ||
                      !appRef.current ||
                      !storageRef.current
                    ) {
                      return;
                    }
                    enhanceSpreadsheetApp(appRef.current);
                    if (syncControllerRef.current) return;
                    syncControllerRef.current = createWorkbookSyncController({
                      sheetId,
                      storage: storageRef.current,
                      app: appRef.current,
                      documentRevision: initialDocumentRevision,
                      runtimeRevision: initialRuntimeRevision,
                      appliedSyncKey:
                        initialRuntimeRevision || initialDocumentRevision,
                      canApplyRemoteWorkbook: () => canApplyRemoteWorkbook(),
                      applyRemoteSheetData: (sheetData) =>
                        applyRemoteSheetDataToRuntime(sheetData),
                      fetchRemoteSheetData: () =>
                        rpc('sheets.one', sheetId),
                      onStateChange: () => {
                        if (!appRef.current) return;
                        if (
                          typeof appRef.current.syncEditorOverlay === 'function'
                        ) {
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
                    if (
                      storageRef.current &&
                      typeof storageRef.current.getPendingClientWorkbookPatch === 'function'
                    ) {
                      const pendingPatch =
                        storageRef.current.getPendingClientWorkbookPatch();
                      if (pendingPatch && pendingPatch.hasChanges === true) {
                        syncControllerRef.current.dispatch({
                          type: 'LOCAL_MUTATION_APPLIED',
                        });
                      }
                    }
                    appRef.current.syncController = syncControllerRef.current;
                    window.__debugSyncController = syncControllerRef.current;
                  },
                )
                .catch((error) => {
                  if (!cancelled) {
                    console.error('Failed to load workbook interactive runtime', error);
                  }
                });
            });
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
      if (interactiveBootstrapFrame) {
        window.cancelAnimationFrame(interactiveBootstrapFrame);
        interactiveBootstrapFrame = null;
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
    loadedSheetKey,
    publishedMode,
    onAppReady,
    syncRouteWithActiveSheet,
  ]);

  useEffect(() => {
    if (typeof onWorkbookUiStateChange === 'function') {
      onWorkbookUiStateChange(workbookUiState);
    }
  }, [workbookUiState, onWorkbookUiStateChange]);

  useEffect(() => {
    const syncController = syncControllerRef.current;
    const syncState =
      syncController && typeof syncController.getState === 'function'
        ? syncController.getState()
        : null;
    if (syncController && syncState && syncState.deferredSheetData) {
      syncController.dispatch({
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
    if (!linkedCellId || typeof window === 'undefined') return undefined;
    let attempts = 0;
    let timerId = 0;
    const focusLinkedCell = () => {
      attempts += 1;
      const didFocus = focusWorkbookCell(appRef.current, linkedCellId, attempts > 1 ? 'auto' : 'smooth');
      if (didFocus || attempts >= 20) {
        window.clearInterval(timerId);
      }
    };
    timerId = window.setInterval(focusLinkedCell, 100);
    window.requestAnimationFrame(focusLinkedCell);
    return () => {
      window.clearInterval(timerId);
    };
  }, [linkedCellId, initialTabId, workbookUiState && workbookUiState.activeSheetId]);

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

  useEffect(() => {
    return () => {
      retryStuckRunIdRef.current += 1;
      if (retryStuckTimerRef.current) {
        window.clearTimeout(retryStuckTimerRef.current);
        retryStuckTimerRef.current = null;
      }
    };
  }, []);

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

  const clearRetryStuckTimer = () => {
    if (retryStuckTimerRef.current) {
      window.clearTimeout(retryStuckTimerRef.current);
      retryStuckTimerRef.current = null;
    }
  };

  const getRetryProgress = (totalCount, remainingCount, checkCount) => {
    const total = Math.max(0, Number(totalCount) || 0);
    const remaining = Math.max(0, Number(remainingCount) || 0);
    if (!total) return 100;
    const resolvedProgress = Math.round(((total - remaining) / total) * 100);
    const checkProgress = Math.round(
      (Math.max(0, Number(checkCount) || 0) / RETRY_STUCK_MAX_CHECKS) * 100,
    );
    return Math.max(8, Math.min(99, Math.max(resolvedProgress, checkProgress)));
  };

  const finishRetryStuckLoop = (runId, nextState = {}) => {
    if (retryStuckRunIdRef.current !== runId) return;
    clearRetryStuckTimer();
    setRetryStuckUiState((current) => ({
      ...current,
      active: false,
      progress: nextState.progress == null ? current.progress : nextState.progress,
      remainingCount:
        nextState.remainingCount == null
          ? current.remainingCount
          : nextState.remainingCount,
      checkCount:
        nextState.checkCount == null ? current.checkCount : nextState.checkCount,
      statusText:
        nextState.statusText == null ? current.statusText : nextState.statusText,
    }));
  };

  const scheduleRetryStuckCheck = (runId, totalCount, checkCount) => {
    clearRetryStuckTimer();
    retryStuckTimerRef.current = window.setTimeout(() => {
      retryStuckTimerRef.current = null;
      if (retryStuckRunIdRef.current !== runId) return;
      const app = appRef.current;
      if (!app || typeof app.getTargetedRetryCellIds !== 'function') {
        finishRetryStuckLoop(runId, { remainingCount: 0, progress: 100 });
        return;
      }
      const remainingCellIds = app.getTargetedRetryCellIds();
      const remainingCount = remainingCellIds.length;
      const nextCheckCount = checkCount + 1;
      if (!remainingCount) {
        finishRetryStuckLoop(runId, {
          remainingCount: 0,
          progress: 100,
          checkCount: nextCheckCount,
          statusText: 'All clear',
        });
        return;
      }
      if (nextCheckCount >= RETRY_STUCK_MAX_CHECKS) {
        finishRetryStuckLoop(runId, {
          remainingCount,
          progress: 100,
          checkCount: nextCheckCount,
          statusText: `Still waiting for ${remainingCount}`,
        });
        return;
      }
      setRetryStuckUiState({
        active: true,
        totalCount,
        remainingCount,
        checkCount: nextCheckCount,
        progress: getRetryProgress(totalCount, remainingCount, nextCheckCount),
        statusText: '',
      });
      if (typeof app.retryStuckCells !== 'function') {
        scheduleRetryStuckCheck(runId, totalCount, nextCheckCount);
        return;
      }
      const retryResult = app.retryStuckCells();
      Promise.resolve(retryResult && retryResult.request)
        .catch(() => null)
        .finally(() => {
          if (retryStuckRunIdRef.current !== runId) return;
          scheduleRetryStuckCheck(runId, totalCount, nextCheckCount);
        });
    }, RETRY_STUCK_CHECK_INTERVAL_MS);
  };

  const handleRetryStuckCells = () => {
    if (
      !appRef.current ||
      typeof appRef.current.retryStuckCells !== 'function'
    ) {
      return;
    }
    retryStuckRunIdRef.current += 1;
    const runId = retryStuckRunIdRef.current;
    clearRetryStuckTimer();
    const retryResult = appRef.current.retryStuckCells();
    const targetCellIds =
      retryResult && Array.isArray(retryResult.targetCellIds)
        ? retryResult.targetCellIds
        : [];
    if (!targetCellIds.length) {
      setRetryStuckUiState({
        active: false,
        progress: 100,
        remainingCount: 0,
        totalCount: 0,
        checkCount: 0,
        statusText: 'No stuck cells',
      });
      return;
    }
    setRetryStuckUiState({
      active: true,
      progress: getRetryProgress(targetCellIds.length, targetCellIds.length, 0),
      remainingCount: targetCellIds.length,
      totalCount: targetCellIds.length,
      checkCount: 0,
      statusText: '',
    });
    Promise.resolve(retryResult && retryResult.request)
      .catch(() => null)
      .finally(() => {
        if (retryStuckRunIdRef.current !== runId) return;
        scheduleRetryStuckCheck(runId, targetCellIds.length, 0);
      });
  };

  const handleOpenCalculationIssues = (targetCellId) => {
    const app = appRef.current;
    const issuesUi =
      workbookUiState &&
      workbookUiState.calculationIssuesUi &&
      typeof workbookUiState.calculationIssuesUi === 'object'
        ? workbookUiState.calculationIssuesUi
        : {};
    const firstCellId = String(targetCellId || issuesUi.firstCellId || '').trim().toUpperCase();
    if (!app || !firstCellId) return;
    const input =
      typeof app.getCellInput === 'function'
        ? app.getCellInput(firstCellId)
        : app.inputById
          ? app.inputById[firstCellId]
          : null;
    if (!input) return;
    if (typeof app.focusCellProxy === 'function') app.focusCellProxy(input);
    else if (typeof input.focus === 'function') input.focus();
    if (typeof app.openCellRunStatusForCell === 'function') {
      const opened = app.openCellRunStatusForCell(firstCellId);
      if (!opened && typeof window !== 'undefined') {
        window.requestAnimationFrame(() => {
          if (appRef.current === app && typeof app.openCellRunStatusForCell === 'function') {
            app.openCellRunStatusForCell(firstCellId);
          }
        });
      }
    }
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

  const handleToggleCellInspector = () => {
    setIsCellInspectorOpen((open) => !open);
  };

  const handleCloseCellInspector = () => {
    setIsCellInspectorOpen(false);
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

  const isAssistantSidebarActive =
    activeWorkbookSidebar === 'assistant' && isAssistantPanelOpen;
  const isApprovalsSidebarActive =
    activeWorkbookSidebar === 'approvals' && approvals.isApprovalSidebarOpen;
  const isCellInspectorSidebarActive =
    activeWorkbookSidebar === 'inspector' && isCellInspectorOpen;
  const isWorkbookSidebarOpen =
    isAssistantSidebarActive ||
    isApprovalsSidebarActive ||
    isCellInspectorSidebarActive;

  return (
    <Suspense
      fallback={
        <main className="sheet-loading">Loading workbook UI...</main>
      }
    >
      <div
        className={`sheet-page-shell${publishedMode ? ' is-published-report' : ''}${
          isWorkbookSidebarOpen ? ' is-workbook-sidebar-open' : ''
        }`}
      >
        <header className="sheet-chrome">
          <div className="formula-bar">
            <SheetFormulaBarMainRow
              workbookName={workbookName}
              currentWorkbookName={sheet && sheet.name ? sheet.name : ''}
              setWorkbookName={setWorkbookName}
              commitWorkbookRename={commitWorkbookRename}
              isRenaming={isRenaming}
              sheetName={sheet && sheet.name ? sheet.name : ''}
              workbookUiState={workbookUiState}
              onUpdateAI={handleUpdateAI}
              onRetryStuckCells={handleRetryStuckCells}
              retryStuckUiState={retryStuckUiState}
              onOpenHelp={onOpenHelp}
              onToggleNamedCellJumpPicker={handleToggleNamedCellJumpPicker}
              onNavigateToNamedCell={handleNavigateToNamedCell}
              onToggleAIModePicker={handleToggleAIModePicker}
              onApplyAIMode={handleApplyAIMode}
              onToggleDisplayModePicker={handleToggleDisplayModePicker}
              onApplyDisplayMode={handleApplyDisplayMode}
              onToggleAssistantPanel={handleToggleAssistantPanel}
              onToggleCellInspector={handleToggleCellInspector}
              isCellInspectorOpen={isCellInspectorOpen}
              onToggleFormulaTrackerPanel={handleToggleFormulaTrackerPanel}
              onOpenCalculationIssues={handleOpenCalculationIssues}
              activeVirtualFormulaUi={publishFlow.activeVirtualFormulaUi}
              onOpenApprovals={approvals.handleToggleApprovalSidebar}
              approvalsCount={approvals.approvalRequests.length}
              approvalsPulseKey={approvals.approvalBadgePulseKey}
              showAccountMenu={!publishedMode}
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
              onApplyAttachmentModelSelection={
                handleApplyAttachmentModelSelection
              }
              onApplyChannelBindingSelection={handleApplyChannelBindingSelection}
              onClearChannelBindingSelection={handleClearChannelBindingSelection}
              onHandleRegionRecording={handleRegionRecording}
              onDownloadRegionRecording={handleDownloadRegionRecording}
            />
            <SheetFormulaBarGridInputRow
              workbookUiState={workbookUiState}
              onToggleNamedCellJumpPicker={handleToggleNamedCellJumpPicker}
              onNavigateToNamedCell={handleNavigateToNamedCell}
            />
          </div>
        </header>
        <main className="sheet-workspace">
          <SheetWorkbookViewport
            workbookUiState={workbookUiState}
            settings={settings}
            appRef={appRef}
            cellContentStore={cellContentStoreRef.current}
            approvalRequests={approvals.approvalRequests}
            onOpenApprovalRequest={approvals.handleOpenApprovalRequestForCell}
            onPublishReport={handlePublishReport}
            onExportPdf={handleExportPdf}
          />
          <aside
            className={`workbook-sidebar-container${
              isWorkbookSidebarOpen ? ' is-open' : ''
            }`}
            aria-hidden={isWorkbookSidebarOpen ? 'false' : 'true'}
            aria-label="Workbook sidebar"
          >
            {isAssistantSidebarActive ? (
              <WorkbookAssistantPanel
                workbookUiState={workbookUiState}
                appRef={appRef}
              />
            ) : null}
            {isApprovalsSidebarActive ? (
              <SheetApprovalsSidebar
                isOpen={true}
                mode={approvals.approvalSidebarMode}
                activeInteractionRequest={approvals.activeInteractionRequest}
                visibleApprovalRequests={approvals.visibleApprovalRequests}
                isLoadingVisibleApprovalRequests={approvals.isLoadingVisibleApprovalRequests}
                visibleApprovalErrorText={approvals.visibleApprovalErrorText}
                busyApprovalRequestId={approvals.busyApprovalRequestId}
                interactionDraft={approvals.interactionDraft}
                interactionErrorText={approvals.interactionErrorText}
                approvalArchiveHasMore={approvals.approvalArchiveHasMore}
                isLoadingMoreApprovalArchive={approvals.isLoadingMoreApprovalArchive}
                approvalListRef={approvals.approvalListRef}
                approvalCardRefs={approvals.approvalCardRefs}
                setInteractionDraft={approvals.setInteractionDraft}
                setActiveInteractionRequestId={approvals.setActiveInteractionRequestId}
                onSendInteractionMessage={approvals.handleSendInteractionMessage}
                onRespondToApprovalRequest={approvals.handleRespondToApprovalRequest}
                onOpenApprovalOrigin={approvals.handleOpenApprovalOrigin}
                onToggleApprovalArchive={approvals.handleToggleApprovalArchive}
                onLoadMoreApprovalArchive={approvals.handleLoadMoreApprovalArchive}
                onClose={approvals.handleCloseApprovalSidebar}
                onBackFromInteraction={approvals.handleBackFromInteraction}
              />
            ) : null}
            {isCellInspectorSidebarActive ? (
              <WorkbookCellInspectorSidebar
                isOpen={true}
                workbookUiState={workbookUiState}
                appRef={appRef}
                onClose={handleCloseCellInspector}
              />
            ) : null}
          </aside>
        </main>
        <footer className="sheet-footer">
          <WorkbookTabBar
            workbookUiState={workbookUiState}
            appRef={appRef}
            publishedMode={publishedMode}
            isPreparingPublishDialog={
              publishFlow.isPreparingPublishDialog ||
              publishFlow.isPreparingVirtualFormulaPublishDialog
            }
            onOpenPublishDialog={publishFlow.handleOpenPublishDialog}
            onPublishActiveVirtualFormula={
              publishFlow.handlePublishActiveVirtualFormula
            }
            activeVirtualFormulaUi={publishFlow.activeVirtualFormulaUi}
          />
        </footer>
        <WorkbookPublishDialog
          isOpen={publishFlow.isPublishDialogOpen}
          initialTitle={publishFlow.publishDialogTitle}
          initialImages={publishFlow.publishDialogInitialImages}
          submitting={publishFlow.isPublishingWorkbook}
          onClose={publishFlow.handleClosePublishDialog}
          onSubmit={publishFlow.handleSubmitPublishDialog}
        />
        <VirtualFormulaPublishDialog
          isOpen={!!publishFlow.virtualFormulaPublishDialogState}
          initialFormulaName={
            publishFlow.virtualFormulaPublishDialogState
              ? publishFlow.virtualFormulaPublishDialogState.initialFormulaName
              : ''
          }
          initialTitle={
            publishFlow.virtualFormulaPublishDialogState
              ? publishFlow.virtualFormulaPublishDialogState.initialTitle
              : ''
          }
          initialDescription={
            publishFlow.virtualFormulaPublishDialogState
              ? publishFlow.virtualFormulaPublishDialogState.initialDescription
              : ''
          }
          initialTags={
            publishFlow.virtualFormulaPublishDialogState
              ? publishFlow.virtualFormulaPublishDialogState.initialTags
              : []
          }
          initialInputs={
            publishFlow.virtualFormulaPublishDialogState
              ? publishFlow.virtualFormulaPublishDialogState.initialInputs
              : []
          }
          initialOutputs={
            publishFlow.virtualFormulaPublishDialogState
              ? publishFlow.virtualFormulaPublishDialogState.initialOutputs
              : []
          }
          initialFileDependencies={
            publishFlow.virtualFormulaPublishDialogState
              ? publishFlow.virtualFormulaPublishDialogState.fileDependencies
              : []
          }
          submitting={publishFlow.isPublishingVirtualFormula}
          onClose={publishFlow.handleCloseVirtualFormulaPublishDialog}
          onSubmit={publishFlow.handleSubmitVirtualFormulaPublishDialog}
        />
        <WorkbookPublishSuccessDialog
          result={publishFlow.publishSuccessResult}
          onClose={publishFlow.handleDismissPublishSuccess}
        />
      </div>
    </Suspense>
  );
}
