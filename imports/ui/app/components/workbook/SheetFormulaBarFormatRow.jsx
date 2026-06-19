import { t } from "../../../i18n/index.js";
import { useEffect, useRef, useState } from 'react';
import { LucideIcon } from '../icons/LucideIcon.jsx';
import { ToolbarDropdownOption, ToolbarDropdownPopover } from './ToolbarDropdownMenu.jsx';
import { getFontFamilyLabel, getFormatLabel } from './WorkbookLabels.js';
const TOOLBAR_MENU_OPEN_EVENT = 'metacells:toolbar-menu-open';
function preventToolbarFocusSteal(event) {
  event.preventDefault();
}
function announceToolbarMenuOpen(source) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') {
    return;
  }
  window.dispatchEvent(new CustomEvent(TOOLBAR_MENU_OPEN_EVENT, {
    detail: {
      source: String(source || '')
    }
  }));
}
function shouldIgnoreToolbarMouseLeave(event) {
  const nextTarget = event.relatedTarget;
  return !!(nextTarget && event.currentTarget && typeof event.currentTarget.contains === 'function' && event.currentTarget.contains(nextTarget));
}
const STANDARD_BG_COLORS = [['#fff7cc', 'Soft yellow'], ['#e6f4f1', 'Mint'], ['#dce9ff', 'Blue'], ['#fde2e4', 'Rose'], ['#f1e7ff', 'Lavender'], ['#f4f1ea', 'Sand'], ['#ffd9b8', 'Peach'], ['#d9f0d2', 'Green'], ['#d7ebff', 'Sky']];
const BORDER_PRESETS = [['none', <><rect x="5" y="5" width="14" height="14" rx="1.5" /><path d="M7 17L17 7" /></>], ['all', <><rect x="5" y="5" width="14" height="14" rx="1.5" /><path d="M12 5v14" /><path d="M5 12h14" /></>], ['outer', <rect x="5" y="5" width="14" height="14" rx="1.5" />], ['inner', <><rect x="5" y="5" width="14" height="14" rx="1.5" opacity="0.28" /><path d="M12 5v14" /><path d="M5 12h14" /></>], ['top', <><path d="M5 7h14" /><rect x="5" y="5" width="14" height="14" rx="1.5" opacity="0.18" /></>], ['bottom', <><path d="M5 17h14" /><rect x="5" y="5" width="14" height="14" rx="1.5" opacity="0.18" /></>], ['left', <><path d="M7 5v14" /><rect x="5" y="5" width="14" height="14" rx="1.5" opacity="0.18" /></>], ['right', <><path d="M17 5v14" /><rect x="5" y="5" width="14" height="14" rx="1.5" opacity="0.18" /></>]];
const AI_RESULT_MODE_OPTIONS = [{
  mode: 'none',
  label: 'None',
  description: 'Regular text, no AI result',
  shortcut: 'Cmd+1'
}, {
  mode: 'value',
  label: 'Value',
  description: 'AI returns a plain value',
  shortcut: 'Cmd+2'
}, {
  mode: 'list',
  label: 'List',
  description: 'AI returns a list',
  shortcut: 'Cmd+3'
}, {
  mode: 'table',
  label: 'Table',
  description: 'AI returns a table',
  shortcut: 'Cmd+4'
}];
const CELL_RECORDING_OPTIONS = [{
  mode: 'video_camera',
  labelKey: 'toolbar.recordVideo',
  menuLabelKey: 'toolbar.recordVideoMenu',
  icon: 'video'
}, {
  mode: 'image_camera',
  labelKey: 'toolbar.captureImageFromCamera',
  menuLabelKey: 'toolbar.captureImageFromCameraMenu',
  icon: 'camera'
}, {
  mode: 'video_screen',
  labelKey: 'toolbar.recordScreen',
  menuLabelKey: 'toolbar.recordScreenMenu',
  icon: 'screen'
}, {
  mode: 'image_screen',
  labelKey: 'toolbar.captureFullscreenScreenshot',
  menuLabelKey: 'toolbar.captureFullscreenScreenshotMenu',
  icon: 'screenshot'
}, {
  mode: 'voice_audio',
  labelKey: 'toolbar.recordVoice',
  icon: 'mic'
}, {
  mode: 'voice_transcribe',
  labelKey: 'toolbar.transcribeVoice',
  icon: 'transcribe'
}];
function getCellRecordingModeLabel(mode) {
  const option = CELL_RECORDING_OPTIONS.find(item => item.mode === String(mode || ''));
  return option ? t(option.labelKey) : t("toolbar.recordIntoCell");
}
function renderCellRecordingOptionIcon(icon) {
  if (icon === 'camera') {
    return <>
        <path d="M5 7h3l1.3-2h5.4L16 7h3v12H5z" />
        <circle cx="12" cy="13" r="3.5" />
      </>;
  }
  if (icon === 'screen') {
    return <>
        <rect x="4" y="5" width="16" height="12" rx="2" />
        <path d="M8 21h8" />
        <path d="M12 17v4" />
      </>;
  }
  if (icon === 'screenshot') {
    return <>
        <path d="M7 3H5a2 2 0 0 0-2 2v2" />
        <path d="M17 3h2a2 2 0 0 1 2 2v2" />
        <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
        <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
        <rect x="7" y="8" width="10" height="8" rx="1.5" />
      </>;
  }
  if (icon === 'mic') {
    return <>
        <path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z" />
        <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
        <path d="M12 19v3" />
      </>;
  }
  if (icon === 'transcribe') {
    return <>
        <path d="M12 3a3 3 0 0 0-3 3v4a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z" />
        <path d="M5 10a7 7 0 0 0 14 0" />
        <path d="M8 21h8" />
        <path d="M12 17v4" />
        <path d="M17 17h4" />
        <path d="M17 21h3" />
      </>;
  }
  return <>
      <path d="m16 13 5.2 3V8L16 11" />
      <rect x="3" y="6" width="13" height="12" rx="2" />
    </>;
}
function renderCellFormatButtonContent(format) {
  if (String(format || 'text') !== 'text') {
    return getFormatLabel(format);
  }
  return <span className="cell-format-button-icon" aria-hidden="true">{t("toolbar.numberFormat")}</span>;
}
function isIconOnlyCellFormat(format) {
  return String(format || 'text') === 'text';
}
export function SheetFormulaBarFormatRow({
  workbookUiState,
  bgColorCustomValue,
  setBgColorCustomValue,
  onAttachFileClick,
  onUndo,
  onRedo,
  onPaintFormat,
  onPrint,
  onToggleCellFormatPicker,
  onApplyCellFormat,
  onAdjustDecimalPlaces,
  onApplyCellAlign,
  onToggleCellBordersPicker,
  onApplyCellBordersPreset,
  onToggleBgColorPicker,
  onApplyCellBgColor,
  onAdjustFontSize,
  onToggleCellFontFamilyPicker,
  onApplyCellFontFamily,
  onToggleCellWrap,
  onToggleCellBold,
  onToggleCellItalic,
  onToggleSelectionLock,
  onToggleFormulaTrackerPanel,
  onApplyAIResultMode,
  onApplyAttachmentProviderSelection,
  onApplyAttachmentModelSelection,
  onHandleRegionRecording,
  onDownloadRegionRecording,
  onStartCellRecording,
  onStopCellRecording,
  onCaptureCellRecordingImage,
  onCancelCellRecording
}) {
  const [aiResultMenuOpen, setAiResultMenuOpen] = useState(false);
  const [attachmentProviderMenuOpen, setAttachmentProviderMenuOpen] = useState(false);
  const [cellRecordingMenuOpen, setCellRecordingMenuOpen] = useState(false);
  const aiResultMenuRef = useRef(null);
  const attachmentProviderMenuRef = useRef(null);
  const cellRecordingMenuRef = useRef(null);
  const cellFormatCloseTimerRef = useRef(null);
  const cellFontFamilyCloseTimerRef = useRef(null);
  const toolbarUi = workbookUiState && workbookUiState.toolbarUi && typeof workbookUiState.toolbarUi === 'object' ? workbookUiState.toolbarUi : {};
  const formulaBarUi = toolbarUi.formulaBarUi && typeof toolbarUi.formulaBarUi === 'object' ? toolbarUi.formulaBarUi : workbookUiState && workbookUiState.formulaBarUi && typeof workbookUiState.formulaBarUi === 'object' ? workbookUiState.formulaBarUi : {};
  const attachmentProviderUi = formulaBarUi.attachmentProviderUi && typeof formulaBarUi.attachmentProviderUi === 'object' ? formulaBarUi.attachmentProviderUi : {};
  const cellRecordingUi = formulaBarUi.cellRecordingUi && typeof formulaBarUi.cellRecordingUi === 'object' ? formulaBarUi.cellRecordingUi : {};
  const attachmentProviderName = String(attachmentProviderUi.currentProviderName || 'Provider').trim();
  const attachmentButtonLabel = attachmentProviderUi.label ? `${attachmentProviderUi.label}: ${attachmentProviderName}` : attachmentProviderName;
  const handleCellFormatPopoverClick = event => {
    const option = event.target && typeof event.target.closest === 'function' ? event.target.closest('.cell-format-option') : null;
    if (!option) return;
    const format = String(option.getAttribute('data-format') || '');
    if (!format) return;
    onApplyCellFormat(format);
  };
  const handleCellAlignGroupClick = event => {
    const button = event.target && typeof event.target.closest === 'function' ? event.target.closest('.cell-align-button') : null;
    if (!button) return;
    onApplyCellAlign(String(button.getAttribute('data-align') || 'left'));
  };
  const handleCellBordersPopoverClick = event => {
    const option = event.target && typeof event.target.closest === 'function' ? event.target.closest('.cell-borders-option') : null;
    if (!option) return;
    onApplyCellBordersPreset(String(option.getAttribute('data-preset') || 'none'));
  };
  const handleBgColorPopoverClick = event => {
    const chip = event.target && typeof event.target.closest === 'function' ? event.target.closest('.cell-bg-color-chip') : null;
    if (!chip) return;
    const color = chip.getAttribute('data-color');
    if (color == null) return;
    onApplyCellBgColor(color);
  };
  const handleCellFontFamilyPopoverClick = event => {
    const option = event.target && typeof event.target.closest === 'function' ? event.target.closest('.cell-font-family-option') : null;
    if (!option) return;
    onApplyCellFontFamily(String(option.getAttribute('data-font-family') || 'default'));
  };
  const handleAiResultPopoverClick = event => {
    const option = event.target && typeof event.target.closest === 'function' ? event.target.closest('.toolbar-ai-result-option') : null;
    if (!option) return;
    const mode = String(option.getAttribute('data-ai-result-mode') || '');
    if (!mode) return;
    onApplyAIResultMode(mode);
    setAiResultMenuOpen(false);
  };
  const handleAttachmentProviderPopoverClick = event => {
    const option = event.target && typeof event.target.closest === 'function' ? event.target.closest('.toolbar-provider-option') : null;
    if (!option) return;
    const providerId = option.getAttribute('data-provider-id');
    onApplyAttachmentProviderSelection(providerId == null ? undefined : providerId);
  };
  const handleCellRecordingPopoverClick = event => {
    const option = event.target && typeof event.target.closest === 'function' ? event.target.closest('.toolbar-cell-recording-option') : null;
    if (!option) return;
    const mode = String(option.getAttribute('data-recording-mode') || '');
    if (!mode) return;
    setCellRecordingMenuOpen(false);
    onStartCellRecording(mode);
  };
  const clearCellFormatCloseTimer = () => {
    if (cellFormatCloseTimerRef.current != null) {
      window.clearTimeout(cellFormatCloseTimerRef.current);
      cellFormatCloseTimerRef.current = null;
    }
  };
  const scheduleCellFormatClose = () => {
    clearCellFormatCloseTimer();
    cellFormatCloseTimerRef.current = window.setTimeout(() => {
      cellFormatCloseTimerRef.current = null;
      if (formulaBarUi.formatPickerOpen) {
        onToggleCellFormatPicker();
      }
    }, 140);
  };
  const clearCellFontFamilyCloseTimer = () => {
    if (cellFontFamilyCloseTimerRef.current != null) {
      window.clearTimeout(cellFontFamilyCloseTimerRef.current);
      cellFontFamilyCloseTimerRef.current = null;
    }
  };
  const scheduleCellFontFamilyClose = () => {
    clearCellFontFamilyCloseTimer();
    cellFontFamilyCloseTimerRef.current = window.setTimeout(() => {
      cellFontFamilyCloseTimerRef.current = null;
      if (formulaBarUi.fontFamilyPickerOpen) {
        onToggleCellFontFamilyPicker();
      }
    }, 140);
  };
  useEffect(() => {
    if (!aiResultMenuOpen) return undefined;
    const handlePointerDown = event => {
      if (aiResultMenuRef.current && !aiResultMenuRef.current.contains(event.target)) {
        setAiResultMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    return () => window.removeEventListener('mousedown', handlePointerDown);
  }, [aiResultMenuOpen]);
  useEffect(() => {
    if (!attachmentProviderMenuOpen) return undefined;
    const handlePointerDown = event => {
      if (attachmentProviderMenuRef.current && !attachmentProviderMenuRef.current.contains(event.target)) {
        setAttachmentProviderMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    return () => window.removeEventListener('mousedown', handlePointerDown);
  }, [attachmentProviderMenuOpen]);
  useEffect(() => {
    if (!cellRecordingMenuOpen) return undefined;
    const handlePointerDown = event => {
      if (cellRecordingMenuRef.current && !cellRecordingMenuRef.current.contains(event.target)) {
        setCellRecordingMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    return () => window.removeEventListener('mousedown', handlePointerDown);
  }, [cellRecordingMenuOpen]);
  useEffect(() => () => {
    clearCellFormatCloseTimer();
    clearCellFontFamilyCloseTimer();
  }, []);
  useEffect(() => {
    const handleToolbarMenuOpen = event => {
      const source = event && event.detail && event.detail.source ? String(event.detail.source) : '';
      if (aiResultMenuOpen && source !== 'aiResult') {
        setAiResultMenuOpen(false);
      }
      if (attachmentProviderMenuOpen && source !== 'attachmentProvider') {
        setAttachmentProviderMenuOpen(false);
      }
      if (cellRecordingMenuOpen && source !== 'cellRecording') {
        setCellRecordingMenuOpen(false);
      }
    };
    window.addEventListener(TOOLBAR_MENU_OPEN_EVENT, handleToolbarMenuOpen);
    return () => window.removeEventListener(TOOLBAR_MENU_OPEN_EVENT, handleToolbarMenuOpen);
  }, [aiResultMenuOpen, attachmentProviderMenuOpen, cellRecordingMenuOpen]);
  return <div className="formula-bar-row formula-bar-row-format">
      <div className="formula-cluster formula-cluster-format">
        <button id="undo-action" type="button" data-testid="toolbar-undo-button" aria-label={t("action.undo")} title={t("action.undo")} onClick={onUndo}>
          <LucideIcon size={18}>
            <path d="m9 14-5-5 5-5" />
            <path d="M4 9h11a4 4 0 1 1 0 8h-1" />
          </LucideIcon>
        </button>
        <button id="redo-action" type="button" data-testid="toolbar-redo-button" aria-label={t("action.redo")} title={t("action.redo")} onClick={onRedo}>
          <LucideIcon size={18}>
            <path d="m15 14 5-5-5-5" />
            <path d="M20 9H9a4 4 0 1 0 0 8h1" />
          </LucideIcon>
        </button>
        <button id="paint-format-action" type="button" data-testid="toolbar-paint-format-button" aria-label={t("action.paintFormat")} title={t("action.paintFormat")} disabled={formulaBarUi.disabled === true} onClick={onPaintFormat}>
          <LucideIcon size={18}>
            <path d="m14 4 6 6" />
            <path d="m17 7-8.5 8.5" />
            <path d="M7 17H4v3h3l8.5-8.5-3-3Z" />
          </LucideIcon>
        </button>
        <button id="print-action" type="button" data-testid="toolbar-print-button" aria-label={t("action.print")} title={t("action.print")} onClick={onPrint}>
          <LucideIcon size={18}>
            <path d="M6 9V4h12v5" />
            <rect x="4" y="9" width="16" height="8" rx="2" />
            <path d="M7 14h10v6H7z" />
            <path d="M16 11h.01" />
          </LucideIcon>
        </button>
      </div>
      <div className="formula-cluster formula-cluster-format">
        <div className="formula-icon-select">
          <div className="cell-format-picker" onMouseEnter={() => {
          clearCellFormatCloseTimer();
        }} onMouseLeave={event => {
          if (!formulaBarUi.formatPickerOpen || shouldIgnoreToolbarMouseLeave(event)) {
            return;
          }
          scheduleCellFormatClose();
        }}>
            <button id="cell-format" type="button" data-testid="cell-format-button" className={isIconOnlyCellFormat(formulaBarUi.currentFormat) ? 'cell-format-button-icon-only' : ''} aria-label={t("action.cellFormat")} title={t("action.cellFormat")} aria-haspopup="dialog" aria-expanded={formulaBarUi.formatPickerOpen ? 'true' : 'false'} disabled={formulaBarUi.disabled === true} onMouseDown={preventToolbarFocusSteal} onClick={() => {
            clearCellFormatCloseTimer();
            onToggleCellFormatPicker();
          }}>
              {renderCellFormatButtonContent(formulaBarUi.currentFormat)}
            </button>
            <ToolbarDropdownPopover id="cell-format-popover" className="cell-format-popover" hidden={!formulaBarUi.formatPickerOpen} onClick={handleCellFormatPopoverClick}>
              {['text', 'number', 'number_0', 'number_2', 'percent', 'percent_2', 'date', 'time', 'datetime', 'currency_usd', 'currency_eur', 'currency_gbp'].map(format => <ToolbarDropdownOption key={format} data-testid="cell-format-option" className="cell-format-option" isActive={formulaBarUi.currentFormat === format} data-format={format}>
                  {getFormatLabel(format)}
                </ToolbarDropdownOption>)}
            </ToolbarDropdownPopover>
          </div>
        </div>
        <button id="cell-decimals-decrease" type="button" data-testid="cell-decimals-decrease-button" aria-label={t("action.decreaseDecimals")} title={t("action.decreaseDecimals")} disabled={formulaBarUi.decimalsDisabled === true} onClick={() => onAdjustDecimalPlaces(-1)}>
          <LucideIcon size={16}>
            <path d="M4.5 8h8" />
            <path d="M4.5 16h5" />
            <path d="M13.5 9.5v7" />
            <path d="M16.5 12.5v4" />
            <path d="M19 14.5h-5" />
          </LucideIcon>
        </button>
        <button id="cell-decimals-increase" type="button" data-testid="cell-decimals-increase-button" aria-label={t("action.increaseDecimals")} title={t("action.increaseDecimals")} disabled={formulaBarUi.decimalsDisabled === true} onClick={() => onAdjustDecimalPlaces(1)}>
          <LucideIcon size={16}>
            <path d="M4.5 8h8" />
            <path d="M4.5 16h5" />
            <path d="M13.5 9.5v7" />
            <path d="M16.5 12.5v4" />
            <path d="M19 14.5h-5" />
            <path d="M16.5 17.5v-6" />
          </LucideIcon>
        </button>
      </div>
      <div className="formula-cluster formula-cluster-format">
        <div className="formula-icon-select">
          <div id="cell-align" className="cell-align-group" role="group" aria-label={t("toolbar.cellAlign")} onClick={handleCellAlignGroupClick}>
            {['left', 'center', 'right'].map(align => <button key={align} type="button" data-testid="cell-align-button" className={`cell-align-button${formulaBarUi.align === align ? ' is-active' : ''}`} data-align={align} aria-label={`Align ${align}`} title={`Align ${align}`}>
                <LucideIcon size={16}>
                  <path d="M5 7h14" />
                  <path d={align === 'left' ? 'M5 12h10' : align === 'center' ? 'M7 12h10' : 'M9 12h10'} />
                  <path d="M5 17h14" />
                </LucideIcon>
              </button>)}
          </div>
        </div>
        <div className="formula-icon-select">
          <div className="cell-borders-picker">
            <div>
            <button id="cell-borders" type="button" data-testid="cell-borders-button" aria-label={t("action.cellBorders")} title={t("action.cellBorders")} aria-haspopup="menu" aria-expanded={formulaBarUi.bordersPickerOpen ? 'true' : 'false'} disabled={formulaBarUi.disabled === true} data-border-preset={String(formulaBarUi.bordersPreset || 'none')} onMouseDown={preventToolbarFocusSteal} onClick={onToggleCellBordersPicker}>
              <LucideIcon size={18}>
                <rect x="5" y="5" width="14" height="14" rx="1.5" />
                <path d="M12 5v14" />
                <path d="M5 12h14" />
              </LucideIcon>
            </button>
            <div id="cell-borders-popover" className="cell-borders-popover" hidden={!formulaBarUi.bordersPickerOpen} onClick={handleCellBordersPopoverClick}>
              {BORDER_PRESETS.map(([preset, icon]) => <button key={preset} type="button" data-testid="cell-borders-option" className={`cell-borders-option${String(formulaBarUi.bordersPreset || 'none') === preset ? ' is-active' : ''}`} data-preset={preset} aria-label={`${preset} border`} title={`${preset} border`}>
                  <LucideIcon size={16}>{icon}</LucideIcon>
                </button>)}
            </div>
            </div>
          </div>
        </div>
      </div>
      <div className="formula-cluster formula-cluster-format">
        <div className="formula-icon-select">
          <div className="cell-bg-color-picker">
            <div>
            <button id="cell-bg-color" type="button" data-testid="cell-bg-color-button" aria-label={t("action.cellBackgroundColor")} title={t("action.cellBackgroundColor")} aria-haspopup="dialog" aria-expanded={formulaBarUi.bgColorPickerOpen ? 'true' : 'false'} disabled={formulaBarUi.disabled === true} data-has-color={formulaBarUi.backgroundColor ? 'true' : 'false'} onMouseDown={preventToolbarFocusSteal} onClick={onToggleBgColorPicker}>
              <span id="cell-bg-color-swatch" className="cell-bg-color-swatch" aria-hidden="true" style={{
                backgroundColor: formulaBarUi.backgroundColor || 'transparent'
              }}></span>
            </button>
            <div id="cell-bg-color-popover" className="cell-bg-color-popover" hidden={!formulaBarUi.bgColorPickerOpen} onClick={handleBgColorPopoverClick}>
              <div className="cell-bg-color-section">
                <span className="cell-bg-color-heading">{t("toolbar.standard")}</span>
                <div className="cell-bg-color-grid">
                  <button type="button" data-testid="cell-bg-color-option" className={`cell-bg-color-chip is-none${!formulaBarUi.backgroundColor ? ' is-active' : ''}`} data-color="" title={t("toolbar.noFill")}>
                    <span className="cell-bg-color-chip-label">{t("toolbar.none")}</span>
                  </button>
                  {STANDARD_BG_COLORS.map(([color, title]) => <button key={color} type="button" data-testid="cell-bg-color-option" className={`cell-bg-color-chip${formulaBarUi.backgroundColor === color ? ' is-active' : ''}`} data-color={color} title={title} style={{
                    '--chip-color': color
                  }}></button>)}
                </div>
              </div>
              <div className="cell-bg-color-section">
                <span className="cell-bg-color-heading">{t("toolbar.recent")}</span>
                <div id="cell-bg-color-recent" className="cell-bg-color-grid cell-bg-color-grid-recent">
                  {Array.isArray(formulaBarUi.recentBgColors) && formulaBarUi.recentBgColors.length ? formulaBarUi.recentBgColors.map(color => <button key={color} type="button" data-testid="cell-bg-color-option" className={`cell-bg-color-chip${formulaBarUi.backgroundColor === color ? ' is-active' : ''}`} data-color={color} title={color} style={{
                    '--chip-color': color
                  }}></button>) : <span className="cell-bg-color-empty">{t("toolbar.noRecentColors")}</span>}
                </div>
              </div>
              <label className="cell-bg-color-custom" htmlFor="cell-bg-color-custom">
                <span className="cell-bg-color-heading">{t("toolbar.custom")}</span>
                <input id="cell-bg-color-custom" type="color" data-testid="cell-bg-color-custom-input" value={bgColorCustomValue} onChange={event => setBgColorCustomValue(event.target.value)} onBlur={event => onApplyCellBgColor(event.target.value)} />
              </label>
            </div>
            </div>
          </div>
        </div>
        <div className="formula-icon-select">
          <button id="cell-font-size-decrease" type="button" data-testid="cell-font-size-decrease-button" aria-label={t("action.decreaseFontSize")} title={t("action.decreaseFontSize")} disabled={formulaBarUi.fontSizeDisabled === true} onClick={() => onAdjustFontSize(-1)}>
            <LucideIcon size={16}>
              <path d="M6 12h12" />
            </LucideIcon>
          </button>
          <div className="cell-font-family-picker" onMouseEnter={() => {
          clearCellFontFamilyCloseTimer();
        }} onMouseLeave={event => {
          if (!formulaBarUi.fontFamilyPickerOpen || shouldIgnoreToolbarMouseLeave(event)) {
            return;
          }
          scheduleCellFontFamilyClose();
        }}>
            <button id="cell-font-family" type="button" data-testid="cell-font-family-button" aria-label={t("action.cellFontFamily")} title={t("action.cellFontFamily")} aria-haspopup="menu" aria-expanded={formulaBarUi.fontFamilyPickerOpen ? 'true' : 'false'} disabled={formulaBarUi.disabled === true} data-font-family-current={String(formulaBarUi.fontFamily || 'default')} onMouseDown={preventToolbarFocusSteal} onClick={() => {
            clearCellFontFamilyCloseTimer();
            onToggleCellFontFamilyPicker();
          }}>
              {getFontFamilyLabel(formulaBarUi.fontFamily)}
            </button>
            <ToolbarDropdownPopover id="cell-font-family-popover" className="cell-font-family-popover" hidden={!formulaBarUi.fontFamilyPickerOpen} onClick={handleCellFontFamilyPopoverClick}>
              {[['default', 'System UI', 'inherit'], ['sans', 'Trebuchet MS', '"Trebuchet MS", "Segoe UI", sans-serif'], ['serif', 'Georgia', 'Georgia, "Times New Roman", serif'], ['mono', 'SF Mono', '"SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace'], ['display', 'Avenir Next', '"Avenir Next", "Gill Sans", "Trebuchet MS", sans-serif']].map(([fontFamily, label, styleFontFamily]) => <ToolbarDropdownOption key={fontFamily} data-testid="cell-font-family-option" className="cell-font-family-option" isActive={String(formulaBarUi.fontFamily || 'default') === fontFamily} data-font-family={fontFamily} style={{
              fontFamily: styleFontFamily
            }}>
                  {label}
                </ToolbarDropdownOption>)}
            </ToolbarDropdownPopover>
          </div>
          <button id="cell-font-size-increase" type="button" data-testid="cell-font-size-increase-button" aria-label={t("action.increaseFontSize")} title={t("action.increaseFontSize")} disabled={formulaBarUi.fontSizeDisabled === true} onClick={() => onAdjustFontSize(1)}>
            <LucideIcon size={16}>
              <path d="M6 12h12" />
              <path d="M12 6v12" />
            </LucideIcon>
          </button>
        </div>
        <button id="selection-lock-toggle" type="button" data-testid="selection-lock-toggle-button" aria-label={formulaBarUi.allLocked ? 'Unlock selected cells' : 'Lock selected cells'} title={formulaBarUi.allLocked ? 'Unlock selected cells' : 'Lock selected cells'} disabled={formulaBarUi.lockDisabled === true} className={formulaBarUi.allLocked ? 'is-active' : undefined} onClick={onToggleSelectionLock}>
          <LucideIcon size={16}>
            {formulaBarUi.allLocked ? <>
                <rect x="5" y="11" width="14" height="9" rx="2" />
                <path d="M8 11V8a4 4 0 0 1 8 0v3" />
              </> : <>
                <rect x="5" y="11" width="14" height="9" rx="2" />
                <path d="M8 11V8a4 4 0 0 1 7.2-2.4" />
              </>}
          </LucideIcon>
        </button>
        <button id="cell-wrap" type="button" data-testid="cell-wrap-button" aria-label={t("action.wrapContent")} title={t("action.wrapContent")} disabled={formulaBarUi.disabled === true} className={formulaBarUi.wrapText ? 'is-active' : ''} onClick={onToggleCellWrap}>
          <LucideIcon size={16}>
            <path d="M4 6v6a4 4 0 0 0 4 4h11" />
            <path d="m15 14 4 4-4 4" />
            <path d="M4 10h8" />
          </LucideIcon>
        </button>
        <button id="cell-bold" type="button" data-testid="cell-bold-button" aria-label={t("action.bold")} title={t("action.bold")} disabled={formulaBarUi.disabled === true} className={formulaBarUi.bold ? 'is-active' : ''} onClick={onToggleCellBold}>
          <LucideIcon size={18}>
            <path d="M8 6h5a3 3 0 0 1 0 6H8z" />
            <path d="M8 12h6a3 3 0 0 1 0 6H8z" />
          </LucideIcon>
        </button>
        <button id="cell-italic" type="button" data-testid="cell-italic-button" aria-label={t("action.italic")} title={t("action.italic")} disabled={formulaBarUi.disabled === true} className={formulaBarUi.italic ? 'is-active' : ''} onClick={onToggleCellItalic}>
          <LucideIcon size={18}>
            <path d="M14 6h-4" />
            <path d="M14 18h-4" />
            <path d="M14 6 10 18" />
          </LucideIcon>
        </button>
      </div>
      <div className="formula-cluster formula-cluster-format">
        <div ref={aiResultMenuRef} className={`toolbar-ai-result-menu${aiResultMenuOpen ? ' is-open' : ''}`} onMouseLeave={event => {
        if (!aiResultMenuOpen || shouldIgnoreToolbarMouseLeave(event)) return;
        setAiResultMenuOpen(false);
      }}>
          <button id="ai-result-mode-button" type="button" data-testid="ai-result-mode-button" className="toolbar-ai-result-button" aria-label={t("label.promptMode")} title={t("label.promptMode")} aria-expanded={aiResultMenuOpen ? 'true' : 'false'} aria-haspopup="menu" disabled={formulaBarUi.aiResultModeDisabled === true} onMouseDown={preventToolbarFocusSteal} onClick={() => setAiResultMenuOpen(current => {
          if (!current) announceToolbarMenuOpen('aiResult');
          return !current;
        })}>
            <LucideIcon size={16}>
              {formulaBarUi.aiResultMode === 'none' ? <>
                  <rect x="4" y="5" width="16" height="14" rx="2" />
                  <path d="M7 16L17 8" />
                </> : formulaBarUi.aiResultMode === 'table' ? <>
                  <rect x="4" y="5" width="16" height="14" rx="1.5" />
                  <path d="M4 10h16" />
                  <path d="M10 5v14" />
                </> : formulaBarUi.aiResultMode === 'list' ? <>
                  <path d="M8 7h11" />
                  <path d="M8 12h11" />
                  <path d="M8 17h11" />
                  <circle cx="5" cy="7" r="1" />
                  <circle cx="5" cy="12" r="1" />
                  <circle cx="5" cy="17" r="1" />
                </> : <>
                  <rect x="4" y="5" width="16" height="14" rx="2" />
                  <path d="M8 10h8" />
                  <path d="M8 14h6" />
                </>}
            </LucideIcon>
          </button>
          {aiResultMenuOpen ? <ToolbarDropdownPopover className="toolbar-ai-result-popover" onClick={handleAiResultPopoverClick}>
              {AI_RESULT_MODE_OPTIONS.map(({
            mode,
            label,
            description,
            shortcut
          }) => <ToolbarDropdownOption key={mode} className="toolbar-ai-result-option" isActive={formulaBarUi.aiResultMode === mode} data-ai-result-mode={mode}>
                  <span className="toolbar-ai-result-option-content">
                    <span className="toolbar-ai-result-option-copy-block">
                      <span className="toolbar-ai-result-option-title">{label}</span>
                      <span className="toolbar-ai-result-option-copy">
                        {description}
                      </span>
                    </span>
                    <span className="toolbar-ai-result-option-shortcut">
                      {shortcut}
                    </span>
                  </span>
                </ToolbarDropdownOption>)}
            </ToolbarDropdownPopover> : null}
        </div>
        <div ref={attachmentProviderMenuRef} className={`toolbar-provider-menu${attachmentProviderMenuOpen ? ' is-open' : ''}`} hidden={!attachmentProviderUi.visible} onMouseLeave={event => {
        if (!attachmentProviderMenuOpen || shouldIgnoreToolbarMouseLeave(event)) {
          return;
        }
        setAttachmentProviderMenuOpen(false);
      }}>
          <button id="attachment-provider-button" type="button" data-testid="attachment-provider-button" className="toolbar-provider-button toolbar-provider-button-icon-only" aria-label={attachmentButtonLabel} title={attachmentButtonLabel} aria-expanded={attachmentProviderMenuOpen ? 'true' : 'false'} aria-haspopup="menu" disabled={attachmentProviderUi.disabled === true} onMouseDown={preventToolbarFocusSteal} onClick={() => setAttachmentProviderMenuOpen(current => {
          if (!current) announceToolbarMenuOpen('attachmentProvider');
          return !current;
        })}>
            <LucideIcon size={16}>
              <path d="M4.5 18.5v-5a3.5 3.5 0 0 1 3.5-3.5h1.25a1.75 1.75 0 0 0 1.75-1.75V6.75a1.75 1.75 0 1 1 3.5 0V10" />
              <path d="M8 20h5.5a4.5 4.5 0 0 0 4.24-2.99l.78-2.19A2.5 2.5 0 0 0 16.16 11H14" />
              <path d="M17.5 4.5v5" />
              <path d="M15 7h5" />
            </LucideIcon>
          </button>
          {attachmentProviderMenuOpen ? <ToolbarDropdownPopover className="toolbar-provider-popover" onClick={handleAttachmentProviderPopoverClick}>
              {Array.isArray(attachmentProviderUi.providerOptions) && attachmentProviderUi.providerOptions.length ? attachmentProviderUi.providerOptions.map(provider => {
            const isActive = String(provider.id || '') === String(attachmentProviderUi.currentProviderId || '');
            return <ToolbarDropdownOption key={provider.id || provider.name} className="toolbar-provider-option" isActive={isActive} data-provider-id={provider.id}>
                      <span className="toolbar-provider-option-title">
                        {provider.name}
                      </span>
                      <span className="toolbar-provider-option-copy">
                        {provider.model || 'default model'}
                      </span>
                    </ToolbarDropdownOption>;
          }) : <div className="toolbar-provider-empty">{t("toolbar.noProvidersSupportFormula")}</div>}
              {Array.isArray(attachmentProviderUi.modelOptions) && attachmentProviderUi.modelOptions.length ? <label className="toolbar-provider-model-field">
                  <span className="toolbar-provider-model-label">{t("label.model")}</span>
                  <select className="toolbar-provider-model-select" value={String(attachmentProviderUi.currentModelId || '')} onChange={event => onApplyAttachmentModelSelection(event.target.value)}>
                    {attachmentProviderUi.modelOptions.map(model => <option key={model.id} value={model.id}>
                        {model.label}
                      </option>)}
                  </select>
                </label> : null}
            </ToolbarDropdownPopover> : null}
        </div>
        <button id="attach-file" type="button" data-testid="attach-file-button" aria-label={t("action.attachFile")} title={t("action.attachFile")} onClick={onAttachFileClick}>
          <LucideIcon size={16}>
            <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66L8.76 18.07a2 2 0 0 1-2.83-2.83l8.49-8.48" />
          </LucideIcon>
        </button>
        <div ref={cellRecordingMenuRef} className={`toolbar-cell-recording-menu${cellRecordingMenuOpen ? ' is-open' : ''}${cellRecordingUi.active ? ' is-recording' : ''}`}>
          {cellRecordingUi.active ? <div className="toolbar-cell-recording-active" data-recording-phase={cellRecordingUi.phase}>
              <span className="toolbar-cell-recording-dot" aria-hidden="true"></span>
              <span className="toolbar-cell-recording-label">{cellRecordingUi.saving ? t("state.saving") : getCellRecordingModeLabel(cellRecordingUi.mode)}</span>
              <span className="toolbar-cell-recording-time">{cellRecordingUi.elapsedLabel || '00:00'}</span>
              {cellRecordingUi.canCapture ? <button type="button" className="toolbar-cell-recording-control" data-testid="cell-recording-capture-button" aria-label={t("toolbar.captureImage")} title={t("toolbar.captureImage")} onClick={onCaptureCellRecordingImage}>
                  <LucideIcon size={14}>
                    <circle cx="12" cy="12" r="3.5" />
                    <path d="M5 7h3l1.3-2h5.4L16 7h3v12H5z" />
                  </LucideIcon>
                </button> : null}
              {cellRecordingUi.canStop ? <button type="button" className="toolbar-cell-recording-control" data-testid="cell-recording-stop-button" aria-label={t("toolbar.stopRecording")} title={t("toolbar.stopRecording")} onClick={onStopCellRecording}>
                  <LucideIcon size={14}>
                    <rect x="7" y="7" width="10" height="10" rx="1.5" />
                  </LucideIcon>
                </button> : null}
              {cellRecordingUi.canCancel ? <button type="button" className="toolbar-cell-recording-control" data-testid="cell-recording-cancel-button" aria-label={t("toolbar.cancelRecording")} title={t("toolbar.cancelRecording")} onClick={onCancelCellRecording}>
                  <LucideIcon size={14}>
                    <path d="M18 6 6 18" />
                    <path d="m6 6 12 12" />
                  </LucideIcon>
                </button> : null}
            </div> : <>
              <button id="record-cell" type="button" data-testid="record-cell-button" aria-label={t("toolbar.recordIntoCell")} title={t("toolbar.recordIntoCell")} aria-expanded={cellRecordingMenuOpen ? 'true' : 'false'} aria-haspopup="menu" disabled={cellRecordingUi.canOpenMenu === false} onMouseDown={preventToolbarFocusSteal} onClick={() => setCellRecordingMenuOpen(current => {
            if (!current) announceToolbarMenuOpen('cellRecording');
            return !current;
          })}>
                <LucideIcon size={16}>
                  <circle cx="12" cy="12" r="6.25" />
                </LucideIcon>
              </button>
              {cellRecordingMenuOpen ? <ToolbarDropdownPopover className="toolbar-cell-recording-popover" onClick={handleCellRecordingPopoverClick}>
                  {CELL_RECORDING_OPTIONS.map(option => <ToolbarDropdownOption key={option.mode} className="toolbar-cell-recording-option" data-recording-mode={option.mode}>
                      <LucideIcon size={16}>
                        {renderCellRecordingOptionIcon(option.icon)}
                      </LucideIcon>
                      <span className="toolbar-cell-recording-option-title">{t(option.menuLabelKey || option.labelKey)}</span>
                    </ToolbarDropdownOption>)}
                </ToolbarDropdownPopover> : null}
            </>}
        </div>
      </div>
      <div id="region-recording-controls" className="formula-cluster formula-cluster-format region-recording-controls" hidden={!formulaBarUi.regionRecordingUi?.visible}>
        <button id="record-region" type="button" data-testid="record-region-button" aria-label={t("action.recordRegion")} title={t("action.recordRegion")} hidden={!formulaBarUi.regionRecordingUi?.visible} disabled={formulaBarUi.regionRecordingUi?.canRecord === false} onClick={onHandleRegionRecording}>
          <LucideIcon size={16}>
            <circle cx="12" cy="12" r="4.5" />
          </LucideIcon>
          <span id="record-region-label">
            {formulaBarUi.regionRecordingUi?.label || 'Record'}
          </span>
        </button>
        <button id="download-region-recording" type="button" data-testid="download-region-recording-button" aria-label={t("action.downloadRegionGif")} title={t("action.downloadRegionGif")} hidden={!formulaBarUi.regionRecordingUi?.showDownload} disabled={!formulaBarUi.regionRecordingUi?.showDownload} onClick={onDownloadRegionRecording}>
          <LucideIcon size={16}>
            <path d="M12 3v12" />
            <path d="m7 10 5 5 5-5" />
            <path d="M5 21h14" />
          </LucideIcon>{t("toolbar.downloadGIF")}</button>
      </div>
    </div>;
}
