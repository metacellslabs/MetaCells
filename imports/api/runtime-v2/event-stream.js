import { defineModel, runModelTransaction } from '../../../lib/orm.js';
import {
  RUNTIME_V2_EVENT_SCHEMA_VERSION,
  RuntimeV2Events,
  RuntimeV2ReadModels,
  registerRuntimeV2ResetHook,
} from './core.js';

export const RuntimeV2ServiceCursors = defineModel(
  'runtime_v2_service_cursors',
  { store: 'runtime' },
);
export const RuntimeV2EventQuarantine = defineModel(
  'runtime_v2_event_quarantine',
  { store: 'runtime' },
);

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function buildCursor(event) {
  const createdAt =
    event && event.createdAt instanceof Date
      ? event.createdAt.toISOString()
      : new Date(event && event.createdAt).toISOString();
  return `${createdAt}|${normalizeText(event && event._id)}`;
}

function parseCursor(value) {
  const text = normalizeText(value);
  if (!text) return null;
  const separator = text.indexOf('|');
  const createdAt = new Date(
    separator >= 0 ? text.slice(0, separator) : text,
  );
  if (Number.isNaN(createdAt.getTime())) return null;
  return {
    raw: text,
    createdAt,
    eventId: separator >= 0 ? text.slice(separator + 1) : '',
  };
}

function compareEventToCursor(event, cursor) {
  if (!cursor) return 1;
  const createdAt = new Date(event.createdAt);
  const timeDelta = createdAt.getTime() - cursor.createdAt.getTime();
  if (timeDelta !== 0) return timeDelta;
  return normalizeText(event._id).localeCompare(cursor.eventId);
}

function buildServiceCursorId(tenantId, service, partition) {
  return [
    'service-cursor',
    normalizeText(tenantId) || 'local',
    normalizeText(service),
    normalizeText(partition),
  ]
    .map((part) => encodeURIComponent(part))
    .join(':');
}

function validateEvent(event) {
  if (Number(event && event.schemaVersion) !== RUNTIME_V2_EVENT_SCHEMA_VERSION) {
    return {
      code: 'runtime_v2_unsupported_event_schema',
      message: `Unsupported Runtime V2 event schema: ${
        event && event.schemaVersion
      }`,
    };
  }
  if (!normalizeText(event && event._id) || !normalizeText(event && event.type)) {
    return {
      code: 'runtime_v2_invalid_event',
      message: 'Runtime V2 event requires id and type.',
    };
  }
  return null;
}

export async function readRuntimeV2ServiceCursor(input) {
  const source = input && typeof input === 'object' ? input : {};
  const tenantId = normalizeText(source.tenantId) || 'local';
  const service = normalizeText(source.service);
  const partition = normalizeText(source.partition) || 'global';
  if (!service) throw new Error('service is required');
  return RuntimeV2ServiceCursors.findByIdAsync(
    buildServiceCursorId(tenantId, service, partition),
  );
}

export async function pullRuntimeV2ServiceEvents(input) {
  const source = input && typeof input === 'object' ? input : {};
  const tenantId = normalizeText(source.tenantId) || 'local';
  const service = normalizeText(source.service);
  const partition = normalizeText(source.partition) || 'global';
  if (!service) throw new Error('service is required');
  const limit = Math.min(
    500,
    Math.max(1, Math.floor(Number(source.limit) || 100)),
  );
  const cursorRow = await readRuntimeV2ServiceCursor({
    tenantId,
    service,
    partition,
  });
  const cursor = parseCursor(
    normalizeText(source.after) || (cursorRow && cursorRow.cursor),
  );
  const query = {
    'owner.tenantId': tenantId,
    ...(normalizeText(source.workbookId)
      ? { 'owner.workbookId': normalizeText(source.workbookId) }
      : {}),
  };
  const rows = await RuntimeV2Events.find(query, {
    sort: { createdAt: 1, _id: 1 },
  }).fetchAsync();
  const events = rows
    .filter((event) => compareEventToCursor(event, cursor) > 0)
    .slice(0, limit);
  return {
    service,
    partition,
    tenantId,
    cursor: cursor ? cursor.raw : '',
    events,
    nextCursor: events.length
      ? buildCursor(events[events.length - 1])
      : cursor
        ? cursor.raw
        : '',
    hasMore:
      rows.filter((event) => compareEventToCursor(event, cursor) > 0).length >
      events.length,
  };
}

export async function acknowledgeRuntimeV2ServiceCursor(input) {
  const source = input && typeof input === 'object' ? input : {};
  const tenantId = normalizeText(source.tenantId) || 'local';
  const service = normalizeText(source.service);
  const partition = normalizeText(source.partition) || 'global';
  const cursor = parseCursor(source.cursor);
  if (!service || !cursor) {
    throw new Error('service and valid cursor are required');
  }
  const id = buildServiceCursorId(tenantId, service, partition);
  return runModelTransaction(
    async () => {
      const current = await RuntimeV2ServiceCursors.findByIdAsync(id);
      const currentCursor = parseCursor(current && current.cursor);
      if (
        currentCursor &&
        (cursor.createdAt.getTime() < currentCursor.createdAt.getTime() ||
          (cursor.createdAt.getTime() === currentCursor.createdAt.getTime() &&
            cursor.eventId.localeCompare(currentCursor.eventId) <= 0))
      ) {
        return current;
      }
      const now = new Date();
      await RuntimeV2ServiceCursors.upsertAsync(
        { _id: id },
        {
          $set: {
            _id: id,
            service,
            partition,
            tenantId,
            cursor: cursor.raw,
            acknowledgedAt: now,
            updatedAt: now,
          },
        },
      );
      return RuntimeV2ServiceCursors.findByIdAsync(id);
    },
    { store: 'runtime' },
  );
}

export async function consumeRuntimeV2ServiceEvents(input, handler) {
  if (typeof handler !== 'function') {
    throw new Error('event handler is required');
  }
  const batch = await pullRuntimeV2ServiceEvents(input);
  const processed = [];
  const quarantined = [];
  for (const event of batch.events) {
    const validationError = validateEvent(event);
    if (validationError) {
      const quarantineId = `quarantine:${event._id}`;
      await RuntimeV2EventQuarantine.upsertAsync(
        { _id: quarantineId },
        {
          $set: {
            _id: quarantineId,
            eventId: event._id,
            eventSchemaVersion: event.schemaVersion,
            service: batch.service,
            partition: batch.partition,
            reason: validationError,
            event,
            quarantinedAt: new Date(),
          },
        },
      );
      quarantined.push(event._id);
    } else {
      await handler(event);
      processed.push(event._id);
    }
    await acknowledgeRuntimeV2ServiceCursor({
      tenantId: batch.tenantId,
      service: batch.service,
      partition: batch.partition,
      cursor: buildCursor(event),
    });
  }
  return {
    ...batch,
    processed,
    quarantined,
    acknowledgedCursor: batch.events.length
      ? buildCursor(batch.events[batch.events.length - 1])
      : batch.cursor,
  };
}

export async function coalesceRuntimeV2WorkbookPatchEvents(input) {
  const batch = await pullRuntimeV2ServiceEvents(input);
  const latestEventByNodeId = new Map();
  for (const event of batch.events) {
    if (!normalizeText(event.type).startsWith('runtime_v2.')) continue;
    const nodeId = normalizeText(
      event.payload && event.payload.nodeId,
    );
    if (!nodeId) continue;
    latestEventByNodeId.set(nodeId, event);
  }
  const nodeIds = [...latestEventByNodeId.keys()];
  const projections = nodeIds.length
    ? await RuntimeV2ReadModels.find({
        nodeId: { $in: nodeIds },
      }).fetchAsync()
    : [];
  return {
    ...batch,
    coalescedEventCount: latestEventByNodeId.size,
    projections,
  };
}

registerRuntimeV2ResetHook(() =>
  Promise.all([
    RuntimeV2ServiceCursors.removeAsync({}),
    RuntimeV2EventQuarantine.removeAsync({}),
  ]),
);

export const __testing = {
  buildServiceCursorId,
  buildCursor,
  compareEventToCursor,
  parseCursor,
  validateEvent,
};
