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

function getWorkbookPublishPreviewOptions(app, target, bounds) {
  return {
    backgroundColor: '#ffffff',
    logging: false,
    onclone: (clonedDocument, clonedElement) => {
      sanitizeHtml2CanvasClone(clonedDocument, target, clonedElement);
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
  const bounds = {
    captureLeft: Math.max(0, Math.round(app.tableWrap.scrollLeft || 0)),
    captureTop: Math.max(0, Math.round(app.tableWrap.scrollTop || 0)),
    width,
    height,
  };
  const libs = await loadPublishPreviewDeps();
  const frameCanvas = await renderWorkbookPublishPreviewCanvas(libs, app, bounds);
  if (!frameCanvas) return null;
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
      });
      setVirtualFormulaPublishDialogState(null);
      setPublishSuccessResult({
        title,
        dashboardUrl: String((result && result.dashboardUrl) || '').trim(),
        solutionUrl: String((result && result.solutionUrl) || '').trim(),
        appWorkbookUrl: String((result && result.appWorkbookUrl) || '').trim(),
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
      });
      setIsPublishDialogOpen(false);
      setPublishSuccessResult({
        title: String(payload && payload.title ? payload.title : '').trim(),
        dashboardUrl: String((result && result.dashboardUrl) || '').trim(),
        solutionId: String((result && result.solutionId) || '').trim(),
        solutionUrl: String((result && result.solutionUrl) || '').trim(),
        appWorkbookUrl: String((result && result.appWorkbookUrl) || '').trim(),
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
