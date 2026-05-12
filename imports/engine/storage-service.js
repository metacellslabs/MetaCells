// Description: Persistence layer for tabs, cell data, and per-sheet layout settings.
import { AI_MODE } from './constants.js';

export class StorageService {
  constructor(storage) {
    this.storage = storage;
  }

  parseNamedCellSheetIds() {
    var ids = [];
    var namedCells = this.readNamedCells();

    for (var key in namedCells) {
      if (!Object.prototype.hasOwnProperty.call(namedCells, key)) continue;
      var ref = namedCells[key];
      if (!ref || typeof ref.sheetId !== 'string' || !ref.sheetId) continue;
      if (ids.indexOf(ref.sheetId) === -1) ids.push(ref.sheetId);
    }

    return ids;
  }

  inferTabsFromStorage() {
    var sheetIds = [];
    var reportIds = [];
    var workbookSheetIds = this.storage.listSheetIds
      ? this.storage.listSheetIds()
      : [];

    for (var i = 0; i < workbookSheetIds.length; i++) {
      var sheetId = workbookSheetIds[i];
      var reportContent = this.storage.getReportContent
        ? this.storage.getReportContent(sheetId)
        : '';
      if (reportContent && reportIds.indexOf(sheetId) === -1) {
        reportIds.push(sheetId);
        continue;
      }
      if (sheetIds.indexOf(sheetId) === -1) {
        sheetIds.push(sheetId);
      }
    }

    var namedSheetIds = this.parseNamedCellSheetIds();
    for (var n = 0; n < namedSheetIds.length; n++) {
      if (sheetIds.indexOf(namedSheetIds[n]) === -1)
        sheetIds.push(namedSheetIds[n]);
    }

    var tabs = [];

    for (var s = 0; s < sheetIds.length; s++) {
      tabs.push({
        id: sheetIds[s],
        name: 'Sheet ' + (s + 1),
        type: 'sheet',
      });
    }

    for (var r = 0; r < reportIds.length; r++) {
      tabs.push({
        id: reportIds[r],
        name: r === 0 ? 'Report' : 'Report ' + (r + 1),
        type: 'report',
      });
    }

    return tabs;
  }

  getCellValue(sheetId, cellId) {
    return this.storage.getCellSource(sheetId, cellId) || '';
  }

  getCellDisplayValue(sheetId, cellId) {
    if (typeof this.storage.getCellDisplayValue === 'function') {
      return this.storage.getCellDisplayValue(sheetId, cellId) || '';
    }
    return '';
  }

  getCellComputedValue(sheetId, cellId) {
    if (typeof this.storage.getCellComputedValue === 'function') {
      return this.storage.getCellComputedValue(sheetId, cellId) || '';
    }
    return this.getCellDisplayValue(sheetId, cellId);
  }

  getCellState(sheetId, cellId) {
    if (typeof this.storage.getCellState === 'function') {
      return this.storage.getCellState(sheetId, cellId) || '';
    }
    return '';
  }

  getCellError(sheetId, cellId) {
    if (typeof this.storage.getCellError === 'function') {
      return this.storage.getCellError(sheetId, cellId) || '';
    }
    return '';
  }

  getCellFormat(sheetId, cellId) {
    if (typeof this.storage.getCellFormat === 'function') {
      return this.storage.getCellFormat(sheetId, cellId) || 'text';
    }
    return 'text';
  }

  getCellPresentation(sheetId, cellId) {
    if (typeof this.storage.getCellPresentation === 'function') {
      return (
        this.storage.getCellPresentation(sheetId, cellId) || {
          format: 'text',
          align: 'left',
          wrapText: false,
          bold: false,
          italic: false,
          decimalPlaces: null,
          backgroundColor: '',
          fontFamily: 'default',
          fontSize: 14,
          trimDisplayValue: false,
          borders: { top: false, right: false, bottom: false, left: false },
        }
      );
    }
    return {
      format: 'text',
      align: 'left',
      wrapText: false,
      bold: false,
      italic: false,
      decimalPlaces: null,
      backgroundColor: '',
      fontFamily: 'default',
      fontSize: 14,
      trimDisplayValue: false,
      borders: { top: false, right: false, bottom: false, left: false },
    };
  }

  getCellProcessedChannelEventIds(sheetId, cellId) {
    if (typeof this.storage.getCellProcessedChannelEventIds === 'function') {
      return (
        this.storage.getCellProcessedChannelEventIds(sheetId, cellId) || {}
      );
    }
    return {};
  }

  getCellSchedule(sheetId, cellId) {
    if (typeof this.storage.getCellSchedule === 'function') {
      return this.storage.getCellSchedule(sheetId, cellId) || null;
    }
    return null;
  }

  getCellChannelBinding(sheetId, cellId) {
    if (typeof this.storage.getCellChannelBinding === 'function') {
      return this.storage.getCellChannelBinding(sheetId, cellId) || null;
    }
    return null;
  }

  getCellMeta(sheetId, cellId) {
    if (typeof this.storage.getCellMeta === 'function') {
      return this.storage.getCellMeta(sheetId, cellId) || null;
    }
    return null;
  }

  getCellVersionInfo(sheetId, cellId) {
    if (typeof this.storage.getCellVersionInfo === 'function') {
      return (
        this.storage.getCellVersionInfo(sheetId, cellId) || {
          sourceVersion: 0,
          computedVersion: 0,
          dependencyVersion: 0,
          dependencySignature: '',
        }
      );
    }
    return {
      sourceVersion: 0,
      computedVersion: 0,
      dependencyVersion: 0,
      dependencySignature: '',
    };
  }

  getCellEffectVersionToken(sheetId, cellId, fallbackRaw) {
    var versionInfo = this.getCellVersionInfo(sheetId, cellId);
    var sourceVersion = Number(versionInfo && versionInfo.sourceVersion) || 0;
    if (sourceVersion > 0) return 'v' + sourceVersion;
    return 'raw:' + String(fallbackRaw == null ? '' : fallbackRaw);
  }

  getCacheValue(key) {
    if (typeof this.storage.getCacheValue === 'function') {
      return this.storage.getCacheValue(key);
    }
    return undefined;
  }

  setCacheValue(key, value) {
    if (typeof this.storage.setCacheValue === 'function') {
      this.storage.setCacheValue(key, value);
    }
  }

  removeCacheValue(key) {
    if (typeof this.storage.removeCacheValue === 'function') {
      this.storage.removeCacheValue(key);
    }
  }

  setCellValue(sheetId, cellId, value, meta) {
    this.storage.setCellSource(sheetId, cellId, value, meta);
  }

  setComputedCellValue(sheetId, cellId, value, state, errorMessage, meta) {
    if (typeof this.storage.setComputedCellValue === 'function') {
      this.storage.setComputedCellValue(
        sheetId,
        cellId,
        value,
        state,
        errorMessage,
        meta,
      );
    }
  }

  setCellRuntimeState(sheetId, cellId, updates) {
    if (typeof this.storage.setCellRuntimeState === 'function') {
      this.storage.setCellRuntimeState(sheetId, cellId, updates);
    }
  }

  applyServerCellPatch(sheetId, cellId, patch) {
    if (typeof this.storage.applyServerCellPatch === 'function') {
      return this.storage.applyServerCellPatch(sheetId, cellId, patch);
    }
    return false;
  }

  setCellFormat(sheetId, cellId, format) {
    if (typeof this.storage.setCellFormat === 'function') {
      this.storage.setCellFormat(sheetId, cellId, format);
    }
  }

  setCellPresentation(sheetId, cellId, presentation) {
    if (typeof this.storage.setCellPresentation === 'function') {
      this.storage.setCellPresentation(sheetId, cellId, presentation);
    }
  }

  setCellSchedule(sheetId, cellId, schedule) {
    if (typeof this.storage.setCellSchedule === 'function') {
      this.storage.setCellSchedule(sheetId, cellId, schedule);
    }
  }

  setCellChannelBinding(sheetId, cellId, binding) {
    if (typeof this.storage.setCellChannelBinding === 'function') {
      this.storage.setCellChannelBinding(sheetId, cellId, binding);
    }
  }

  setCellMeta(sheetId, cellId, meta) {
    if (typeof this.storage.setCellMeta === 'function') {
      this.storage.setCellMeta(sheetId, cellId, meta);
    }
  }

  getCellDependencies(sheetId, cellId) {
    if (typeof this.storage.getCellDependencies === 'function') {
      return this.storage.getCellDependencies(sheetId, cellId);
    }
    return {
      cells: [],
      namedRefs: [],
      channelLabels: [],
      attachments: [],
    };
  }

  setCellDependencies(sheetId, cellId, dependencies) {
    if (typeof this.storage.setCellDependencies === 'function') {
      this.storage.setCellDependencies(sheetId, cellId, dependencies);
    }
  }

  clearCellDependencies(sheetId, cellId) {
    if (typeof this.storage.clearCellDependencies === 'function') {
      this.storage.clearCellDependencies(sheetId, cellId);
    }
  }

  getDependencyGraph() {
    if (typeof this.storage.getDependencyGraph === 'function') {
      return this.storage.getDependencyGraph();
    }
    return { byCell: {} };
  }

  getGeneratedCellSource(sheetId, cellId) {
    return this.storage.getGeneratedCellSource(sheetId, cellId) || '';
  }

  listGeneratedCellsBySource(sheetId, sourceCellId) {
    return this.storage.listGeneratedCellsBySource(sheetId, sourceCellId);
  }

  clearGeneratedCellsBySource(sheetId, sourceCellId) {
    return this.storage.clearGeneratedCellsBySource(sheetId, sourceCellId);
  }

  getColumnWidth(sheetId, colIndex) {
    return this.storage.getColumnWidth(sheetId, colIndex);
  }

  setColumnWidth(sheetId, colIndex, width) {
    this.storage.setColumnWidth(sheetId, colIndex, width);
  }

  clearColumnWidth(sheetId, colIndex) {
    this.storage.clearColumnWidth(sheetId, colIndex);
  }

  getRowHeight(sheetId, rowIndex) {
    return this.storage.getRowHeight(sheetId, rowIndex);
  }

  setRowHeight(sheetId, rowIndex, height) {
    this.storage.setRowHeight(sheetId, rowIndex, height);
  }

  readTabs() {
    var parsed = this.storage.getTabs ? this.storage.getTabs() : [];
    var changed = false;

    if (!Array.isArray(parsed)) parsed = [];

    parsed = parsed.filter(function (tab) {
      return tab && typeof tab.id === 'string' && typeof tab.name === 'string';
    });

    if (!parsed.length) {
      parsed = this.inferTabsFromStorage();
      changed = parsed.length > 0;
    }

    var inferredTabs = this.inferTabsFromStorage();
    for (var i = 0; i < inferredTabs.length; i++) {
      var inferred = inferredTabs[i];
      var exists = false;
      for (var j = 0; j < parsed.length; j++) {
        if (parsed[j] && parsed[j].id === inferred.id) {
          exists = true;
          break;
        }
      }
      if (!exists) {
        parsed.push(inferred);
        changed = true;
      }
    }

    if (!parsed.length) {
      parsed = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
      changed = true;
    }

    for (var k = 0; k < parsed.length; k++) {
      var tab = parsed[k];
      if (tab && tab.type !== 'report') tab.type = 'sheet';
    }

    if (changed) this.saveTabs(parsed);
    return parsed;
  }

  saveTabs(tabs) {
    this.storage.setTabs(tabs);
  }

  getActiveSheetId(defaultSheetId) {
    return this.storage.getActiveTabId(defaultSheetId) || defaultSheetId;
  }

  setActiveSheetId(sheetId) {
    this.storage.setActiveTabId(sheetId);
  }

  makeSheetId() {
    return 'sheet-' + Date.now() + '-' + Math.floor(Math.random() * 10000);
  }

  clearSheetStorage(sheetId) {
    this.storage.clearSheet(sheetId);
    this.clearNamedCellsForSheet(sheetId);
  }

  rewriteFormulaReferencesOnRename(oldName, newName) {
    if (!oldName || !newName || oldName === newName) return;
    var sheetIds = this.storage.listSheetIds ? this.storage.listSheetIds() : [];

    for (var s = 0; s < sheetIds.length; s++) {
      var ids = this.storage.listCellIds
        ? this.storage.listCellIds(sheetIds[s])
        : [];
      for (var i = 0; i < ids.length; i++) {
        var current = this.getCellValue(sheetIds[s], ids[i]) || '';
        var rewritten = this.rewriteFormulaSheetRefs(current, oldName, newName);
        if (rewritten !== current) {
          this.setCellValue(sheetIds[s], ids[i], rewritten);
        }
      }
    }
  }

  rewriteFormulaSheetRefs(rawValue, oldName, newName) {
    if (!rawValue || rawValue.charAt(0) !== '=') return rawValue;

    return rawValue.replace(
      /(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!([A-Za-z]+[0-9]+)/g,
      function (match, quoted, plain, cellId) {
        var referencedName = quoted || plain || '';
        if (referencedName !== oldName) return match;
        if (quoted) return "'" + newName + "'!" + cellId;
        return newName + '!' + cellId;
      },
    );
  }

  getAIMode() {
    return this.storage.getAIMode ? this.storage.getAIMode() : AI_MODE.manual;
  }

  setAIMode(mode) {
    this.storage.setAIMode(mode);
  }

  getReportContent(reportTabId) {
    return this.storage.getReportContent(reportTabId) || '';
  }

  setReportContent(reportTabId, content) {
    this.storage.setReportContent(reportTabId, content);
  }

  readNamedCells() {
    return this.storage.getNamedCells ? this.storage.getNamedCells() : {};
  }

  saveNamedCells(namedCells) {
    this.storage.setNamedCells(namedCells);
  }

  getCacheValue(key) {
    return this.storage.getCacheValue
      ? this.storage.getCacheValue(key)
      : undefined;
  }

  setCacheValue(key, value) {
    if (this.storage.setCacheValue) this.storage.setCacheValue(key, value);
  }

  removeCacheValue(key) {
    if (this.storage.removeCacheValue) this.storage.removeCacheValue(key);
  }

  listAllCellIds() {
    var result = [];
    var sheetIds = this.storage.listSheetIds ? this.storage.listSheetIds() : [];
    for (var s = 0; s < sheetIds.length; s++) {
      var ids = this.storage.listCellIds
        ? this.storage.listCellIds(sheetIds[s])
        : [];
      for (var i = 0; i < ids.length; i++) {
        result.push({
          sheetId: sheetIds[s],
          cellId: ids[i],
        });
      }
    }
    return result;
  }

  findNamedCellEntry(name) {
    var namedCells = this.readNamedCells();
    var target = String(name || '').toLowerCase();
    for (var key in namedCells) {
      if (!Object.prototype.hasOwnProperty.call(namedCells, key)) continue;
      if (key.toLowerCase() === target) {
        return { key: key, value: namedCells[key] };
      }
    }
  }

  getCellNameFor(sheetId, cellId) {
    var namedCells = this.readNamedCells();
    for (var key in namedCells) {
      if (!Object.prototype.hasOwnProperty.call(namedCells, key)) continue;
      var ref = namedCells[key];
      if (!ref || ref.sheetId !== sheetId) continue;
      if (ref.cellId === cellId) return key;
      if (ref.startCellId === cellId) return key;
    }
    return '';
  }

  resolveNamedCell(name) {
    var entry = this.findNamedCellEntry(name);
    return entry && entry.value;
  }

  setCellName(sheetId, cellId, name, rangeRef) {
    var cleaned = String(name || '').trim();
    var namedCells = this.readNamedCells();
    var target = null;

    if (rangeRef && rangeRef.startCellId && rangeRef.endCellId) {
      target = {
        sheetId: sheetId,
        startCellId: String(rangeRef.startCellId).toUpperCase(),
        endCellId: String(rangeRef.endCellId).toUpperCase(),
      };
    } else {
      target = {
        sheetId: sheetId,
        cellId: String(cellId || '').toUpperCase(),
      };
    }

    var existing = cleaned ? this.findNamedCellEntry(cleaned) : null;
    if (existing && this.namedRefMatches(existing.value, target)) {
      var duplicateForTarget = false;
      for (var existingTargetKey in namedCells) {
        if (
          !Object.prototype.hasOwnProperty.call(namedCells, existingTargetKey)
        )
          continue;
        if (existingTargetKey === existing.key) continue;
        if (this.namedRefMatches(namedCells[existingTargetKey], target)) {
          duplicateForTarget = true;
          break;
        }
      }
      if (!duplicateForTarget) {
        return { ok: true, name: existing.key };
      }
    }

    if (cleaned && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(cleaned)) {
      return {
        ok: false,
        error:
          'Name must start with a letter or _, and use only letters, numbers, _.',
      };
    }

    var changed = false;
    for (var key in namedCells) {
      if (!Object.prototype.hasOwnProperty.call(namedCells, key)) continue;
      var ref = namedCells[key];
      if (this.namedRefMatches(ref, target)) {
        delete namedCells[key];
        changed = true;
      }
    }

    if (!cleaned) {
      if (changed) this.saveNamedCells(namedCells);
      return { ok: true, name: '' };
    }

    existing = this.findNamedCellEntry(cleaned);
    if (existing) {
      var existingRef = existing.value;
      if (!this.namedRefMatches(existingRef, target)) {
        return { ok: false, error: 'Name already used by another cell.' };
      }
      delete namedCells[existing.key];
      changed = true;
    }

    namedCells[cleaned] = target;
    this.saveNamedCells(namedCells);
    return { ok: true, name: cleaned };
  }

  namedRefMatches(left, right) {
    if (!left || !right) return false;
    if (left.sheetId !== right.sheetId) return false;
    var leftCell = left.cellId ? String(left.cellId).toUpperCase() : '';
    var rightCell = right.cellId ? String(right.cellId).toUpperCase() : '';
    var leftStart = left.startCellId
      ? String(left.startCellId).toUpperCase()
      : '';
    var rightStart = right.startCellId
      ? String(right.startCellId).toUpperCase()
      : '';
    var leftEnd = left.endCellId ? String(left.endCellId).toUpperCase() : '';
    var rightEnd = right.endCellId ? String(right.endCellId).toUpperCase() : '';
    return (
      leftCell === rightCell && leftStart === rightStart && leftEnd === rightEnd
    );
  }

  clearNamedCellsForSheet(sheetId) {
    var namedCells = this.readNamedCells();
    var changed = false;

    for (var key in namedCells) {
      if (!Object.prototype.hasOwnProperty.call(namedCells, key)) continue;
      var ref = namedCells[key];
      if (ref && ref.sheetId === sheetId) {
        delete namedCells[key];
        changed = true;
      }
    }

    if (changed) this.saveNamedCells(namedCells);
  }
}
