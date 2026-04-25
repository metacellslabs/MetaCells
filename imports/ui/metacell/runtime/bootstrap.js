import {
  SpreadsheetApp,
  mountSpreadsheetAppCore,
  serializeAttachmentSource,
} from './spreadsheet-app-core.js';
import { installCellUpdateMethods } from './app-methods-cell-update.js';
import { installEditorStateMethods } from './app-methods-editor-state.js';
import { installGridStructureMethods } from './app-methods-grid-structure.js';
import { installReportMethods } from './app-methods-report.js';
import { installRuntimeCoreMethods } from './app-methods-runtime-core.js';
import { installStorageHistoryMethods } from './app-methods-storage-history.js';
import { installToolbarMethods } from './app-methods-toolbar.js';

installCellUpdateMethods(SpreadsheetApp);
installEditorStateMethods(SpreadsheetApp);
installGridStructureMethods(SpreadsheetApp);
installReportMethods(SpreadsheetApp);
installRuntimeCoreMethods(SpreadsheetApp);
installStorageHistoryMethods(SpreadsheetApp);
installToolbarMethods(SpreadsheetApp);

export { SpreadsheetApp, serializeAttachmentSource };

export function mountSpreadsheetAppBootstrap() {
  var options = arguments.length > 0 ? arguments[0] : {};
  return mountSpreadsheetAppCore(options);
}
