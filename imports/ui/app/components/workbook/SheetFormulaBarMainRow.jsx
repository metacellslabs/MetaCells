import { LucideIcon } from '../icons/LucideIcon.jsx';
import { MetaCellsLogo } from '../MetaCellsLogo.jsx';
import { AccountDropdown } from '../AccountDropdown.jsx';
import { Link, useLocation, useNavigate } from '../../router.jsx';
import { useAuth } from '../../auth.jsx';
import { rpc } from '../../../../../lib/rpc-client.js';
import {
  ToolbarDropdownOption,
  ToolbarDropdownPopover,
} from './ToolbarDropdownMenu.jsx';
import {
  getWorkbookToolbarSurface,
  getWorkbookToolbarLayoutZone,
  isWorkbookToolbarControlVisible,
} from './workbookToolbarVisibility.js';
import { useEffect, useRef, useState } from 'react';

const TOOLBAR_MENU_OPEN_EVENT = 'metacells:toolbar-menu-open';

function preventToolbarFocusSteal(event) {
  event.preventDefault();
}

function announceToolbarMenuOpen(source) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') {
    return;
  }
  window.dispatchEvent(
    new CustomEvent(TOOLBAR_MENU_OPEN_EVENT, {
      detail: { source: String(source || '') },
    }),
  );
}

function AssistantToolbarButton({ onClick }) {
  return (
    <button
      id="assistant-chat-button"
      type="button"
      data-testid="assistant-chat-button"
      aria-label="Open AI assistant"
      title="Open AI assistant"
      onClick={onClick}
    >
      <LucideIcon size={16}>
        <path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z" />
        <path d="M8 9h8" />
        <path d="M8 13h5" />
      </LucideIcon>
    </button>
  );
}

function CellInspectorToolbarButton({ isOpen, onClick }) {
  return (
    <button
      id="cell-inspector-button"
      type="button"
      data-testid="cell-inspector-button"
      aria-label={isOpen ? 'Close cell sidebar' : 'Open cell sidebar'}
      title={isOpen ? 'Close cell sidebar' : 'Open cell sidebar'}
      aria-pressed={isOpen ? 'true' : 'false'}
      onClick={onClick}
    >
      <LucideIcon size={16}>
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <path d="M15 4v16" />
        <path d="M8 9h3" />
        <path d="M8 13h3" />
      </LucideIcon>
    </button>
  );
}

function ApprovalsToolbarButton({ count = 0, onClick, pulseKey = 0 }) {
  const normalizedCount = Math.max(0, Number(count) || 0);
  const [isPulsing, setIsPulsing] = useState(false);

  useEffect(() => {
    if (!pulseKey) return undefined;
    setIsPulsing(false);

    let frameId = 0;
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      frameId = window.requestAnimationFrame(() => {
        setIsPulsing(true);
      });
    } else {
      setIsPulsing(true);
    }
    const timeoutId = globalThis.setTimeout(() => {
      setIsPulsing(false);
    }, 720);

    return () => {
      if (
        frameId &&
        typeof window !== 'undefined' &&
        typeof window.cancelAnimationFrame === 'function'
      ) {
        window.cancelAnimationFrame(frameId);
      }
      globalThis.clearTimeout(timeoutId);
    };
  }, [pulseKey]);

  return (
    <button
      type="button"
      className={`approvals-toolbar-button${isPulsing ? ' is-bumping' : ''}`}
      aria-label={
        normalizedCount > 0
          ? `Open requests, ${normalizedCount} to decide`
          : 'Open requests'
      }
      title={normalizedCount > 0 ? `${normalizedCount} to decide` : 'Open requests'}
      onClick={onClick}
    >
      <span className="approvals-toolbar-button__icon" aria-hidden="true">
        <LucideIcon size={16}>
          <path d="M15 17h5l-1.4-1.4a2 2 0 0 1-.6-1.4V11a6 6 0 1 0-12 0v3.2a2 2 0 0 1-.6 1.4L4 17h5" />
          <path d="M10 17a2 2 0 0 0 4 0" />
        </LucideIcon>
      </span>
      {normalizedCount > 0 ? (
        <span className="approvals-toolbar-button__badge">
          {normalizedCount > 99 ? '99+' : normalizedCount}
        </span>
      ) : null}
    </button>
  );
}

function shouldIgnoreToolbarMouseLeave(event) {
  const nextTarget = event.relatedTarget;
  return !!(
    nextTarget &&
    event.currentTarget &&
    typeof event.currentTarget.contains === 'function' &&
    event.currentTarget.contains(nextTarget)
  );
}

function SettingsToolbarButton({ onClick }) {
  return (
    <button
      id="workbook-settings-button"
      type="button"
      aria-label="Open settings"
      title="Open settings"
      onClick={onClick}
    >
      <LucideIcon size={16}>
        <path d="M12 15.5A3.5 3.5 0 1 0 12 8a3.5 3.5 0 0 0 0 7.5Z" />
        <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1A2 2 0 1 1 4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.6-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.3 7A2 2 0 1 1 7.1 4.2l.1.1a1.7 1.7 0 0 0 1.9.3 1.7 1.7 0 0 0 1-1.6V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1A2 2 0 1 1 19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.1a2 2 0 1 1 0 4H21a1.7 1.7 0 0 0-1.6 1Z" />
      </LucideIcon>
    </button>
  );
}

function isHiddenMobileRunWorkbook(sheet) {
  const name = String((sheet && sheet.name) || '').trim();
  return name.startsWith('Mobile Run:');
}

function isHiddenE2EWorkbook(sheet) {
  const name = String((sheet && sheet.name) || '').trim();
  return /^E2E Workbook\b/i.test(name);
}

function isHiddenRuntimeWorkbook(sheet) {
  const name = String((sheet && sheet.name) || '').trim();
  return /^runtime(?:\b|[-:\s_])/i.test(name) || /\bruntime workbook\b/i.test(name);
}

function shouldShowWorkbookPickerItem(sheet) {
  return !(
    isHiddenMobileRunWorkbook(sheet) ||
    isHiddenE2EWorkbook(sheet) ||
    isHiddenRuntimeWorkbook(sheet)
  );
}

export function SheetFormulaBarMainRow({
  workbookName,
  currentWorkbookName,
  setWorkbookName,
  commitWorkbookRename,
  isRenaming,
  sheetName,
  workbookUiState,
  onUpdateAI,
  onRetryStuckCells,
  retryStuckUiState,
  onOpenHelp,
  onToggleAIModePicker,
  onApplyAIMode,
  onToggleDisplayModePicker,
  onApplyDisplayMode,
  onToggleAssistantPanel,
  onToggleCellInspector,
  isCellInspectorOpen = false,
  onOpenCalculationIssues,
  onOpenApprovals,
  approvalsCount = 0,
  approvalsPulseKey = 0,
  showAccountMenu = true,
}) {
  const auth = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const aiModePickerRef = useRef(null);
  const displayModePickerRef = useRef(null);
  const workbookPickerRef = useRef(null);
  const calculationIssuesRef = useRef(null);
  const aiModePickerCloseTimerRef = useRef(null);
  const displayModePickerCloseTimerRef = useRef(null);
  const workbookPickerCloseTimerRef = useRef(null);
  const calculationIssuesCloseTimerRef = useRef(null);
  const [workbookPickerOpen, setWorkbookPickerOpen] = useState(false);
  const [workbookPickerLoading, setWorkbookPickerLoading] = useState(false);
  const [workbookPickerItems, setWorkbookPickerItems] = useState([]);
  const [calculationIssuesOpen, setCalculationIssuesOpen] = useState(false);
  const ui =
    workbookUiState && typeof workbookUiState === 'object'
      ? workbookUiState
      : {};
  const toolbarSurface = getWorkbookToolbarSurface(ui);
  const isVisible = (control) =>
    isWorkbookToolbarControlVisible('main', control, toolbarSurface);
  const getZoneClassName = (cluster) =>
    `formula-bar-zone formula-bar-zone-${getWorkbookToolbarLayoutZone(
      'main',
      cluster,
    )}`;
  const toolbarUi =
    ui.toolbarUi && typeof ui.toolbarUi === 'object' ? ui.toolbarUi : {};
  const aiModeUi =
    toolbarUi.aiModeUi && typeof toolbarUi.aiModeUi === 'object'
      ? toolbarUi.aiModeUi
      : ui.aiModeUi && typeof ui.aiModeUi === 'object'
        ? ui.aiModeUi
        : {};
  const displayMode = String(toolbarUi.displayMode || ui.displayMode || 'values');
  const displayModeUi =
    toolbarUi.displayModeUi && typeof toolbarUi.displayModeUi === 'object'
      ? toolbarUi.displayModeUi
      : {};
  const retryUi =
    retryStuckUiState && typeof retryStuckUiState === 'object'
      ? retryStuckUiState
      : {};
  const retryActive = retryUi.active === true;
  const retryProgress = Math.max(
    0,
    Math.min(100, Number(retryUi.progress) || 0),
  );
  const retryRemainingCount = Math.max(0, Number(retryUi.remainingCount) || 0);
  const retryStatusText = String(retryUi.statusText || '').trim();
  const retryLabel = retryActive
    ? retryRemainingCount > 0
      ? `Retrying ${retryRemainingCount}`
      : 'Checking'
    : retryStatusText || 'Retry';
  const calculationIssuesUi =
    ui.calculationIssuesUi && typeof ui.calculationIssuesUi === 'object'
      ? ui.calculationIssuesUi
      : {};
  const calculationIssueCount = Math.max(0, Number(calculationIssuesUi.count) || 0);
  const calculationIssues = Array.isArray(calculationIssuesUi.issues)
    ? calculationIssuesUi.issues.slice(0, 20)
    : [];
  const showCalculationIssuesAction = calculationIssueCount > 0;
  const surfaceStatusUi =
    ui.surfaceStatusUi && typeof ui.surfaceStatusUi === 'object'
      ? ui.surfaceStatusUi
      : {};
  const surfaceStatus = String(surfaceStatusUi.status || 'ready');
  const surfaceScope = String(
    surfaceStatusUi.scope || (ui.isReportActive ? 'report' : 'sheet'),
  );
  const surfaceStatusLabel = String(
    surfaceStatusUi.label || (surfaceStatus === 'processing' ? 'Busy' : 'Idle'),
  );
  const surfaceStatusDetail = String(surfaceStatusUi.detail || '');
  const isAccountMenuVisible =
    showAccountMenu && auth.enabled === true && auth.authenticated === true;
  const showLocalSettingsAction = showAccountMenu && auth.enabled !== true;
  const showInlineHelp = isVisible('help') && !isAccountMenuVisible;
  const showUpdateAction = isVisible('updateAi');
  const showRetryAction = isVisible('retryStuck');
  const showBrandZone = isVisible('home') || isVisible('workbookName');
  const showModesZone = isVisible('aiMode') || isVisible('displayMode');
  const showPrimaryActions =
    isVisible('assistant') ||
    isVisible('cellInspector') ||
    showInlineHelp ||
    showLocalSettingsAction ||
    typeof onOpenApprovals === 'function' ||
    isAccountMenuVisible;
  const showActionsZone =
    showModesZone ||
    showPrimaryActions ||
    showUpdateAction ||
    showRetryAction ||
    showCalculationIssuesAction;
  const routePath = String(location && location.pathname ? location.pathname : '');
  const accountMenuItems = [
    ...(routePath.startsWith('/metacell/')
      ? [
          {
            id: 'explore',
            label: 'Explore',
            onSelect: () => navigate('/marketplace'),
          },
          {
            id: 'create',
            label: 'Create',
            onSelect: () => navigate('/'),
          },
          {
            id: 'automations',
            label: 'Automations',
            onSelect: () => navigate('/run'),
          },
          {
            id: 'media',
            label: 'Media',
            onSelect: () => navigate('/media'),
          },
        ]
      : []),
    ...(isVisible('help')
      ? [
          {
            id: 'help',
            label: 'Help',
            onSelect: onOpenHelp,
          },
        ]
      : []),
  ];

  const clearWorkbookPickerCloseTimer = () => {
    if (workbookPickerCloseTimerRef.current != null) {
      window.clearTimeout(workbookPickerCloseTimerRef.current);
      workbookPickerCloseTimerRef.current = null;
    }
  };

  const clearCalculationIssuesCloseTimer = () => {
    if (calculationIssuesCloseTimerRef.current != null) {
      window.clearTimeout(calculationIssuesCloseTimerRef.current);
      calculationIssuesCloseTimerRef.current = null;
    }
  };

  const closeCalculationIssues = () => {
    clearCalculationIssuesCloseTimer();
    setCalculationIssuesOpen(false);
  };

  const handleCalculationIssuesClosePointer = (event) => {
    event.preventDefault();
    event.stopPropagation();
  };

  const handleCalculationIssuesCloseClick = (event) => {
    event.preventDefault();
    event.stopPropagation();
    closeCalculationIssues();
  };

  const scheduleCalculationIssuesClose = () => {
    clearCalculationIssuesCloseTimer();
    calculationIssuesCloseTimerRef.current = window.setTimeout(() => {
      calculationIssuesCloseTimerRef.current = null;
      setCalculationIssuesOpen(false);
    }, 140);
  };

  const handleCalculationIssuesClick = () => {
    if (!showCalculationIssuesAction) return;
    clearCalculationIssuesCloseTimer();
    setCalculationIssuesOpen((open) => !open);
    announceToolbarMenuOpen('calculationIssues');
  };

  const handleCalculationIssuesPopoverClick = (event) => {
    const option =
      event.target && typeof event.target.closest === 'function'
        ? event.target.closest('.calculation-issues-option')
        : null;
    if (!option) return;
    const cellId = String(option.getAttribute('data-cell-id') || '').trim();
    closeCalculationIssues();
    if (typeof onOpenCalculationIssues === 'function') {
      onOpenCalculationIssues(cellId);
    }
  };

  const closeWorkbookPicker = () => {
    clearWorkbookPickerCloseTimer();
    setWorkbookPickerOpen(false);
  };

  const handleWorkbookPickerPopoverClick = (event) => {
    const option =
      event.target && typeof event.target.closest === 'function'
        ? event.target.closest('.workbook-picker-option')
        : null;
    if (!option) return;
    const workbookId = String(option.getAttribute('data-workbook-id') || '');
    closeWorkbookPicker();
    if (!workbookId) return;
    navigate(`/metacell/${workbookId}`);
  };

  const scheduleWorkbookPickerClose = () => {
    clearWorkbookPickerCloseTimer();
    workbookPickerCloseTimerRef.current = window.setTimeout(() => {
      workbookPickerCloseTimerRef.current = null;
      setWorkbookPickerOpen(false);
    }, 140);
  };

  const clearAIModePickerCloseTimer = () => {
    if (aiModePickerCloseTimerRef.current != null) {
      window.clearTimeout(aiModePickerCloseTimerRef.current);
      aiModePickerCloseTimerRef.current = null;
    }
  };

  const scheduleAIModePickerClose = () => {
    clearAIModePickerCloseTimer();
    aiModePickerCloseTimerRef.current = window.setTimeout(() => {
      aiModePickerCloseTimerRef.current = null;
      if (aiModeUi.pickerOpen) {
        onToggleAIModePicker();
      }
    }, 140);
  };

  const clearDisplayModePickerCloseTimer = () => {
    if (displayModePickerCloseTimerRef.current != null) {
      window.clearTimeout(displayModePickerCloseTimerRef.current);
      displayModePickerCloseTimerRef.current = null;
    }
  };

  const scheduleDisplayModePickerClose = () => {
    clearDisplayModePickerCloseTimer();
    displayModePickerCloseTimerRef.current = window.setTimeout(() => {
      displayModePickerCloseTimerRef.current = null;
      if (displayModeUi.pickerOpen) {
        onToggleDisplayModePicker();
      }
    }, 140);
  };

  const handleAIModePopoverClick = (event) => {
    const option =
      event.target && typeof event.target.closest === 'function'
        ? event.target.closest('.ai-mode-option')
        : null;
    if (!option) return;
    const mode = String(option.getAttribute('data-ai-mode') || '');
    if (!mode) return;
    onApplyAIMode(mode);
  };

  const handleDisplayModePopoverClick = (event) => {
    const option =
      event.target && typeof event.target.closest === 'function'
        ? event.target.closest('.display-mode-option')
        : null;
    if (!option) return;
    const mode = String(option.getAttribute('data-display-mode') || '');
    if (!mode) return;
    onApplyDisplayMode(mode);
  };

  useEffect(() => {
    if (!workbookPickerOpen) return undefined;
    let cancelled = false;
    setWorkbookPickerLoading(true);
    rpc('sheets.list')
      .then((items) => {
        if (cancelled) return;
        setWorkbookPickerItems(
          Array.isArray(items) ? items.filter(shouldShowWorkbookPickerItem) : [],
        );
      })
      .catch(() => {
        if (cancelled) return;
        setWorkbookPickerItems([]);
      })
      .finally(() => {
        if (cancelled) return;
        setWorkbookPickerLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workbookPickerOpen]);

  useEffect(() => {
    if (!showCalculationIssuesAction && calculationIssuesOpen) {
      closeCalculationIssues();
    }
  }, [showCalculationIssuesAction, calculationIssuesOpen]);

  useEffect(
    () => () => {
      clearAIModePickerCloseTimer();
      clearDisplayModePickerCloseTimer();
      clearWorkbookPickerCloseTimer();
      clearCalculationIssuesCloseTimer();
    },
    [],
  );

  useEffect(() => {
    const handleToolbarMenuOpen = (event) => {
      const source =
        event && event.detail && event.detail.source
          ? String(event.detail.source)
          : '';
      if (aiModeUi.pickerOpen && source !== 'aiMode') {
        onToggleAIModePicker();
      }
      if (displayModeUi.pickerOpen && source !== 'displayMode') {
        onToggleDisplayModePicker();
      }
      if (workbookPickerOpen && source !== 'workbookPicker') {
        closeWorkbookPicker();
      }
      if (calculationIssuesOpen && source !== 'calculationIssues') {
        closeCalculationIssues();
      }
    };
    window.addEventListener(TOOLBAR_MENU_OPEN_EVENT, handleToolbarMenuOpen);
    return () =>
      window.removeEventListener(TOOLBAR_MENU_OPEN_EVENT, handleToolbarMenuOpen);
  }, [
    aiModeUi.pickerOpen,
    displayModeUi.pickerOpen,
    workbookPickerOpen,
    calculationIssuesOpen,
    onToggleAIModePicker,
    onToggleDisplayModePicker,
  ]);

  useEffect(() => {
    if (
      !aiModeUi.pickerOpen &&
      !displayModeUi.pickerOpen &&
      !workbookPickerOpen &&
      !calculationIssuesOpen
    ) {
      return undefined;
    }
    const handlePointerDown = (event) => {
      const target = event.target;
      if (
        aiModeUi.pickerOpen &&
        aiModePickerRef.current &&
        !aiModePickerRef.current.contains(target)
      ) {
        onToggleAIModePicker();
      }
      if (
        displayModeUi.pickerOpen &&
        displayModePickerRef.current &&
        !displayModePickerRef.current.contains(target)
      ) {
        onToggleDisplayModePicker();
      }
      if (
        workbookPickerOpen &&
        workbookPickerRef.current &&
        !workbookPickerRef.current.contains(target)
      ) {
        closeWorkbookPicker();
      }
      if (
        calculationIssuesOpen &&
        calculationIssuesRef.current &&
        !calculationIssuesRef.current.contains(target)
      ) {
        closeCalculationIssues();
      }
    };
    const handleKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      if (calculationIssuesOpen) {
        closeCalculationIssues();
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [
    aiModeUi.pickerOpen,
    displayModeUi.pickerOpen,
    workbookPickerOpen,
    calculationIssuesOpen,
    onToggleAIModePicker,
    onToggleDisplayModePicker,
  ]);

  return (
    <div className="formula-bar-row formula-bar-row-main">
      {showBrandZone ? (
        <div className={getZoneClassName('brand')}>
          {showBrandZone ? (
            <div className="formula-cluster formula-cluster-brand">
              <div className="workbook-brand-group">
                {isVisible('home') ? (
                  <Link
                    className="formula-home-link"
                    to="/"
                    aria-label="Home"
                    data-testid="toolbar-home-link"
                  >
                    <MetaCellsLogo variant="toolbar" iconOnly decorative />
                  </Link>
                ) : null}
                {isVisible('workbookName') ? (
                  <div className="workbook-name-combo">
                    <input
                      id="workbook-name-input"
                      type="text"
                      data-testid="workbook-name-input"
                      value={workbookName}
                      onChange={(event) => setWorkbookName(event.target.value)}
                      onBlur={commitWorkbookRename}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          event.currentTarget.blur();
                        }
                        if (event.key === 'Escape') {
                          setWorkbookName(String(currentWorkbookName || ''));
                          event.currentTarget.blur();
                        }
                      }}
                      placeholder="Metacell name"
                      disabled={isRenaming}
                    />
                    <div
                      className="workbook-picker"
                      ref={workbookPickerRef}
                      onMouseEnter={() => {
                        clearWorkbookPickerCloseTimer();
                      }}
                      onMouseLeave={(event) => {
                        if (
                          !workbookPickerOpen ||
                          shouldIgnoreToolbarMouseLeave(event)
                        ) {
                          return;
                        }
                        scheduleWorkbookPickerClose();
                      }}
                    >
                      <button
                        id="workbook-picker-button"
                        type="button"
                        data-testid="workbook-picker-button"
                        className="workbook-picker-link"
                        aria-label="Select workbook"
                        title="Select workbook"
                        aria-haspopup="menu"
                        aria-expanded={workbookPickerOpen ? 'true' : 'false'}
                        onMouseDown={preventToolbarFocusSteal}
                        onClick={() => {
                          clearWorkbookPickerCloseTimer();
                          if (!workbookPickerOpen) {
                            announceToolbarMenuOpen('workbookPicker');
                          }
                          setWorkbookPickerOpen(!workbookPickerOpen);
                        }}
                      >
                        <LucideIcon size={14}>
                          <path d="M6 9l6 6 6-6" />
                        </LucideIcon>
                      </button>
                      <ToolbarDropdownPopover
                        id="workbook-picker-popover"
                        className="named-cell-jump-popover workbook-picker-popover"
                        hidden={!workbookPickerOpen}
                        onClick={handleWorkbookPickerPopoverClick}
                      >
                        {workbookPickerLoading ? (
                          <div className="named-cell-jump-empty workbook-picker-empty">
                            Loading...
                          </div>
                        ) : workbookPickerItems.length ? (
                          workbookPickerItems.map((item) => {
                            const workbookId = String((item && item._id) || '');
                            const workbookLabel = String(
                              (item && item.name) || workbookId || 'Untitled workbook',
                            );
                            return (
                              <ToolbarDropdownOption
                                key={workbookId}
                                className="named-cell-jump-option workbook-picker-option"
                                isActive={workbookId === String(ui.sheetDocumentId || '')}
                                data-workbook-id={workbookId}
                                onMouseDown={preventToolbarFocusSteal}
                              >
                                <span className="named-cell-jump-name">
                                  {workbookLabel}
                                </span>
                              </ToolbarDropdownOption>
                            );
                          })
                        ) : (
                          <div className="named-cell-jump-empty workbook-picker-empty">
                            No workbooks
                          </div>
                        )}
                      </ToolbarDropdownPopover>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
      <input
        id="attach-file-input"
        type="file"
        data-testid="attach-file-input"
        hidden
      />
      {showActionsZone ? (
        <div className={getZoneClassName('actions')}>
          <div className="formula-bar-main-tray">
            {showModesZone || showPrimaryActions ? (
              <div className="formula-bar-main-tray-primary">
                {showModesZone ? (
                  <div className="formula-cluster formula-cluster-modes">
                    <div
                      className="formula-icon-select"
                      style={{ display: isVisible('aiMode') ? undefined : 'none' }}
                    >
                      <div
                        className="ai-mode-picker"
                        ref={aiModePickerRef}
                        onMouseEnter={() => {
                          clearAIModePickerCloseTimer();
                        }}
                        onMouseLeave={(event) => {
                          if (
                            !aiModeUi.pickerOpen ||
                            shouldIgnoreToolbarMouseLeave(event)
                          ) {
                            return;
                          }
                          scheduleAIModePickerClose();
                        }}
                      >
                        <div>
                          <button
                            id="ai-mode"
                            type="button"
                            data-testid="ai-mode-button"
                            aria-label="AI mode"
                            title="AI mode"
                            aria-haspopup="menu"
                            aria-expanded={aiModeUi.pickerOpen ? 'true' : 'false'}
                            data-ai-mode-current={String(aiModeUi.mode || 'manual')}
                            onMouseDown={preventToolbarFocusSteal}
                            onClick={() => {
                              if (!aiModeUi.pickerOpen) {
                                announceToolbarMenuOpen('aiMode');
                              }
                              onToggleAIModePicker();
                            }}
                          >
                            <span className="toolbar-mode-icon" aria-hidden="true">
                              {aiModeUi.mode === 'auto' ? (
                                <LucideIcon size={16}>
                                  <path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6L12 3Z" />
                                  <path d="M19 14l.8 2.2L22 17l-2.2.8L19 20l-.8-2.2L16 17l2.2-.8L19 14Z" />
                                  <path d="M5 14l.8 2.2L8 17l-2.2.8L5 20l-.8-2.2L2 17l2.2-.8L5 14Z" />
                                </LucideIcon>
                              ) : (
                                <LucideIcon size={16}>
                                  <path d="M9 11V5a3 3 0 0 1 6 0v6" />
                                  <path d="M6 11h12" />
                                  <path d="M8 11v4a4 4 0 0 0 8 0v-4" />
                                  <path d="M12 19v2" />
                                </LucideIcon>
                              )}
                            </span>
                            <span className="toolbar-mode-label">
                              {aiModeUi.mode === 'auto' ? 'Automatic' : 'Manual'}
                            </span>
                          </button>
                          <ToolbarDropdownPopover
                            id="ai-mode-popover"
                            className="ai-mode-popover"
                            hidden={!aiModeUi.pickerOpen}
                            onClick={handleAIModePopoverClick}
                          >
                            <ToolbarDropdownOption
                              data-testid="ai-mode-option"
                              className="ai-mode-option"
                              isActive={aiModeUi.mode === 'auto'}
                              data-ai-mode="auto"
                            >
                              Auto AI
                            </ToolbarDropdownOption>
                            <ToolbarDropdownOption
                              data-testid="ai-mode-option"
                              className="ai-mode-option"
                              isActive={!aiModeUi.mode || aiModeUi.mode === 'manual'}
                              data-ai-mode="manual"
                            >
                              Manual AI
                            </ToolbarDropdownOption>
                          </ToolbarDropdownPopover>
                        </div>
                      </div>
                    </div>
                    <div
                      className="formula-icon-select"
                      style={{ display: isVisible('displayMode') ? undefined : 'none' }}
                    >
                      <div
                        className="display-mode-picker"
                        ref={displayModePickerRef}
                        onMouseEnter={() => {
                          clearDisplayModePickerCloseTimer();
                        }}
                        onMouseLeave={(event) => {
                          if (
                            !displayModeUi.pickerOpen ||
                            shouldIgnoreToolbarMouseLeave(event)
                          ) {
                            return;
                          }
                          scheduleDisplayModePickerClose();
                        }}
                      >
                        <div>
                          <button
                            id="display-mode"
                            type="button"
                            data-testid="display-mode-button"
                            aria-label="Display mode"
                            title="Display mode"
                            aria-haspopup="menu"
                            aria-expanded={displayModeUi.pickerOpen ? 'true' : 'false'}
                            data-display-mode-current={displayMode}
                            onMouseDown={preventToolbarFocusSteal}
                            onClick={() => {
                              if (!displayModeUi.pickerOpen) {
                                announceToolbarMenuOpen('displayMode');
                              }
                              onToggleDisplayModePicker();
                            }}
                          >
                            <span className="toolbar-mode-icon" aria-hidden="true">
                              {displayMode === 'formulas' ? (
                                <LucideIcon size={16}>
                                  <path d="M8 5h8" />
                                  <path d="M8 19h8" />
                                  <path d="M14 5 10 19" />
                                </LucideIcon>
                              ) : (
                                <LucideIcon size={16}>
                                  <path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6Z" />
                                  <circle cx="12" cy="12" r="2.5" />
                                </LucideIcon>
                              )}
                            </span>
                            <span className="toolbar-mode-label">
                              {displayMode === 'formulas' ? 'Formulas' : 'Values'}
                            </span>
                          </button>
                          <ToolbarDropdownPopover
                            id="display-mode-popover"
                            className="display-mode-popover"
                            hidden={!displayModeUi.pickerOpen}
                            onClick={handleDisplayModePopoverClick}
                          >
                            <ToolbarDropdownOption
                              data-testid="display-mode-option"
                              className="display-mode-option"
                              isActive={displayMode !== 'formulas'}
                              data-display-mode="values"
                            >
                              Values
                            </ToolbarDropdownOption>
                            <ToolbarDropdownOption
                              data-testid="display-mode-option"
                              className="display-mode-option"
                              isActive={displayMode === 'formulas'}
                              data-display-mode="formulas"
                            >
                              Formulas
                            </ToolbarDropdownOption>
                          </ToolbarDropdownPopover>
                        </div>
                      </div>
                    </div>
                    {isVisible('surfaceStatus') ? (
                      <span
                        className={`surface-status-indicator is-${surfaceStatus}`}
                        data-testid="surface-status"
                        data-surface-scope={surfaceScope}
                        data-surface-status={surfaceStatus}
                        data-surface-processing={surfaceStatus === 'processing' ? 'true' : 'false'}
                        title={
                          surfaceStatusDetail
                            ? `${surfaceScope}: ${surfaceStatusLabel} (${surfaceStatusDetail})`
                            : `${surfaceScope}: ${surfaceStatusLabel}`
                        }
                        aria-label={
                          surfaceStatusDetail
                            ? `${surfaceScope} ${surfaceStatusLabel} ${surfaceStatusDetail}`
                            : `${surfaceScope} ${surfaceStatusLabel}`
                        }
                      >
                        <span
                          className="surface-status-indicator-dot"
                          aria-hidden="true"
                        ></span>
                        <span className="surface-status-indicator-label">
                          {surfaceStatusLabel}
                        </span>
                      </span>
                    ) : null}
                  </div>
                ) : null}
                {showPrimaryActions ? (
                  <div className="formula-cluster formula-cluster-actions">
                    {isVisible('assistant') ? (
                      <AssistantToolbarButton onClick={onToggleAssistantPanel} />
                    ) : null}
                    {isVisible('cellInspector') &&
                    typeof onToggleCellInspector === 'function' ? (
                      <CellInspectorToolbarButton
                        isOpen={isCellInspectorOpen}
                        onClick={onToggleCellInspector}
                      />
                    ) : null}
                    {typeof onOpenApprovals === 'function' ? (
                      <ApprovalsToolbarButton
                        count={approvalsCount}
                        onClick={onOpenApprovals}
                        pulseKey={approvalsPulseKey}
                      />
                    ) : null}
                    {showInlineHelp ? (
                      <button
                        type="button"
                        className="help-button"
                        data-testid="help-button"
                        onClick={onOpenHelp}
                      >
                        ?
                      </button>
                    ) : null}
                    {showLocalSettingsAction ? (
                      <SettingsToolbarButton onClick={() => navigate('/settings')} />
                    ) : null}
                    {isAccountMenuVisible ? (
                      <AccountDropdown
                        className="workbook-account-dropdown"
                        triggerClassName="workbook-account-trigger"
                        popoverClassName="workbook-account-popover"
                        avatarClassName="workbook-account-avatar"
                        triggerIconClassName="workbook-account-trigger-icon"
                        menuCopyClassName="workbook-account-menu-copy"
                        nameClassName="workbook-account-name"
                        emailClassName="workbook-account-email"
                        menuItems={accountMenuItems}
                      />
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}
            {showUpdateAction || showRetryAction || showCalculationIssuesAction ? (
              <div className="formula-bar-main-tray-secondary">
                {showCalculationIssuesAction ? (
                  <div
                    ref={calculationIssuesRef}
                    className={`calculation-issues-dropdown${
                      calculationIssuesOpen ? ' is-open' : ''
                    }`}
                    onMouseLeave={scheduleCalculationIssuesClose}
                    onMouseEnter={clearCalculationIssuesCloseTimer}
                  >
                    <button
                      id="calculation-issues"
                      type="button"
                      data-testid="calculation-issues-button"
                      onClick={handleCalculationIssuesClick}
                      aria-expanded={calculationIssuesOpen ? 'true' : 'false'}
                      aria-controls="calculation-issues-popover"
                      title="Show calculation issues"
                    >
                      {calculationIssueCount === 1
                        ? '1 cell needs attention'
                        : `${calculationIssueCount} cells need attention`}
                    </button>
                    <ToolbarDropdownPopover
                      id="calculation-issues-popover"
                      className="calculation-issues-popover"
                      hidden={!calculationIssuesOpen}
                      onMouseDown={preventToolbarFocusSteal}
                      onClick={handleCalculationIssuesPopoverClick}
                    >
                      <div className="calculation-issues-popover-header">
                        <span>
                          {calculationIssueCount === 1
                            ? '1 cell needs attention'
                            : `${calculationIssueCount} cells need attention`}
                        </span>
                        <button
                          type="button"
                          className="calculation-issues-close"
                          aria-label="Close calculation issues"
                          title="Close"
                          onMouseDown={handleCalculationIssuesClosePointer}
                          onClick={handleCalculationIssuesCloseClick}
                        >
                          <LucideIcon size={14}>
                            <path d="M18 6 6 18" />
                            <path d="m6 6 12 12" />
                          </LucideIcon>
                        </button>
                      </div>
                      {calculationIssues.length ? (
                        <div className="calculation-issues-list">
                          {calculationIssues.map((issue) => {
                            const cellId = String(issue.cellId || '').toUpperCase();
                            const title = String(issue.title || 'Calculation issue');
                            const detail = String(issue.detail || '');
                            return (
                              <button
                                key={cellId || title}
                                type="button"
                                className="calculation-issues-option"
                                data-cell-id={cellId}
                              >
                                <span className="calculation-issues-option-cell">
                                  {cellId}
                                </span>
                                <span className="calculation-issues-option-copy">
                                  <span className="calculation-issues-option-title">
                                    {title}
                                  </span>
                                  {detail ? (
                                    <span className="calculation-issues-option-detail">
                                      {detail}
                                    </span>
                                  ) : null}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="calculation-issues-empty">No visible issues</div>
                      )}
                    </ToolbarDropdownPopover>
                  </div>
                ) : null}
                {showRetryAction ? (
                  <button
                    id="retry-stuck-cells"
                    type="button"
                    data-testid="retry-stuck-cells-button"
                    onClick={onRetryStuckCells}
                    disabled={retryActive}
                    className={retryActive ? 'is-loading' : ''}
                    aria-busy={retryActive ? 'true' : 'false'}
                    title="Retry recoverable calculation issues"
                  >
                    <span className="retry-stuck-cells-label">{retryLabel}</span>
                    <span
                      className="retry-stuck-cells-progress"
                      aria-hidden="true"
                    >
                      <span
                        className="retry-stuck-cells-progress-fill"
                        style={{ width: `${retryProgress}%` }}
                      />
                    </span>
                  </button>
                ) : null}
                {showUpdateAction ? (
                  <button
                    id="update-ai"
                    type="button"
                    data-testid="update-ai-button"
                    onClick={onUpdateAI}
                    disabled={aiModeUi.updateButtonDisabled === true}
                    className={aiModeUi.updateButtonLoading ? 'is-loading' : ''}
                    aria-busy={aiModeUi.updateButtonLoading ? 'true' : 'false'}
                    style={{
                      display:
                        aiModeUi.showUpdateButton === false ? 'none' : undefined,
                    }}
                  >
                    {aiModeUi.updateButtonLoading ? 'Updating...' : 'Update'}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function SheetFormulaBarGridInputRow({
  workbookUiState,
  onToggleNamedCellJumpPicker,
  onNavigateToNamedCell,
}) {
  const namedCellJumpRef = useRef(null);
  const ui =
    workbookUiState && typeof workbookUiState === 'object'
      ? workbookUiState
      : {};
  const toolbarSurface = getWorkbookToolbarSurface(ui);
  const toolbarUi =
    ui.toolbarUi && typeof ui.toolbarUi === 'object' ? ui.toolbarUi : {};
  const namedCellJumpUi =
    toolbarUi.namedCellJumpUi && typeof toolbarUi.namedCellJumpUi === 'object'
      ? toolbarUi.namedCellJumpUi
      : ui.namedCellJumpUi && typeof ui.namedCellJumpUi === 'object'
        ? ui.namedCellJumpUi
        : {};
  const formulaBarUi =
    toolbarUi.formulaBarUi && typeof toolbarUi.formulaBarUi === 'object'
      ? toolbarUi.formulaBarUi
      : ui.formulaBarUi && typeof ui.formulaBarUi === 'object'
        ? ui.formulaBarUi
        : {};
  const showAddressZone = isWorkbookToolbarControlVisible(
    'main',
    'namedCellInput',
    toolbarSurface,
  );
  const showEditorZone = isWorkbookToolbarControlVisible(
    'main',
    'formulaInput',
    toolbarSurface,
  );
  const showCalcProgress = isWorkbookToolbarControlVisible(
    'main',
    'calcProgress',
    toolbarSurface,
  );

  const handleNamedCellJumpPopoverClick = (event) => {
    const option =
      event.target && typeof event.target.closest === 'function'
        ? event.target.closest('.named-cell-jump-option')
        : null;
    if (!option) return;
    const name = String(option.getAttribute('data-name') || '');
    if (!name) return;
    onNavigateToNamedCell(name);
  };

  useEffect(() => {
    if (!namedCellJumpUi.pickerOpen) return undefined;
    const handleToolbarMenuOpen = (event) => {
      const source =
        event && event.detail && event.detail.source
          ? String(event.detail.source)
          : '';
      if (source !== 'namedCellJump') {
        onToggleNamedCellJumpPicker();
      }
    };
    window.addEventListener(TOOLBAR_MENU_OPEN_EVENT, handleToolbarMenuOpen);
    return () =>
      window.removeEventListener(TOOLBAR_MENU_OPEN_EVENT, handleToolbarMenuOpen);
  }, [namedCellJumpUi.pickerOpen, onToggleNamedCellJumpPicker]);

  useEffect(() => {
    if (!namedCellJumpUi.pickerOpen) return undefined;
    const handlePointerDown = (event) => {
      const target = event.target;
      if (
        namedCellJumpRef.current &&
        !namedCellJumpRef.current.contains(target)
      ) {
        onToggleNamedCellJumpPicker();
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    return () => window.removeEventListener('mousedown', handlePointerDown);
  }, [namedCellJumpUi.pickerOpen, onToggleNamedCellJumpPicker]);

  if (!showAddressZone && !showEditorZone) {
    return null;
  }

  return (
    <div className="formula-bar-row formula-bar-row-grid-input">
      {showAddressZone ? (
        <div className="formula-cluster formula-cluster-address">
          <div className="cell-name-combo">
            <input
              id="cell-name-input"
              type="text"
              data-testid="named-cell-input"
              placeholder="A1 or @name"
              defaultValue={String(ui.activeInputId || '')}
            />
            <div
              className="named-cell-jump-picker"
              ref={namedCellJumpRef}
              onMouseLeave={(event) => {
                if (
                  !namedCellJumpUi.pickerOpen ||
                  shouldIgnoreToolbarMouseLeave(event)
                ) {
                  return;
                }
                onToggleNamedCellJumpPicker();
              }}
            >
              <button
                id="named-cell-jump"
                type="button"
                data-testid="named-cell-jump-button"
                aria-label="Jump to named cell"
                title="Jump to named cell"
                aria-haspopup="menu"
                aria-expanded={namedCellJumpUi.pickerOpen ? 'true' : 'false'}
                disabled={namedCellJumpUi.disabled === true}
                onMouseDown={preventToolbarFocusSteal}
                onClick={() => {
                  if (!namedCellJumpUi.pickerOpen) {
                    announceToolbarMenuOpen('namedCellJump');
                  }
                  onToggleNamedCellJumpPicker();
                }}
              >
                <LucideIcon size={14}>
                  <path d="M6 9l6 6 6-6" />
                </LucideIcon>
              </button>
              <ToolbarDropdownPopover
                id="named-cell-jump-popover"
                className="named-cell-jump-popover"
                hidden={!namedCellJumpUi.pickerOpen}
                onClick={handleNamedCellJumpPopoverClick}
              >
                {Array.isArray(namedCellJumpUi.items) &&
                namedCellJumpUi.items.length ? (
                  namedCellJumpUi.items.map((item, index) => {
                    const location =
                      item.cellId ||
                      (item.startCellId && item.endCellId
                        ? `${item.startCellId}:${item.endCellId}`
                        : '');
                    return (
                      <ToolbarDropdownOption
                        key={`${item.name}:${item.sheetId}:${location}:${index}`}
                        data-testid="named-cell-jump-option"
                        className="named-cell-jump-option"
                        isActive={namedCellJumpUi.activeIndex === index}
                        data-name={item.name}
                        data-sheet-id={String(item.sheetId || '')}
                        data-location={String(location || '')}
                        data-index={index}
                      >
                        <span className="named-cell-jump-name">{item.name}</span>
                        <span className="named-cell-jump-location">
                          {item.sheetName}
                          {'!'}
                          {location}
                        </span>
                      </ToolbarDropdownOption>
                    );
                  })
                ) : (
                  <span className="named-cell-jump-empty">No named cells</span>
                )}
              </ToolbarDropdownPopover>
            </div>
          </div>
        </div>
      ) : null}
      {showEditorZone ? (
        <div className="formula-cluster formula-cluster-editor">
          <div className="formula-input-combo">
            <span className="formula-input-prefix" aria-hidden="true">
              Fx
            </span>
            <div
              className="mention-token-input-mirror formula-input-mention-mirror"
              aria-hidden="true"
            />
            <input
              id="formula-input"
              type="text"
              data-testid="formula-input"
              placeholder={
                formulaBarUi.locked === true
                  ? 'locked cell or region'
                  : 'edit active cell formula/value'
              }
              defaultValue={String(ui.formulaValue || '')}
              readOnly={formulaBarUi.locked === true}
              aria-readonly={formulaBarUi.locked === true ? 'true' : 'false'}
              title={
                formulaBarUi.locked === true
                  ? 'Locked cells cannot be changed'
                  : undefined
              }
            />
          </div>
          {showCalcProgress ? (
            <span
              id="calc-progress"
              data-testid="calc-progress"
              className="calc-progress"
              aria-live="polite"
            ></span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
