import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Background,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { getRegisteredFormulas } from '../../../../engine/formulas/index.js';
import { getAIResultMode } from '../../../../lib/ai-formula.js';
import {
  CELL_RUN_STATUS_STATES,
  CELL_STATUSES,
  normalizeCellStatusCode,
  runtimeStatusText,
  RUNTIME_STATUS_CODES,
} from '../../../../lib/cell-state.js';
import { parseAttachmentSourceValue } from '../../../../engine/attachment-source.js';
import { requestRecompute } from '../../../metacell/runtime/command-recompute-facade.js';
import {
  buildAttachmentHref,
  buildAttachmentPreviewHref,
  getAttachmentDisplayLabel,
} from '../../../metacell/runtime/attachment-render-runtime.js';
import { deriveCellRunStatus } from '../../../metacell/runtime/cell-run-status.js';
import { collectMentionTokenRanges } from '../../../metacell/runtime/mention-token-highlight-runtime.js';

const FORMULA_DEFINITIONS_BY_NAME = getRegisteredFormulas().reduce((acc, item) => {
  const name = String(item && item.name ? item.name : '').trim().toUpperCase();
  if (name) acc[name] = item;
  return acc;
}, {});
const CELL_GRAPH_CONTROL_EVENT = 'metacells:cell-graph-control';
const NODE_WIDTH = 210;
const NODE_HEIGHT = 156;

function normalizeCellId(value) {
  return String(value || '').replace(/\$/g, '').trim().toUpperCase();
}

function parseCellId(cellId) {
  const match = /^([A-Z]+)([1-9][0-9]*)$/.exec(normalizeCellId(cellId));
  if (!match) return { col: 0, row: 0 };
  let col = 0;
  const letters = match[1];
  for (let index = 0; index < letters.length; index += 1) {
    col = col * 26 + (letters.charCodeAt(index) - 64);
  }
  return { col, row: Number(match[2]) || 0 };
}

function columnIndexToLabel(colIndex) {
  let value = Number(colIndex) || 0;
  let label = '';
  while (value > 0) {
    const modulo = (value - 1) % 26;
    label = String.fromCharCode(65 + modulo) + label;
    value = Math.floor((value - modulo) / 26);
  }
  return label;
}

function getFormulaName(rawValue) {
  const match = /^=\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:\(|$)/.exec(String(rawValue || '').trim());
  return match ? String(match[1] || '').toUpperCase() : '';
}

function getCellKind(app, cellId, rawValue, attachment) {
  const raw = String(rawValue || '').trim();
  const formulaName = getFormulaName(raw);
  const formulaDefinition = formulaName ? FORMULA_DEFINITIONS_BY_NAME[formulaName] : null;
  if (attachment) return 'Artifact';
  if (raw.charAt(0) === '=') return formulaDefinition && formulaDefinition.effectPolicy ? 'Action' : 'Formula';
  const meta = app && typeof app.getCellMeta === 'function' ? app.getCellMeta(cellId) : null;
  const resultMode = getAIResultMode(raw, meta);
  if (resultMode && resultMode !== 'none') return 'AI';
  return raw ? 'Value' : 'Empty';
}

function getCellAIResultMode(app, cellId, rawValue) {
  const meta = app && typeof app.getCellMeta === 'function' ? app.getCellMeta(cellId) : null;
  return getAIResultMode(rawValue, meta) || '';
}

function isContentPreviewKind(kind) {
  const normalized = String(kind || '').toLowerCase();
  return normalized === 'value' || normalized === 'ai';
}

function getAttachmentPreviewKind(attachment) {
  const meta = attachment && typeof attachment === 'object' ? attachment : null;
  if (!meta) return '';
  const type = String(meta.type || '').trim().toLowerCase();
  const name = String(meta.name || '').trim().toLowerCase();
  if (type.indexOf('image/') === 0 || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name)) return 'image';
  if (type.indexOf('video/') === 0 || /\.(mp4|mov|m4v|webm|ogg|ogv)$/i.test(name)) return 'video';
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf';
  return '';
}

function getAttachmentPreviewUrl(app, attachment, previewKind) {
  if (!attachment || !previewKind) return '';
  const grid = app && app.grid ? app.grid : null;
  if (previewKind === 'image') return buildAttachmentPreviewHref(grid, attachment, 'cell');
  if (previewKind === 'video') return buildAttachmentHref(grid, attachment) || buildAttachmentPreviewHref(grid, attachment, 'cell');
  if (previewKind === 'pdf') return buildAttachmentHref(grid, attachment) || buildAttachmentPreviewHref(grid, attachment, 'preview');
  return '';
}

function getMentionDependencies(app, visibleSheetId, rawValue) {
  const ranges = collectMentionTokenRanges(rawValue);
  const result = [];
  ranges.forEach((range) => {
    const body = String(range && range.body ? range.body : '').trim();
    if (!body || body.charAt(0) === '/') return;
    const sheetSplitIndex = body.lastIndexOf('!');
    const sheetName = sheetSplitIndex >= 0 ? body.slice(0, sheetSplitIndex) : '';
    const ref = sheetSplitIndex >= 0 ? body.slice(sheetSplitIndex + 1) : body;
    let sheetId = visibleSheetId;
    if (sheetName && app && typeof app.findSheetIdByName === 'function') {
      sheetId = app.findSheetIdByName(sheetName.replace(/^'|'$/g, '')) || '';
    }
    const cellMatch = /^(\$?[A-Za-z]+\$?[0-9]+)/.exec(ref);
    if (!sheetId || !cellMatch) return;
    result.push({
      sheetId,
      cellId: normalizeCellId(cellMatch[1]),
    });
  });
  return result;
}

function collectDependencies(app, sheetId, cellId, rawValue) {
  const seen = Object.create(null);
  const result = [];
  const add = (dependency) => {
    const depSheetId = String(dependency && dependency.sheetId ? dependency.sheetId : sheetId);
    const depCellId = normalizeCellId(dependency && dependency.cellId);
    const key = `${depSheetId}:${depCellId}`;
    if (!depSheetId || !depCellId || depCellId === cellId || seen[key]) return;
    seen[key] = true;
    result.push({ sheetId: depSheetId, cellId: depCellId });
  };
  if (app && app.formulaEngine && typeof app.formulaEngine.collectCellDependencies === 'function') {
    try {
      app.formulaEngine.collectCellDependencies(sheetId, cellId).forEach(add);
    } catch (_error) {
      // Visual graph should never block workbook rendering.
    }
  }
  getMentionDependencies(app, sheetId, rawValue).forEach(add);
  return result;
}

function getStorageCellRecord(storage, sheetId, cellId) {
  const normalized = normalizeCellId(cellId);
  if (!storage || !sheetId || !normalized) return null;
  if (typeof storage.getCellRecord === 'function') {
    return storage.getCellRecord(sheetId, normalized) || null;
  }
  if (storage.storage && typeof storage.storage.getCellRecord === 'function') {
    return storage.storage.getCellRecord(sheetId, normalized) || null;
  }
  return null;
}

function listGeneratedCellsBySource(storage, sheetId, sourceCellId) {
  const source = normalizeCellId(sourceCellId);
  if (!storage || !sheetId || !source) return [];
  if (typeof storage.listGeneratedCellsBySource === 'function') {
    return storage.listGeneratedCellsBySource(sheetId, source) || [];
  }
  if (storage.storage && typeof storage.storage.listGeneratedCellsBySource === 'function') {
    return storage.storage.listGeneratedCellsBySource(sheetId, source) || [];
  }
  return [];
}

function getCellGeneratedBy(storage, sheetId, cellId) {
  const record = getStorageCellRecord(storage, sheetId, cellId);
  return normalizeCellId(record && record.generatedBy);
}

function getStorageCellMeta(storage, app, sheetId, cellId) {
  const normalized = normalizeCellId(cellId);
  if (app && typeof app.getCellMeta === 'function') {
    const meta = app.getCellMeta(normalized) || null;
    if (meta) return meta;
  }
  if (storage && typeof storage.getCellMeta === 'function') {
    const meta = storage.getCellMeta(sheetId, normalized) || null;
    if (meta) return meta;
  }
  if (storage && storage.storage && typeof storage.storage.getCellMeta === 'function') {
    return storage.storage.getCellMeta(sheetId, normalized) || null;
  }
  const record = getStorageCellRecord(storage, sheetId, normalized);
  return record && record.meta ? record.meta : null;
}

function getStorageCellState(storage, sheetId, cellId) {
  const normalized = normalizeCellId(cellId);
  if (storage && typeof storage.getCellState === 'function') {
    return normalizeCellStatusCode(storage.getCellState(sheetId, normalized), CELL_STATUSES.EMPTY);
  }
  if (storage && storage.storage && typeof storage.storage.getCellState === 'function') {
    return normalizeCellStatusCode(storage.storage.getCellState(sheetId, normalized), CELL_STATUSES.EMPTY);
  }
  const record = getStorageCellRecord(storage, sheetId, normalized);
  return normalizeCellStatusCode(record && (record.state || (record.runtime && record.runtime.state)), CELL_STATUSES.EMPTY);
}

function getStorageCellError(storage, sheetId, cellId) {
  const record = getStorageCellRecord(storage, sheetId, cellId);
  if (!record) return '';
  return String((record.runtime && record.runtime.error) || record.error || '');
}

function getStoredSpillMatrix(record) {
  const runtime = record && typeof record === 'object' && record.runtime && typeof record.runtime === 'object'
    ? record.runtime
    : null;
  const candidates = [
    runtime && runtime.spillMatrix,
    record && record.spillMatrix,
    record && record.runtimeMeta && record.runtimeMeta.spillMatrix,
  ];
  for (let index = 0; index < candidates.length; index += 1) {
    if (Array.isArray(candidates[index])) return candidates[index];
  }
  return [];
}

function addSpillTarget(targets, sheetId, cellId, sourceCellId) {
  const targetCellId = normalizeCellId(cellId);
  const source = normalizeCellId(sourceCellId);
  if (!sheetId || !targetCellId || !source || targetCellId === source) return;
  targets[`${sheetId}:${targetCellId}`] = {
    sourceCellId: source,
  };
}

function collectAISpillTargetCells(app, storage, sheetId, allCells) {
  const targets = Object.create(null);
  const sourceCells = Array.isArray(allCells) ? allCells : [];
  sourceCells.forEach((cellId) => {
    const raw = String(typeof storage.getCellValue === 'function' ? storage.getCellValue(sheetId, cellId) || '' : '');
    const resultMode = getCellAIResultMode(app, cellId, raw);
    if (resultMode !== 'list' && resultMode !== 'table') return;

    listGeneratedCellsBySource(storage, sheetId, cellId).forEach((generatedCellId) => {
      addSpillTarget(targets, sheetId, generatedCellId, cellId);
    });

    const source = parseCellId(cellId);
    if (!source.col || !source.row) return;
    const record = getStorageCellRecord(storage, sheetId, cellId);
    const matrix = getStoredSpillMatrix(record);
    matrix.forEach((rowValues, rowIndex) => {
      const values = Array.isArray(rowValues) ? rowValues : [rowValues];
      values.forEach((_value, colIndex) => {
        const targetCellId = `${columnIndexToLabel(source.col + colIndex)}${source.row + rowIndex + 1}`;
        addSpillTarget(targets, sheetId, targetCellId, cellId);
      });
    });
  });
  return targets;
}

function getGraphRunStatus(app, storage, sheetId, cellId, raw, computed, display, attachment, aiResultMode) {
  const normalized = normalizeCellId(cellId);
  const cellMeta = getStorageCellMeta(storage, app, sheetId, normalized);
  const cellState = getStorageCellState(storage, sheetId, normalized);
  const errorHint = getStorageCellError(storage, sheetId, normalized);
  return deriveCellRunStatus(app, sheetId, normalized, {
    raw,
    cellMeta,
    cellState,
    errorHint,
    displayValue: display,
    computedValue: computed,
    waitingDependencyRefs: [],
    attachment,
    isFormula: String(raw || '').trim().charAt(0) === '=',
    aiResultMode,
    aiFormula: !!aiResultMode,
  });
}

function isBlockingRunStatus(runStatus) {
  const state = String(runStatus && runStatus.state ? runStatus.state : '');
  return (
    state === CELL_RUN_STATUS_STATES.RUNNING ||
    state === CELL_RUN_STATUS_STATES.WAITING ||
    state === CELL_RUN_STATUS_STATES.STALE
  );
}

function compareCellAddress(leftCellId, rightCellId) {
  const left = parseCellId(leftCellId);
  const right = parseCellId(rightCellId);
  return left.row === right.row ? left.col - right.col : left.row - right.row;
}

function resolveGraphDepths(nodes, visibleSheetId) {
  const nodeByKey = nodes.reduce((acc, node) => {
    acc[node.key] = node;
    return acc;
  }, Object.create(null));
  const depthByKey = Object.create(null);
  const resolveDepth = (node, stack = Object.create(null)) => {
    if (!node) return 0;
    if (depthByKey[node.key] != null) return depthByKey[node.key];
    if (stack[node.key]) return 0;
    stack[node.key] = true;
    let depth = 0;
    node.dependencies.forEach((cellId) => {
      const dependency = nodeByKey[`${visibleSheetId}:${cellId}`];
      depth = Math.max(depth, resolveDepth(dependency, stack) + 1);
    });
    delete stack[node.key];
    depthByKey[node.key] = depth;
    return depth;
  };
  nodes.forEach((node) => resolveDepth(node));
  return depthByKey;
}

function layoutGraphNodes(nodes, visibleSheetId, direction = 'right') {
  const columnGap = 128;
  const rowGap = 46;
  const padding = 48;
  const isTopDown = direction === 'down';
  const nodeByKey = nodes.reduce((acc, node) => {
    acc[node.key] = node;
    return acc;
  }, Object.create(null));
  const connectedNodes = [];
  const isolatedNodes = [];
  nodes.forEach((node) => {
    if (node.dependencies.length || node.downstreamCount > 0) {
      connectedNodes.push(node);
    } else {
      isolatedNodes.push(node);
    }
  });
  const layoutNodes = connectedNodes.length ? connectedNodes : isolatedNodes;
  const depthByKey = resolveGraphDepths(layoutNodes, visibleSheetId);
  const childrenByKey = Object.create(null);
  layoutNodes.forEach((node) => {
    node.dependencies.forEach((cellId) => {
      const dependency = nodeByKey[`${visibleSheetId}:${cellId}`];
      if (!dependency || !layoutNodes.includes(dependency)) return;
      if (!childrenByKey[dependency.key]) childrenByKey[dependency.key] = [];
      childrenByKey[dependency.key].push(node);
    });
  });
  Object.keys(childrenByKey).forEach((key) => {
    childrenByKey[key].sort((a, b) => {
      const depthDiff = (depthByKey[a.key] || 0) - (depthByKey[b.key] || 0);
      return depthDiff || compareCellAddress(a.cellId, b.cellId);
    });
  });
  const branchOrderByKey = Object.create(null);
  let nextBranchOrder = 0;
  const assignBranchOrder = (node, stack = Object.create(null)) => {
    if (!node) return nextBranchOrder;
    if (branchOrderByKey[node.key] != null) return branchOrderByKey[node.key];
    if (stack[node.key]) {
      branchOrderByKey[node.key] = nextBranchOrder;
      nextBranchOrder += 1;
      return branchOrderByKey[node.key];
    }
    stack[node.key] = true;
    const children = childrenByKey[node.key] || [];
    if (!children.length) {
      branchOrderByKey[node.key] = nextBranchOrder;
      nextBranchOrder += 1;
    } else {
      const childOrders = children.map((child) => assignBranchOrder(child, stack));
      branchOrderByKey[node.key] = childOrders[0];
    }
    delete stack[node.key];
    return branchOrderByKey[node.key];
  };
  const roots = layoutNodes
    .filter((node) => !node.dependencies.some((cellId) => nodeByKey[`${visibleSheetId}:${cellId}`] && layoutNodes.includes(nodeByKey[`${visibleSheetId}:${cellId}`])))
    .sort((a, b) => compareCellAddress(a.cellId, b.cellId));
  roots.forEach((node) => assignBranchOrder(node));
  layoutNodes
    .slice()
    .sort((a, b) => (depthByKey[a.key] || 0) - (depthByKey[b.key] || 0) || compareCellAddress(a.cellId, b.cellId))
    .forEach((node) => assignBranchOrder(node));

  const columns = new Map();
  layoutNodes.forEach((node) => {
    const depth = depthByKey[node.key] || 0;
    if (!columns.has(depth)) columns.set(depth, []);
    columns.get(depth).push(node);
  });
  let maxPositionX = padding + NODE_WIDTH;
  let maxPositionY = padding + NODE_HEIGHT;
  Array.from(columns.entries()).forEach(([depth, columnNodes]) => {
    const occupiedLanes = [];
    columnNodes.sort((a, b) => {
      const orderDiff = (branchOrderByKey[a.key] || 0) - (branchOrderByKey[b.key] || 0);
      return orderDiff || compareCellAddress(a.cellId, b.cellId);
    });
    columnNodes.forEach((node) => {
      const preferredLane = Math.max(0, Math.round(branchOrderByKey[node.key] || 0));
      let lane = preferredLane;
      while (occupiedLanes[lane]) lane += 1;
      occupiedLanes[lane] = true;
      if (isTopDown) {
        node.x = padding + lane * (NODE_WIDTH + columnGap);
        node.y = padding + depth * (NODE_HEIGHT + rowGap);
      } else {
        node.x = padding + depth * (NODE_WIDTH + columnGap);
        node.y = padding + lane * (NODE_HEIGHT + rowGap);
      }
      maxPositionX = Math.max(maxPositionX, node.x + NODE_WIDTH);
      maxPositionY = Math.max(maxPositionY, node.y + NODE_HEIGHT);
    });
  });
  if (connectedNodes.length && isolatedNodes.length) {
    const isolatedStartX = isTopDown ? padding : maxPositionX + columnGap * 1.5;
    const isolatedStartY = isTopDown ? maxPositionY + rowGap * 1.5 : padding;
    isolatedNodes
      .sort((a, b) => compareCellAddress(a.cellId, b.cellId))
      .forEach((node, index) => {
        if (isTopDown) {
          node.x = isolatedStartX + index * (NODE_WIDTH + columnGap);
          node.y = isolatedStartY;
        } else {
          node.x = isolatedStartX;
          node.y = isolatedStartY + index * (NODE_HEIGHT + rowGap);
        }
        maxPositionX = Math.max(maxPositionX, node.x + NODE_WIDTH);
        maxPositionY = Math.max(maxPositionY, node.y + NODE_HEIGHT);
      });
  }
  return {
    nodes,
    width: Math.max(900, maxPositionX + padding),
    height: Math.max(560, maxPositionY + padding),
  };
}

function buildCellGraphModel(workbookUiState, appRef) {
  const app = appRef && appRef.current ? appRef.current : null;
  const storage = app && app.storage ? app.storage : null;
  const visibleSheetId = String(
    (workbookUiState && workbookUiState.visibleSheetId) ||
      (app && app.activeSheetId) ||
      '',
  );
  if (!app || !storage || !visibleSheetId || typeof storage.listAllCellIds !== 'function') {
    return { nodes: [], edges: [], width: 900, height: 560 };
  }
  const allCells = storage
    .listAllCellIds()
    .filter((entry) => String(entry && entry.sheetId || '') === visibleSheetId)
    .map((entry) => normalizeCellId(entry && entry.cellId))
    .filter(Boolean);
  const aiSpillTargets = collectAISpillTargetCells(app, storage, visibleSheetId, allCells);
  const nodeByKey = Object.create(null);
  const edges = [];
  const edgeById = Object.create(null);
  const addEdge = (id, from, to, relation = 'dependency') => {
    if (!id || !from || !to || from === to || edgeById[id]) return false;
    edgeById[id] = true;
    edges.push({
      id,
      from,
      to,
      relation,
    });
    return true;
  };
  const addNode = (cellId, rawValue = '') => {
    const key = `${visibleSheetId}:${cellId}`;
    if (nodeByKey[key]) return nodeByKey[key];
    const raw = String(rawValue || (typeof storage.getCellValue === 'function' ? storage.getCellValue(visibleSheetId, cellId) : '') || '');
    const display = String(typeof storage.getCellDisplayValue === 'function' ? storage.getCellDisplayValue(visibleSheetId, cellId) || '' : '');
    const computed = String(typeof storage.getCellComputedValue === 'function' ? storage.getCellComputedValue(visibleSheetId, cellId) || '' : '');
    const attachment = parseAttachmentSourceValue(computed || display || raw);
    const kind = getCellKind(app, cellId, raw, attachment);
    const aiResultMode = kind === 'AI' ? getCellAIResultMode(app, cellId, raw) : '';
    const runStatus = getGraphRunStatus(app, storage, visibleSheetId, cellId, raw, computed, display, attachment, aiResultMode);
    const isBlockedByRunStatus = isBlockingRunStatus(runStatus);
    const attachmentPreviewKind = getAttachmentPreviewKind(attachment);
    const attachmentPreviewUrl = getAttachmentPreviewUrl(app, attachment, attachmentPreviewKind);
    const attachmentLabel = attachment ? getAttachmentDisplayLabel(attachment) : '';
    const cellMeta = getStorageCellMeta(storage, app, visibleSheetId, cellId);
    const graphMeta = cellMeta && cellMeta.graph && typeof cellMeta.graph === 'object' ? cellMeta.graph : {};
    const savedTitle = normalizeGraphCellTitle(graphMeta.title);
    const previewText = String(display || computed || raw || '').trim();
    const spillTarget = aiSpillTargets[key] || null;
    const generatedBy = getCellGeneratedBy(storage, visibleSheetId, cellId);
    const isFutureSpillTarget = !!(
      spillTarget &&
      (!raw.trim() || generatedBy === normalizeCellId(spillTarget.sourceCellId))
    );
    const node = {
      key,
      sheetId: visibleSheetId,
      cellId,
      raw,
      value: display || computed,
      attachment,
      attachmentLabel,
      title: savedTitle || buildGraphCellTitleFallback(cellId, raw, display || computed, attachmentLabel),
      titleSource: savedTitle ? String(graphMeta.titleSource || '') : 'fallback',
      attachmentPreviewKind,
      attachmentPreviewUrl,
      formulaName: getFormulaName(raw),
      kind,
      aiResultMode,
      runStatus,
      isBlockedByRunStatus,
      isFutureSpillTarget,
      futureSpillSourceCellId: isFutureSpillTarget ? normalizeCellId(spillTarget.sourceCellId) : '',
      previewText,
      hasContentPreview: isContentPreviewKind(kind) && !!previewText,
      hasArtifactPreview: kind === 'Artifact' && !!attachmentPreviewKind && !!attachmentPreviewUrl,
      dependencies: [],
      downstreamCount: 0,
    };
    nodeByKey[key] = node;
    return node;
  };
  allCells.forEach((cellId) => {
    const raw = String(typeof storage.getCellValue === 'function' ? storage.getCellValue(visibleSheetId, cellId) || '' : '');
    const display = String(typeof storage.getCellDisplayValue === 'function' ? storage.getCellDisplayValue(visibleSheetId, cellId) || '' : '');
    const computed = String(typeof storage.getCellComputedValue === 'function' ? storage.getCellComputedValue(visibleSheetId, cellId) || '' : '');
    if (!raw && !display && !computed) return;
    const node = addNode(cellId, raw);
    const dependencies = collectDependencies(app, visibleSheetId, cellId, raw)
      .filter((dependency) => String(dependency.sheetId || '') === visibleSheetId);
    node.dependencies = dependencies.map((dependency) => dependency.cellId);
    dependencies.forEach((dependency) => {
      const source = addNode(dependency.cellId);
      if (addEdge(`${dependency.cellId}->${cellId}`, source.key, node.key)) {
        source.downstreamCount += 1;
      }
    });
  });
  Object.values(nodeByKey).forEach((node) => {
    const sourceCellId = normalizeCellId(node.futureSpillSourceCellId);
    if (!node.isFutureSpillTarget || !sourceCellId) return;
    const source = addNode(sourceCellId);
    if (!node.dependencies.includes(sourceCellId)) {
      node.dependencies.push(sourceCellId);
    }
    if (addEdge(`${sourceCellId}->${node.cellId}:spill-fill`, source.key, node.key, 'spill-fill')) {
      source.downstreamCount += 1;
    }
  });
  const layout = layoutGraphNodes(Object.values(nodeByKey), visibleSheetId, 'down');
  return {
    nodes: layout.nodes,
    edges,
    visibleSheetId,
    width: layout.width,
    height: layout.height,
  };
}

function truncateText(value, maxLength) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(0, maxLength - 3))}...`;
}

function normalizeGraphCellTitle(value) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, 80);
}

function buildGraphCellTitleFallback(cellId, rawValue, value, attachmentLabel) {
  const raw = String(rawValue || '').trim();
  const formulaName = getFormulaName(raw);
  if (attachmentLabel) return normalizeGraphCellTitle(attachmentLabel);
  if (formulaName) return normalizeGraphCellTitle(`${formulaName} formula`);
  const source = String(raw || value || '').replace(/^['>#]\s*/, '').trim();
  if (source) return normalizeGraphCellTitle(source);
  return normalizeGraphCellTitle(cellId || 'Cell');
}

function isRunnableNode(node) {
  const raw = String(node && node.raw ? node.raw : '').trim();
  const kind = String(node && node.kind ? node.kind : '');
  return !!raw && (raw.charAt(0) === '=' || kind === 'AI' || kind === 'Action');
}

function getCellInput(app, cellId) {
  const normalized = normalizeCellId(cellId);
  if (!app || !normalized) return null;
  if (typeof app.ensureGridCapacityForCellIds === 'function') {
    app.ensureGridCapacityForCellIds([normalized]);
  } else if (typeof app.ensureGridCapacityForCell === 'function') {
    app.ensureGridCapacityForCell(normalized);
  }
  if (typeof app.getCellInput === 'function') return app.getCellInput(normalized);
  return app.inputById && app.inputById[normalized] ? app.inputById[normalized] : null;
}

function selectGraphCell(app, cellId, onSelectCell) {
  const normalized = normalizeCellId(cellId);
  if (!normalized) return null;
  if (typeof onSelectCell === 'function') onSelectCell(normalized);
  const input = getCellInput(app, normalized);
  if (input && typeof app.setActiveInput === 'function') {
    app.setActiveInput(input);
  } else if (app) {
    app.activeCellId = normalized;
    if (typeof app.publishUiState === 'function') app.publishUiState({ immediate: true });
  }
  return input;
}

function runGraphCell(appRef, node, onSelectCell) {
  const app = appRef && appRef.current ? appRef.current : null;
  if (!app || !node) return;
  if (node.isBlockedByRunStatus) return;
  const input = selectGraphCell(app, node.cellId, onSelectCell);
  if (input && typeof app.runFormulaForCell === 'function') {
    app.runFormulaForCell(input);
    return;
  }
  if (typeof app.runManualAIUpdate === 'function') {
    app.runManualAIUpdate({
      cellId: node.cellId,
      cellIds: [node.cellId],
      forceRefreshAI: true,
    });
  }
}

function recalcGraphCell(appRef, node, onSelectCell) {
  const app = appRef && appRef.current ? appRef.current : null;
  if (!app || !node) return;
  if (node.isBlockedByRunStatus) return;
  selectGraphCell(app, node.cellId, onSelectCell);
  requestRecompute(app, {
    reason: 'graph-recalc',
    preferServerRefresh: true,
    computeOptions: {
      bypassPendingEdit: true,
      forceRefreshAI: true,
      manualTriggerAI: true,
      skipExpectedRevision: true,
      targetCellIds: [node.cellId],
    },
  });
}

function stopGraphCell(appRef, node, onSelectCell) {
  const app = appRef && appRef.current ? appRef.current : null;
  if (!app || !node) return;
  selectGraphCell(app, node.cellId, onSelectCell);
  if (typeof app.repairStuckCellsOnServer === 'function') {
    Promise.resolve(
      app.repairStuckCellsOnServer(node.sheetId || app.activeSheetId, [node.cellId], {
        cancelActiveJobs: true,
        staleAfterMs: 0,
      }),
    ).finally(() => {
      if (typeof app.publishUiState === 'function') app.publishUiState({ immediate: true });
    });
  }
}

function GraphIcon({ kind }) {
  const normalized = String(kind || '').toLowerCase();
  if (normalized === 'formula') {
    return <path d="M4 7h5l2 10h5" />;
  }
  if (normalized === 'action') {
    return <path d="m13 2-8 11h6l-1 9 9-13h-6l1-7z" />;
  }
  if (normalized === 'ai') {
    return <>
      <path d="M12 3v3" />
      <path d="M12 18v3" />
      <path d="M3 12h3" />
      <path d="M18 12h3" />
      <path d="m7.8 7.8 2.1 2.1" />
      <path d="m14.1 14.1 2.1 2.1" />
      <path d="m16.2 7.8-2.1 2.1" />
      <path d="m9.9 14.1-2.1 2.1" />
    </>;
  }
  if (normalized === 'artifact') {
    return <>
      <path d="M14 2H7a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7z" />
      <path d="M14 2v5h5" />
    </>;
  }
  return <>
    <path d="M4 7h16" />
    <path d="M4 12h12" />
    <path d="M4 17h9" />
  </>;
}

function AIResultModeIcon({ mode }) {
  const normalized = String(mode || '').toLowerCase();
  if (normalized === 'table') {
    return <>
      <path d="M4 5h16v14H4z" />
      <path d="M4 10h16" />
      <path d="M4 15h16" />
      <path d="M10 5v14" />
      <path d="M16 5v14" />
    </>;
  }
  if (normalized === 'list') {
    return <>
      <path d="M8 6h12" />
      <path d="M8 12h12" />
      <path d="M8 18h12" />
      <path d="M4 6h.01" />
      <path d="M4 12h.01" />
      <path d="M4 18h.01" />
    </>;
  }
  if (normalized === 'value') {
    return <>
      <path d="M5 7h14" />
      <path d="M5 12h10" />
      <path d="M5 17h12" />
    </>;
  }
  return null;
}

function StatusIcon({ state }) {
  const normalized = String(state || '').toLowerCase();
  if (normalized === CELL_RUN_STATUS_STATES.ERROR) {
    return <>
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
      <path d="M10.3 3.9 2.8 17a2 2 0 0 0 1.7 3h15a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
    </>;
  }
  if (normalized === CELL_RUN_STATUS_STATES.WAITING) {
    return <>
      <path d="M6 3h12" />
      <path d="M6 21h12" />
      <path d="M8 3c0 5 8 5 8 9s-8 4-8 9" />
      <path d="M16 3c0 5-8 5-8 9s8 4 8 9" />
    </>;
  }
  if (normalized === CELL_RUN_STATUS_STATES.STALE) {
    return <>
      <path d="M21 12a9 9 0 0 1-15.4 6.4" />
      <path d="M3 12A9 9 0 0 1 18.4 5.6" />
      <path d="M3 18v-5h5" />
      <path d="M21 6v5h-5" />
    </>;
  }
  if (normalized === CELL_RUN_STATUS_STATES.RUNNING) {
    return <>
      <path d="M12 2v4" />
      <path d="M12 18v4" />
      <path d="M4.9 4.9 7.7 7.7" />
      <path d="m16.3 16.3 2.8 2.8" />
      <path d="M2 12h4" />
      <path d="M18 12h4" />
      <path d="m4.9 19.1 2.8-2.8" />
      <path d="m16.3 7.7 2.8-2.8" />
    </>;
  }
  return <>
    <path d="m5 12 4 4L19 6" />
  </>;
}

function ArtifactTypeIcon({ kind }) {
  const normalized = String(kind || '').toLowerCase();
  if (normalized === 'image') {
    return <>
      <path d="M5 5h14v14H5z" />
      <path d="m5 15 4-4 4 4 2-2 4 4" />
      <path d="M14 9h.01" />
    </>;
  }
  if (normalized === 'video') {
    return <>
      <path d="M5 6h11v12H5z" />
      <path d="m16 10 4-3v10l-4-3z" />
    </>;
  }
  if (normalized === 'pdf') {
    return <>
      <path d="M7 3h7l5 5v13H7z" />
      <path d="M14 3v5h5" />
      <path d="M9 16h6" />
      <path d="M9 12h3" />
    </>;
  }
  return <>
    <path d="M14 2H7a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7z" />
    <path d="M14 2v5h5" />
  </>;
}

function IconButton({ label, children, disabled, onClick }) {
  return (
    <button
      type="button"
      className="workbook-cell-graph__node-action nodrag nopan"
      disabled={disabled}
      aria-label={label}
      title={label}
      onClick={(event) => {
        event.stopPropagation();
        if (!disabled && typeof onClick === 'function') onClick();
      }}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        {children}
      </svg>
    </button>
  );
}

const CellGraphNode = memo(function CellGraphNode({ data, selected }) {
  const node = data && data.node ? data.node : {};
  const blocked = node.isBlockedByRunStatus === true;
  const runnable = isRunnableNode(node) && !blocked;
  const normalizedKind = String(node.kind || '').toLowerCase();
  const kindLabel = normalizedKind === 'value' || normalizedKind === 'artifact' ? '' : String(node.kind || '');
  const runStatus = node.runStatus && typeof node.runStatus === 'object' ? node.runStatus : {};
  const runState = String(runStatus.state || CELL_RUN_STATUS_STATES.IDLE).toLowerCase();
  const statusLabel = String(runStatus.title || (blocked ? runtimeStatusText(RUNTIME_STATUS_CODES.CALCULATING) : '') || runState || '');
  const aiResultMode = String(node.aiResultMode || '').toLowerCase();
  const artifactPreviewKind = String(node.attachmentPreviewKind || '').toLowerCase();
  const artifactTypeLabel = artifactPreviewKind || 'file';
  const layoutDirection = data && data.layoutDirection === 'down' ? 'down' : 'right';
  const targetPosition = layoutDirection === 'down' ? Position.Top : Position.Left;
  const sourcePosition = layoutDirection === 'down' ? Position.Bottom : Position.Right;
  const titleText = truncateText(node.title || node.cellId || 'Cell', 54);
  const nodeClass = `workbook-cell-graph__node is-${String(node.kind || 'value').toLowerCase()}${node.hasContentPreview ? ' has-content-preview' : ''}${node.hasArtifactPreview ? ' has-artifact-preview' : ''}${node.isFutureSpillTarget ? ' is-future-spill-target' : ''}${blocked ? ' is-processing' : ''} is-run-${runState}${selected || data.active ? ' is-active' : ''}`;
  return (
    <div
      className={nodeClass}
      data-cell-id={node.cellId}
      data-future-spill-source-cell-id={node.futureSpillSourceCellId || undefined}
      title={node.isFutureSpillTarget ? `Future AI spill cell from ${node.futureSpillSourceCellId}` : undefined}
      aria-label={node.isFutureSpillTarget ? `${node.cellId}, future AI spill cell from ${node.futureSpillSourceCellId}` : undefined}
    >
      <Handle type="target" position={targetPosition} className="workbook-cell-graph__handle" />
      <span className="workbook-cell-graph__node-head">
        <span className="workbook-cell-graph__node-id">
          <svg className="workbook-cell-graph__node-type-icon" viewBox="0 0 24 24" aria-hidden="true">
            <GraphIcon kind={node.kind} />
          </svg>
          {node.cellId}
        </span>
        {kindLabel ? <span className="workbook-cell-graph__node-kind">{kindLabel}</span> : null}
      </span>
      {aiResultMode ? <span className={`workbook-cell-graph__ai-result-mode is-${aiResultMode}`} title={`AI ${aiResultMode}`} aria-label={`AI ${aiResultMode}`}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <AIResultModeIcon mode={aiResultMode} />
          </svg>
        </span> : null}
      {normalizedKind === 'artifact' ? <span className={`workbook-cell-graph__artifact-type is-${artifactTypeLabel}`} title={`Artifact ${artifactTypeLabel}`} aria-label={`Artifact ${artifactTypeLabel}`}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <ArtifactTypeIcon kind={artifactTypeLabel} />
          </svg>
        </span> : null}
      {runState && runState !== CELL_RUN_STATUS_STATES.IDLE && runState !== CELL_RUN_STATUS_STATES.RESOLVED ? <span className={`workbook-cell-graph__status-badge is-${runState}`} title={runStatus.detail || statusLabel} aria-label={`${node.cellId} ${statusLabel}`}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <StatusIcon state={runState} />
          </svg>
        </span> : null}
      <span className="workbook-cell-graph__node-title">{titleText}</span>
      {node.hasArtifactPreview ? <span className={`workbook-cell-graph__artifact-preview is-${node.attachmentPreviewKind}`}>
          {node.attachmentPreviewKind === 'image' ? <img src={node.attachmentPreviewUrl} alt="" /> : null}
          {node.attachmentPreviewKind === 'video' ? <video src={node.attachmentPreviewUrl} muted playsInline preload="metadata" /> : null}
          {node.attachmentPreviewKind === 'pdf' ? <span className="workbook-cell-graph__artifact-preview-pdf">
              <span>PDF</span>
              <span>{truncateText(node.attachmentLabel || 'Document preview', 42)}</span>
            </span> : null}
        </span> : null}
      {node.hasContentPreview ? <span className="workbook-cell-graph__node-preview">
          {truncateText(node.previewText, 132)}
        </span> : null}
      <span className="workbook-cell-graph__node-meta">
        <span className="workbook-cell-graph__node-actions">
          <IconButton label={`Run ${node.cellId}`} disabled={!runnable} onClick={() => data.onRun(node)}>
            <path d="M8 5v14l11-7z" />
          </IconButton>
          <IconButton label={`Recalculate ${node.cellId}`} disabled={!runnable} onClick={() => data.onRecalc(node)}>
            <path d="M21 12a9 9 0 0 1-15.4 6.4" />
            <path d="M3 12A9 9 0 0 1 18.4 5.6" />
            <path d="M3 18v-5h5" />
            <path d="M21 6v5h-5" />
          </IconButton>
          <IconButton label={`Stop ${node.cellId}`} disabled={!blocked} onClick={() => data.onStop(node)}>
            <path d="M6 6h12v12H6z" />
          </IconButton>
        </span>
      </span>
      {blocked ? <span className="workbook-cell-graph__processing-overlay" aria-hidden="true">
          <span className="workbook-cell-graph__processing-spinner" />
          <span>{statusLabel}</span>
        </span> : null}
      <Handle type="source" position={sourcePosition} className="workbook-cell-graph__handle" />
    </div>
  );
});

const NODE_TYPES = { cellGraph: CellGraphNode };

function WorkbookCellGraphFlow({
  workbookUiState,
  appRef,
  onSelectCell,
}) {
  const flow = useReactFlow();
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const [layoutDirection, setLayoutDirection] = useState('down');
  const activeCellId = normalizeCellId(
    (workbookUiState && (workbookUiState.activeCellId || workbookUiState.activeInputId)) || '',
  );
  const graph = useMemo(
    () => buildCellGraphModel(workbookUiState, appRef),
    [
      workbookUiState,
      appRef,
      workbookUiState && workbookUiState.visibleSheetId,
      workbookUiState && workbookUiState.activeCellId,
      workbookUiState && workbookUiState.formulaValue,
    ],
  );
  const handleSelect = useCallback((cellId) => {
    const app = appRef && appRef.current ? appRef.current : null;
    selectGraphCell(app, cellId, onSelectCell);
  }, [appRef, onSelectCell]);
  const handleRun = useCallback((node) => {
    runGraphCell(appRef, node, onSelectCell);
  }, [appRef, onSelectCell]);
  const handleRecalc = useCallback((node) => {
    recalcGraphCell(appRef, node, onSelectCell);
  }, [appRef, onSelectCell]);
  const handleStop = useCallback((node) => {
    stopGraphCell(appRef, node, onSelectCell);
  }, [appRef, onSelectCell]);
  const flowNodes = useMemo(() => graph.nodes.map((node) => ({
    id: node.key,
    type: 'cellGraph',
    position: { x: node.x, y: node.y },
    data: {
      node,
      active: node.cellId === activeCellId,
      layoutDirection,
      onRun: handleRun,
      onRecalc: handleRecalc,
      onStop: handleStop,
    },
    selected: node.cellId === activeCellId,
    draggable: true,
  })), [activeCellId, graph.nodes, handleRun, handleRecalc, handleStop, layoutDirection]);
  const flowEdges = useMemo(() => graph.edges.map((edge) => ({
    id: edge.id,
    source: edge.from,
    target: edge.to,
    type: 'smoothstep',
    markerEnd: { type: MarkerType.ArrowClosed },
    className: `workbook-cell-graph__edge is-${String(edge.relation || 'dependency')}`,
  })), [graph.edges]);
  useEffect(() => {
    setNodes((currentNodes) => {
      const currentById = currentNodes.reduce((acc, node) => {
        acc[node.id] = node;
        return acc;
      }, Object.create(null));
      return flowNodes.map((node) => {
        const current = currentById[node.id];
        return current
          ? {
              ...node,
              position: current.position || node.position,
              selected: node.selected,
            }
          : node;
      });
    });
  }, [flowNodes, setNodes]);
  useEffect(() => {
    setEdges(flowEdges);
  }, [flowEdges, setEdges]);
  const handleFitView = useCallback(() => {
    flow.fitView({ padding: 0.18, duration: 260 });
  }, [flow]);
  const handleAutoLayout = useCallback((direction) => {
    const nextDirection = direction === 'down' ? 'down' : 'right';
    const layout = layoutGraphNodes(
      graph.nodes.map((node) => ({ ...node, dependencies: [...node.dependencies] })),
      graph.visibleSheetId || (workbookUiState && workbookUiState.visibleSheetId) || '',
      nextDirection,
    );
    const positionById = layout.nodes.reduce((acc, node) => {
      acc[node.key] = { x: node.x, y: node.y };
      return acc;
    }, Object.create(null));
    setLayoutDirection(nextDirection);
    setNodes((currentNodes) => currentNodes.map((node) => ({
      ...node,
      position: positionById[node.id] || node.position,
      data: {
        ...node.data,
        layoutDirection: nextDirection,
      },
    })));
    window.setTimeout(() => {
      flow.fitView({ padding: 0.18, duration: 260 });
    }, 30);
  }, [flow, graph.nodes, graph.visibleSheetId, setNodes, workbookUiState]);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return undefined;
    }
    const handleGraphControl = (event) => {
      const action = String(event && event.detail && event.detail.action || '');
      if (action === 'fit') {
        handleFitView();
        return;
      }
      if (action === 'layout-down') {
        handleAutoLayout('down');
        return;
      }
      if (action === 'layout-right') {
        handleAutoLayout('right');
      }
    };
    window.addEventListener(CELL_GRAPH_CONTROL_EVENT, handleGraphControl);
    return () => {
      window.removeEventListener(CELL_GRAPH_CONTROL_EVENT, handleGraphControl);
    };
  }, [handleAutoLayout, handleFitView]);
  return (
    <div className="workbook-cell-graph" data-testid="workbook-cell-graph">
      {graph.nodes.length ? (
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          nodeTypes={NODE_TYPES}
          onNodeClick={(_event, node) => {
            const cellId = node && node.data && node.data.node ? node.data.node.cellId : '';
            handleSelect(cellId);
          }}
          minZoom={0.2}
          maxZoom={2}
          fitView
          fitViewOptions={{ padding: 0.18 }}
          nodesDraggable
          nodesConnectable={false}
          elementsSelectable
          panOnDrag
          panOnScroll={false}
          zoomOnScroll
          zoomOnPinch
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={28} size={1} />
          <MiniMap pannable zoomable nodeStrokeWidth={2} />
        </ReactFlow>
      ) : (
        <div className="workbook-cell-graph__empty">No visible cells with content on this sheet.</div>
      )}
    </div>
  );
}

export function WorkbookCellGraphView(props) {
  return (
    <ReactFlowProvider>
      <WorkbookCellGraphFlow {...props} />
    </ReactFlowProvider>
  );
}
