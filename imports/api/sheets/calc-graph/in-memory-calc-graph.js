import {
  getCellGeneratedByText,
  getCellSourceText,
  getWorkbookCellRecord,
  listWorkbookCellEntries,
} from '../cell-record-helpers.js';

function makeNodeKey(sheetId, cellId) {
  const normalizedSheetId = String(sheetId || '');
  const normalizedCellId = String(cellId || '').toUpperCase();
  return normalizedSheetId && normalizedCellId
    ? `${normalizedSheetId}:${normalizedCellId}`
    : '';
}

function register(bucket, key, nodeKey) {
  const normalizedKey = String(key || '');
  const normalizedNodeKey = String(nodeKey || '');
  if (!normalizedKey || !normalizedNodeKey) return;
  if (!Array.isArray(bucket[normalizedKey])) bucket[normalizedKey] = [];
  if (bucket[normalizedKey].indexOf(normalizedNodeKey) === -1) {
    bucket[normalizedKey].push(normalizedNodeKey);
  }
}

function normalizeDependencyEntry(entryValue) {
  const entry =
    entryValue && typeof entryValue === 'object' ? entryValue : {};
  return {
    cells: Array.isArray(entry.cells) ? entry.cells : [],
    namedRefs: Array.isArray(entry.namedRefs) ? entry.namedRefs : [],
    channelLabels: Array.isArray(entry.channelLabels)
      ? entry.channelLabels
      : [],
    attachments: Array.isArray(entry.attachments) ? entry.attachments : [],
  };
}

function cloneDependencyEntry(entryValue) {
  const entry = normalizeDependencyEntry(entryValue);
  return {
    cells: entry.cells
      .map((item) =>
        item && typeof item === 'object'
          ? {
              sheetId: String(item.sheetId || ''),
              cellId: String(item.cellId || '').toUpperCase(),
            }
          : null,
      )
      .filter(Boolean),
    namedRefs: entry.namedRefs
      .map((name) => String(name || '').trim())
      .filter(Boolean),
    channelLabels: entry.channelLabels
      .map((label) => String(label || '').trim())
      .filter(Boolean),
    attachments: entry.attachments
      .map((item) =>
        item && typeof item === 'object'
          ? {
              sheetId: String(item.sheetId || ''),
              cellId: String(item.cellId || '').toUpperCase(),
            }
          : null,
      )
      .filter(Boolean),
  };
}

function nextGraphRevision(previousRevision) {
  const numeric = Number(previousRevision || 0);
  if (Number.isFinite(numeric) && numeric > 0) return String(numeric + 1);
  return '1';
}

function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function hashString(value) {
  const source = String(value == null ? '' : value);
  let hash = 2166136261;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a32:${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function splitNodeKey(nodeKey) {
  const raw = String(nodeKey || '');
  const separatorIndex = raw.indexOf(':');
  if (separatorIndex === -1) return null;
  const sheetId = raw.slice(0, separatorIndex);
  const cellId = raw.slice(separatorIndex + 1).toUpperCase();
  return sheetId && cellId ? { sheetId, cellId } : null;
}

function getWorkbookCellForNodeKey(workbookData, nodeKey) {
  const parts = splitNodeKey(nodeKey);
  if (!parts) return null;
  return getWorkbookCellRecord(workbookData, parts.sheetId, parts.cellId);
}

function buildNodeMetadata(nodeKey, dependencyEntry, workbookData, options = {}) {
  const override =
    options.nodeMetaByKey &&
    options.nodeMetaByKey[nodeKey] &&
    typeof options.nodeMetaByKey[nodeKey] === 'object'
      ? options.nodeMetaByKey[nodeKey]
      : {};
  const cell = getWorkbookCellForNodeKey(workbookData, nodeKey);
  const source = getCellSourceText(cell);
  return {
    sourceVersion:
      Number(override.sourceVersion) ||
      Number(cell && (cell.sourceVersion || cell.version)) ||
      0,
    formulaHash: String(override.formulaHash || hashString(source)),
    dependencyHash: String(
      override.dependencyHash || hashString(stableStringify(dependencyEntry)),
    ),
  };
}

function clonePlainObjectMap(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : {};
  return Object.keys(source).reduce((acc, key) => {
    const item = source[key];
    if (Array.isArray(item)) {
      acc[key] = item.map((entry) =>
        entry && typeof entry === 'object' ? { ...entry } : entry,
      );
      return acc;
    }
    acc[key] = item && typeof item === 'object' ? { ...item } : item;
    return acc;
  }, {});
}

function cloneIndexMap(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : {};
  return Object.keys(source).reduce((acc, key) => {
    acc[key] = Array.isArray(source[key])
      ? source[key].map((item) => String(item || '')).filter(Boolean)
      : [];
    return acc;
  }, {});
}

function addGeneratedCellEdges(workbookData, dependentsByCell) {
  listWorkbookCellEntries(workbookData).forEach(({ sheetId, cellId, cell }) => {
    const generatedBy = getCellGeneratedByText(cell);
    if (!generatedBy) return;
    register(
      dependentsByCell,
      makeNodeKey(sheetId, generatedBy),
      makeNodeKey(sheetId, cellId),
    );
  });
}

function buildCalcGraphFromDependencyMap(dependenciesByNode, workbookData, options = {}) {
  const workbook =
    workbookData && typeof workbookData === 'object' ? workbookData : {};
  const byCell =
    dependenciesByNode && typeof dependenciesByNode === 'object'
      ? dependenciesByNode
      : {};
  const dependentsByCell = {};
  const dependentsByNamedRef = {};
  const dependentsByChannel = {};
  const dependentsByAttachment = {};
  const nodes = {};
  const edges = [];
  const clonedDependenciesByNode = {};

  Object.keys(byCell).forEach((nodeKey) => {
    const entry = cloneDependencyEntry(byCell[nodeKey]);
    const nodeMeta = buildNodeMetadata(nodeKey, entry, workbook, options);
    clonedDependenciesByNode[nodeKey] = entry;
    nodes[nodeKey] = {
      nodeKey,
      sourceVersion: nodeMeta.sourceVersion,
      formulaHash: nodeMeta.formulaHash,
      dependencyHash: nodeMeta.dependencyHash,
      dependencyCount:
        entry.cells.length +
        entry.namedRefs.length +
        entry.channelLabels.length +
        entry.attachments.length,
    };

    entry.cells.forEach((item) => {
      if (!item || typeof item !== 'object') return;
      const from = makeNodeKey(item.sheetId, item.cellId);
      if (!from) return;
      register(dependentsByCell, from, nodeKey);
      edges.push({ from, to: nodeKey, type: 'cell' });
    });
    entry.attachments.forEach((item) => {
      if (!item || typeof item !== 'object') return;
      const from = makeNodeKey(item.sheetId, item.cellId);
      if (!from) return;
      register(dependentsByAttachment, from, nodeKey);
      edges.push({ from, to: nodeKey, type: 'attachment' });
    });
    entry.namedRefs.forEach((name) => {
      const from = String(name || '').trim();
      if (!from) return;
      register(dependentsByNamedRef, from, nodeKey);
      edges.push({ from: `named:${from}`, to: nodeKey, type: 'namedRef' });
    });
    entry.channelLabels.forEach((label) => {
      const from = String(label || '').trim();
      if (!from) return;
      register(dependentsByChannel, from, nodeKey);
      edges.push({ from: `channel:${from}`, to: nodeKey, type: 'channel' });
    });
  });

  if (options.includeGeneratedCells !== false) {
    addGeneratedCellEdges(workbook, dependentsByCell);
  }

  return {
    authorityMode: 'calcGraphShadow',
    documentId: String(options.documentId || ''),
    documentRevision: String(options.documentRevision || workbook.documentRevision || ''),
    graphRevision: String(options.graphRevision || ''),
    authoritative: options.authoritative === true,
    nodes,
    edges,
    dependenciesByNode: clonedDependenciesByNode,
    indexes: {
      dependentsByCell,
      dependentsByNamedRef,
      dependentsByChannel,
      dependentsByAttachment,
    },
  };
}

export function buildCalcGraphFromWorkbook(workbookData, options = {}) {
  const workbook =
    workbookData && typeof workbookData === 'object' ? workbookData : {};
  const graph =
    workbook.dependencyGraph && typeof workbook.dependencyGraph === 'object'
      ? workbook.dependencyGraph
      : {};
  const byCell =
    graph.byCell && typeof graph.byCell === 'object' ? graph.byCell : {};
  return buildCalcGraphFromDependencyMap(byCell, workbook, {
    ...options,
    graphRevision: String(
      options.graphRevision ||
        graph.revision ||
        (graph.meta && graph.meta.revision) ||
        '',
    ),
    authoritative:
      options.authoritative !== undefined
        ? options.authoritative === true
        : !!(graph.meta && graph.meta.authoritative === true),
  });
}

export function normalizeCalcGraphSnapshot(snapshotValue) {
  let decodedSnapshot = snapshotValue;
  if (typeof decodedSnapshot === 'string') {
    try {
      decodedSnapshot = JSON.parse(decodedSnapshot);
    } catch (_error) {
      decodedSnapshot = null;
    }
  }
  const snapshot =
    decodedSnapshot &&
    typeof decodedSnapshot === 'object' &&
    !Array.isArray(decodedSnapshot)
      ? decodedSnapshot
      : null;
  if (!snapshot) return null;
  const indexes =
    snapshot.indexes && typeof snapshot.indexes === 'object'
      ? snapshot.indexes
      : {};
  const graph = {
    authorityMode: String(snapshot.authorityMode || 'calcGraphShadow'),
    documentId: String(snapshot.documentId || ''),
    documentRevision: String(snapshot.documentRevision || ''),
    graphRevision: String(snapshot.graphRevision || ''),
    authoritative: snapshot.authoritative === true,
    nodes: clonePlainObjectMap(snapshot.nodes),
    edges: Array.isArray(snapshot.edges)
      ? snapshot.edges
          .map((edge) =>
            edge && typeof edge === 'object'
              ? {
                  from: String(edge.from || ''),
                  to: String(edge.to || ''),
                  type: String(edge.type || ''),
                  role: String(edge.role || ''),
                }
              : null,
          )
          .filter((edge) => edge && edge.from && edge.to && edge.type)
      : [],
    dependenciesByNode: Object.keys(
      snapshot.dependenciesByNode && typeof snapshot.dependenciesByNode === 'object'
        ? snapshot.dependenciesByNode
        : {},
    ).reduce((acc, nodeKey) => {
      acc[nodeKey] = cloneDependencyEntry(snapshot.dependenciesByNode[nodeKey]);
      return acc;
    }, {}),
    indexes: {
      dependentsByCell: cloneIndexMap(indexes.dependentsByCell),
      dependentsByNamedRef: cloneIndexMap(indexes.dependentsByNamedRef),
      dependentsByChannel: cloneIndexMap(indexes.dependentsByChannel),
      dependentsByAttachment: cloneIndexMap(indexes.dependentsByAttachment),
    },
  };
  if (!graph.graphRevision) graph.graphRevision = '1';
  return graph;
}

export function buildCalcGraphRuntimeSnapshot(workbookData, options = {}) {
  return normalizeCalcGraphSnapshot(
    buildCalcGraphFromWorkbook(workbookData, {
      documentId: options.documentId,
      documentRevision: options.documentRevision,
      graphRevision: options.graphRevision || '1',
      authoritative: options.authoritative === true,
    }),
  );
}

export function readCalcGraphRuntimeSnapshot(workbookData, options = {}) {
  const workbook =
    workbookData && typeof workbookData === 'object' ? workbookData : {};
  const caches =
    workbook.caches && typeof workbook.caches === 'object'
      ? workbook.caches
      : {};
  const graph = normalizeCalcGraphSnapshot(caches.calcGraph);
  if (!graph) return null;
  const expectedDocumentId = String(options.documentId || '');
  const expectedDocumentRevision = String(options.documentRevision || '');
  if (expectedDocumentId && graph.documentId !== expectedDocumentId) {
    return null;
  }
  if (
    expectedDocumentRevision &&
    graph.documentRevision !== expectedDocumentRevision
  ) {
    return null;
  }
  return graph;
}

function getCalcGraphNodeMetadataMismatch(graph, workbookData) {
  const sourceGraph = graph && typeof graph === 'object' ? graph : null;
  if (!sourceGraph) return 'missingGraph';
  const nodes =
    sourceGraph.nodes && typeof sourceGraph.nodes === 'object'
      ? sourceGraph.nodes
      : {};
  const dependenciesByNode =
    sourceGraph.dependenciesByNode &&
    typeof sourceGraph.dependenciesByNode === 'object'
      ? sourceGraph.dependenciesByNode
      : {};
  const nodeKeys = Object.keys(nodes);
  for (let index = 0; index < nodeKeys.length; index += 1) {
    const nodeKey = nodeKeys[index];
    const node = nodes[nodeKey] && typeof nodes[nodeKey] === 'object'
      ? nodes[nodeKey]
      : {};
    const expected = buildNodeMetadata(
      nodeKey,
      cloneDependencyEntry(dependenciesByNode[nodeKey]),
      workbookData,
    );
    if (Number(node.sourceVersion || 0) !== expected.sourceVersion) {
      return 'nodeSourceVersionMismatch';
    }
    if (String(node.formulaHash || '') !== expected.formulaHash) {
      return 'nodeFormulaHashMismatch';
    }
    if (String(node.dependencyHash || '') !== expected.dependencyHash) {
      return 'nodeDependencyHashMismatch';
    }
  }
  return '';
}

export function resolveCalcGraphRuntimeIndex(workbookData, options = {}) {
  const workbook =
    workbookData && typeof workbookData === 'object' ? workbookData : {};
  const caches =
    workbook.caches && typeof workbook.caches === 'object'
      ? workbook.caches
      : {};
  const graph = normalizeCalcGraphSnapshot(caches.calcGraph);
  const expectedDocumentId = String(options.documentId || '');
  const expectedDocumentRevision = String(options.documentRevision || '');
  const fallback = (reason) => ({
    graph: buildCalcGraphFromWorkbook(workbook, options),
    source: 'workbookGraphRebuild',
    fallbackReason: reason,
  });

  if (!graph) {
    return fallback('missingSnapshot');
  }
  if (expectedDocumentId && graph.documentId !== expectedDocumentId) {
    return fallback('documentIdMismatch');
  }
  if (
    expectedDocumentRevision &&
    graph.documentRevision !== expectedDocumentRevision
  ) {
    return fallback('documentRevisionMismatch');
  }
  if (options.validateNodeMetadata !== false) {
    const metadataMismatch = getCalcGraphNodeMetadataMismatch(graph, workbook);
    if (metadataMismatch) return fallback(metadataMismatch);
  }
  return {
    graph,
    source: 'runtimeSnapshot',
    fallbackReason: '',
  };
}

export function attachCalcGraphRuntimeSnapshot(workbookData, graphSnapshot) {
  const workbook =
    workbookData && typeof workbookData === 'object' ? { ...workbookData } : {};
  const graph = normalizeCalcGraphSnapshot(graphSnapshot);
  if (!graph) return workbook;
  workbook.caches = {
    ...(workbook.caches && typeof workbook.caches === 'object'
      ? workbook.caches
      : {}),
    calcGraph: JSON.stringify(graph),
  };
  return workbook;
}

export function getCalcGraphDownstreamClosure(calcGraph, changedSignals) {
  const graph =
    calcGraph && typeof calcGraph === 'object' ? calcGraph : null;
  const indexes =
    graph && graph.indexes && typeof graph.indexes === 'object'
      ? graph.indexes
      : null;
  const signals = Array.isArray(changedSignals) ? changedSignals : [];
  if (!indexes || !signals.length) return null;

  const queue = [];
  const affected = {};
  const enqueue = (nodeKey) => {
    const normalizedNodeKey = String(nodeKey || '');
    if (!normalizedNodeKey || affected[normalizedNodeKey]) return;
    affected[normalizedNodeKey] = true;
    queue.push(normalizedNodeKey);
  };

  for (let i = 0; i < signals.length; i += 1) {
    const signal = signals[i] || {};
    if (signal.kind === 'cell') {
      const sourceKey = makeNodeKey(signal.sheetId, signal.cellId);
      enqueue(sourceKey);
      (indexes.dependentsByCell[sourceKey] || []).forEach(enqueue);
      (indexes.dependentsByAttachment[sourceKey] || []).forEach(enqueue);
      continue;
    }
    if (signal.kind === 'named-ref') {
      (indexes.dependentsByNamedRef[String(signal.name || '').trim()] || [])
        .forEach(enqueue);
      continue;
    }
    if (signal.kind === 'channel') {
      (indexes.dependentsByChannel[String(signal.label || '').trim()] || [])
        .forEach(enqueue);
      continue;
    }
    return null;
  }

  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const nodeKey = queue[cursor];
    (indexes.dependentsByCell[nodeKey] || []).forEach(enqueue);
  }

  return Object.keys(affected).length ? affected : null;
}

export function calcGraphClosureToTargetCellMap(closure) {
  const source = closure && typeof closure === 'object' ? closure : null;
  if (!source) return null;
  const bySheet = {};
  Object.keys(source).forEach((nodeKey) => {
    const separatorIndex = nodeKey.indexOf(':');
    if (separatorIndex === -1) return;
    const sheetId = nodeKey.slice(0, separatorIndex);
    const cellId = nodeKey.slice(separatorIndex + 1).toUpperCase();
    if (!sheetId || !cellId) return;
    if (!bySheet[sheetId]) bySheet[sheetId] = {};
    bySheet[sheetId][cellId] = true;
  });
  return Object.keys(bySheet).length ? bySheet : null;
}

export function diffTargetCellMaps(leftMap, rightMap) {
  const left = leftMap && typeof leftMap === 'object' ? leftMap : {};
  const right = rightMap && typeof rightMap === 'object' ? rightMap : {};
  const onlyLeft = [];
  const onlyRight = [];
  const seenSheets = {};
  Object.keys(left).forEach((sheetId) => {
    seenSheets[sheetId] = true;
  });
  Object.keys(right).forEach((sheetId) => {
    seenSheets[sheetId] = true;
  });
  Object.keys(seenSheets).forEach((sheetId) => {
    const leftCells =
      left[sheetId] && typeof left[sheetId] === 'object' ? left[sheetId] : {};
    const rightCells =
      right[sheetId] && typeof right[sheetId] === 'object' ? right[sheetId] : {};
    Object.keys(leftCells).forEach((cellId) => {
      if (!rightCells[cellId]) onlyLeft.push(`${sheetId}:${cellId}`);
    });
    Object.keys(rightCells).forEach((cellId) => {
      if (!leftCells[cellId]) onlyRight.push(`${sheetId}:${cellId}`);
    });
  });
  return { onlyLeft, onlyRight, equal: !onlyLeft.length && !onlyRight.length };
}

export class InMemoryCalcGraphAdapter {
  constructor(initialGraph = null) {
    this.graph =
      initialGraph && typeof initialGraph === 'object' ? initialGraph : null;
    this.workbookData = null;
  }

  getGraph() {
    return this.graph;
  }

  rebuildGraph(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    this.workbookData =
      source.workbookData && typeof source.workbookData === 'object'
        ? source.workbookData
        : {};
    this.graph = buildCalcGraphFromWorkbook(this.workbookData, {
      documentId: source.documentId,
      documentRevision: source.documentRevision,
      graphRevision: source.graphRevision || '1',
      authoritative: false,
    });
    return this.graph;
  }

  updateNodeDependencies(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const nodeKey =
      String(source.nodeKey || '') ||
      makeNodeKey(source.sheetId, source.cellId);
    if (!nodeKey) {
      throw new Error('CalcGraph update requires nodeKey or sheetId/cellId');
    }
    const current =
      this.graph && typeof this.graph === 'object'
        ? this.graph
        : buildCalcGraphFromDependencyMap({}, this.workbookData || {}, {
            graphRevision: '0',
          });
    const dependenciesByNode = {
      ...(current.dependenciesByNode &&
      typeof current.dependenciesByNode === 'object'
        ? current.dependenciesByNode
        : {}),
      [nodeKey]: cloneDependencyEntry(source.dependencies),
    };
    const nodeMetaByKey = {
      ...(current.nodes && typeof current.nodes === 'object'
        ? current.nodes
        : {}),
      [nodeKey]: {
        sourceVersion: Number(source.sourceVersion || 0),
        formulaHash: String(source.formulaHash || ''),
        dependencyHash: String(source.dependencyHash || ''),
      },
    };
    this.graph = buildCalcGraphFromDependencyMap(
      dependenciesByNode,
      this.workbookData || {},
      {
        documentId: current.documentId,
        documentRevision: current.documentRevision,
        graphRevision: nextGraphRevision(current.graphRevision),
        authoritative: false,
        nodeMetaByKey,
      },
    );
    return {
      graph: this.graph,
      nodeKey,
      graphRevision: this.graph.graphRevision,
    };
  }

  getDownstreamClosure(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    return getCalcGraphDownstreamClosure(
      this.graph,
      source.changedSignals || [],
    );
  }

  validateGraphRevision(documentId, graphRevision) {
    if (!this.graph) return false;
    const expectedDocumentId = String(documentId || '');
    const expectedGraphRevision = String(graphRevision || '');
    if (
      expectedDocumentId &&
      String(this.graph.documentId || '') !== expectedDocumentId
    ) {
      return false;
    }
    if (!expectedGraphRevision) return true;
    return String(this.graph.graphRevision || '') === expectedGraphRevision;
  }
}
