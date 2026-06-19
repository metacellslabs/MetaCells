// @ts-check

/** @typedef {import('../types/cell-state').CellState} CellState */
/** @typedef {import('../types/cell-state').CellStatusCode} CellStatusCode */
/** @typedef {import('../types/cell-state').ArtifactStatus} ArtifactStatus */
/** @typedef {import('../types/cell-state').VirtualFormulaRunStatus} VirtualFormulaRunStatus */
/** @typedef {Record<string, any>} RuntimeObject */
/** @typedef {RuntimeObject & { labels?: unknown, waitingRefs?: unknown, label?: unknown, cellIds?: unknown, cellId?: unknown, cell?: RuntimeObject, approvalsCount?: unknown, requiredApprovals?: unknown, fallback?: unknown }} RuntimeStatusTextParams */

export const CELL_STATUSES = Object.freeze({
  EMPTY: 0,
  PENDING: 1,
  STALE: 2,
  FAILED: 5,
  RESOLVED: 6,
});

const CELL_STATUS_NAMES = Object.freeze({
  [CELL_STATUSES.EMPTY]: '',
  [CELL_STATUSES.PENDING]: 'pending',
  [CELL_STATUSES.STALE]: 'stale',
  [CELL_STATUSES.FAILED]: 'error',
  [CELL_STATUSES.RESOLVED]: 'resolved',
});

const CELL_STATUS_CODES = Object.freeze({
  '': CELL_STATUSES.EMPTY,
  pending: CELL_STATUSES.PENDING,
  stale: CELL_STATUSES.STALE,
  error: CELL_STATUSES.FAILED,
  resolved: CELL_STATUSES.RESOLVED,
});

export const ARTIFACT_STATUSES = Object.freeze({
  MANUAL_WAIT: 'manual_wait',
  GENERATING: 'generating',
  CONVERTING: 'converting',
});

export const ARTIFACT_LIFECYCLES = Object.freeze({
  NONE: 'none',
  INTENT: 'intent',
  PENDING: 'pending',
  MATERIALIZED: 'materialized',
  FAILED: 'failed',
});

export const ATTACHMENT_PENDING_STATES = Object.freeze({
  NONE: '',
  PENDING: 'pending',
  CONVERTING: 'converting',
});

export const RUNTIME_INVOCATION_STATES = Object.freeze({
  IDLE: 'idle',
  PENDING: 'pending',
  RESOLVED: 'resolved',
  FAILED: 'failed',
});

export const RUNTIME_PREVIEW_STATES = Object.freeze({
  IDLE: 'idle',
  PENDING: 'pending',
  READY: 'ready',
  FAILED: 'failed',
});

export const ACTION_REQUEST_STATUSES = Object.freeze({
  PENDING: 'pending',
  PARTIALLY_APPROVED: 'partially-approved',
  CONFIRMED: 'confirmed',
  CANCELLED: 'cancelled',
  SUPERSEDED: 'superseded',
});

export const ACTION_DELIVERY_STATUSES = Object.freeze({
  PENDING: 'pending',
  DELIVERED: 'delivered',
  ACTED: 'acted',
  SUPERSEDED: 'superseded',
});

export const ACTION_DECISIONS = Object.freeze({
  CONFIRM: 'confirm',
  CANCEL: 'cancel',
  MESSAGE: 'message',
});

export const VIRTUAL_FORMULA_RUN_STATUSES = Object.freeze({
  PENDING: 'pending',
  QUEUED: 'queued',
  RUNNING: 'running',
  WAITING: 'waiting',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  SUPERSEDED: 'superseded',
});

export const ACTIVE_VIRTUAL_FORMULA_RUN_STATUSES = Object.freeze([
  VIRTUAL_FORMULA_RUN_STATUSES.PENDING,
  VIRTUAL_FORMULA_RUN_STATUSES.QUEUED,
  VIRTUAL_FORMULA_RUN_STATUSES.RUNNING,
  VIRTUAL_FORMULA_RUN_STATUSES.WAITING,
]);

export const TERMINAL_VIRTUAL_FORMULA_RUN_STATUSES = Object.freeze([
  VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED,
  VIRTUAL_FORMULA_RUN_STATUSES.FAILED,
  VIRTUAL_FORMULA_RUN_STATUSES.CANCELLED,
  VIRTUAL_FORMULA_RUN_STATUSES.SUPERSEDED,
]);

export const SCHEDULE_RUN_STATUSES = Object.freeze({
  AWAITING_CONFIRMATION: 'awaiting_confirmation',
  RUNNING: 'running',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  SKIPPED: 'skipped',
});

export const SCHEDULE_STATUSES = Object.freeze({
  ACTIVE: 'active',
  PAUSED: 'paused',
  DISABLED: 'disabled',
  SKIPPED: 'skipped',
});

export const AI_PROVIDER_WEBHOOK_STATUSES = Object.freeze({
  PENDING: 'pending',
  DELIVERED: 'delivered',
  FAILED: 'failed',
});

export const AI_PROVIDER_JOB_STATUSES = Object.freeze({
  QUEUED: 'queued',
  PROCESSING: 'processing',
  DONE: 'done',
  COMPLETED: 'completed',
  READY: 'ready',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  UNKNOWN: 'unknown',
});

export const AI_QUEUE_TASK_STATES = Object.freeze({
  QUEUED: 'queued',
  ACTIVE: 'active',
});

export const ATTACHMENT_CONTENT_STATUSES = Object.freeze({
  IDLE: 'idle',
  LOADING: 'loading',
  READY: 'ready',
  ERROR: 'error',
});

export const CONTENT_KINDS = Object.freeze({
  TEXT: 'text',
  HTML: 'html',
  IMAGE: 'image',
  VIDEO: 'video',
  AUDIO: 'audio',
  PDF: 'pdf',
  FILE: 'file',
  ATTACHMENT: 'attachment',
  EMPTY: 'empty',
  VALUE: 'value',
});

export const FORMULA_RESULT_KINDS = Object.freeze({
  ASK: 'ask',
  TABLE: 'table',
  LIST: 'list',
  CONFIRM: 'confirm',
  MESSAGE: 'message',
  CHANNEL: 'channel',
});

export const WORKBOOK_OBJECT_KINDS = Object.freeze({
  CELL: 'cell',
  REGION: 'region',
  REPORT: 'report',
  SHEET: 'sheet',
  FORMULA: 'formula',
});

export const PROMPT_DEPENDENCY_KINDS = Object.freeze({
  CELL: WORKBOOK_OBJECT_KINDS.CELL,
  REGION: WORKBOOK_OBJECT_KINDS.REGION,
  CHANNEL: FORMULA_RESULT_KINDS.CHANNEL,
});

export const WORKBOOK_SIGNAL_KINDS = Object.freeze({
  CELL: WORKBOOK_OBJECT_KINDS.CELL,
  CHANNEL: FORMULA_RESULT_KINDS.CHANNEL,
  RESOURCE: 'resource',
  NAMED_REF: 'named-ref',
});

export const VIRTUAL_FORMULA_STEP_KINDS = Object.freeze({
  CAPTURE_INPUTS: 'capture-inputs',
  EVAL_OUTPUT_SOURCE: 'eval-output-source',
  AWAIT_EXTERNAL: 'await-external',
  FINALIZE: 'finalize',
  EVAL_CELL: 'eval-cell',
  MATERIALIZE_OUTPUT: 'materialize-output',
});

export const VIRTUAL_FORMULA_TRIGGER_KINDS = Object.freeze({
  MANUAL: 'manual',
  SCHEDULE: 'schedule',
  RUNTIME: 'runtime',
  WATCHER: 'watcher',
  INSTALLED_FORMULA: 'installed-formula',
  RUNTIME_FORMULA: 'runtime-formula',
});

export const VIRTUAL_FORMULA_RUN_PHASES = Object.freeze({
  QUEUED: 'queued',
  PLANNED: 'planned',
  COMPLETED: 'completed',
  FAILED: 'failed',
  SUPERSEDED: 'superseded',
});

export const CONNECTOR_IDS = Object.freeze({
  CARDS: 'cards',
  FACEBOOK: 'facebook',
  GOOGLE_DRIVE: 'google-drive',
  GOOGLE_PLACES: 'google-places',
  INSTAGRAM: 'instagram',
  LINKEDIN: 'linkedin',
  REDDIT: 'reddit',
  REVOLUT_CARDS: 'revolut-cards',
  TIKTOK: 'tiktok',
  VOICE: 'voice',
  WISE_CARDS: 'wise-cards',
});

export const AI_PROVIDER_IDS = Object.freeze({
  OPENAI: 'openai',
  GEMINI: 'gemini',
  GROK: 'grok',
  DEEPSEEK: 'deepseek',
  NVIDIA: 'nvidia',
  AWS_BEDROCK: 'aws-bedrock',
  BEDROCK: 'bedrock',
  LM_STUDIO: 'lm-studio',
  OLLAMA: 'ollama',
  METACELLS_MEDIA_SERVER: 'metacells-media-server',
});

export const AI_PROVIDER_TYPES = Object.freeze({
  OPENAI: 'openai',
  GEMINI: 'gemini',
  GROK: 'grok',
  DEEPSEEK: 'deepseek',
  NVIDIA: 'nvidia',
  BEDROCK: 'bedrock',
  VERTEX: 'vertex',
  CORPORATE: 'corporate',
  LM_STUDIO: 'lm_studio',
  IMAGE_GENERATOR: 'image_generator',
  LTX_VIDEO: 'ltx_video',
  METACELLS_MEDIA_SERVER: 'metacells_media_server',
});

export const AI_MESSAGE_PART_TYPES = Object.freeze({
  TEXT: CONTENT_KINDS.TEXT,
  INPUT_TEXT: 'input_text',
  IMAGE_URL: 'image_url',
});

export const VOICE_PROVIDER_IDS = Object.freeze({
  TWILIO: 'twilio',
  ZADARMA: 'zadarma',
  TELNYX: 'telnyx',
});

export const CELL_RUN_STATUS_STATES = Object.freeze({
  IDLE: 'idle',
  WAITING: 'waiting',
  RUNNING: 'running',
  STALE: 'stale',
  ERROR: 'error',
  RESOLVED: 'resolved',
});

export const WORKBOOK_SYNC_LIFECYCLES = Object.freeze({
  BOOTING: 'booting',
  EDITING: 'editing',
  SAVING: 'saving',
  READY: 'ready',
  CONFLICTED: 'conflicted',
  OFFLINE: 'offline',
});

export const WORKBOOK_RECOMPUTE_STATUSES = Object.freeze({
  RUNNING: 'running',
  COMPLETED: 'completed',
  FAILED: 'failed',
});

export const REPORT_RUN_STATES = Object.freeze({
  UPDATING: 'updating',
  DONE: 'done',
  ERROR: 'error',
});

export const REQUIRED_CHANNEL_STATUSES = Object.freeze({
  MISSING: 'missing',
  UNSUPPORTED: 'unsupported',
  NEEDS_OAUTH: 'needs-oauth',
  NEEDS_MANUAL_CONFIG: 'needs-manual-config',
  READY: 'ready',
});

export const PROVIDER_RUNTIME_STATUSES = Object.freeze({
  INSTALLED: 'installed',
  REACHABLE: 'reachable',
  ERROR: 'error',
  OFFLINE: 'offline',
});

export const TICKET_STATUSES = Object.freeze({
  NEW: 'new',
});

export const RUNTIME_STALE_JOB_STATUSES = Object.freeze({
  RUNTIME_LATEST: 'runtime-latest',
});

export const BLUEPRINT_STATUSES = Object.freeze({
  IMPLEMENTED: 'implemented',
  PLANNED: 'planned',
});

export const INTERACT_PREVIEW_STATUSES = Object.freeze({
  READY: 'ready',
});

export const SERVER_PUSH_CONNECTION_STATES = Object.freeze({
  CONNECTED: 'connected',
  DISCONNECTED: 'disconnected',
});

export const SURFACE_STATUS_STATES = Object.freeze({
  PROCESSING: 'processing',
  READY: 'ready',
});

export const APPROVAL_SIDEBAR_MODES = Object.freeze({
  PENDING: 'pending',
  ARCHIVE: 'archive',
});

export const CONFIRMATION_LINK_STATUSES = Object.freeze({
  PENDING: 'pending',
  CONFIRMED: 'confirmed',
  REJECTED: 'rejected',
});

export const EDITOR_OPERATION_STATUSES = Object.freeze({
  NOOP: 'noop',
  STARTED: 'started',
  SYNCED: 'synced',
  ATTACHMENT_NAME: 'attachment-name',
  TABLE_PROMPT: 'table-prompt',
  COMMITTED: 'committed',
  NOT_EDITING: 'not-editing',
  IGNORED: 'ignored',
  NO_TARGET: 'no-target',
  APPLIED: 'applied',
  CANCELLED: 'cancelled',
  SUPPRESSED: 'suppressed',
  CROSS_TAB: 'cross-tab',
  UNCHANGED: 'unchanged',
});

export const CHANNEL_STATUSES = Object.freeze({
  PENDING: 'pending',
  ACTIVE: 'active',
  CONNECTED: 'connected',
  DEGRADED: 'degraded',
  DISABLED: 'disabled',
  DRAFT: 'draft',
  ERROR: 'error',
  OAUTH_IN_PROGRESS: 'oauth-in-progress',
  PENDING_CONFIG: 'pending-config',
  REAUTH_REQUIRED: 'reauth-required',
  SAVED: 'saved',
});

export const CHANNEL_AUTH_STATES = Object.freeze({
  CONNECTED: 'connected',
  DEGRADED: 'degraded',
  DRAFT: 'draft',
  ERROR: 'error',
  OAUTH_IN_PROGRESS: 'oauth-in-progress',
  PENDING_CONFIG: 'pending-config',
  REAUTH_REQUIRED: 'reauth-required',
});

export const PROVIDER_OAUTH_RESULT_STATUSES = Object.freeze({
  SUCCESS: 'success',
  ERROR: 'error',
});

export const PROVIDER_API_RESULT_STATUSES = Object.freeze({
  SUCCESS: 'success',
  ERROR: 'error',
});

export const CHANNEL_DELIVERY_STATUSES = Object.freeze({
  PENDING: 'pending',
  SENT: 'sent',
  DELIVERED: 'delivered',
  FAILED: 'failed',
  COMPLETED: 'completed',
});

export const VOICE_CALL_STATUSES = Object.freeze({
  STARTING: 'starting',
  CALLING: 'calling',
  QUEUED: 'queued',
  ACCEPTED: 'accepted',
  ANSWERED: 'answered',
  BRIDGING: 'bridging',
  INITIATED: 'initiated',
  RINGING: 'ringing',
  BRIDGED: 'bridged',
  COMPLETED: 'completed',
  FAILED: 'failed',
  BUSY: 'busy',
  NO_ANSWER: 'no_answer',
  STATUS_UNKNOWN: 'status_unknown',
  BRIDGE_FAILED: 'bridge_failed',
  BLOCKED_BY_ACTIVE_CALL: 'blocked_by_active_call',
  VOICE_CALLS_DISABLED: 'voice_calls_disabled',
  TRANSFERRED: 'transferred',
  HUNG_UP: 'hung_up',
  RECORDING_SAVED: 'recording_saved',
  CANCEL: 'cancel',
  CANCELED: 'canceled',
  STATUS: 'status',
});

export const VOICE_SMS_STATUSES = Object.freeze({
  QUEUED: 'queued',
  SENT: 'sent',
  DELIVERED: 'delivered',
  FAILED: 'failed',
  STATUS: 'status',
});

export const VOICE_TOOL_STATUSES = Object.freeze({
  ALREADY_TRANSFERRED: 'already_transferred',
  END_CALL_FAILED: 'end_call_failed',
  TRANSFER_FAILED: 'transfer_failed',
});

export const VOICE_PROVIDER_CONTROL_STATUSES = Object.freeze({
  ON: 'on',
  ERROR: 'error',
});

export const VOICE_OUTCOMES = Object.freeze({
  COMPLETED: 'completed',
  FAILED: 'failed',
  NEEDS_FOLLOWUP: 'needs_followup',
  TRANSFERRED_TO_USER: 'transferred_to_user',
});

export const EMAIL_DELIVERY_STATUSES = Object.freeze({
  QUEUED: 'queued',
  SKIPPED: 'skipped',
  SENDING: 'sending',
  SENT: 'sent',
  FAILED: 'failed',
});

export const BILLING_SESSION_STATUSES = Object.freeze({
  PENDING: 'pending',
  CREATED: 'created',
  PROCESSING: 'processing',
  FAILED: 'failed',
  PAID: 'paid',
  EXPIRED: 'expired',
  CREDITED: 'credited',
  SKIPPED: 'skipped',
  SETUP_CREATED: 'setup_created',
  SETUP_RETURNED: 'setup_returned',
  SETUP_SUCCEEDED: 'setup_succeeded',
  SETUP_COMPLETED: 'setup_completed',
});

export const BILLING_PROVIDER_BALANCE_STATUSES = Object.freeze({
  OK: 'ok',
  LOW: 'low',
  SKIPPED: 'skipped',
  FAILED: 'failed',
});

export const BILLING_PROVIDER_PAYMENT_INTENT_STATUSES = Object.freeze({
  SUCCEEDED: 'succeeded',
});

export const RUNTIME_STATUS_CODES = Object.freeze({
  MANUAL_RUN_REQUIRED: 'MANUAL_RUN_REQUIRED',
  PENDING_GENERIC: 'PENDING_GENERIC',
  GENERATING_IMAGE: 'GENERATING_IMAGE',
  GENERATING_VIDEO: 'GENERATING_VIDEO',
  GENERATING_AUDIO: 'GENERATING_AUDIO',
  GENERATING_WEBSITE: 'GENERATING_WEBSITE',
  AI_RUNNING: 'AI_RUNNING',
  CALCULATING: 'CALCULATING',
  COMPUTING: 'COMPUTING',
  WAITING: 'WAITING',
  WAITING_FORMULA_RESULT: 'WAITING_FORMULA_RESULT',
  WAITING_AI_RESPONSE: 'WAITING_AI_RESPONSE',
  WAITING_GENERATED_ATTACHMENT: 'WAITING_GENERATED_ATTACHMENT',
  WAITING_ASYNC_RESULT: 'WAITING_ASYNC_RESULT',
  WAITING_DEPENDENCY_RECOMPUTE: 'WAITING_DEPENDENCY_RECOMPUTE',
  WAITING_RECOMPUTE: 'WAITING_RECOMPUTE',
  WAITING_CONFIRMATION: 'WAITING_CONFIRMATION',
  WAITING_AI: 'WAITING_AI',
  WAITING_FILE: 'WAITING_FILE',
  CHECK_RESULT: 'CHECK_RESULT',
  ADD_FILE: 'ADD_FILE',
  BUILD_PREVIEW: 'BUILD_PREVIEW',
  CHOOSE_FILE: 'CHOOSE_FILE',
  CONVERTING_FILE: 'CONVERTING_FILE',
  CONFIRM_OR_CANCEL: 'CONFIRM_OR_CANCEL',
  UPDATING_PREVIEW: 'UPDATING_PREVIEW',
  PROCEEDING: 'PROCEEDING',
  CANCELLING: 'CANCELLING',
  WAITING_FOR: 'WAITING_FOR',
  WAITING_RECOMPUTE_FOR: 'WAITING_RECOMPUTE_FOR',
});

export const RUNTIME_STATUS_TEXT = Object.freeze({
  MANUAL_RUN_REQUIRED: '(manual: click Update)',
  PENDING_GENERIC: '...',
  GENERATING_IMAGE: 'Generating image...',
  GENERATING_VIDEO: 'Generating video...',
  GENERATING_AUDIO: 'Generating audio...',
  GENERATING_WEBSITE: 'Generating website...',
  AI_RUNNING: 'AI running',
  CALCULATING: 'Calculating',
  COMPUTING: 'Computing',
  WAITING: '...waiting',
  WAITING_FORMULA_RESULT: 'Waiting for formula result',
  WAITING_AI_RESPONSE: 'Waiting for AI response',
  WAITING_GENERATED_ATTACHMENT: 'Waiting for generated attachment',
  WAITING_ASYNC_RESULT: 'Waiting for async result',
  WAITING_DEPENDENCY_RECOMPUTE: 'Waiting for dependency to recompute',
  WAITING_RECOMPUTE: 'Waiting for recompute',
  WAITING_CONFIRMATION: 'Waiting for confirmation',
  WAITING_AI: 'Waiting for AI',
  WAITING_FILE: 'Waiting for file',
  CHECK_RESULT: 'Check result',
  ADD_FILE: 'Add file',
  BUILD_PREVIEW: 'Build preview',
  CHOOSE_FILE: 'Choose file',
  CONVERTING_FILE: 'Converting file...',
  CONFIRM_OR_CANCEL: 'Confirm or cancel',
  UPDATING_PREVIEW: 'Updating preview',
  PROCEEDING: 'Proceeding',
  CANCELLING: 'Cancelling',
});

/**
 * @param {unknown} value
 * @returns {string[]}
 */
function normalizeStatusTextList(value) {
  var source = Array.isArray(value) ? value : [value];
  return source
    .map((item) => String(item == null ? '' : item).trim())
    .filter(Boolean);
}

/**
 * @param {RuntimeStatusTextParams} params
 * @returns {string}
 */
function normalizeStatusTextLabel(params) {
  if (params && Array.isArray(params.labels)) {
    return normalizeStatusTextList(params.labels).join(', ');
  }
  if (params && Array.isArray(params.waitingRefs)) {
    var waitingRefs = normalizeStatusTextList(params.waitingRefs);
    if (waitingRefs.length === 1) return waitingRefs[0];
    if (waitingRefs.length > 1) return waitingRefs.length + ' cells';
  }
  if (params && Object.prototype.hasOwnProperty.call(params, 'label')) {
    return normalizeStatusTextList(params.label).join(', ');
  }
  if (params && Object.prototype.hasOwnProperty.call(params, 'cellIds')) {
    return normalizeStatusTextList(params.cellIds).join(', ');
  }
  if (params && Object.prototype.hasOwnProperty.call(params, 'cellId')) {
    return normalizeStatusTextList(params.cellId).join(', ');
  }
  if (
    params &&
    params.cell &&
    typeof params.cell === 'object' &&
    Object.prototype.hasOwnProperty.call(params.cell, 'cellId')
  ) {
    return normalizeStatusTextList(params.cell.cellId).join(', ');
  }
  return '';
}

/**
 * @param {unknown} key
 * @param {RuntimeStatusTextParams} [params]
 * @returns {string}
 */
export function runtimeStatusText(key, params = {}) {
  var statusKey = String(key == null ? '' : key).trim();
  if (statusKey === RUNTIME_STATUS_CODES.WAITING_FOR) {
    var label = normalizeStatusTextLabel(params);
    return label ? 'Waiting for ' + label : RUNTIME_STATUS_TEXT.WAITING;
  }
  if (statusKey === RUNTIME_STATUS_CODES.WAITING_RECOMPUTE_FOR) {
    var recomputeLabel = normalizeStatusTextLabel(params);
    return recomputeLabel
      ? 'Waiting for ' + recomputeLabel + ' to recompute'
      : RUNTIME_STATUS_TEXT.WAITING_DEPENDENCY_RECOMPUTE;
  }
  if (statusKey === RUNTIME_STATUS_CODES.WAITING_CONFIRMATION) {
    var approvals = Number(params && params.approvalsCount) || 0;
    var required = Number(params && params.requiredApprovals) || 0;
    return approvals > 0 && required > 0
      ? RUNTIME_STATUS_TEXT.WAITING_CONFIRMATION +
          ' (' +
          approvals +
          '/' +
          required +
          ')'
      : RUNTIME_STATUS_TEXT.WAITING_CONFIRMATION;
  }
  if (Object.prototype.hasOwnProperty.call(RUNTIME_STATUS_TEXT, statusKey)) {
    return /** @type {Record<string, string>} */ (RUNTIME_STATUS_TEXT)[statusKey];
  }
  if (params && Object.prototype.hasOwnProperty.call(params, 'fallback')) {
    return String(params.fallback == null ? '' : params.fallback);
  }
  return '';
}

/**
 * @param {unknown} value
 * @returns {value is CellState}
 */
export function isCellState(value) {
  return Object.prototype.hasOwnProperty.call(CELL_STATUS_CODES, String(value));
}

/**
 * @param {unknown} value
 * @param {CellState} [fallback='']
 * @returns {CellState}
 */
export function normalizeCellState(value, fallback = '') {
  var normalized = String(value == null ? '' : value).trim().toLowerCase();
  if (!isCellState(normalized)) return fallback;
  return CELL_STATUS_NAMES[CELL_STATUS_CODES[normalized]];
}

/**
 * @param {unknown} value
 * @returns {value is CellStatusCode}
 */
export function isCellStatusCode(value) {
  return Object.prototype.hasOwnProperty.call(
    CELL_STATUS_NAMES,
    String(Number(value)),
  );
}

/**
 * @param {unknown} value
 * @param {CellStatusCode} [fallback]
 * @returns {CellStatusCode}
 */
export function normalizeCellStatusCode(value, fallback = CELL_STATUSES.EMPTY) {
  if (typeof value === 'number' && isCellStatusCode(value)) return value;
  var normalized = normalizeCellState(value, '');
  if (normalized || value === '' || value == null) {
    return Object.prototype.hasOwnProperty.call(CELL_STATUS_CODES, normalized)
      ? CELL_STATUS_CODES[normalized]
      : fallback;
  }
  return fallback;
}

/**
 * @param {unknown} statusCode
 * @param {CellState} [fallback]
 * @returns {CellState}
 */
export function getCellStatusName(statusCode, fallback = '') {
  var normalizedStatusCode = Number(statusCode);
  return Object.prototype.hasOwnProperty.call(CELL_STATUS_NAMES, normalizedStatusCode)
    ? /** @type {Record<number, CellState>} */ (CELL_STATUS_NAMES)[normalizedStatusCode]
    : fallback;
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isManualRunRequiredText(value) {
  return (
    String(value == null ? '' : value).trim() ===
    RUNTIME_STATUS_TEXT.MANUAL_RUN_REQUIRED
  );
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isRuntimePendingPlaceholder(value) {
  var normalized = String(value == null ? '' : value).trim();
  if (!normalized) return false;
  return (
    normalized === RUNTIME_STATUS_TEXT.PENDING_GENERIC ||
    normalized === RUNTIME_STATUS_TEXT.MANUAL_RUN_REQUIRED
  );
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isRuntimeWaitingText(value) {
  var normalized = String(value == null ? '' : value).trim();
  return (
    normalized === 'waiting' ||
    normalized === RUNTIME_STATUS_TEXT.WAITING ||
    normalized === RUNTIME_STATUS_TEXT.WAITING_FORMULA_RESULT ||
    normalized === RUNTIME_STATUS_TEXT.WAITING_AI_RESPONSE ||
    normalized === RUNTIME_STATUS_TEXT.WAITING_GENERATED_ATTACHMENT ||
    normalized === RUNTIME_STATUS_TEXT.WAITING_ASYNC_RESULT
  );
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isRuntimeProgressText(value) {
  var normalized = String(value == null ? '' : value).trim();
  return (
    isRuntimePendingPlaceholder(normalized) ||
    isRuntimeWaitingText(normalized) ||
    normalized === RUNTIME_STATUS_TEXT.AI_RUNNING ||
    normalized === RUNTIME_STATUS_TEXT.CALCULATING
  );
}

/**
 * @param {unknown} value
 * @returns {ArtifactStatus | ''}
 */
export function normalizeArtifactStatus(value) {
  var normalized = String(value == null ? '' : value).trim();
  if (normalized === ARTIFACT_STATUSES.MANUAL_WAIT) return normalized;
  if (normalized === ARTIFACT_STATUSES.GENERATING) return normalized;
  if (normalized === ARTIFACT_STATUSES.CONVERTING) return normalized;
  return '';
}

/**
 * @param {RuntimeObject | null | undefined} attachment
 * @returns {import('../types/cell-state').ArtifactLifecycle}
 */
export function getAttachmentLifecycle(attachment) {
  var meta = attachment && typeof attachment === 'object' ? attachment : null;
  if (!meta) return ARTIFACT_LIFECYCLES.NONE;
  if (String(meta.error || '').trim()) return ARTIFACT_LIFECYCLES.FAILED;
  var artifactStatus = normalizeArtifactStatus(meta.artifactStatus);
  if (artifactStatus === ARTIFACT_STATUSES.MANUAL_WAIT) {
    return ARTIFACT_LIFECYCLES.INTENT;
  }
  if (
    meta.pending === true ||
    meta.converting === true ||
    artifactStatus === ARTIFACT_STATUSES.GENERATING ||
    artifactStatus === ARTIFACT_STATUSES.CONVERTING
  ) {
    return ARTIFACT_LIFECYCLES.PENDING;
  }
  var hasMaterializedPayload = !!String(
    meta.binaryArtifactId ||
      meta.contentArtifactId ||
      meta.downloadUrl ||
      meta.previewUrl ||
      meta.url ||
      meta.content ||
      '',
  ).trim();
  if (hasMaterializedPayload) return ARTIFACT_LIFECYCLES.MATERIALIZED;
  return ARTIFACT_LIFECYCLES.INTENT;
}

/**
 * @param {RuntimeObject | null | undefined} attachment
 * @returns {boolean}
 */
export function isAttachmentLifecyclePendingLike(attachment) {
  var lifecycle = getAttachmentLifecycle(attachment);
  return (
    lifecycle === ARTIFACT_LIFECYCLES.PENDING ||
    lifecycle === ARTIFACT_LIFECYCLES.INTENT
  );
}

/**
 * @param {RuntimeObject | null | undefined} attachment
 * @returns {boolean}
 */
export function isAttachmentLifecycleMaterialized(attachment) {
  return getAttachmentLifecycle(attachment) === ARTIFACT_LIFECYCLES.MATERIALIZED;
}

/**
 * @param {RuntimeObject | null | undefined} invocation
 * @returns {import('../types/cell-state').RuntimeInvocationState}
 */
export function normalizeRuntimeInvocationState(invocation) {
  var source = invocation && typeof invocation === 'object' ? invocation : null;
  if (!source) return RUNTIME_INVOCATION_STATES.IDLE;
  var state = String(source.state || source.status || '').trim().toLowerCase();
  if (source.pending === true) return RUNTIME_INVOCATION_STATES.PENDING;
  if (
    state === RUNTIME_INVOCATION_STATES.PENDING ||
    state === VIRTUAL_FORMULA_RUN_STATUSES.QUEUED ||
    state === VIRTUAL_FORMULA_RUN_STATUSES.RUNNING ||
    state === VIRTUAL_FORMULA_RUN_STATUSES.WAITING
  ) {
    return RUNTIME_INVOCATION_STATES.PENDING;
  }
  if (
    state === RUNTIME_INVOCATION_STATES.FAILED ||
    state === VIRTUAL_FORMULA_RUN_STATUSES.FAILED ||
    String(source.error || '').trim()
  ) {
    return RUNTIME_INVOCATION_STATES.FAILED;
  }
  if (
    state === RUNTIME_INVOCATION_STATES.RESOLVED ||
    state === VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED ||
    state === CELL_STATUS_NAMES[CELL_STATUSES.RESOLVED]
  ) {
    return RUNTIME_INVOCATION_STATES.RESOLVED;
  }
  return RUNTIME_INVOCATION_STATES.IDLE;
}

/**
 * @param {RuntimeObject | null | undefined} invocation
 * @returns {boolean}
 */
export function isRuntimeInvocationPending(invocation) {
  return normalizeRuntimeInvocationState(invocation) === RUNTIME_INVOCATION_STATES.PENDING;
}

/**
 * @param {RuntimeObject | string | null | undefined} runOrStatus
 * @param {string} [fallback]
 * @returns {string}
 */
export function normalizeVirtualFormulaRunStatus(runOrStatus, fallback = '') {
  var raw =
    runOrStatus && typeof runOrStatus === 'object'
      ? runOrStatus.status
      : runOrStatus;
  return String(raw || fallback || '').trim().toLowerCase();
}

/**
 * @param {RuntimeObject | string | null | undefined} runOrStatus
 * @param {VirtualFormulaRunStatus} status
 * @returns {boolean}
 */
export function isVirtualFormulaRunStatus(runOrStatus, status) {
  return normalizeVirtualFormulaRunStatus(runOrStatus) === status;
}

/**
 * @param {RuntimeObject | string | null | undefined} runOrStatus
 * @returns {boolean}
 */
export function isActiveVirtualFormulaRunStatus(runOrStatus) {
  return /** @type {ReadonlyArray<string>} */ (ACTIVE_VIRTUAL_FORMULA_RUN_STATUSES).includes(
    normalizeVirtualFormulaRunStatus(runOrStatus),
  );
}

/**
 * @param {RuntimeObject | string | null | undefined} runOrStatus
 * @returns {boolean}
 */
export function isTerminalVirtualFormulaRunStatus(runOrStatus) {
  return /** @type {ReadonlyArray<string>} */ (TERMINAL_VIRTUAL_FORMULA_RUN_STATUSES).includes(
    normalizeVirtualFormulaRunStatus(runOrStatus),
  );
}

/**
 * @param {RuntimeObject | null | undefined} preview
 * @returns {import('../types/cell-state').RuntimePreviewState}
 */
export function normalizeRuntimePreviewState(preview) {
  var source = preview && typeof preview === 'object' ? preview : null;
  if (!source) return RUNTIME_PREVIEW_STATES.IDLE;
  var state = String(source.state || source.status || '').trim().toLowerCase();
  if (source.pending === true || source.loading === true) {
    return RUNTIME_PREVIEW_STATES.PENDING;
  }
  if (
    state === RUNTIME_PREVIEW_STATES.PENDING ||
    state === ATTACHMENT_CONTENT_STATUSES.LOADING
  ) {
    return RUNTIME_PREVIEW_STATES.PENDING;
  }
  if (
    state === RUNTIME_PREVIEW_STATES.FAILED ||
    state === ATTACHMENT_CONTENT_STATUSES.ERROR ||
    String(source.error || '').trim()
  ) {
    return RUNTIME_PREVIEW_STATES.FAILED;
  }
  if (
    state === RUNTIME_PREVIEW_STATES.READY ||
    state === ATTACHMENT_CONTENT_STATUSES.READY ||
    Object.prototype.hasOwnProperty.call(source, 'value') ||
    Object.prototype.hasOwnProperty.call(source, 'rawValue') ||
    (source.attachment && typeof source.attachment === 'object')
  ) {
    return RUNTIME_PREVIEW_STATES.READY;
  }
  return RUNTIME_PREVIEW_STATES.IDLE;
}

/**
 * @param {RuntimeObject | null | undefined} preview
 * @returns {boolean}
 */
export function isRuntimePreviewPending(preview) {
  return normalizeRuntimePreviewState(preview) === RUNTIME_PREVIEW_STATES.PENDING;
}

/**
 * @param {unknown} status
 * @param {unknown} generatedAs
 * @returns {string}
 */
export function getArtifactStatusText(status, generatedAs) {
  var normalized = normalizeArtifactStatus(status);
  if (normalized === ARTIFACT_STATUSES.MANUAL_WAIT) {
    return RUNTIME_STATUS_TEXT.MANUAL_RUN_REQUIRED;
  }
  if (normalized === ARTIFACT_STATUSES.CONVERTING) {
    return 'Converting file...';
  }
  if (normalized !== ARTIFACT_STATUSES.GENERATING) return '';
  var kind = String(generatedAs || '').trim().toLowerCase();
  if (kind === 'image') return RUNTIME_STATUS_TEXT.GENERATING_IMAGE;
  if (kind === 'video') return RUNTIME_STATUS_TEXT.GENERATING_VIDEO;
  if (kind === 'audio') return RUNTIME_STATUS_TEXT.GENERATING_AUDIO;
  if (kind === 'website') return RUNTIME_STATUS_TEXT.GENERATING_WEBSITE;
  return 'Generating...';
}
