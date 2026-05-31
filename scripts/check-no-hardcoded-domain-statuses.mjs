import path from 'node:path';
import {
  describeViolation,
  printViolationsAndExit,
  readLines,
  rootDir,
} from './guard-utils.mjs';

const scannedFiles = [
  'imports/api/actions/index.js',
  'imports/api/actions/formula-runtime.js',
  'imports/api/push/index.js',
  'imports/api/virtual-formulas/index.js',
  'imports/api/virtual-formulas/advance-reconcile.js',
  'imports/api/schedules/index.js',
  'imports/api/jobs/backend/inline.js',
  'imports/api/jobs/backend/jetstream.js',
  'imports/api/ai/index.js',
  'imports/api/billing/index.js',
  'imports/api/channels/connectors/index.js',
  'imports/api/channels/extensions/cards/server.js',
  'imports/api/channels/extensions/revolut-cards/server.js',
  'imports/api/channels/extensions/wise-cards/server.js',
  'imports/api/channels/server/handlers/facebook.js',
  'imports/api/channels/server/handlers/google-places.js',
  'imports/api/channels/server/handlers/googledrive.js',
  'imports/api/channels/server/handlers/imap.js',
  'imports/api/channels/server/handlers/instagram.js',
  'imports/api/channels/server/handlers/linkedin.js',
  'imports/api/channels/server/handlers/reddit.js',
  'imports/api/channels/server/handlers/tiktok.js',
  'imports/api/channels/server/handlers/twitter.js',
  'imports/api/channels/server/handlers/voice.js',
  'imports/api/channels/server/index.js',
  'imports/api/channels/server/oauth-bearer-store.js',
  'imports/api/channels/server/oauth-channel-state.js',
  'imports/api/email/index.js',
  'imports/ui/app/components/actions/ActionRequestCard.jsx',
  'imports/ui/app/components/actions/InteractRequestThread.jsx',
  'imports/ui/app/components/workbook/SheetApprovalsSidebar.jsx',
  'imports/ui/app/components/workbook/WorkbookInteractPanel.jsx',
  'imports/ui/app/components/workbook/WorkbookOverlays.jsx',
  'imports/ui/app/pages/ActionRequestsPage.jsx',
  'imports/ui/app/pages/StatsPage.jsx',
  'imports/ui/app/pages/useSheetApprovals.js',
  'imports/ui/metacell/runtime/attachment-preview-runtime.js',
  'imports/ui/metacell/runtime/cell-render-model.js',
  'imports/ui/metacell/runtime/cell-run-status.js',
  'imports/ui/metacell/runtime/compute-render-runtime.js',
  'imports/ui/metacell/runtime/editor-controller-runtime.js',
  'imports/ui/metacell/runtime/grid-manager.js',
  'imports/ui/metacell/runtime/ui-snapshot-runtime.js',
  'imports/ui/metacell/runtime/workbook-sync-reducer.js',
  'imports/ui/metacell/runtime/workbook-sync-state.js',
].map((file) => path.join(rootDir, file));

const forbiddenPatterns = [
  /\bstatus\s*(?:===|!==)\s*['"](?:pending|partially-approved|confirmed|cancelled|superseded)['"]/,
  /\bstatus\s*(?:===|!==)\s*['"](?:queued|retrying|leased|running|waiting|completed|failed)['"]/,
  /\bstatus:\s*['"](?:pending|partially-approved|confirmed|cancelled|superseded)['"]/,
  /\bstatus:\s*['"](?:queued|retrying|leased|running|waiting|completed|failed)['"]/,
  /\$in:\s*\[[^\]]*['"](?:pending|partially-approved|confirmed|cancelled|superseded)['"]/,
  /\$in:\s*\[[^\]]*['"](?:queued|retrying|leased|running|waiting|completed|failed)['"]/,
  /\bstatus\s*(?:===|!==)\s*['"](?:idle|loading|ready|error|pending|confirmed|rejected|noop|started|synced|attachment-name|table-prompt|committed|not-editing|ignored|no-target|applied|cancelled|suppressed|cross-tab|unchanged|delivered|done|processing)['"]/,
  /\bauthState\s*(?:===|!==)\s*['"](?:connected|error|oauth-in-progress)['"]/,
  /\bstatus\s*(?:===|!==)\s*['"](?:active|connected|success|created|paid|expired|credited|setup_created|setup_returned|setup_succeeded|setup_completed|sent|sending|skipped|low|ok|starting|calling|accepted|transferred|status_unknown|bridge_failed)['"]/,
  /\bstate\s*(?:===|!==)\s*['"](?:idle|waiting|running|stale|error|resolved|queued|active|booting|editing|saving|ready|conflicted|offline|disconnected|processing)['"]/,
  /\blifecycle\s*(?:===|!==)\s*['"](?:booting|editing|saving|ready|conflicted|offline)['"]/,
  /\bstatus:\s*['"](?:idle|loading|ready|error|pending|confirmed|rejected|noop|started|synced|attachment-name|table-prompt|committed|not-editing|ignored|no-target|applied|cancelled|suppressed|cross-tab|unchanged|delivered|done|processing)['"]/,
  /\bauthState:\s*['"](?:connected|error|oauth-in-progress)['"]/,
  /\bstatus:\s*['"](?:active|connected|success|created|paid|expired|credited|setup_created|setup_returned|setup_succeeded|setup_completed|sent|sending|skipped|low|ok|starting|calling|accepted|transferred|status_unknown|bridge_failed)['"]/,
  /\bstate:\s*['"](?:idle|waiting|running|stale|error|resolved|queued|active|booting|editing|saving|ready|conflicted|offline|disconnected|processing)['"]/,
  /\blifecycle:\s*['"](?:booting|editing|saving|ready|conflicted|offline)['"]/,
  /runtimeStatusText\(\s*['"][A-Z_]+['"]/,
];

function isAllowedExternalStatusLine(line) {
  return (
    line.includes('stripeSessionId') ||
    line.includes('providerStatus') ||
    line.includes('delivery.status')
  );
}

const violations = [];

for (const file of scannedFiles) {
  const lines = readLines(file);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (isAllowedExternalStatusLine(line)) continue;
    if (forbiddenPatterns.some((pattern) => pattern.test(line))) {
      violations.push(describeViolation(file, index + 1, line.trim()));
    }
  }
}

printViolationsAndExit(
  'Hardcoded domain status literals found in guarded files',
  violations,
  'No hardcoded domain status literals found in guarded files.',
);
