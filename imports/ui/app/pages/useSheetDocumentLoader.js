import { useEffect, useState } from 'react';
import { rpc } from '../../../../lib/rpc-client.js';
import { fetchSettingsCached } from './ui-data-cache.js';

export function useSheetDocumentLoader(sheetId) {
  const [isLoading, setIsLoading] = useState(true);
  const [sheet, setSheet] = useState(null);
  const [settings, setSettings] = useState(null);
  const [loadErrorText, setLoadErrorText] = useState('');

  useEffect(() => {
    setIsLoading(true);
    setLoadErrorText('');
    Promise.allSettled([
      rpc('sheets.one', sheetId),
      fetchSettingsCached(),
    ])
      .then(([sheetResult, settingsResult]) => {
        if (sheetResult.status === 'fulfilled') {
          setSheet(sheetResult.value);
        } else {
          console.error('Failed to load sheet data', sheetResult.reason);
          setSheet(null);
          setLoadErrorText(
            sheetResult.reason &&
              (sheetResult.reason.reason || sheetResult.reason.message)
              ? String(sheetResult.reason.reason || sheetResult.reason.message)
              : 'Failed to load metacell',
          );
        }

        if (settingsResult.status === 'fulfilled') {
          setSettings(settingsResult.value);
        } else {
          console.error('Failed to load settings for sheet page', settingsResult.reason);
        }

        setIsLoading(false);
      })
      .catch((error) => {
        console.error('Failed to resolve sheet page bootstrap', error);
        setSheet(null);
        setLoadErrorText(
          error && (error.reason || error.message)
            ? String(error.reason || error.message)
            : 'Failed to load metacell',
        );
        setIsLoading(false);
      });
  }, [sheetId]);

  return {
    isLoading,
    sheet,
    settings,
    loadErrorText,
    setSheet,
  };
}
