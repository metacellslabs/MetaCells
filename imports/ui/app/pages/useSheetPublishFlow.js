import { useMemo, useState } from 'react';
import { rpc } from '../../../../lib/rpc-client.js';
import { isNewFormulaDefinitionRaw } from './sheetPageWorkbookHelpers.js';
import { notifyAppError } from '../notifications.js';
import {
  isUnsupportedHtml2CanvasColorError,
  sanitizeHtml2CanvasClone,
  withSanitizedHtml2CanvasTarget,
} from '../../metacell/runtime/html2canvas-color-sanitizer.js';
import publishPreviewGifWorkerUrl from 'gif.js/dist/gif.worker.js?url';

let publishPreviewDepsPromise = null;
const WORKBOOK_PUBLISH_PREVIEW_PADDING_ROWS = 2;
const WORKBOOK_PUBLISH_PREVIEW_PADDING_COLS = 2;
const WORKBOOK_PUBLISH_PREVIEW_MIN_ROWS = 8;
const WORKBOOK_PUBLISH_PREVIEW_MIN_COLS = 6;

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

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function hasPublishPreviewCellContent(app, sheetId, cellId) {
  if (!app || !app.storage || !sheetId || !cellId) return false;
  const storage = app.storage;
  const raw =
    typeof storage.getCellValue === 'function'
      ? String(storage.getCellValue(sheetId, cellId) || '')
      : '';
  const display =
    typeof storage.getCellDisplayValue === 'function'
      ? String(storage.getCellDisplayValue(sheetId, cellId) || '')
      : '';
  const computed =
    typeof storage.getCellComputedValue === 'function'
      ? String(storage.getCellComputedValue(sheetId, cellId) || '')
      : '';
  const error =
    typeof storage.getCellError === 'function'
      ? String(storage.getCellError(sheetId, cellId) || '')
      : '';
  if (raw.trim() || display.trim() || computed.trim() || error.trim()) return true;

  const meta =
    typeof storage.getCellMeta === 'function'
      ? storage.getCellMeta(sheetId, cellId)
      : null;
  if (isPlainObject(meta) && Object.keys(meta).length) return true;

  const presentation =
    typeof storage.getCellPresentation === 'function'
      ? storage.getCellPresentation(sheetId, cellId)
      : null;
  if (!isPlainObject(presentation)) return false;
  const borders = isPlainObject(presentation.borders) ? presentation.borders : {};
  return !!(
    String(presentation.backgroundColor || '').trim() ||
    String(presentation.fontFamily || '').trim() !== 'default' ||
    Number(presentation.fontSize || 14) !== 14 ||
    presentation.bold === true ||
    presentation.italic === true ||
    presentation.wrapText === true ||
    presentation.trimDisplayValue === true ||
    String(presentation.align || '').trim() !== 'left' ||
    String(presentation.format || '').trim() !== 'text' ||
    borders.top === true ||
    borders.right === true ||
    borders.bottom === true ||
    borders.left === true
  );
}

function collectWorkbookPublishPreviewUsedBounds(app) {
  if (
    !app ||
    !app.storage ||
    typeof app.storage.listAllCellIds !== 'function' ||
    typeof app.parseCellId !== 'function'
  ) {
    return null;
  }
  const activeSheetId =
    typeof app.getVisibleSheetId === 'function'
      ? String(app.getVisibleSheetId() || app.activeSheetId || '')
      : String(app.activeSheetId || '');
  if (!activeSheetId) return null;
  const entries = app.storage.listAllCellIds();
  let maxRow = 0;
  let maxCol = 0;
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!entry || String(entry.sheetId || '') !== activeSheetId) continue;
    const cellId = String(entry.cellId || '').toUpperCase();
    if (!hasPublishPreviewCellContent(app, activeSheetId, cellId)) continue;
    const parsed = app.parseCellId(cellId);
    if (!parsed) continue;
    maxRow = Math.max(maxRow, Number(parsed.row) || 0);
    maxCol = Math.max(maxCol, Number(parsed.col) || 0);
  }
  if (!maxRow || !maxCol) return null;
  return {
    maxRow: Math.max(
      WORKBOOK_PUBLISH_PREVIEW_MIN_ROWS,
      maxRow + WORKBOOK_PUBLISH_PREVIEW_PADDING_ROWS,
    ),
    maxCol: Math.max(
      WORKBOOK_PUBLISH_PREVIEW_MIN_COLS,
      maxCol + WORKBOOK_PUBLISH_PREVIEW_PADDING_COLS,
    ),
  };
}

function getElementEdgeWithinTableWrap(app, element, edge) {
  if (!app || !app.tableWrap || !element || typeof element.getBoundingClientRect !== 'function') {
    return 0;
  }
  const wrapRect = app.tableWrap.getBoundingClientRect();
  const elementRect = element.getBoundingClientRect();
  const scrollLeft = Math.max(0, Math.round(app.tableWrap.scrollLeft || 0));
  const scrollTop = Math.max(0, Math.round(app.tableWrap.scrollTop || 0));
  if (edge === 'right') return elementRect.right - wrapRect.left + scrollLeft;
  if (edge === 'bottom') return elementRect.bottom - wrapRect.top + scrollTop;
  return 0;
}

function getWorkbookPublishPreviewBounds(app, fallbackWidth, fallbackHeight) {
  const usedBounds = collectWorkbookPublishPreviewUsedBounds(app);
  if (!usedBounds) {
    return {
      captureLeft: Math.max(0, Math.round(app.tableWrap.scrollLeft || 0)),
      captureTop: Math.max(0, Math.round(app.tableWrap.scrollTop || 0)),
      width: fallbackWidth,
      height: fallbackHeight,
    };
  }
  if (typeof app.ensureGridCapacityForCellIds === 'function' && typeof app.formatCellId === 'function') {
    app.ensureGridCapacityForCellIds([app.formatCellId(usedBounds.maxCol, usedBounds.maxRow)]);
  }
  const bottomRightCell =
    typeof app.getCellElementByCoords === 'function'
      ? app.getCellElementByCoords(usedBounds.maxRow, usedBounds.maxCol)
      : null;
  if (!bottomRightCell) {
    return {
      captureLeft: Math.max(0, Math.round(app.tableWrap.scrollLeft || 0)),
      captureTop: Math.max(0, Math.round(app.tableWrap.scrollTop || 0)),
      width: fallbackWidth,
      height: fallbackHeight,
    };
  }
  return {
    captureLeft: 0,
    captureTop: 0,
    width: Math.max(1, Math.round(getElementEdgeWithinTableWrap(app, bottomRightCell, 'right'))),
    height: Math.max(1, Math.round(getElementEdgeWithinTableWrap(app, bottomRightCell, 'bottom'))),
  };
}

function cleanWorkbookPublishPreviewClone(clonedElement) {
  if (!clonedElement || typeof clonedElement.querySelectorAll !== 'function') return;
  clonedElement
    .querySelectorAll(
      [
        '.selection-overlay-layer',
        '.floating-cell-actions',
        '.floating-attachment-preview',
        '.region-recording-overlay',
        '.cell-action-menu',
      ].join(','),
    )
    .forEach((element) => {
      if (element && element.parentNode) element.parentNode.removeChild(element);
    });
  clonedElement
    .querySelectorAll(
      [
        '.active-cell',
        '.active-col-header',
        '.active-row-header',
        '.selected-range',
        '.selected-col-header',
        '.selected-row-header',
        '.selected-corner-header',
        '.dependency-col-header',
        '.dependency-row-header',
        '.dependency-ref',
        '.editing',
        '.formula-bar-editing',
        '.copied-range',
        '.fill-range',
        '.selection-fill-handle-cell',
      ].join(','),
    )
    .forEach((element) => {
      element.classList.remove(
        'active-cell',
        'active-col-header',
        'active-row-header',
        'selected-range',
        'selected-col-header',
        'selected-row-header',
        'selected-corner-header',
        'dependency-col-header',
        'dependency-row-header',
        'dependency-ref',
        'editing',
        'formula-bar-editing',
        'copied-range',
        'fill-range',
        'selection-fill-handle-cell',
      );
    });
  clonedElement.querySelectorAll('.fill-handle').forEach((element) => {
    if (element && element.parentNode) element.parentNode.removeChild(element);
  });
}

function getWorkbookPublishPreviewOptions(app, target, bounds) {
  return {
    backgroundColor: '#ffffff',
    logging: false,
    onclone: (clonedDocument, clonedElement) => {
      sanitizeHtml2CanvasClone(clonedDocument, target, clonedElement);
      cleanWorkbookPublishPreviewClone(clonedElement);
    },
    scale: 1,
    useCORS: true,
    x: bounds.captureLeft,
    y: bounds.captureTop,
    width: bounds.width,
    height: bounds.height,
    scrollX: 0,
    scrollY: 0,
  };
}

async function renderWorkbookPublishPreviewCanvas(libs, app, bounds) {
  try {
    return await libs.html2canvas(
      app.tableWrap,
      getWorkbookPublishPreviewOptions(app, app.tableWrap, bounds),
    );
  } catch (error) {
    if (!isUnsupportedHtml2CanvasColorError(error)) throw error;
    try {
      return await withSanitizedHtml2CanvasTarget(app.tableWrap, (target) =>
        libs.html2canvas(target, getWorkbookPublishPreviewOptions(app, target, bounds)),
      );
    } catch (retryError) {
      if (isUnsupportedHtml2CanvasColorError(retryError)) return null;
      throw retryError;
    }
  }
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
  const bounds = getWorkbookPublishPreviewBounds(app, width, height);
  const captureWidth = Math.max(1, Math.round(bounds.width || width));
  const captureHeight = Math.max(1, Math.round(bounds.height || height));
  const libs = await loadPublishPreviewDeps();
  const frameCanvas = await renderWorkbookPublishPreviewCanvas(libs, app, bounds);
  if (!frameCanvas) return null;
  const blob = await new Promise((resolve, reject) => {
    const gif = new libs.GIF({
      workerScript: publishPreviewGifWorkerUrl,
      workers: 2,
      quality: 10,
      width: captureWidth,
      height: captureHeight,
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

export function useSheetPublishFlow({
  sheetId,
  workbookName,
  sheet,
  workbookUiState,
  appRef,
  canPublishCurrentSessionToHub,
  redirectToHubSignIn,
}) {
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

  const activeVirtualFormulaUi = useMemo(
    () =>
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
        : { available: false, cellId: '', sheetId: '', raw: '' },
    [workbookUiState],
  );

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
      notifyAppError(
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
      if (appRef.current) {
        appRef.current.formulaTrackerLastExportedPackage = pkg;
      }
      const result = await rpc('hub.publishVirtualFormulaPackage', {
        package: pkg,
        title,
        description,
        tags,
        images: [],
        visibility: values && values.forMeOnly ? 'private' : 'public',
        forMeOnly: values && values.forMeOnly === true,
      });
      setVirtualFormulaPublishDialogState(null);
      setPublishSuccessResult({
        title,
        dashboardUrl: String((result && result.dashboardUrl) || '').trim(),
        solutionUrl: String((result && result.solutionUrl) || '').trim(),
        appWorkbookUrl: String((result && result.appWorkbookUrl) || '').trim(),
        visibility: String((result && result.visibility) || '').trim(),
      });
    } catch (error) {
      notifyAppError(
        error && error.message ? error.message : 'Failed to publish virtual formula',
      );
    } finally {
      setIsPublishingVirtualFormula(false);
    }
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
        visibility: payload && payload.forMeOnly ? 'private' : 'public',
        forMeOnly: payload && payload.forMeOnly === true,
      });
      setIsPublishDialogOpen(false);
      setPublishSuccessResult({
        title: String(payload && payload.title ? payload.title : '').trim(),
        dashboardUrl: String((result && result.dashboardUrl) || '').trim(),
        solutionId: String((result && result.solutionId) || '').trim(),
        solutionUrl: String((result && result.solutionUrl) || '').trim(),
        appWorkbookUrl: String((result && result.appWorkbookUrl) || '').trim(),
        visibility: String((result && result.visibility) || '').trim(),
      });
    } catch (error) {
      notifyAppError(error.reason || error.message || 'Failed to publish workbook to hub');
    } finally {
      setIsPublishingWorkbook(false);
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
      notifyAppError(error.message || 'Failed to generate the current sheet preview GIF');
    } finally {
      setIsPreparingPublishDialog(false);
      setIsPublishDialogOpen(true);
    }
  };

  return {
    activeVirtualFormulaUi,
    isPublishDialogOpen,
    isPublishingWorkbook,
    isPreparingPublishDialog,
    isPreparingVirtualFormulaPublishDialog,
    isPublishingVirtualFormula,
    publishDialogInitialImages,
    publishSuccessResult,
    virtualFormulaPublishDialogState,
    publishDialogTitle: workbookName || (sheet && sheet.name) || '',
    handleOpenPublishDialog,
    handleSubmitPublishDialog,
    handleClosePublishDialog: () => setIsPublishDialogOpen(false),
    handlePublishActiveVirtualFormula,
    handleSubmitVirtualFormulaPublishDialog,
    handleCloseVirtualFormulaPublishDialog: () => {
      if (!isPublishingVirtualFormula) {
        setVirtualFormulaPublishDialogState(null);
      }
    },
    handleDismissPublishSuccess: () => setPublishSuccessResult(null),
  };
}
