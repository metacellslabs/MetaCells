const EDITOR_OVERLAY_MODAL_MAX_WIDTH_PX = 520;
const EDITOR_OVERLAY_VIEWPORT_GAP_PX = 20;
const EDITOR_OVERLAY_TOP_GAP_PX = 16;
const EDITOR_OVERLAY_BOTTOM_CLEARANCE_PX = 120;

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

export function resolveEditorOverlayModalPosition(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const overlayUi = opts.overlayUi && typeof opts.overlayUi === 'object' ? opts.overlayUi : null;
  const dragOffset = opts.dragOffset && typeof opts.dragOffset === 'object' ? opts.dragOffset : null;
  const viewportWidth = Math.max(0, Number(opts.viewportWidth || 0));
  const viewportHeight = Math.max(0, Number(opts.viewportHeight || 0));
  const toolbarOffset = Math.max(0, Number(opts.toolbarOffset || 0));
  const maxModalWidth = Math.min(
    EDITOR_OVERLAY_MODAL_MAX_WIDTH_PX,
    Math.max(0, viewportWidth - EDITOR_OVERLAY_VIEWPORT_GAP_PX * 2),
  );
  const anchorLeft = Number(overlayUi && overlayUi.inputLeft != null ? overlayUi.inputLeft : 0);
  const anchorTop = Number(overlayUi && overlayUi.inputTop != null ? overlayUi.inputTop : 0);
  const anchorWidth = Math.max(
    0,
    Number(overlayUi && overlayUi.inputWidth != null ? overlayUi.inputWidth : 0),
  );
  const minLeft = EDITOR_OVERLAY_VIEWPORT_GAP_PX;
  const maxLeft = Math.max(minLeft, viewportWidth - maxModalWidth - EDITOR_OVERLAY_VIEWPORT_GAP_PX);
  const minTop = toolbarOffset + EDITOR_OVERLAY_TOP_GAP_PX;
  const maxTop = Math.max(minTop, viewportHeight - EDITOR_OVERLAY_BOTTOM_CLEARANCE_PX);
  const centeredLeft = anchorLeft + anchorWidth / 2 - maxModalWidth / 2;
  const baseLeft = clamp(centeredLeft, minLeft, maxLeft);
  const baseTop = clamp(anchorTop, minTop, maxTop);
  const offsetX = Number(dragOffset && dragOffset.x ? dragOffset.x : 0);
  const offsetY = Number(dragOffset && dragOffset.y ? dragOffset.y : 0);

  return {
    position: 'absolute',
    left: `${Math.round(baseLeft)}px`,
    top: `${Math.round(baseTop)}px`,
    transform:
      offsetX || offsetY ? `translate(${offsetX}px, ${offsetY}px)` : 'translate(0, 0)',
  };
}

