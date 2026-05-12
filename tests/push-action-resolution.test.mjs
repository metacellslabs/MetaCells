import test from 'node:test';
import assert from 'node:assert/strict';

import { __testing as pushTesting } from '../imports/api/push/index.js';

test('resolved action request push carries request status for registered devices', () => {
  const request = {
    _id: 'action-request-1',
    status: 'confirmed',
    pushEventType: 'approval_request_resolved',
    pushDecision: 'confirm',
    result: {
      resolvedBy: 'local-user',
      resolvedVia: 'mobile',
    },
  };

  assert.equal(pushTesting.buildPushNotificationTitle(request), 'Approval confirmed');
  assert.equal(
    pushTesting.buildPushNotificationBody(request),
    'This request was confirmed. No further action is needed.',
  );
  assert.deepEqual(pushTesting.buildPushRequestData(request), {
    type: 'approval_request_resolved',
    requestId: 'action-request-1',
    runId: '',
    jobId: '',
    screen: 'approvals',
    requestStatus: 'confirmed',
    decision: 'confirm',
    resolvedBy: 'local-user',
    resolvedVia: 'mobile',
  });
});
