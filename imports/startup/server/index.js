import { validateDiscoveredFormulasOnServer } from './validate-formulas.js';
import { validateDiscoveredAIProvidersOnServer } from './validate-ai-providers.js';
import { validateDiscoveredChannelConnectorsOnServer } from './validate-channel-connectors.js';
import { createArtifactMiddleware } from '../../api/artifacts/server.js';
import { createChannelEventAttachmentMiddleware } from '../../api/channels/events-server.js';
import {
  getJobsBackendKind,
  registerJobsRuntimeHooks,
  startJobsWorker,
} from '../../api/jobs/index.js';
import { getJobSettingsSync } from '../../api/settings/index.js';
import { getRuntimeRole, isWebRuntime, isWorkerRuntime } from './runtime-role.js';
import '../../api/artifacts/index.js';
import '../../api/ai/index.js';
import '../../api/automations/index.js';
import '../../api/actions/index.js';
import '../../api/assistant/index.js';
import { startChannelPollingWorker } from '../../api/channels/server/index.js';
import '../../api/files/index.js';
import '../../api/hub/index.js';
import '../../api/jobs/index.js';
import '../../api/operation-runtime/index.js';
import '../../api/publish-security/index.js';
import '../../api/provider-packages/index.js';
import '../../api/schedules/index.js';
import '../../api/settings/index.js';
import '../../api/sheets/index.js';
import '../../api/virtual-formulas/index.js';
import { debugLog } from '../../lib/debug-log.js';

const formulaHashes = validateDiscoveredFormulasOnServer();
debugLog('startupFormulasRegistry', '[formulas] registry.validated', {
  count: formulaHashes.length,
  files: formulaHashes,
});
const providerHashes = validateDiscoveredAIProvidersOnServer();
debugLog('startupProvidersRegistry', '[providers] registry.validated', {
  count: providerHashes.length,
  files: providerHashes,
});
const channelConnectorHashes = validateDiscoveredChannelConnectorsOnServer();
debugLog('startupChannelsRegistry', '[channels] registry.validated', {
  count: channelConnectorHashes.length,
  files: channelConnectorHashes,
});
createArtifactMiddleware();
createChannelEventAttachmentMiddleware();
debugLog('runtimeRole', '[runtime] role', { role: getRuntimeRole() });
debugLog('startupJobsSettings', '[runtime] jobs.settings', {
  workerEnabled: getJobSettingsSync().workerEnabled,
  backend: getJobsBackendKind(),
});
const shouldRunLocalJobsWorker =
  getJobSettingsSync().workerEnabled &&
  isWorkerRuntime();
registerJobsRuntimeHooks({
  isWorkerEnabled: () => shouldRunLocalJobsWorker,
});
if (shouldRunLocalJobsWorker) {
  startJobsWorker();
}
if (isWorkerRuntime()) {
  startChannelPollingWorker();
}
