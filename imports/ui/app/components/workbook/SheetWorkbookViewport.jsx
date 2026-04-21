import {
  WorkbookAttachmentOverlays,
  WorkbookCellContentLayer,
  WorkbookConfirmationRequestLayer,
  WorkbookFullscreenOverlay,
  WorkbookFormulaAutocomplete,
  WorkbookMentionAutocomplete,
} from './WorkbookOverlays.jsx';
import {
  WorkbookDebugConsole,
  WorkbookLiveIndicators,
} from './WorkbookDebugConsole.jsx';
import { WorkbookEditorOverlay } from './WorkbookEditorOverlay.jsx';
import { WorkbookSelectionOverlay } from './WorkbookSelectionOverlay.jsx';
import {
  WorkbookAddTabMenu,
  WorkbookAssistantPanel,
  WorkbookContextMenu,
  WorkbookFormulaTrackerPanel,
  WorkbookScheduleRunsDialog,
} from './WorkbookPanels.jsx';
import { WorkbookReportShell } from './WorkbookReportShell.jsx';

export function SheetWorkbookViewport({
  workbookUiState,
  settings,
  appRef,
  cellContentStore,
  approvalRequests,
  onOpenApprovalRequest,
  onPublishReport,
  onExportPdf,
  children,
}) {
  return (
    <>
      <div className="table-wrap">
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
      <WorkbookAssistantPanel workbookUiState={workbookUiState} appRef={appRef} />
      <WorkbookFormulaTrackerPanel workbookUiState={workbookUiState} appRef={appRef} />
      <WorkbookAddTabMenu workbookUiState={workbookUiState} appRef={appRef} />
      <WorkbookContextMenu workbookUiState={workbookUiState} appRef={appRef} />
      <WorkbookScheduleRunsDialog workbookUiState={workbookUiState} appRef={appRef} />
      <WorkbookReportShell
        workbookUiState={workbookUiState}
        appRef={appRef}
        onPublishReport={onPublishReport}
        onExportPdf={onExportPdf}
      />
      {settings &&
      settings.workbookUi &&
      settings.workbookUi.showDebugConsole === true ? (
        <WorkbookDebugConsole workbookUiState={workbookUiState} appRef={appRef} />
      ) : null}
      <WorkbookLiveIndicators />
      {children}
    </>
  );
}
