import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getAssistantUiState,
  setupAssistantPanel,
  toggleAssistantPanel,
} from '../imports/ui/metacell/runtime/assistant-state-runtime.js';

test('assistant panel opens on first toggle before React panel is mounted', async () => {
  let publishCalls = 0;
  const app = {
    sheetDocumentId: 'sheet-1',
    getWorkbookSnapshot() {
      return {};
    },
    publishUiState() {
      publishCalls += 1;
    },
  };

  setupAssistantPanel(app);
  assert.equal(getAssistantUiState(app).open, false);

  toggleAssistantPanel(app);
  assert.equal(app.assistantPanelOpen, true);
  assert.equal(getAssistantUiState(app).open, true);
  assert.equal(publishCalls > 0, true);

  if (app.assistantBootstrapRequest) {
    await app.assistantBootstrapRequest;
  }
});
