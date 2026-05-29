import { useEffect } from 'react';

function normalizeRequests(items) {
  return Array.isArray(items) ? items : [];
}

export function WorkbookConfirmationRequestLayer({
  requests,
  visibleSheetId,
  onOpenRequest,
}) {
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;

    const overlays = Array.from(
      document.querySelectorAll('.cell-confirmation-overlay'),
    );
    overlays.forEach((node) => {
      if (node && node.parentNode) {
        node.parentNode.removeChild(node);
      }
    });

    if (typeof onOpenRequest !== 'function') {
      return undefined;
    }

    const requestItems = normalizeRequests(requests).filter((item) => {
      return (
        String(item && item.sheetId ? item.sheetId : '').trim() ===
        String(visibleSheetId || '').trim()
      );
    });

    requestItems.forEach((request) => {
      const cellId = String(request && request.cellId ? request.cellId : '')
        .trim()
        .toUpperCase();
      if (!cellId) return;
      const input = document.getElementById(cellId);
      const cell = input && input.parentElement ? input.parentElement : null;
      if (!cell) return;

      const overlay = document.createElement('div');
      overlay.className = 'cell-confirmation-overlay';

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'cell-confirmation-overlay__button';
      button.setAttribute(
        'aria-label',
        `Open confirmation request for ${cellId}`,
      );
      const payload =
        request && request.payload && typeof request.payload === 'object'
          ? request.payload
          : {};
      const label =
        String(payload.title || '').trim() ||
        String(request && request.statusText ? request.statusText : '').trim() ||
        'Request';
      button.textContent = '';
      const badge = document.createElement('span');
      badge.className = 'cell-confirmation-overlay__badge';
      badge.textContent = label;
      button.appendChild(badge);
      button.onclick = (event) => {
        if (event) {
          event.preventDefault();
          event.stopPropagation();
        }
        onOpenRequest(
          String(request && request.sheetId ? request.sheetId : ''),
          cellId,
        );
      };
      button.onpointerdown = (event) => {
        if (event) {
          event.preventDefault();
          event.stopPropagation();
        }
      };

      overlay.appendChild(button);
      cell.appendChild(overlay);
    });

    return () => {
      const current = Array.from(
        document.querySelectorAll('.cell-confirmation-overlay'),
      );
      current.forEach((node) => {
        if (node && node.parentNode) {
          node.parentNode.removeChild(node);
        }
      });
    };
  }, [onOpenRequest, requests, visibleSheetId]);

  return null;
}
