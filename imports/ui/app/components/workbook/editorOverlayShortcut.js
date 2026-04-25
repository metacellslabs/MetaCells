export function resolveEditorOverlayShortcutAction(event) {
  if (!event || (!(event.metaKey || event.ctrlKey) || event.altKey)) {
    return null;
  }
  const key = String(event.key || '').toLowerCase();
  if (key === '1') return { type: 'mode', value: 'none' };
  if (key === '2') return { type: 'mode', value: 'value' };
  if (key === '3') return { type: 'mode', value: 'list' };
  if (key === '4') return { type: 'mode', value: 'table' };
  if (key === '5') return { type: 'fullscreen' };
  if (key === 'enter') return { type: 'save' };
  return null;
}
