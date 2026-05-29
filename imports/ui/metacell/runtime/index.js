import {
  SpreadsheetApp,
  mountSpreadsheetAppBootstrap,
  serializeAttachmentSource,
} from './bootstrap.js';
import {
  setupSpreadsheetAppInteractive as setupSpreadsheetAppInteractiveRuntime,
} from './app-bootstrap-setup-runtime.js';
import { installAttachmentMethods } from './app-methods-attachment.js';
import { installClipboardMethods } from './app-methods-clipboard.js';
import { installDependencyGraphMethods } from './app-methods-dependency-graph.js';
import { installEditorMethods } from './app-methods-editor.js';
import { installFormulaAutocompleteMethods } from './app-methods-formula-autocomplete.js';
import { installFullscreenMethods } from './app-methods-fullscreen.js';
import { installGeneratedResultMethods } from './app-methods-generated-results.js';
import { installLocalComputeMethods } from './app-methods-local-compute.js';
import { installMentionSpillMethods } from './app-methods-mention-spill.js';
import { installManualRunControlMethods } from './manual-run-controls-runtime.js';
import { installPanelMethods } from './app-methods-panels.js';
import { installRegionMentionMethods } from './app-methods-region-mention.js';
import { installSelectionMethods } from './app-methods-selection.js';
import { installWorkbookUiMethods } from './app-methods-workbook-ui.js';

installAttachmentMethods(SpreadsheetApp);
installClipboardMethods(SpreadsheetApp);
installDependencyGraphMethods(SpreadsheetApp);
installEditorMethods(SpreadsheetApp);
installFormulaAutocompleteMethods(SpreadsheetApp);
installFullscreenMethods(SpreadsheetApp);
installGeneratedResultMethods(SpreadsheetApp);
installLocalComputeMethods(SpreadsheetApp);
installManualRunControlMethods(SpreadsheetApp);
installMentionSpillMethods(SpreadsheetApp);
installPanelMethods(SpreadsheetApp);
installRegionMentionMethods(SpreadsheetApp);
installSelectionMethods(SpreadsheetApp);
installWorkbookUiMethods(SpreadsheetApp);

export { SpreadsheetApp, serializeAttachmentSource };

export function enhanceSpreadsheetApp(app) {
  if (!app || app._interactiveRuntimeEnabled) return app;
  app._interactiveRuntimeEnabled = true;
  setupSpreadsheetAppInteractiveRuntime(app);
  return app;
}

export function mountSpreadsheetApp() {
  var options = arguments.length > 0 ? arguments[0] : {};
  var app = mountSpreadsheetAppBootstrap(options);
  enhanceSpreadsheetApp(app);
  return app;
}
