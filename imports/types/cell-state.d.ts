export type CellState = '' | 'resolved' | 'pending' | 'stale' | 'error';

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

export interface PendingRuntimeStateOptions {
  sheetId?: string;
  cellId?: string;
  placeholder?: string;
  state?: PendingCellState;
  error?: string;
}

export interface ResolvedRuntimeStateOptions {
  sheetId?: string;
  cellId?: string;
  value?: string;
  displayValue?: string;
  state?: ResolvedCellState;
  error?: string;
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
