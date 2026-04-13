import { matchesAIFilter } from './ai-filter.js';
import {
  buildCapabilityMap,
  buildOperationResult,
  buildUnsupportedResult,
  normalizeChannelConnectionSchema,
  normalizeChannelConnectionStatus,
  normalizeChannelDescription,
  normalizeText,
  UNIVERSAL_EVENT_TYPES,
} from './models.js';

function nowIso() {
  return new Date().toISOString();
}

export class UniversalChannel {
  constructor(definition = {}) {
    this.definition = definition && typeof definition === 'object' ? definition : {};
    this.connectionInput = {};
    this.connectionStatus = normalizeChannelConnectionStatus({
      connected: false,
      valid: false,
      accountLabel: '',
      accountId: '',
      connectedAt: '',
      lastCheckedAt: '',
      errorMessage: '',
    });
    this.subscriptions = new Map();
  }

  get id() {
    return normalizeText(this.definition.id);
  }

  get name() {
    return normalizeText(this.definition.name || this.definition.title || this.id);
  }

  get type() {
    return normalizeText(this.definition.type);
  }

  get title() {
    return normalizeText(this.definition.title || this.definition.name || this.id);
  }

  get connectionSchema() {
    return normalizeChannelConnectionSchema(this.definition.connectionSchema);
  }

  get capabilities() {
    return buildCapabilityMap(
      this.definition.capabilities || {},
      this.definition.capabilityDescriptions || {},
      this.definition.capabilityNotes || {},
    );
  }

  supports(capabilityName) {
    return !!(this.definition.capabilities && this.definition.capabilities[capabilityName]);
  }

  describe() {
    const supported = [];
    const unsupported = [];
    this.capabilities.forEach((item) => {
      if (item.supported) supported.push(item);
      else unsupported.push(item);
    });
    return normalizeChannelDescription({
      id: this.id,
      name: this.name,
      type: this.type,
      title: this.title,
      description: this.definition.description,
      capabilities: supported.concat(
        unsupported.map((item) => ({
          ...item,
          notes: item.notes.concat('Currently not available for this provider.'),
        })),
      ),
      connectionSchema: this.connectionSchema,
      notes: []
        .concat(this.definition.limitations || [])
        .concat(
          unsupported.length
            ? [`Unsupported capabilities: ${unsupported.map((item) => item.name).join(', ')}`]
            : [],
        )
        .concat(
          this.connectionSchema.authType
            ? [`Connection method: ${this.connectionSchema.authType}`]
            : [],
        ),
    });
  }

  getConnectionSchema() {
    return this.connectionSchema;
  }

  getSettingsFields() {
    return (this.connectionSchema.fields || []).map((field) => ({
      key: field.name,
      label: field.label,
      type:
        field.type === 'password'
          ? 'password'
          : field.type === 'number'
            ? 'number'
            : field.type === 'checkbox'
              ? 'checkbox'
              : 'text',
      placeholder: field.placeholder,
      defaultValue: '',
      helpText: field.description,
      hidden: false,
      readOnly: false,
      multiline: field.uiHint === 'multiline',
    }));
  }

  async connect(connectionInput = {}) {
    this.connectionInput =
      connectionInput && typeof connectionInput === 'object' ? { ...connectionInput } : {};
    const validated = await this.validateConnection();
    this.connectionStatus = normalizeChannelConnectionStatus({
      ...validated,
      connected: !!validated.valid,
      connectedAt: validated.valid ? this.connectionStatus.connectedAt || nowIso() : '',
      lastCheckedAt: nowIso(),
    });
    return this.connectionStatus;
  }

  async validateConnection() {
    const fields = Array.isArray(this.connectionSchema.fields) ? this.connectionSchema.fields : [];
    const missing = fields
      .filter((field) => field.required)
      .filter((field) => !normalizeText(this.connectionInput[field.name]))
      .map((field) => field.label || field.name);

    return normalizeChannelConnectionStatus({
      connected: missing.length === 0,
      valid: missing.length === 0,
      accountLabel: normalizeText(this.connectionInput.accountLabel || this.connectionInput.username),
      accountId: normalizeText(this.connectionInput.accountId || this.connectionInput.email),
      connectedAt: missing.length ? '' : this.connectionStatus.connectedAt || nowIso(),
      lastCheckedAt: nowIso(),
      errorMessage: missing.length
        ? `Missing required fields: ${missing.join(', ')}`
        : '',
    });
  }

  async disconnect() {
    this.connectionInput = {};
    this.connectionStatus = normalizeChannelConnectionStatus({
      connected: false,
      valid: false,
      accountLabel: '',
      accountId: '',
      connectedAt: '',
      lastCheckedAt: nowIso(),
      errorMessage: '',
    });
    return this.connectionStatus;
  }

  async send() {
    return buildUnsupportedResult('send', this);
  }

  async reply() {
    return buildUnsupportedResult('reply', this);
  }

  async comment() {
    return buildUnsupportedResult('comment', this);
  }

  async get() {
    return buildUnsupportedResult('get', this);
  }

  async search() {
    return buildUnsupportedResult('search', this);
  }

  async list() {
    return buildUnsupportedResult('list', this);
  }

  async update() {
    return buildUnsupportedResult('update', this);
  }

  async delete() {
    return buildUnsupportedResult('delete', this);
  }

  async attach() {
    return buildUnsupportedResult('attach', this);
  }

  async download() {
    return buildUnsupportedResult('download', this);
  }

  async members() {
    return buildUnsupportedResult('members', this);
  }

  async permissions() {
    return buildUnsupportedResult('permissions', this);
  }

  async comments() {
    return buildUnsupportedResult('comments', this);
  }

  async stats() {
    return buildUnsupportedResult('stats', this);
  }

  async threads() {
    return buildUnsupportedResult('threads', this);
  }

  async subscribe(eventType, filters = {}, aiFilter = '', callback = null) {
    const subscription = {
      id: `${this.id || this.type || 'channel'}:${this.subscriptions.size + 1}`,
      eventType: normalizeText(eventType || UNIVERSAL_EVENT_TYPES.EVENT),
      filters: filters && typeof filters === 'object' ? { ...filters } : {},
      aiFilter: normalizeText(aiFilter),
      active: true,
      callback: typeof callback === 'function' ? callback : null,
    };
    this.subscriptions.set(subscription.id, subscription);
    return buildOperationResult({
      action: 'subscribe',
      message: `${this.name} subscription created`,
      subscription,
    });
  }

  async action(actionName) {
    return buildUnsupportedResult(
      'action',
      this,
      `${this.name} does not support action ${normalizeText(actionName) || 'unknown'}.`,
    );
  }

  async emitEvent(event) {
    const normalized = buildOperationResult({
      action: 'event',
      event,
    }).event;
    if (!normalized) return null;
    for (const subscription of this.subscriptions.values()) {
      if (!subscription.active) continue;
      if (
        subscription.eventType &&
        subscription.eventType !== UNIVERSAL_EVENT_TYPES.EVENT &&
        subscription.eventType !== normalized.type
      ) {
        continue;
      }
      if (!matchesAIFilter(normalized, subscription.aiFilter)) continue;
      if (typeof subscription.callback === 'function') {
        await subscription.callback(normalized);
      }
    }
    return normalized;
  }
}
