import { WorkbookStorageAdapter } from './runtime/workbook-storage-adapter.js';
import {
  buildClientWorkbookPatch,
  buildClientWorkbookSnapshot,
} from '../../api/sheets/workbook-codec.js';

class SheetDocStorageCore extends WorkbookStorageAdapter {
  constructor(sheetId, initialWorkbook, options) {
    super(initialWorkbook);
    const opts = options && typeof options === 'object' ? options : {};
    this.sheetId = sheetId;
    this.documentRevision = String(opts.initialDocumentRevision || '');
    this.onDocumentRevisionChange =
      typeof opts.onDocumentRevisionChange === 'function'
        ? opts.onDocumentRevisionChange
        : null;
    this.onLocalMutation =
      typeof opts.onLocalMutation === 'function'
        ? opts.onLocalMutation
        : null;
    this.hasPendingPersistenceDelegate =
      typeof opts.hasPendingPersistence === 'function'
        ? opts.hasPendingPersistence
        : null;
    this.persistedClientWorkbookSnapshot = buildClientWorkbookSnapshot(
      initialWorkbook,
    );
  }

  getDocumentRevision() {
    return String(this.documentRevision || '');
  }

  shouldAcceptDocumentRevision(revision) {
    const nextRevision = String(revision || '');
    const currentRevision = String(this.documentRevision || '');
    if (!nextRevision) return false;
    if (!currentRevision) return true;
    if (nextRevision === currentRevision) return false;
    const currentTime = Date.parse(currentRevision);
    const nextTime = Date.parse(nextRevision);
    if (Number.isFinite(currentTime) && Number.isFinite(nextTime)) {
      return nextTime >= currentTime;
    }
    return nextRevision >= currentRevision;
  }

  setDocumentRevision(revision) {
    const nextRevision = String(revision || '');
    if (!this.shouldAcceptDocumentRevision(nextRevision)) return;
    this.documentRevision = nextRevision;
    if (typeof this.onDocumentRevisionChange === 'function') {
      this.onDocumentRevisionChange(nextRevision);
    }
  }

  replaceAll(nextWorkbook) {
    super.replaceAll(nextWorkbook);
  }

  getPendingClientWorkbookPatch() {
    return buildClientWorkbookPatch(
      this.snapshot(),
      this.persistedClientWorkbookSnapshot,
    );
  }

  markClientWorkbookPersisted() {
    this.persistedClientWorkbookSnapshot = buildClientWorkbookSnapshot(
      this.snapshot(),
    );
    return this.persistedClientWorkbookSnapshot;
  }

  setPersistedClientWorkbookSnapshot(workbookValue) {
    this.persistedClientWorkbookSnapshot = buildClientWorkbookSnapshot(
      workbookValue || this.snapshot(),
    );
    return this.persistedClientWorkbookSnapshot;
  }

  hasPendingPersistence() {
    if (typeof this.hasPendingPersistenceDelegate === 'function') {
      return this.hasPendingPersistenceDelegate() === true;
    }
    return false;
  }

  notifyLocalMutation() {
    if (typeof this.onLocalMutation === 'function') {
      this.onLocalMutation();
    }
  }

  setCellSource(sheetId, cellId, value, meta) {
    super.setCellSource(sheetId, cellId, value, meta);
    this.notifyLocalMutation();
  }

  setComputedCellValue(sheetId, cellId, value, state, errorMessage, meta) {
    super.setComputedCellValue(
      sheetId,
      cellId,
      value,
      state,
      errorMessage,
      meta,
    );
  }

  setCellRuntimeState(sheetId, cellId, updates) {
    super.setCellRuntimeState(sheetId, cellId, updates);
    this.notifyLocalMutation();
  }

  setCellMeta(sheetId, cellId, metaPatch) {
    super.setCellMeta(sheetId, cellId, metaPatch);
    this.notifyLocalMutation();
  }

  setCellFormat(sheetId, cellId, format) {
    super.setCellFormat(sheetId, cellId, format);
    this.notifyLocalMutation();
  }

  setCellPresentation(sheetId, cellId, presentation) {
    super.setCellPresentation(sheetId, cellId, presentation);
    this.notifyLocalMutation();
  }

  setCellChannelBinding(sheetId, cellId, binding) {
    super.setCellChannelBinding(sheetId, cellId, binding);
    this.notifyLocalMutation();
  }

  setCellDependencies(sheetId, cellId, dependencies) {
    super.setCellDependencies(sheetId, cellId, dependencies);
  }

  clearCellDependencies(sheetId, cellId) {
    super.clearCellDependencies(sheetId, cellId);
  }

  setColumnWidth(sheetId, colIndex, width) {
    super.setColumnWidth(sheetId, colIndex, width);
    this.notifyLocalMutation();
  }

  clearColumnWidth(sheetId, colIndex) {
    super.clearColumnWidth(sheetId, colIndex);
    this.notifyLocalMutation();
  }

  setRowHeight(sheetId, rowIndex, height) {
    super.setRowHeight(sheetId, rowIndex, height);
    this.notifyLocalMutation();
  }

  setTabs(tabs) {
    super.setTabs(tabs);
    this.notifyLocalMutation();
  }

  setActiveTabId(sheetId) {
    super.setActiveTabId(sheetId);
    this.notifyLocalMutation();
  }

  setActiveTabIdSilently(sheetId) {
    super.setActiveTabId(sheetId);
  }

  setAIMode(mode) {
    super.setAIMode(mode);
    this.notifyLocalMutation();
  }

  setReportContent(tabId, content) {
    super.setReportContent(tabId, content);
    this.notifyLocalMutation();
  }

  setNamedCells(namedCells) {
    super.setNamedCells(namedCells);
    this.notifyLocalMutation();
  }

  setCacheValue(key, value) {
    super.setCacheValue(key, value);
    this.notifyLocalMutation();
  }

  removeCacheValue(key) {
    super.removeCacheValue(key);
    this.notifyLocalMutation();
  }

  clearSheet(sheetId) {
    super.clearSheet(sheetId);
    this.notifyLocalMutation();
  }
}

export function createSheetDocStorage(sheetId, initialWorkbook, options) {
  return new SheetDocStorageCore(sheetId, initialWorkbook, options);
}
