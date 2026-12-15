// Node's strip-types runner needs the extension while Vite resolves this module normally.
// @ts-expect-error TS5097: tsconfig intentionally keeps source imports extensionless.
import { MAX_SYNC_RETRY_ATTEMPTS } from './constants.ts';
import type { AppState, SyncQueueItem } from './types';

export type ChangeDraft = Pick<SyncQueueItem, 'type' | 'entityId' | 'op' | 'payload'>;

export type JournalOutcome =
  | { kind: 'syncing'; expectedUpdatedAt?: number }
  | { kind: 'succeeded'; expectedUpdatedAt?: number }
  | { kind: 'retryable-error'; error: string; expectedUpdatedAt?: number }
  | { kind: 'terminal-error'; error: string; expectedUpdatedAt?: number }
  | { kind: 'manual-retry'; expectedUpdatedAt?: number };

export type JournalResult = {
  queue: SyncQueueItem[];
  pendingCount: number;
  failedCount: number;
  status: AppState['globalSyncStatus'];
  error: string;
};

export const isVersionConflictError = (error?: string) => /40001|version conflict|版本衝突/i.test(error || '');
export const canManuallyRetry = (item: SyncQueueItem) =>
  (item.status === 'failed' || item.status === 'error') && !isVersionConflictError(item.error);
export function isTransientSyncErrorMessage(error: unknown): boolean {
  const raw = (error instanceof Error
    ? error.message
    : String((error as { message?: unknown } | null)?.message || error || '')).toLowerCase();
  return /failed to fetch|networkerror|network error|network (?:is )?unavailable|load failed|fetch failed|request timeout|timed out|timeout|connection|econn|enotfound|dns|socket|aborted|err_network|err_internet|err_connection|internet connection appears to be offline|service unavailable|\b502\b|\b503\b|\b504\b/.test(raw);
}
const queueKey = (item: Pick<SyncQueueItem, 'type' | 'entityId'>) =>
  `${item.type}:${item.entityId}`;

function summarize(queue: SyncQueueItem[]): JournalResult {
  const failed = queue.filter((item) => item.status === 'error' || item.status === 'failed');
  const pendingCount = queue.filter((item) =>
    item.status === 'queued' || item.status === 'syncing').length;
  return {
    queue,
    pendingCount,
    failedCount: failed.length,
    status: failed.length ? 'error' : pendingCount ? 'queued' : 'idle',
    error: failed[0]?.error || '',
  };
}

export function enqueueChange(
  queue: SyncQueueItem[] | undefined,
  change: ChangeDraft,
): SyncQueueItem[] {
  const now = Date.now();
  const previous = (queue || []).find((item) => queueKey(item) === queueKey(change));
  const supersededReceipt = change.type === 'delete-receipt'
    ? (queue || []).find((item) => item.type === 'receipt' && item.entityId === change.entityId)
    : undefined;
  const wasTerminal = previous?.status === 'error' || previous?.status === 'failed';
  // A newer local edit supersedes a terminal failure (including 40001). Re-queue it so the
  // user's latest payload can retry; without a strictly newer payload.updatedAt the
  // terminal error (conflict evidence) stays visible.
  const previousPayloadUpdatedAt = Number(previous?.payload?.updatedAt) || 0;
  const nextPayloadUpdatedAt = Number(change.payload?.updatedAt) || 0;
  const requeueAfterEdit = wasTerminal && nextPayloadUpdatedAt > previousPayloadUpdatedAt;
  const keepTerminal = wasTerminal && !requeueAfterEdit;
  const updatedAt = Math.max(now, (previous?.updatedAt || 0) + 1);
  // Explicit `undefined` payload values must not wipe link metadata an earlier item captured
  // (call sites pass `supabaseId: receipt.supabaseId` even when it is undefined).
  const mergedPayload: Record<string, unknown> = { ...(supersededReceipt?.payload || {}), ...(previous?.payload || {}) };
  // An acknowledgement or observed conflict belongs to one mutation, not the entity.
  if (!keepTerminal) {
    delete mergedPayload.cloudSaved;
    delete mergedPayload.conflictVersion;
  }
  for (const [key, value] of Object.entries(change.payload || {})) {
    if (value === undefined) continue;
    if (keepTerminal && (key === 'updatedAt' || key === 'cloudSaved' || key === 'conflictVersion')) continue;
    mergedPayload[key] = value;
  }
  const next: SyncQueueItem = {
    ...previous,
    ...change,
    id: previous?.id || `sync_${now}_${crypto.randomUUID()}`,
    status: keepTerminal ? previous.status : 'queued',
    attempts: keepTerminal ? previous.attempts : 0,
    error: keepTerminal ? previous.error : undefined,
    createdAt: previous?.createdAt || now,
    updatedAt,
    payload: mergedPayload as SyncQueueItem['payload'],
  };
  // Pending deletes/updates and visible failures are durable work, not a history cache.
  // Dropping the oldest item at 500 silently loses changes that cannot be backfilled.
  return [...(queue || []).filter((item) =>
    queueKey(item) !== queueKey(change) && item !== supersededReceipt), next];
}

export function retryFailedChange(item: SyncQueueItem): SyncQueueItem {
  return canManuallyRetry(item) ? { ...item, status: 'queued', attempts: 0, error: undefined } : item;
}

export function settleChange(
  queue: SyncQueueItem[],
  itemId: string,
  outcome: JournalOutcome,
): JournalResult {
  const current = queue.find((item) => item.id === itemId);
  if (!current) return summarize(queue);
  // Any settle carrying expectedUpdatedAt is stale when the item was superseded by a
  // newer local edit (same id, bumped updatedAt). This includes 'syncing': without the
  // guard a stale push marks the NEW item 'syncing' and the later succeeded/retryable
  // settle no-ops on the updatedAt mismatch, leaving it stuck in 'syncing'.
  // Bulk retries are not a choice of version: only the resolver may clear a conflict.
  if (outcome.expectedUpdatedAt !== undefined
    && current.updatedAt !== outcome.expectedUpdatedAt) {
    return summarize(queue);
  }
  if (outcome.kind === 'succeeded') {
    return summarize(queue.filter((item) => item.id !== itemId));
  }
  const next = queue.map((item): SyncQueueItem => {
    if (item.id !== itemId) return item;
    if (outcome.kind === 'syncing') {
      return { ...item, status: 'syncing', error: undefined };
    }
    if (outcome.kind === 'manual-retry') {
      return retryFailedChange(item);
    }
    const attempts = item.attempts + 1;
    const terminal = outcome.kind === 'terminal-error'
      || isVersionConflictError(outcome.error)
      || attempts >= MAX_SYNC_RETRY_ATTEMPTS;
    return {
      ...item,
      attempts,
      status: terminal ? 'error' : 'queued',
      error: outcome.error,
    };
  });
  return summarize(next);
}

export function restoreJournal(queue: SyncQueueItem[] | undefined): JournalResult {
  const restored = (queue || []).map((item): SyncQueueItem => {
    if (item.status !== 'synced' && (isVersionConflictError(item.error || '') || item.attempts >= MAX_SYNC_RETRY_ATTEMPTS)) {
      return { ...item, status: 'error', error: item.error || 'Sync retry limit reached' };
    }
    const failed = item.status === 'error' || item.status === 'failed';
    // Only requeue retryable work that still has attempts left (and interrupted
    // in-flight items). Exhausted and terminal failures stay visible across
    // reloads — resurrecting them with a wiped error hides real breakage.
    const retryable = failed
      && !isVersionConflictError(item.error || '')
      && item.attempts < MAX_SYNC_RETRY_ATTEMPTS
      && isTransientSyncErrorMessage(item.error);
    return item.status === 'syncing' || retryable
      ? {
          ...item,
          status: 'queued',
          error: undefined,
        }
      : item;
  });
  return summarize(restored);
}
