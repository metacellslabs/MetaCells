export function isNewFormulaDefinitionRaw(rawValue) {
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

export function preserveMoreCompleteLocalAttachments(storage, nextWorkbook) {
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

export function mergeSheetRuntimeWorkbook(documentWorkbookValue, runtimeWorkbookValue) {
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

export function normalizeSheetPayload(sheetData) {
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
