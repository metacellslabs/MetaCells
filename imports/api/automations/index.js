import { AppError } from '../../../lib/app-error.js';
import { check, Match } from '../../../lib/check.js';
import { defineModel } from '../../../lib/orm.js';
import { registerMethods } from '../../../lib/rpc.js';
import { publishServerEvent } from '../../../server/ws-events.js';
import { buildUnifiedChannelEvent, ChannelEvents } from '../channels/events.js';
import { normalizeChannelLabel } from '../channels/mentioning.js';
import { getSettingsDoc } from '../settings/index.js';
import { enqueueDurableJob, registerJobHandler } from '../jobs/index.js';
import {
  ensureRuntimeVirtualFormulaRun,
  VirtualFormulaDefinitions,
  VirtualFormulaInstallations,
} from '../virtual-formulas/index.js';

export const ChannelAutomationTriggers = defineModel('channel_automation_triggers');

const CHANNEL_TRIGGER_JOB_TYPE = 'automations.run_channel_trigger';

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeInputPayloadType(value) {
  const normalized = normalizeText(value).toLowerCase();
  return normalized || 'message';
}

function normalizeEventType(value) {
  return normalizeText(value).toLowerCase() || 'message.new';
}

function normalizeInputTargetKey(value) {
  return normalizeText(value);
}

function buildChannelTriggerEvent(type, payload = {}) {
  return publishServerEvent({
    type,
    scope: 'automation-triggers',
    payload,
  });
}

async function loadConfiguredChannels(contextOrOptions = null) {
  const current = await getSettingsDoc(contextOrOptions);
  return Array.isArray(current && current.communicationChannels)
    ? current.communicationChannels
    : [];
}

async function resolveConfiguredChannel(input, contextOrOptions = null) {
  const source = asPlainObject(input);
  const requestedId = normalizeText(source.channelId);
  const requestedLabel = normalizeChannelLabel(source.channelLabel);
  const channels = await loadConfiguredChannels(contextOrOptions);
  if (!requestedId && !requestedLabel) {
    throw new AppError(
      'automation-trigger-channel-required',
      'Channel trigger requires a configured channel',
    );
  }
  const channel =
    channels.find((item) => item && normalizeText(item.id) === requestedId) ||
    channels.find(
      (item) =>
        item &&
        normalizeChannelLabel(item.label) === requestedLabel &&
        item.enabled !== false,
    ) ||
    null;
  if (!channel) {
    throw new AppError(
      'automation-trigger-channel-not-found',
      'Configured channel was not found for this trigger',
    );
  }
  if (channel.enabled === false) {
    throw new AppError(
      'automation-trigger-channel-disabled',
      'Selected channel is disabled',
    );
  }
  return channel;
}

async function resolveInstallationAndDefinition(installationId) {
  const normalizedInstallationId = normalizeText(installationId);
  if (!normalizedInstallationId) {
    throw new AppError(
      'automation-trigger-installation-required',
      'Automation trigger requires an installationId',
    );
  }
  const installation = await VirtualFormulaInstallations.findByIdAsync(
    normalizedInstallationId,
  );
  if (!installation || installation.active === false) {
    throw new AppError(
      'automation-trigger-installation-not-found',
      'Installed automation was not found',
    );
  }
  const definitionId = normalizeText(installation.definitionId);
  const definitionRecord = await VirtualFormulaDefinitions.findOneAsync({
    'definition.id': definitionId,
  });
  if (!definitionRecord) {
    throw new AppError(
      'automation-trigger-definition-not-found',
      'Installed automation definition was not found',
    );
  }
  return { installation, definitionRecord };
}

function getDefinitionInputs(definitionRecord) {
  const definition = asPlainObject(definitionRecord && definitionRecord.definition);
  return Array.isArray(definition.inputs) ? definition.inputs : [];
}

function isFileLikeInputType(value) {
  const normalized = normalizeText(value).toLowerCase();
  return (
    normalized.includes('file') ||
    normalized.includes('image') ||
    normalized.includes('attachment') ||
    normalized.includes('document') ||
    normalized.includes('pdf')
  );
}

function resolveTriggerInputDefinition(definitionRecord, inputTargetKey) {
  const inputs = getDefinitionInputs(definitionRecord);
  const targetKey = normalizeInputTargetKey(inputTargetKey);
  const scalarInputs = inputs.filter((entry) => !isFileLikeInputType(asPlainObject(entry).type));
  if (!scalarInputs.length) {
    throw new AppError(
      'automation-trigger-no-scalar-input',
      'This automation does not expose a text input for channel message mapping',
    );
  }
  if (!targetKey) {
    return asPlainObject(scalarInputs[0]);
  }
  const matched =
    scalarInputs.find((entry) => {
      const input = asPlainObject(entry);
      return normalizeInputTargetKey(input.id || input.name) === targetKey;
    }) || null;
  if (!matched) {
    throw new AppError(
      'automation-trigger-input-not-found',
      'Selected automation input was not found',
    );
  }
  return asPlainObject(matched);
}

function buildAutomationTitle(definitionRecord) {
  const definition = asPlainObject(definitionRecord && definitionRecord.definition);
  const manifest = asPlainObject(definitionRecord && definitionRecord.manifest);
  return normalizeText(definition.name || manifest.title || definition.id || 'Automation');
}

function buildChannelTriggerMessageValue(unifiedEvent, inputPayloadType) {
  const eventPayload = asPlainObject(unifiedEvent);
  const message = asPlainObject(eventPayload.message);
  const data = asPlainObject(eventPayload.data);
  const payloadType = normalizeInputPayloadType(inputPayloadType);
  const messageText = normalizeText(message.text || data.text || data.body);
  const summaryText = normalizeText(message.summary || data.summary);
  const subjectText = normalizeText(message.subject || data.subject || data.title);
  if (payloadType === 'subject') {
    return subjectText || summaryText || messageText;
  }
  if (payloadType === 'summary') {
    return summaryText || subjectText || messageText;
  }
  if (payloadType === 'message_with_subject') {
    return [subjectText ? `Subject: ${subjectText}` : '', messageText || summaryText]
      .filter(Boolean)
      .join('\n\n');
  }
  return messageText || summaryText || subjectText;
}

function buildInvocationArgsForChannelTrigger(
  definitionRecord,
  trigger,
  unifiedEvent,
) {
  const inputs = getDefinitionInputs(definitionRecord);
  const selectedInput = resolveTriggerInputDefinition(
    definitionRecord,
    trigger.inputTargetKey,
  );
  const selectedKey = normalizeInputTargetKey(selectedInput.id || selectedInput.name);
  const nextValue = buildChannelTriggerMessageValue(
    unifiedEvent,
    trigger.inputPayloadType,
  );
  return inputs.map((entry) => {
    const input = asPlainObject(entry);
    const key = normalizeInputTargetKey(input.id || input.name);
    return key === selectedKey ? nextValue : '';
  });
}

function resolveRuntimeContextForTrigger(definitionRecord) {
  const definition = asPlainObject(definitionRecord && definitionRecord.definition);
  const metadata = asPlainObject(definitionRecord && definitionRecord.metadata);
  const defaults = asPlainObject(definition.defaults);
  const runtimeDefinitionCell = asPlainObject(defaults.runtimeDefinitionCell);
  const runtimeOutput = asPlainObject(defaults.runtimeOutput);
  const sheetDocumentId = normalizeText(metadata.sourceWorkbookId);
  const activeSheetId = normalizeText(
    runtimeDefinitionCell.sheetId || metadata.sourceSheetId || 'sheet-1',
  );
  const rootCellId = normalizeText(
    runtimeDefinitionCell.cellId ||
      runtimeOutput.sourceCellId ||
      runtimeOutput.cellId,
  ).toUpperCase();
  if (!sheetDocumentId || !activeSheetId || !rootCellId) {
    throw new AppError(
      'automation-trigger-runtime-context-missing',
      'This automation does not expose a runnable workbook runtime target',
    );
  }
  return {
    sheetDocumentId,
    activeSheetId,
    rootCellId,
    invocationFormula: `=${normalizeText(definition.name || definition.id || 'AUTOMATION')}()`,
  };
}

function buildRunSnapshotForChannelTrigger(unifiedEvent) {
  const eventPayload = asPlainObject(unifiedEvent);
  const channel = asPlainObject(eventPayload.channel);
  return {
    workbookRevision: '',
    cells: [],
    channels: [
      {
        label: normalizeChannelLabel(channel.label),
        channelId: normalizeText(channel.channelId),
        connectorId: normalizeText(channel.connectorId),
        eventId: normalizeText(eventPayload.eventId),
        payload: eventPayload,
      },
    ],
    resources: [],
    configurableCells: [],
  };
}

function buildTriggerPublicRecord(trigger) {
  const source = asPlainObject(trigger);
  return {
    _id: normalizeText(source._id),
    installationId: normalizeText(source.installationId),
    definitionId: normalizeText(source.definitionId),
    automationTitle: normalizeText(source.automationTitle),
    channelId: normalizeText(source.channelId),
    channelLabel: normalizeText(source.channelLabel),
    eventType: normalizeEventType(source.eventType),
    inputTargetKey: normalizeInputTargetKey(source.inputTargetKey),
    inputPayloadType: normalizeInputPayloadType(source.inputPayloadType),
    active: source.active !== false,
    lastTriggeredAt: source.lastTriggeredAt || null,
    lastEventId: normalizeText(source.lastEventId),
    lastRunId: normalizeText(source.lastRunId),
    lastError: normalizeText(source.lastError),
    updatedAt: source.updatedAt || null,
    createdAt: source.createdAt || null,
  };
}

async function upsertChannelAutomationTrigger(input, contextOrOptions = null) {
  const source = asPlainObject(input);
  const triggerId = normalizeText(source._id);
  const { installation, definitionRecord } = await resolveInstallationAndDefinition(
    source.installationId,
  );
  const channel = await resolveConfiguredChannel(source, contextOrOptions);
  const selectedInput = resolveTriggerInputDefinition(
    definitionRecord,
    source.inputTargetKey,
  );
  const now = new Date();
  const payload = {
    installationId: normalizeText(installation._id),
    definitionId: normalizeText(installation.definitionId),
    automationTitle: buildAutomationTitle(definitionRecord),
    channelId: normalizeText(channel.id),
    channelLabel: normalizeText(channel.label),
    channelLabelNormalized: normalizeChannelLabel(channel.label),
    eventType: normalizeEventType(source.eventType),
    inputTargetKey: normalizeInputTargetKey(selectedInput.id || selectedInput.name),
    inputPayloadType: normalizeInputPayloadType(source.inputPayloadType),
    active: source.active !== false,
    updatedAt: now,
  };
  const existing =
    (triggerId ? await ChannelAutomationTriggers.findByIdAsync(triggerId) : null) ||
    (await ChannelAutomationTriggers.findOneAsync({
      installationId: payload.installationId,
      channelId: payload.channelId,
      eventType: payload.eventType,
      inputTargetKey: payload.inputTargetKey,
    })) ||
    null;
  let saved = null;
  if (existing && existing._id) {
    await ChannelAutomationTriggers.updateAsync(existing._id, {
      $set: payload,
    });
    saved = await ChannelAutomationTriggers.findByIdAsync(existing._id);
  } else {
    saved = await ChannelAutomationTriggers.createAsync({
      ...payload,
      lastTriggeredAt: null,
      lastEventId: '',
      lastRunId: '',
      lastError: '',
      createdAt: now,
    });
  }
  const publicRecord = buildTriggerPublicRecord(saved);
  buildChannelTriggerEvent('automation-triggers.updated', {
    trigger: publicRecord,
  });
  return publicRecord;
}

async function runChannelAutomationTriggerJob(trigger, eventDoc) {
  const triggerDoc = asPlainObject(trigger);
  const savedEvent = asPlainObject(eventDoc);
  const { installation, definitionRecord } = await resolveInstallationAndDefinition(
    triggerDoc.installationId,
  );
  const unifiedEvent = buildUnifiedChannelEvent(savedEvent, {
    eventId: normalizeText(savedEvent._id),
  });
  const invocationArgs = buildInvocationArgsForChannelTrigger(
    definitionRecord,
    triggerDoc,
    unifiedEvent,
  );
  const runtimeContext = resolveRuntimeContextForTrigger(definitionRecord);
  const run = await ensureRuntimeVirtualFormulaRun({
    definitionId: normalizeText(installation.definitionId),
    installationId: normalizeText(installation._id),
    sheetDocumentId: runtimeContext.sheetDocumentId,
    activeSheetId: runtimeContext.activeSheetId,
    rootCellId: runtimeContext.rootCellId,
    invocationFormula: runtimeContext.invocationFormula,
    args: invocationArgs,
    snapshot: buildRunSnapshotForChannelTrigger(unifiedEvent),
    triggerKind: 'channel-event',
    statusText: 'Queued from channel trigger',
    forceNewRun: true,
  });
  await ChannelAutomationTriggers.updateAsync(triggerDoc._id, {
    $set: {
      lastTriggeredAt: new Date(),
      lastEventId: normalizeText(savedEvent._id),
      lastRunId: normalizeText(run && run._id),
      lastError: '',
      updatedAt: new Date(),
    },
  });
  const nextTrigger = await ChannelAutomationTriggers.findByIdAsync(triggerDoc._id);
  buildChannelTriggerEvent('automation-triggers.updated', {
    trigger: buildTriggerPublicRecord(nextTrigger),
  });
  return {
    triggerId: normalizeText(triggerDoc._id),
    runId: normalizeText(run && run._id),
    eventId: normalizeText(savedEvent._id),
  };
}

registerJobHandler(CHANNEL_TRIGGER_JOB_TYPE, {
  description: 'Run an installed automation from a channel event trigger',
  concurrency: () => 4,
  retryPolicy: {
    maxAttempts: () => 5,
    retryDelayMs: () => 1_000,
  },
  timeoutMs: () => 120_000,
  leaseTimeoutMs: () => 120_000,
  heartbeatIntervalMs: () => 15_000,
  payloadSchema: {
    triggerId: String,
    eventId: String,
  },
  payloadSchemaDescription: 'Object with triggerId and eventId',
  idempotencyStrategy: 'dedupeKey derived from triggerId and eventId',
  run: async (job) => {
    const payload = asPlainObject(job && job.payload);
    const triggerId = normalizeText(payload.triggerId);
    const eventId = normalizeText(payload.eventId);
    if (!triggerId || !eventId) {
      throw new Error('Channel automation trigger job requires triggerId and eventId');
    }
    const trigger = await ChannelAutomationTriggers.findByIdAsync(triggerId);
    if (!trigger || trigger.active === false) {
      return { skipped: true, reason: 'trigger-missing-or-inactive', triggerId, eventId };
    }
    const eventDoc = await ChannelEvents.findByIdAsync(eventId);
    if (!eventDoc) {
      return { skipped: true, reason: 'event-missing', triggerId, eventId };
    }
    try {
      return await runChannelAutomationTriggerJob(trigger, eventDoc);
    } catch (error) {
      await ChannelAutomationTriggers.updateAsync(triggerId, {
        $set: {
          lastError:
            error && error.message ? String(error.message || '') : String(error || ''),
          updatedAt: new Date(),
        },
      });
      const updated = await ChannelAutomationTriggers.findByIdAsync(triggerId);
      buildChannelTriggerEvent('automation-triggers.updated', {
        trigger: buildTriggerPublicRecord(updated),
      });
      throw error;
    }
  },
});

export async function enqueueChannelAutomationTriggersForEvent(channel, eventDoc) {
  const sourceChannel = asPlainObject(channel);
  const sourceEvent = asPlainObject(eventDoc);
  const channelId = normalizeText(sourceChannel.id || sourceEvent.channelId);
  const channelLabelNormalized = normalizeChannelLabel(
    sourceChannel.label || sourceEvent.label,
  );
  const eventId = normalizeText(sourceEvent._id);
  const eventType = normalizeEventType(sourceEvent.event);
  if (!eventId || (!channelId && !channelLabelNormalized)) {
    return { matchedCount: 0, enqueuedCount: 0, jobs: [] };
  }
  const triggers = await ChannelAutomationTriggers.find(
    {
      active: true,
      eventType,
      $or: [
        channelId ? { channelId } : null,
        channelLabelNormalized
          ? { channelLabelNormalized }
          : null,
      ].filter(Boolean),
    },
    { sort: { updatedAt: -1, createdAt: -1 } },
  ).fetchAsync();
  const jobs = [];
  for (let index = 0; index < triggers.length; index += 1) {
    const trigger = triggers[index];
    if (!trigger || !trigger._id) continue;
    const job = await enqueueDurableJob({
      type: CHANNEL_TRIGGER_JOB_TYPE,
      payload: {
        triggerId: normalizeText(trigger._id),
        eventId,
      },
      dedupeKey: `${normalizeText(trigger._id)}:${eventId}`,
    });
    jobs.push({
      triggerId: normalizeText(trigger._id),
      jobId: normalizeText(job && job._id),
    });
  }
  return {
    matchedCount: triggers.length,
    enqueuedCount: jobs.length,
    jobs,
  };
}

registerMethods({
  async 'automationTriggers.list'(installationId) {
    check(installationId, Match.Maybe(String));
    const selector = normalizeText(installationId)
      ? { installationId: normalizeText(installationId) }
      : {};
    const items = await ChannelAutomationTriggers.find(
      selector,
      { sort: { updatedAt: -1, createdAt: -1 } },
    ).fetchAsync();
    return items.map((item) => buildTriggerPublicRecord(item));
  },

  async 'automationTriggers.upsert'(input) {
    check(input, {
      _id: Match.Maybe(String),
      installationId: String,
      channelId: Match.Maybe(String),
      channelLabel: Match.Maybe(String),
      eventType: Match.Maybe(String),
      inputTargetKey: Match.Maybe(String),
      inputPayloadType: Match.Maybe(String),
      active: Match.Maybe(Boolean),
    });
    return upsertChannelAutomationTrigger(input, this);
  },

  async 'automationTriggers.remove'(triggerId) {
    check(triggerId, String);
    const normalizedTriggerId = normalizeText(triggerId);
    const existing = await ChannelAutomationTriggers.findByIdAsync(normalizedTriggerId);
    if (!existing) {
      throw new AppError(
        'automation-trigger-not-found',
        'Automation trigger was not found',
      );
    }
    await ChannelAutomationTriggers.removeAsync({ _id: normalizedTriggerId });
    buildChannelTriggerEvent('automation-triggers.removed', {
      triggerId: normalizedTriggerId,
    });
    return { ok: true, triggerId: normalizedTriggerId };
  },
});
