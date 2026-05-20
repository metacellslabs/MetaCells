import { defineModel } from '../../../lib/orm.js';

const AppUsers = defineModel('app_users');
const AppAuthOneTimeTokens = defineModel('app_auth_one_time_tokens');
const AppSettings = defineModel('app_settings');
const Sheets = defineModel('sheets');
const BillingAccounts = defineModel('billing_accounts');
const BillingLedgerEntries = defineModel('billing_ledger_entries');
const BillingCheckoutSessions = defineModel('billing_checkout_sessions');
const BillingAutoTopUpAttempts = defineModel('billing_auto_top_up_attempts');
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
const VirtualFormulaRunCommits = defineModel('virtual_formula_run_commits', { store: 'runtime' });
const VirtualFormulaRunCheckpoints = defineModel('virtual_formula_run_checkpoints', { store: 'runtime' });
const VirtualFormulaInstallations = defineModel('virtual_formula_installations');
const ChannelAutomationTriggers = defineModel('channel_automation_triggers');
const CellSchedules = defineModel('cell_schedules');
const ScheduledInvocations = defineModel('scheduled_invocations');
const ScheduledRuns = defineModel('scheduled_runs');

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

async function removeByPredicate(model, predicate, summaryKey, summary) {
  const docs = await model.find({}).fetchAsync();
  let removed = 0;
  for (const doc of docs) {
    if (!predicate(doc)) continue;
    removed += Number(await model.removeAsync({ _id: doc._id }) || 0);
  }
  summary[summaryKey] = (summary[summaryKey] || 0) + removed;
  return removed;
}

function valueMatchesPrefix(value, prefixes) {
  const normalized = normalizeText(value);
  return Boolean(
    normalized &&
      prefixes.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}:`)),
  );
}

function docHasUserReference(doc, userId) {
  if (!doc || typeof doc !== 'object') return false;
  const candidateFields = [
    doc.userId,
    doc.ownerUserId,
    doc.mobileClientUserId,
    doc.createdBy && (doc.createdBy.id || doc.createdBy._id),
    doc.user && (doc.user.id || doc.user._id),
  ];
  return candidateFields.some((value) => normalizeText(value) === userId);
}

export async function deleteAppUserAccount(userId) {
  const normalizedUserId = normalizeText(userId);
  if (!normalizedUserId) {
    throw new Error('Account deletion requires an authenticated user');
  }

  const summary = {};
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
  const runtimeOwnerIds = [];
  for (const model of [Jobs, DeadLetterJobs, VirtualFormulaRuns]) {
    const docs = await model.find({}).fetchAsync();
    docs.forEach((doc) => {
      if (docHasUserReference(doc, normalizedUserId)) {
        runtimeOwnerIds.push(doc && doc._id);
      }
    });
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
  await removeAndCount(AssistantConversations, { ownerUserId: normalizedUserId }, 'assistantConversations', summary);
  await removeAndCount(ChannelEvents, { ownerUserId: normalizedUserId }, 'channelEvents', summary);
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
    for (const model of [Jobs, DeadLetterJobs, VirtualFormulaRuns]) {
      const docs = await model.find({}).fetchAsync();
      docs.forEach((doc) => {
        if (
          docHasUserReference(doc, normalizedUserId) ||
          valueMatchesPrefix(doc && doc.ownerId, ownerPrefixes)
        ) {
          runtimeOwnerIds.push(doc && doc._id);
        }
      });
    }
  }
  if (ownerPrefixes.length) {
    await removeByPredicate(
      Artifacts,
      (doc) => valueMatchesPrefix(doc && doc.ownerId, ownerPrefixes),
      'artifacts',
      summary,
    );
    await removeByPredicate(
      CellPayloadEntries,
      (doc) => valueMatchesPrefix(doc && doc.ownerId, ownerPrefixes),
      'cellPayloadEntries',
      summary,
    );
    await removeByPredicate(
      Jobs,
      (doc) => docHasUserReference(doc, normalizedUserId) || valueMatchesPrefix(doc && doc.ownerId, ownerPrefixes),
      'jobs',
      summary,
    );
    await removeByPredicate(
      DeadLetterJobs,
      (doc) => docHasUserReference(doc, normalizedUserId) || valueMatchesPrefix(doc && doc.ownerId, ownerPrefixes),
      'deadLetterJobs',
      summary,
    );
    await removeByPredicate(
      VirtualFormulaRuns,
      (doc) => docHasUserReference(doc, normalizedUserId) || valueMatchesPrefix(doc && doc.ownerId, ownerPrefixes),
      'virtualFormulaRuns',
      summary,
    );
  }

  const runtimePrefixes = uniqueValues([...ownerPrefixes, ...runtimeOwnerIds]);
  if (runtimePrefixes.length) {
    await removeByPredicate(
      JobLogs,
      (doc) => valueMatchesPrefix(doc && doc.ownerId, runtimePrefixes) || runtimePrefixes.includes(normalizeText(doc && doc.jobId)),
      'jobLogs',
      summary,
    );
    await removeByPredicate(
      JobPayloadEntries,
      (doc) => valueMatchesPrefix(doc && doc.ownerId, runtimePrefixes),
      'jobPayloadEntries',
      summary,
    );
    await removeByPredicate(
      VirtualFormulaWatchers,
      (doc) => valueMatchesPrefix(doc && doc.ownerId, runtimePrefixes),
      'virtualFormulaWatchers',
      summary,
    );
    await removeByPredicate(
      VirtualFormulaRunSteps,
      (doc) => valueMatchesPrefix(doc && doc.ownerId, runtimePrefixes),
      'virtualFormulaRunSteps',
      summary,
    );
    await removeByPredicate(
      VirtualFormulaRunCommits,
      (doc) => valueMatchesPrefix(doc && doc.ownerId, runtimePrefixes),
      'virtualFormulaRunCommits',
      summary,
    );
    await removeByPredicate(
      VirtualFormulaRunCheckpoints,
      (doc) => valueMatchesPrefix(doc && doc.ownerId, runtimePrefixes),
      'virtualFormulaRunCheckpoints',
      summary,
    );
  }

  await removeAndCount(AppUsers, { _id: normalizedUserId }, 'users', summary);

  return {
    deleted: true,
    userId: normalizedUserId,
    summary,
  };
}
