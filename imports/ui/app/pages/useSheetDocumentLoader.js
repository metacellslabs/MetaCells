import { useEffect, useState } from 'react';
import { rpc } from '../../../../lib/rpc-client.js';
import { loadRuntimeV2SheetDocument } from '../../metacell/runtime/runtime-v2-client.js';
import { fetchSettingsCachedLazy } from './load-ui-data-cache.js';

export function useSheetDocumentLoader(sheetId) {
  const [isLoading, setIsLoading] = useState(true);
  const [sheet, setSheet] = useState(null);
  const [settings, setSettings] = useState(null);
  const [loadErrorText, setLoadErrorText] = useState('');

  useEffect(() => {
    setIsLoading(true);
    setLoadErrorText('');
    rpc('sheets.one', sheetId)
      .then((sheetData) => loadRuntimeV2SheetDocument(sheetData))
      .then((sheetData) => {
        setSheet(sheetData);
        setIsLoading(false);
      })
      .catch((error) => {
        console.error('Failed to load sheet data', error);
        setSheet(null);
        setLoadErrorText(
          error && (error.reason || error.message)
            ? String(error.reason || error.message)
            : 'Failed to load metacell',
        );
        setIsLoading(false);
      });
  }, [sheetId]);

  useEffect(() => {
    var cancelled = false;
    var timeoutId = null;
    var idleCallbackId = null;
    var startFetch = function () {
      if (cancelled) return;
      fetchSettingsCachedLazy()
        .then((settingsData) => {
          if (cancelled) return;
          setSettings(settingsData);
        })
        .catch((error) => {
          console.error('Failed to load settings for sheet page', error);
        });
    };
    if (
      typeof window !== 'undefined' &&
      typeof window.requestIdleCallback === 'function'
    ) {
      idleCallbackId = window.requestIdleCallback(startFetch, { timeout: 500 });
    } else if (typeof window !== 'undefined') {
      timeoutId = window.setTimeout(startFetch, 120);
    } else {
      startFetch();
    }
    return () => {
      cancelled = true;
      if (
        idleCallbackId != null &&
        typeof window !== 'undefined' &&
        typeof window.cancelIdleCallback === 'function'
      ) {
        window.cancelIdleCallback(idleCallbackId);
      }
      if (timeoutId != null && typeof window !== 'undefined') {
        window.clearTimeout(timeoutId);
      }
    };
  }, [sheetId]);

  return {
    isLoading,
    sheet,
    settings,
    loadErrorText,
    setSheet,
  };
}
