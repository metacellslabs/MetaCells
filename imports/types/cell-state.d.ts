export type CellState = '' | 'resolved' | 'pending' | 'stale' | 'error';
export type CellStatusCode = 0 | 1 | 2 | 5 | 6;
export type ArtifactStatus = 'manual_wait' | 'generating' | 'converting';
export type ArtifactLifecycle =
  | 'none'
  | 'intent'
  | 'pending'
  | 'materialized'
  | 'failed';
export type AttachmentPendingState = '' | 'pending' | 'converting';
export type RuntimeInvocationState = 'idle' | 'pending' | 'resolved' | 'failed';
export type RuntimePreviewState = 'idle' | 'pending' | 'ready' | 'failed';
export type ContentKind =
  | 'text'
  | 'html'
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'file'
  | 'attachment'
  | 'empty'
  | 'value';
export type FormulaResultKind = 'ask' | 'table' | 'list' | 'confirm' | 'message' | 'channel';
export type WorkbookObjectKind = 'cell' | 'region' | 'report' | 'sheet' | 'formula';
export type PromptDependencyKind = 'cell' | 'region' | 'channel';
export type WorkbookSignalKind = 'cell' | 'channel' | 'resource' | 'named-ref';
export type VirtualFormulaStepKind =
  | 'capture-inputs'
  | 'eval-output-source'
  | 'await-external'
  | 'finalize'
  | 'eval-cell'
  | 'materialize-output';
export type VirtualFormulaTriggerKind =
  | 'manual'
  | 'schedule'
  | 'runtime'
  | 'watcher'
  | 'installed-formula'
  | 'runtime-formula';
export type VirtualFormulaRunPhase = 'queued' | 'planned' | 'completed' | 'failed' | 'superseded';
export type VirtualFormulaRunStatus =
  | 'pending'
  | 'queued'
  | 'running'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'superseded';
export type ConnectorId =
  | 'cards'
  | 'facebook'
  | 'google-drive'
  | 'google-places'
  | 'instagram'
  | 'linkedin'
  | 'reddit'
  | 'revolut-cards'
  | 'tiktok'
  | 'voice'
  | 'wise-cards';
export type AIProviderId =
  | 'openai'
  | 'gemini'
  | 'grok'
  | 'deepseek'
  | 'nvidia'
  | 'aws-bedrock'
  | 'bedrock'
  | 'lm-studio'
  | 'ollama';
export type AIProviderType =
  | 'openai'
  | 'gemini'
  | 'grok'
  | 'deepseek'
  | 'nvidia'
  | 'bedrock'
  | 'vertex'
  | 'corporate'
  | 'lm_studio'
  | 'image_generator'
  | 'ltx_video'
  | 'metacells_media_server';
export type AIMessagePartType = 'text' | 'input_text' | 'image_url';
export type VoiceProviderId = 'twilio' | 'zadarma' | 'telnyx';
export type VoiceProviderControlStatus = 'on' | 'error';
export type ChannelStatus =
  | 'pending'
  | 'active'
  | 'connected'
  | 'degraded'
  | 'disabled'
  | 'draft'
  | 'error'
  | 'oauth-in-progress'
  | 'pending-config'
  | 'reauth-required'
  | 'saved';
export type ChannelAuthState =
  | 'connected'
  | 'degraded'
  | 'draft'
  | 'error'
  | 'oauth-in-progress'
  | 'pending-config'
  | 'reauth-required';

export type PendingCellState = 'pending' | 'stale';
export type ResolvedCellState = 'resolved';
export type ErrorCellState = 'error';

export interface CellRuntimeSnapshot {
  value?: string;
  displayValue?: string;
  state?: CellState;
  error?: string;
  generatedBy?: string;
  computedVersion?: number;
  dependencyVersion?: number;
  dependencySignature?: string;
  lastProcessedChannelEventIds?: Record<string, string>;
  channelFeedMeta?: Record<string, unknown> | null;
  spillBlocked?: {
    cellId: string;
    rowIndex?: number;
    colIndex?: number;
  } | null;
}

export interface CellRecordLike extends CellRuntimeSnapshot {
  source?: string;
  sourceType?: 'raw' | 'formula';
  runtime?: CellRuntimeSnapshot | null;
  sourceVersion?: number;
  version?: number;
  channelBinding?: {
    id?: string;
    label?: string;
    mode?: 'incoming' | 'send';
    eventMode?: 'incoming' | 'send';
  } | null;
  meta?: {
    ai?: {
      resultMode?: 'value' | 'list' | 'table';
      search?: string;
      sort?: {
        column?: string;
        direction?: 'asc' | 'desc';
      } | null;
      filters?: Record<string, string> | null;
    } | null;
    locked?: boolean;
  } | null;
}

export interface CellRuntimePatch extends CellRuntimeSnapshot {}

export interface AttachmentLifecycleSource {
  artifactStatus?: string;
  pending?: boolean;
  converting?: boolean;
  error?: string;
  binaryArtifactId?: string;
  contentArtifactId?: string;
  downloadUrl?: string;
  previewUrl?: string;
  url?: string;
  content?: string;
}

export declare const ARTIFACT_STATUSES: Readonly<{
  MANUAL_WAIT: 'manual_wait';
  GENERATING: 'generating';
  CONVERTING: 'converting';
}>;

export declare const ARTIFACT_LIFECYCLES: Readonly<{
  NONE: 'none';
  INTENT: 'intent';
  PENDING: 'pending';
  MATERIALIZED: 'materialized';
  FAILED: 'failed';
}>;

export declare const ATTACHMENT_PENDING_STATES: Readonly<{
  NONE: '';
  PENDING: 'pending';
  CONVERTING: 'converting';
}>;

export declare const RUNTIME_INVOCATION_STATES: Readonly<{
  IDLE: 'idle';
  PENDING: 'pending';
  RESOLVED: 'resolved';
  FAILED: 'failed';
}>;

export declare const RUNTIME_PREVIEW_STATES: Readonly<{
  IDLE: 'idle';
  PENDING: 'pending';
  READY: 'ready';
  FAILED: 'failed';
}>;

export declare const VIRTUAL_FORMULA_RUN_STATUSES: Readonly<{
  PENDING: 'pending';
  QUEUED: 'queued';
  RUNNING: 'running';
  WAITING: 'waiting';
  COMPLETED: 'completed';
  FAILED: 'failed';
  CANCELLED: 'cancelled';
  SUPERSEDED: 'superseded';
}>;

export declare const ACTIVE_VIRTUAL_FORMULA_RUN_STATUSES: ReadonlyArray<VirtualFormulaRunStatus>;
export declare const TERMINAL_VIRTUAL_FORMULA_RUN_STATUSES: ReadonlyArray<VirtualFormulaRunStatus>;

export declare const CHANNEL_STATUSES: Readonly<{
  PENDING: 'pending';
  ACTIVE: 'active';
  CONNECTED: 'connected';
  DEGRADED: 'degraded';
  DISABLED: 'disabled';
  DRAFT: 'draft';
  ERROR: 'error';
  OAUTH_IN_PROGRESS: 'oauth-in-progress';
  PENDING_CONFIG: 'pending-config';
  REAUTH_REQUIRED: 'reauth-required';
  SAVED: 'saved';
}>;

export declare const CHANNEL_AUTH_STATES: Readonly<{
  CONNECTED: 'connected';
  DEGRADED: 'degraded';
  DRAFT: 'draft';
  ERROR: 'error';
  OAUTH_IN_PROGRESS: 'oauth-in-progress';
  PENDING_CONFIG: 'pending-config';
  REAUTH_REQUIRED: 'reauth-required';
}>;

export declare const VOICE_PROVIDER_CONTROL_STATUSES: Readonly<{
  ON: 'on';
  ERROR: 'error';
}>;

export declare const SURFACE_STATUS_STATES: Readonly<{
  PROCESSING: 'processing';
  READY: 'ready';
}>;

export declare const APPROVAL_SIDEBAR_MODES: Readonly<{
  PENDING: 'pending';
  ARCHIVE: 'archive';
}>;

export declare function normalizeArtifactStatus(value: unknown): ArtifactStatus | '';
export declare function getAttachmentLifecycle(
  attachment: AttachmentLifecycleSource | null | undefined,
): ArtifactLifecycle;
export declare function isAttachmentLifecyclePendingLike(
  attachment: AttachmentLifecycleSource | null | undefined,
): boolean;
export declare function isAttachmentLifecycleMaterialized(
  attachment: AttachmentLifecycleSource | null | undefined,
): boolean;
export declare function normalizeRuntimeInvocationState(
  invocation: Record<string, unknown> | null | undefined,
): RuntimeInvocationState;
export declare function isRuntimeInvocationPending(
  invocation: Record<string, unknown> | null | undefined,
): boolean;
export declare function normalizeVirtualFormulaRunStatus(
  runOrStatus: Record<string, unknown> | string | null | undefined,
  fallback?: string,
): string;
export declare function isVirtualFormulaRunStatus(
  runOrStatus: Record<string, unknown> | string | null | undefined,
  status: VirtualFormulaRunStatus,
): boolean;
export declare function isActiveVirtualFormulaRunStatus(
  runOrStatus: Record<string, unknown> | string | null | undefined,
): boolean;
export declare function isTerminalVirtualFormulaRunStatus(
  runOrStatus: Record<string, unknown> | string | null | undefined,
): boolean;
export declare function normalizeRuntimePreviewState(
  preview: Record<string, unknown> | null | undefined,
): RuntimePreviewState;
export declare function isRuntimePreviewPending(
  preview: Record<string, unknown> | null | undefined,
): boolean;

export interface PendingRuntimeStateOptions {
  sheetId?: string;
  cellId?: string;
  placeholder?: string;
  state?: PendingCellState;
  error?: string;
  spillBlocked?: CellRuntimeSnapshot['spillBlocked'];
}

export interface ResolvedRuntimeStateOptions {
  sheetId?: string;
  cellId?: string;
  value?: string;
  displayValue?: string;
  state?: ResolvedCellState;
  error?: string;
  spillBlocked?: CellRuntimeSnapshot['spillBlocked'];
}

export interface ErrorRuntimeStateOptions {
  sheetId?: string;
  cellId?: string;
  value?: string;
  displayValue?: string;
  error?: string;
}

export interface RuntimeStateSnapshotEntry {
  sheetId: string;
  cellId: string;
  value?: string;
  displayValue?: string;
  state?: CellState;
  error?: string;
}
