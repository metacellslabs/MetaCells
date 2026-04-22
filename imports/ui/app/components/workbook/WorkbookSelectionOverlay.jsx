export function WorkbookSelectionOverlay({ workbookUiState, appRef: _appRef }) {
  const selectionUi =
    workbookUiState && workbookUiState.selectionUi
      ? workbookUiState.selectionUi
      : null;
  const activeRect =
    selectionUi && selectionUi.activeRect ? selectionUi.activeRect : null;
  const rangeRect =
    selectionUi && selectionUi.rangeRect ? selectionUi.rangeRect : null;
  const fillRangeRect =
    selectionUi && selectionUi.fillRangeRect ? selectionUi.fillRangeRect : null;
  const surfaceRect =
    selectionUi && selectionUi.surfaceRect ? selectionUi.surfaceRect : null;
  const fillHandleRect =
    selectionUi && selectionUi.fillHandleRect ? selectionUi.fillHandleRect : null;
  const activeSelectionStroke = 2;
  const gridLineThickness = 1;
  const activeSelectionOffset =
    (activeSelectionStroke - gridLineThickness) / 2;
  const horizontalLineShift = gridLineThickness;
  const activeHandleOuterSize = 12;
  const activeHandleInnerSize = 8;
  const activeHandleBorderSize = 2;
  const headerRects =
    selectionUi && selectionUi.headerRects ? selectionUi.headerRects : null;
  const dependencyRects =
    selectionUi && Array.isArray(selectionUi.dependencyRects)
      ? selectionUi.dependencyRects
      : [];

  const renderRectList = (items, className, styleFactory) =>
    (Array.isArray(items) ? items : []).map((rect, index) => (
      <div
        key={`${className}:${index}`}
        className={className}
        style={styleFactory(rect)}
      />
    ));

  return (
    <div
      className="selection-overlay-layer"
      aria-hidden="true"
      style={{
        position: 'absolute',
        left: `${Number(surfaceRect?.left || 0)}px`,
        top: `${Number(surfaceRect?.top || 0)}px`,
        width: `${Math.max(0, Number(surfaceRect?.width || 0))}px`,
        height: `${Math.max(0, Number(surfaceRect?.height || 0))}px`,
        pointerEvents: 'none',
        zIndex: 240,
      }}
    >
      {rangeRect ? (
        <div
          className="selection-overlay-range"
          data-testid="selection-range"
          data-selection-sheet-id={String(selectionUi?.selectionSheetId || '')}
          data-selection-start-cell-id={String(
            selectionUi?.selectionStartCellId || '',
          )}
          data-selection-end-cell-id={String(
            selectionUi?.selectionEndCellId || '',
          )}
          style={{
            position: 'absolute',
            left: `${Number(rangeRect.left || 0)}px`,
            top: `${Number(rangeRect.top || 0)}px`,
            width: `${Math.max(0, Number(rangeRect.width || 0))}px`,
            height: `${Math.max(0, Number(rangeRect.height || 0))}px`,
            boxSizing: 'border-box',
            border: '1px solid rgba(15, 106, 78, 0.45)',
            background:
              'color-mix(in srgb, var(--selection-accent) 10%, transparent)',
            pointerEvents: 'none',
          }}
        />
      ) : null}
      {fillRangeRect ? (
        <div
          className="selection-overlay-fill-range"
          style={{
            position: 'absolute',
            left: `${Number(fillRangeRect.left || 0)}px`,
            top: `${Number(fillRangeRect.top || 0)}px`,
            width: `${Math.max(0, Number(fillRangeRect.width || 0))}px`,
            height: `${Math.max(0, Number(fillRangeRect.height || 0))}px`,
            boxSizing: 'border-box',
            border: '1px dashed rgba(15, 106, 78, 0.55)',
            background:
              'color-mix(in srgb, var(--selection-accent) 16%, transparent)',
            pointerEvents: 'none',
          }}
        />
      ) : null}
      {renderRectList(
        dependencyRects,
        'selection-overlay-dependency',
        (rect) => ({
          position: 'absolute',
          left: `${Number(rect.left || 0)}px`,
          top: `${Number(rect.top || 0)}px`,
          width: `${Math.max(0, Number(rect.width || 0))}px`,
          height: `${Math.max(0, Number(rect.height || 0))}px`,
          boxSizing: 'border-box',
          border: '1px dashed rgba(50, 113, 233, 0.38)',
          background: 'transparent',
          borderRadius: '6px',
          pointerEvents: 'none',
        }),
      )}
      {activeRect ? (
        <div
          className="selection-overlay-active"
          data-testid="selection-active"
          data-selection-sheet-id={String(selectionUi?.selectionSheetId || '')}
          data-active-cell-id={String(selectionUi?.activeCellId || '')}
          style={{
            position: 'absolute',
            left: `${Number(activeRect.left || 0) - activeSelectionOffset - horizontalLineShift}px`,
            top: `${Number(activeRect.top || 0) - activeSelectionOffset}px`,
            width: `${Math.max(0, Number(activeRect.width || 0)) + activeSelectionStroke - gridLineThickness}px`,
            height: `${Math.max(0, Number(activeRect.height || 0)) + activeSelectionStroke - gridLineThickness}px`,
            boxSizing: 'border-box',
            border: `${activeSelectionStroke}px solid var(--selection-accent)`,
            borderRadius: '0',
            boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--panel) 45%, transparent)',
            background: 'transparent',
            pointerEvents: 'none',
          }}
        />
      ) : null}
      {fillHandleRect ? (
        <div
          className="selection-overlay-fill-handle"
          style={{
            position: 'absolute',
            left: `${Number(activeRect?.left || 0) + Math.max(0, Number(activeRect?.width || 0)) - horizontalLineShift - activeHandleOuterSize / 2}px`,
            top: `${Number(activeRect?.top || 0) + Math.max(0, Number(activeRect?.height || 0)) - activeHandleOuterSize / 2}px`,
            width: `${activeHandleOuterSize}px`,
            height: `${activeHandleOuterSize}px`,
            borderRadius: '999px',
            background: '#fff',
            boxSizing: 'border-box',
            pointerEvents: 'none',
            zIndex: 2,
          }}
        >
          <div
            style={{
              position: 'absolute',
              left: `${activeHandleBorderSize}px`,
              top: `${activeHandleBorderSize}px`,
              width: `${activeHandleInnerSize}px`,
              height: `${activeHandleInnerSize}px`,
              borderRadius: '999px',
              background: 'var(--selection-accent)',
            }}
          />
        </div>
      ) : null}
      {headerRects
        ? renderRectList(
            headerRects.activeCols,
            'selection-overlay-header-active-col',
            (rect) => ({
              position: 'absolute',
              left: `${Number(rect.left || 0)}px`,
              top: `${Number(rect.top || 0)}px`,
              width: `${Math.max(0, Number(rect.width || 0))}px`,
              height: `${Math.max(0, Number(rect.height || 0))}px`,
              background: 'rgba(50, 113, 233, 0.08)',
              pointerEvents: 'none',
            }),
          )
        : null}
      {headerRects
        ? renderRectList(
            headerRects.activeRows,
            'selection-overlay-header-active-row',
            (rect) => ({
              position: 'absolute',
              left: `${Number(rect.left || 0)}px`,
              top: `${Number(rect.top || 0)}px`,
              width: `${Math.max(0, Number(rect.width || 0))}px`,
              height: `${Math.max(0, Number(rect.height || 0))}px`,
              background: 'rgba(50, 113, 233, 0.08)',
              pointerEvents: 'none',
            }),
          )
        : null}
      {headerRects
        ? renderRectList(
            headerRects.selectedCols,
            'selection-overlay-header-selected-col',
            (rect) => ({
              position: 'absolute',
              left: `${Number(rect.left || 0)}px`,
              top: `${Number(rect.top || 0)}px`,
              width: `${Math.max(0, Number(rect.width || 0))}px`,
              height: `${Math.max(0, Number(rect.height || 0))}px`,
              background: 'rgba(15, 106, 78, 0.08)',
              pointerEvents: 'none',
            }),
          )
        : null}
      {headerRects
        ? renderRectList(
            headerRects.selectedRows,
            'selection-overlay-header-selected-row',
            (rect) => ({
              position: 'absolute',
              left: `${Number(rect.left || 0)}px`,
              top: `${Number(rect.top || 0)}px`,
              width: `${Math.max(0, Number(rect.width || 0))}px`,
              height: `${Math.max(0, Number(rect.height || 0))}px`,
              background: 'rgba(15, 106, 78, 0.08)',
              pointerEvents: 'none',
            }),
          )
        : null}
      {headerRects && headerRects.selectedCorner ? (
        <div
          className="selection-overlay-header-corner"
          style={{
            position: 'absolute',
            left: `${Number(headerRects.selectedCorner.left || 0)}px`,
            top: `${Number(headerRects.selectedCorner.top || 0)}px`,
            width: `${Math.max(0, Number(headerRects.selectedCorner.width || 0))}px`,
            height: `${Math.max(0, Number(headerRects.selectedCorner.height || 0))}px`,
            background: 'rgba(15, 106, 78, 0.08)',
            pointerEvents: 'none',
          }}
        />
      ) : null}
      {headerRects
        ? renderRectList(
            headerRects.dependencyCols,
            'selection-overlay-header-dependency-col',
            (rect) => ({
              position: 'absolute',
              left: `${Number(rect.left || 0)}px`,
              top: `${Number(rect.top || 0)}px`,
              width: `${Math.max(0, Number(rect.width || 0))}px`,
              height: `${Math.max(0, Number(rect.height || 0))}px`,
              background: 'rgba(50, 113, 233, 0.08)',
            }),
          )
        : null}
      {headerRects
        ? renderRectList(
            headerRects.dependencyRows,
            'selection-overlay-header-dependency-row',
            (rect) => ({
              position: 'absolute',
              left: `${Number(rect.left || 0)}px`,
              top: `${Number(rect.top || 0)}px`,
              width: `${Math.max(0, Number(rect.width || 0))}px`,
              height: `${Math.max(0, Number(rect.height || 0))}px`,
              background: 'rgba(50, 113, 233, 0.08)',
            }),
          )
        : null}
    </div>
  );
}
