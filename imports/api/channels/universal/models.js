const FORMULA_BY_METHOD = {
  send: '=CHANNEL_SEND(...)',
  reply: '=CHANNEL_REPLY(...)',
  comment: '=CHANNEL_COMMENT(...)',
  get: '=CHANNEL_GET(...)',
  search: '=CHANNEL_SEARCH(...)',
  list: '=CHANNEL_LIST(...)',
  update: '=CHANNEL_UPDATE(...)',
  delete: '=CHANNEL_DELETE(...)',
  attach: '=CHANNEL_ATTACH(...)',
  download: '=CHANNEL_DOWNLOAD(...)',
  members: '=CHANNEL_MEMBERS(...)',
  permissions: '=CHANNEL_PERMISSIONS(...)',
  comments: '=CHANNEL_COMMENTS(...)',
  stats: '=CHANNEL_STATS(...)',
  threads: '=CHANNEL_THREADS(...)',
  subscribe: '=CHANNEL_SUBSCRIBE(...)',
  action: '=CHANNEL_ACTION(...)',
};

export const UNIVERSAL_EVENT_TYPES = Object.freeze({
  CREATE: 'CHANNEL_ON_CREATE',
  UPDATE: 'CHANNEL_ON_UPDATE',
  DELETE: 'CHANNEL_ON_DELETE',
  MESSAGE: 'CHANNEL_ON_MESSAGE',
  REPLY: 'CHANNEL_ON_REPLY',
  COMMENT: 'CHANNEL_ON_COMMENT',
  REACTION: 'CHANNEL_ON_REACTION',
  EVENT: 'CHANNEL_ON_EVENT',
});

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function asArray(value) {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}

export function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

export function normalizeBoolean(value, fallback = false) {
  return value == null ? !!fallback : value === true;
}

export function normalizeTimestamp(value) {
  if (!value) return '';
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? normalizeText(value) : parsed.toISOString();
}

export function normalizeNotes(value) {
  return asArray(value).map(normalizeText).filter(Boolean);
}

export function normalizeHelpLinks(value) {
  return asArray(value)
    .map((item) => {
      const source = asObject(item);
      const label = normalizeText(source.label || source.title || source.name);
      const url = normalizeText(source.url || source.href);
      if (!label && !url) return null;
      return { label: label || url, url };
    })
    .filter(Boolean);
}

export function normalizeChannelCapability(value) {
  const source = asObject(value);
  const name = normalizeText(source.name);
  return {
    name,
    formula: normalizeText(source.formula || FORMULA_BY_METHOD[name]),
    description: normalizeText(source.description),
    supported: normalizeBoolean(source.supported, false),
    notes: normalizeNotes(source.notes),
  };
}

export function normalizeChannelConnectionField(value) {
  const source = asObject(value);
  return {
    name: normalizeText(source.name || source.key),
    label: normalizeText(source.label || source.name || source.key),
    type: normalizeText(source.type || 'text'),
    required: normalizeBoolean(source.required, false),
    placeholder: normalizeText(source.placeholder),
    description: normalizeText(source.description || source.helpText),
    sensitive: normalizeBoolean(source.sensitive, false),
    uiHint: normalizeText(source.uiHint),
  };
}

export function normalizeChannelConnectionSchema(value) {
  const source = asObject(value);
  return {
    channelType: normalizeText(source.channelType || source.type),
    authType: normalizeText(source.authType),
    title: normalizeText(source.title),
    description: normalizeText(source.description),
    fields: asArray(source.fields).map(normalizeChannelConnectionField).filter((item) => item.name),
    oauth:
      source.oauth && typeof source.oauth === 'object'
        ? {
            buttonLabel: normalizeText(source.oauth.buttonLabel),
            authorizationUrl: normalizeText(source.oauth.authorizationUrl),
            scopes: normalizeNotes(source.oauth.scopes),
          }
        : null,
    helpLinks: normalizeHelpLinks(source.helpLinks),
    setupSteps: normalizeNotes(source.setupSteps),
  };
}

export function normalizeChannelConnectionStatus(value) {
  const source = asObject(value);
  return {
    connected: normalizeBoolean(source.connected, false),
    valid: normalizeBoolean(source.valid, false),
    accountLabel: normalizeText(source.accountLabel),
    accountId: normalizeText(source.accountId),
    connectedAt: normalizeTimestamp(source.connectedAt),
    lastCheckedAt: normalizeTimestamp(source.lastCheckedAt),
    errorMessage: normalizeText(source.errorMessage),
  };
}

export function normalizeChannelUser(value) {
  const source = asObject(value);
  return {
    id: normalizeText(source.id),
    name: normalizeText(source.name || source.displayName || source.username),
    handle: normalizeText(source.handle || source.username || source.email),
    email: normalizeText(source.email),
    role: normalizeText(source.role),
    avatarUrl: normalizeText(source.avatarUrl),
    profileUrl: normalizeText(source.profileUrl || source.url),
  };
}

export function normalizeChannelFile(value) {
  const source = asObject(value);
  return {
    id: normalizeText(source.id),
    name: normalizeText(source.name || source.filename || source.title),
    type: normalizeText(source.type || source.mimeType),
    size: Number.isFinite(Number(source.size)) ? Number(source.size) : 0,
    url: normalizeText(source.url || source.downloadUrl || source.webViewLink),
    previewUrl: normalizeText(source.previewUrl),
    parentId: normalizeText(source.parentId),
    data: asObject(source.data),
  };
}

export function normalizeChannelComment(value) {
  const source = asObject(value);
  return {
    id: normalizeText(source.id),
    text: normalizeText(source.text || source.body || source.message),
    createdAt: normalizeTimestamp(source.createdAt || source.date),
    author: normalizeChannelUser(source.author),
    files: asArray(source.files).map(normalizeChannelFile).filter((item) => item.id || item.name),
    data: asObject(source.data),
  };
}

export function normalizeChannelThread(value) {
  const source = asObject(value);
  return {
    id: normalizeText(source.id || source.threadId),
    title: normalizeText(source.title || source.subject || source.name),
    status: normalizeText(source.status),
    participants: asArray(source.participants)
      .map(normalizeChannelUser)
      .filter((item) => item.id || item.name || item.handle),
    comments: asArray(source.comments).map(normalizeChannelComment).filter((item) => item.id),
    data: asObject(source.data),
  };
}

export function normalizeChannelObject(value) {
  const source = asObject(value);
  return {
    id: normalizeText(source.id || source.objectId),
    type: normalizeText(source.type || source.objectType || 'record'),
    title: normalizeText(source.title || source.subject || source.name),
    text: normalizeText(source.text || source.summary || source.body),
    status: normalizeText(source.status),
    url: normalizeText(source.url || source.nativeUrl || source.htmlUrl),
    parentId: normalizeText(source.parentId),
    threadId: normalizeText(source.threadId),
    container: normalizeText(source.container),
    members: asArray(source.members).map(normalizeChannelUser).filter((item) => item.id || item.name),
    permissions: asArray(source.permissions)
      .map((item) => {
        const entry = asObject(item);
        return {
          user: normalizeChannelUser(entry.user),
          role: normalizeText(entry.role),
          granted: normalizeBoolean(entry.granted, true),
        };
      })
      .filter((item) => item.user.id || item.user.name || item.role),
    files: asArray(source.files).map(normalizeChannelFile).filter((item) => item.id || item.name),
    comments: asArray(source.comments).map(normalizeChannelComment).filter((item) => item.id),
    stats: asObject(source.stats),
    data: asObject(source.data),
  };
}

export function normalizeChannelEvent(value) {
  const source = asObject(value);
  return {
    id: normalizeText(source.id || source.eventId),
    type: normalizeText(source.type || source.eventType || UNIVERSAL_EVENT_TYPES.EVENT),
    occurredAt: normalizeTimestamp(source.occurredAt || source.createdAt || source.date),
    object: normalizeChannelObject(source.object || source.payload || source.record),
    thread: source.thread ? normalizeChannelThread(source.thread) : null,
    comment: source.comment ? normalizeChannelComment(source.comment) : null,
    file: source.file ? normalizeChannelFile(source.file) : null,
    actor: source.actor ? normalizeChannelUser(source.actor) : null,
    data: asObject(source.data),
  };
}

export function normalizeChannelDescription(value) {
  const source = asObject(value);
  return {
    id: normalizeText(source.id),
    name: normalizeText(source.name),
    type: normalizeText(source.type),
    title: normalizeText(source.title || source.name),
    description: normalizeText(source.description),
    capabilities: asArray(source.capabilities)
      .map(normalizeChannelCapability)
      .filter((item) => item.name),
    connectionSchema: normalizeChannelConnectionSchema(source.connectionSchema),
    notes: normalizeNotes(source.notes),
  };
}

export function buildCapabilityMap(supportedMap, descriptions = {}, notes = {}) {
  return Object.keys(FORMULA_BY_METHOD).map((name) =>
    normalizeChannelCapability({
      name,
      formula: FORMULA_BY_METHOD[name],
      description:
        descriptions[name] ||
        `${name[0].toUpperCase()}${name.slice(1)} through the normalized universal channel contract.`,
      supported: !!supportedMap[name],
      notes: notes[name] || [],
    }),
  );
}

export function buildOperationResult(value) {
  const source = asObject(value);
  return {
    ok: normalizeBoolean(source.ok, true),
    action: normalizeText(source.action),
    message: normalizeText(source.message),
    object: source.object ? normalizeChannelObject(source.object) : null,
    objects: asArray(source.objects).map(normalizeChannelObject).filter((item) => item.id || item.title),
    file: source.file ? normalizeChannelFile(source.file) : null,
    files: asArray(source.files).map(normalizeChannelFile).filter((item) => item.id || item.name),
    comment: source.comment ? normalizeChannelComment(source.comment) : null,
    comments: asArray(source.comments).map(normalizeChannelComment).filter((item) => item.id),
    thread: source.thread ? normalizeChannelThread(source.thread) : null,
    threads: asArray(source.threads).map(normalizeChannelThread).filter((item) => item.id),
    event: source.event ? normalizeChannelEvent(source.event) : null,
    events: asArray(source.events).map(normalizeChannelEvent).filter((item) => item.id || item.type),
    stats: asObject(source.stats),
    subscription:
      source.subscription && typeof source.subscription === 'object'
        ? {
            id: normalizeText(source.subscription.id),
            eventType: normalizeText(source.subscription.eventType),
            filters: asObject(source.subscription.filters),
            aiFilter: normalizeText(source.subscription.aiFilter),
            active: normalizeBoolean(source.subscription.active, false),
          }
        : null,
    connectionStatus: source.connectionStatus
      ? normalizeChannelConnectionStatus(source.connectionStatus)
      : null,
    data: asObject(source.data),
  };
}

export function buildUnsupportedResult(action, channel, message, data = {}) {
  return buildOperationResult({
    ok: false,
    action,
    message:
      normalizeText(message) ||
      `${normalizeText(channel && channel.name) || 'Channel'} does not support ${action}.`,
    data,
  });
}
