import crypto from 'node:crypto';

import { defineModel } from '../../../lib/orm.js';
import { getAppAuthConfig, readApplePrivateKey } from './index.js';

const AppUsers = defineModel('app_users');
const AppAuthOneTimeTokens = defineModel('app_auth_one_time_tokens');
const AppSettings = defineModel('app_settings');
const Sheets = defineModel('sheets');
const BillingAccounts = defineModel('billing_accounts');
const BillingLedgerEntries = defineModel('billing_ledger_entries');
const BillingCheckoutSessions = defineModel('billing_checkout_sessions');
const BillingAutoTopUpAttempts = defineModel('billing_auto_top_up_attempts');
const BillingProviderBalanceChecks = defineModel('billing_provider_balance_checks', { store: 'runtime' });
const AIUsageEvents = defineModel('ai_usage_events', { store: 'runtime' });
const OauthAccounts = defineModel('oauth_accounts');
const OauthGrants = defineModel('oauth_grants');
const MobilePushDevices = defineModel('mobile_push_devices');
const AssistantConversations = defineModel('assistant_conversations');
const ChannelEvents = defineModel('channel_events');
const ActionRequests = defineModel('action_requests');
const ActionResponses = defineModel('action_responses');
const ActionDeliveries = defineModel('action_deliveries');
const ActionRequestMessages = defineModel('action_request_messages');
const Artifacts = defineModel('artifacts');
const CellPayloadEntries = defineModel('cell_payload_entries', { store: 'runtime' });
const Jobs = defineModel('jobs', { store: 'runtime' });
const JobLogs = defineModel('job_logs', { store: 'runtime' });
const JobPayloadEntries = defineModel('job_payload_entries', { store: 'runtime' });
const DeadLetterJobs = defineModel('dead_letter_jobs', { store: 'runtime' });
const VirtualFormulaRuns = defineModel('virtual_formula_runs', { store: 'runtime' });
const VirtualFormulaWatchers = defineModel('virtual_formula_watchers', { store: 'runtime' });
const VirtualFormulaRunSteps = defineModel('virtual_formula_run_steps', { store: 'runtime' });
const VirtualFormulaRunOperations = defineModel('virtual_formula_run_operations', { store: 'runtime' });
const VirtualFormulaRunCommits = defineModel('virtual_formula_run_commits', { store: 'runtime' });
const VirtualFormulaRunCheckpoints = defineModel('virtual_formula_run_checkpoints', { store: 'runtime' });
const VirtualFormulaRunOutputProjections = defineModel('virtual_formula_run_output_projections', { store: 'runtime' });
const WorkbookCellOperationProjections = defineModel('workbook_cell_operation_projections', { store: 'runtime' });
const VirtualFormulaInstallations = defineModel('virtual_formula_installations');
const ChannelAutomationTriggers = defineModel('channel_automation_triggers');
const CellSchedules = defineModel('cell_schedules');
const ScheduledInvocations = defineModel('scheduled_invocations');
const ScheduledRuns = defineModel('scheduled_runs');
const APPLE_ISSUER = 'https://appleid.apple.com';
const APPLE_REVOKE_URL = 'https://appleid.apple.com/auth/revoke';

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function uniqueValues(values) {
  return Array.from(new Set(values.map((value) => normalizeText(value)).filter(Boolean)));
}

async function removeAndCount(model, selector, summaryKey, summary) {
  const removed = await model.removeAsync(selector);
  summary[summaryKey] = (summary[summaryKey] || 0) + Number(removed || 0);
  return removed;
}

function userReferenceSelectors(userId) {
  return [
    { userId },
    { ownerUserId: userId },
    { mobileClientUserId: userId },
    { 'createdBy.id': userId },
    { 'createdBy._id': userId },
    { 'user.id': userId },
    { 'user._id': userId },
  ];
}

function ownerPrefixSelectors(prefixes) {
  return uniqueValues(prefixes).flatMap((prefix) => [
    { ownerId: prefix },
    { ownerId: { $startsWith: `${prefix}:` } },
  ]);
}

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function signAppleClientSecret(clientId) {
  const config = getAppAuthConfig();
  const normalizedClientId = normalizeText(clientId) || normalizeText(config.appleClientId);
  if (
    !normalizedClientId ||
    !config.appleTeamId ||
    !config.appleKeyId ||
    !(config.applePrivateKey || config.applePrivateKeyPath)
  ) {
    throw new Error('Apple token revocation is not configured');
  }
  const now = Math.floor(Date.now() / 1000);
  const header = {
    alg: 'ES256',
    kid: config.appleKeyId,
    typ: 'JWT',
  };
  const payload = {
    iss: config.appleTeamId,
    iat: now,
    exp: now + 30 * 24 * 60 * 60,
    aud: APPLE_ISSUER,
    sub: normalizedClientId,
  };
  const signingInput = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(JSON.stringify(payload))}`;
  const signature = crypto.sign(
    'sha256',
    Buffer.from(signingInput),
    {
      key: readApplePrivateKey(config),
      dsaEncoding: 'ieee-p1363',
    },
  );
  return `${signingInput}.${base64UrlEncode(signature)}`;
}

async function revokeAppleUserToken(user) {
  const source = user && typeof user === 'object' ? user : {};
  if (normalizeText(source.authProvider) !== 'apple') return false;
  const token = normalizeText(source.appleRevocationToken);
  if (!token) return false;
  const clientId =
    normalizeText(source.appleRevocationClientId) ||
    normalizeText(getAppAuthConfig().appleBundleId) ||
    normalizeText(getAppAuthConfig().appleClientId);
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: signAppleClientSecret(clientId),
    token,
  });
  const tokenTypeHint = normalizeText(source.appleRevocationTokenType);
  if (tokenTypeHint) body.set('token_type_hint', tokenTypeHint);
  const response = await fetch(APPLE_REVOKE_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: body.toString(),
  });
  if (!response.ok) {
    const text = normalizeText(await response.text());
    throw new Error(text || `Apple token revocation failed with HTTP ${response.status}`);
  }
  return true;
}

async function collectIdsBySelectors(model, selectors) {
  const ids = [];
  for (const selector of selectors) {
    const docs = await model.find(selector, { fields: { _id: 1 } }).fetchAsync();
    docs.forEach((doc) => {
      if (doc && doc._id) ids.push(doc._id);
    });
  }
  return uniqueValues(ids);
}

async function removeBySelectors(model, selectors, summaryKey, summary) {
  let removed = 0;
  for (const selector of selectors) {
    removed += Number(await model.removeAsync(selector) || 0);
  }
  summary[summaryKey] = (summary[summaryKey] || 0) + removed;
  return removed;
}

async function removeByOwnerPrefixes(model, prefixes, summaryKey, summary) {
  return removeBySelectors(model, ownerPrefixSelectors(prefixes), summaryKey, summary);
}

export async function deleteAppUserAccount(userId) {
  const normalizedUserId = normalizeText(userId);
  if (!normalizedUserId) {
    throw new Error('Account deletion requires an authenticated user');
  }

  const summary = {};
  const user = await AppUsers.findOneAsync({ _id: normalizedUserId });
  try {
    if (await revokeAppleUserToken(user)) {
      summary.appleTokenRevoked = 1;
    }
  } catch (error) {
    console.warn('[auth] apple token revocation failed during account deletion', {
      userId: normalizedUserId,
      message: normalizeText(error && error.message) || 'Apple token revocation failed',
    });
    summary.appleTokenRevocationFailed = 1;
  }
  const sheets = await Sheets.find(
    { ownerUserId: normalizedUserId },
    { fields: { _id: 1 } },
  ).fetchAsync();
  const sheetIds = uniqueValues(sheets.map((sheet) => sheet && sheet._id));
  const billingAccountIds = uniqueValues([`user:${normalizedUserId}`]);
  const oauthAccounts = await OauthAccounts.find(
    { ownerUserId: normalizedUserId },
    { fields: { _id: 1 } },
  ).fetchAsync();
  const oauthAccountIds = uniqueValues(oauthAccounts.map((account) => account && account._id));
  const actionRequestIds = await collectIdsBySelectors(
    ActionRequests,
    userReferenceSelectors(normalizedUserId),
  );
  const runtimeOwnerIds = [];
  for (const model of [Jobs, DeadLetterJobs, VirtualFormulaRuns]) {
    runtimeOwnerIds.push(
      ...(await collectIdsBySelectors(model, userReferenceSelectors(normalizedUserId))),
    );
  }

  await removeAndCount(AppAuthOneTimeTokens, { userId: normalizedUserId }, 'authTokens', summary);
  await removeAndCount(AppSettings, { _id: `user:${normalizedUserId}` }, 'settings', summary);
  await removeAndCount(AppSettings, { userId: normalizedUserId }, 'settings', summary);
  await removeAndCount(MobilePushDevices, { userId: normalizedUserId }, 'pushDevices', summary);
  await removeAndCount(OauthAccounts, { ownerUserId: normalizedUserId }, 'oauthAccounts', summary);
  if (oauthAccountIds.length) {
    await removeAndCount(OauthGrants, { accountId: { $in: oauthAccountIds } }, 'oauthGrants', summary);
  }
  await removeAndCount(BillingAccounts, { userId: normalizedUserId }, 'billingAccounts', summary);
  await removeAndCount(BillingAccounts, { _id: { $in: billingAccountIds } }, 'billingAccounts', summary);
  await removeAndCount(BillingLedgerEntries, { userId: normalizedUserId }, 'billingLedgerEntries', summary);
  await removeAndCount(BillingLedgerEntries, { accountId: { $in: billingAccountIds } }, 'billingLedgerEntries', summary);
  await removeAndCount(BillingCheckoutSessions, { userId: normalizedUserId }, 'billingCheckoutSessions', summary);
  await removeAndCount(BillingCheckoutSessions, { accountId: { $in: billingAccountIds } }, 'billingCheckoutSessions', summary);
  await removeAndCount(BillingAutoTopUpAttempts, { userId: normalizedUserId }, 'billingAutoTopUpAttempts', summary);
  await removeAndCount(BillingProviderBalanceChecks, { userId: normalizedUserId }, 'billingProviderBalanceChecks', summary);
  await removeAndCount(AIUsageEvents, { userId: normalizedUserId }, 'aiUsageEvents', summary);
  await removeAndCount(AssistantConversations, { ownerUserId: normalizedUserId }, 'assistantConversations', summary);
  await removeAndCount(ChannelEvents, { ownerUserId: normalizedUserId }, 'channelEvents', summary);
  await removeBySelectors(ActionRequests, userReferenceSelectors(normalizedUserId), 'actionRequests', summary);
  await removeBySelectors(ActionResponses, userReferenceSelectors(normalizedUserId), 'actionResponses', summary);
  await removeBySelectors(ActionDeliveries, userReferenceSelectors(normalizedUserId), 'actionDeliveries', summary);
  await removeBySelectors(ActionRequestMessages, userReferenceSelectors(normalizedUserId), 'actionRequestMessages', summary);
  if (actionRequestIds.length) {
    const requestSelector = { requestId: { $in: actionRequestIds } };
    await removeAndCount(ActionResponses, requestSelector, 'actionResponses', summary);
    await removeAndCount(ActionDeliveries, requestSelector, 'actionDeliveries', summary);
    await removeAndCount(ActionRequestMessages, requestSelector, 'actionRequestMessages', summary);
  }
  await removeAndCount(VirtualFormulaInstallations, { ownerId: normalizedUserId }, 'virtualFormulaInstallations', summary);
  await removeAndCount(ChannelAutomationTriggers, { ownerUserId: normalizedUserId }, 'automationTriggers', summary);
  await removeAndCount(CellSchedules, { ownerUserId: normalizedUserId }, 'cellSchedules', summary);
  await removeAndCount(ScheduledInvocations, { ownerUserId: normalizedUserId }, 'scheduledInvocations', summary);
  await removeAndCount(ScheduledRuns, { ownerUserId: normalizedUserId }, 'scheduledRuns', summary);

  if (sheetIds.length) {
    const sourceSelector = { sheetDocumentId: { $in: sheetIds } };
    await removeAndCount(ActionRequests, sourceSelector, 'actionRequests', summary);
    await removeAndCount(ActionResponses, sourceSelector, 'actionResponses', summary);
    await removeAndCount(ActionDeliveries, sourceSelector, 'actionDeliveries', summary);
    await removeAndCount(ActionRequestMessages, sourceSelector, 'actionRequestMessages', summary);
    await removeAndCount(Sheets, { _id: { $in: sheetIds } }, 'sheets', summary);
  }

  const ownerPrefixes = uniqueValues([normalizedUserId, ...sheetIds]);
  if (ownerPrefixes.length) {
    const ownerSelectors = ownerPrefixSelectors(ownerPrefixes);
    for (const model of [Jobs, DeadLetterJobs, VirtualFormulaRuns]) {
      runtimeOwnerIds.push(
        ...(await collectIdsBySelectors(model, [
          ...userReferenceSelectors(normalizedUserId),
          ...ownerSelectors,
        ])),
      );
    }
  }
  if (ownerPrefixes.length) {
    await removeByOwnerPrefixes(Artifacts, ownerPrefixes, 'artifacts', summary);
    await removeByOwnerPrefixes(CellPayloadEntries, ownerPrefixes, 'cellPayloadEntries', summary);
    await removeBySelectors(
      Jobs,
      [...userReferenceSelectors(normalizedUserId), ...ownerPrefixSelectors(ownerPrefixes)],
      'jobs',
      summary,
    );
    await removeBySelectors(
      DeadLetterJobs,
      [...userReferenceSelectors(normalizedUserId), ...ownerPrefixSelectors(ownerPrefixes)],
      'deadLetterJobs',
      summary,
    );
    await removeBySelectors(
      VirtualFormulaRuns,
      [...userReferenceSelectors(normalizedUserId), ...ownerPrefixSelectors(ownerPrefixes)],
      'virtualFormulaRuns',
      summary,
    );
  }

  const runtimePrefixes = uniqueValues([...ownerPrefixes, ...runtimeOwnerIds]);
  if (runtimePrefixes.length) {
    await removeBySelectors(
      JobLogs,
      [...ownerPrefixSelectors(runtimePrefixes), { jobId: { $in: runtimePrefixes } }],
      'jobLogs',
      summary,
    );
    await removeByOwnerPrefixes(JobPayloadEntries, runtimePrefixes, 'jobPayloadEntries', summary);
    await removeByOwnerPrefixes(VirtualFormulaWatchers, runtimePrefixes, 'virtualFormulaWatchers', summary);
    await removeByOwnerPrefixes(VirtualFormulaRunSteps, runtimePrefixes, 'virtualFormulaRunSteps', summary);
    await removeByOwnerPrefixes(VirtualFormulaRunOperations, runtimePrefixes, 'virtualFormulaRunOperations', summary);
    await removeByOwnerPrefixes(WorkbookCellOperationProjections, runtimePrefixes, 'workbookCellOperationProjections', summary);
    await removeByOwnerPrefixes(VirtualFormulaRunCommits, runtimePrefixes, 'virtualFormulaRunCommits', summary);
    await removeByOwnerPrefixes(VirtualFormulaRunCheckpoints, runtimePrefixes, 'virtualFormulaRunCheckpoints', summary);
    await removeByOwnerPrefixes(VirtualFormulaRunOutputProjections, runtimePrefixes, 'virtualFormulaRunOutputProjections', summary);
  }

  await removeAndCount(AppUsers, { _id: normalizedUserId }, 'users', summary);

  return {
    deleted: true,
    userId: normalizedUserId,
    summary,
  };
}
