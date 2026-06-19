import {
  WorkbookAttachmentOverlays,
  WorkbookCellContentLayer,
  WorkbookConfirmationRequestLayer,
  WorkbookFullscreenOverlay,
  WorkbookFormulaAutocomplete,
  WorkbookMentionAutocomplete,
} from './WorkbookOverlays.jsx';
import {
  WorkbookLiveIndicators,
} from './WorkbookLiveIndicators.jsx';
import { WorkbookEditorOverlay } from './WorkbookEditorOverlay.jsx';
import { WorkbookSelectionOverlay } from './WorkbookSelectionOverlay.jsx';
import {
  WorkbookAddTabMenu,
  WorkbookContextMenu,
  WorkbookBrainstormSessionDialog,
  WorkbookFormulaTrackerPanel,
  WorkbookScheduleRunsDialog,
} from './WorkbookPanels.jsx';
import { WorkbookReportShell } from './WorkbookReportShell.jsx';
import { WorkbookCellGraphView } from './WorkbookCellGraphView.jsx';
import { providerLooksConfigured } from '../../../../api/settings/provider-status.js';

function providerSupportsTextCapability(provider) {
  const source = provider && typeof provider === 'object' ? provider : null;
  if (!source || source.enabled === false) return false;
  const capabilities =
    source.capabilities && typeof source.capabilities === 'object'
      ? source.capabilities
      : {};
  const textCapability =
    capabilities.text2text && typeof capabilities.text2text === 'object'
      ? capabilities.text2text
      : capabilities.chat && typeof capabilities.chat === 'object'
        ? capabilities.chat
        : capabilities.textGeneration && typeof capabilities.textGeneration === 'object'
          ? capabilities.textGeneration
          : null;
  if (textCapability) {
    return textCapability.enabled === true;
  }
  const providerType = String(source.type || '').trim().toLowerCase();
  return (
    providerType !== 'image_generator' &&
    providerType !== 'metacells_media_server' &&
    providerType !== 'local_search'
  );
}

function hasConfiguredTextProvider(settings) {
  if (!settings || typeof settings !== 'object') return true;
  const providers = Array.isArray(settings.aiProviders) ? settings.aiProviders : [];
  return providers.some(
    (provider) =>
      providerSupportsTextCapability(provider) && providerLooksConfigured(provider),
  );
}

export function SheetWorkbookViewport({
  workbookUiState,
  settings,
  appRef,
  cellContentStore,
  approvalRequests,
  onOpenApprovalRequest,
  onPublishReport,
  onExportPdf,
  viewMode = 'grid',
  onSelectGraphCell,
  children,
}) {
  const workbookUi =
    settings && settings.workbookUi && typeof settings.workbookUi === 'object'
      ? settings.workbookUi
      : {};
  const showTechnicalNotifications =
    workbookUi.showTechnicalNotifications === true;
  const showMissingAIProviderNotice = !hasConfiguredTextProvider(settings);

  return (
    <>
      <div className={`table-wrap${viewMode === 'graph' ? ' is-cell-graph-mode' : ''}`}>
        <WorkbookCellContentLayer cellContentStore={cellContentStore} />
        <WorkbookConfirmationRequestLayer
          requests={approvalRequests}
          visibleSheetId={
            workbookUiState && workbookUiState.visibleSheetId
              ? workbookUiState.visibleSheetId
              : ''
          }
          onOpenRequest={onOpenApprovalRequest}
        />
        <WorkbookEditorOverlay workbookUiState={workbookUiState} appRef={appRef} />
        <WorkbookSelectionOverlay
          workbookUiState={workbookUiState}
          appRef={appRef}
        />
        <table className="workbook-grid"></table>
        {viewMode === 'graph' ? <WorkbookCellGraphView workbookUiState={workbookUiState} appRef={appRef} onSelectCell={onSelectGraphCell} /> : null}
      </div>
      <WorkbookMentionAutocomplete
        workbookUiState={workbookUiState}
        appRef={appRef}
      />
      <WorkbookFormulaAutocomplete
        workbookUiState={workbookUiState}
        appRef={appRef}
      />
      <WorkbookAttachmentOverlays
        workbookUiState={workbookUiState}
        appRef={appRef}
      />
      <WorkbookFullscreenOverlay
        workbookUiState={workbookUiState}
        appRef={appRef}
      />
      <WorkbookFormulaTrackerPanel workbookUiState={workbookUiState} appRef={appRef} />
      <WorkbookAddTabMenu workbookUiState={workbookUiState} appRef={appRef} />
      <WorkbookContextMenu workbookUiState={workbookUiState} appRef={appRef} />
      <WorkbookScheduleRunsDialog workbookUiState={workbookUiState} appRef={appRef} />
      <WorkbookBrainstormSessionDialog
        workbookUiState={workbookUiState}
        appRef={appRef}
      />
      <WorkbookReportShell
        workbookUiState={workbookUiState}
        appRef={appRef}
        onPublishReport={onPublishReport}
        onExportPdf={onExportPdf}
      />
      <WorkbookLiveIndicators
        showTechnicalNotifications={showTechnicalNotifications}
        showMissingAIProviderNotice={showMissingAIProviderNotice}
      />
      {children}
    </>
  );
}
