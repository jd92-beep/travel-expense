export const MAX_SYNC_RETRY_ATTEMPTS = 3;

export const isVersionConflictError = (error?: string) => /40001|version conflict|版本衝突/i.test(error || '');
export function isTransientSyncErrorMessage(error: unknown): boolean {
  const raw = (error instanceof Error
    ? error.message
    : String((error as { message?: unknown } | null)?.message || error || '')).toLowerCase();
  return /網絡暫時中斷|failed to fetch|networkerror|network error|network (?:is )?unavailable|load failed|fetch failed|request timeout|timed out|timeout|connection|econn|enotfound|dns|socket|aborted|err_network|err_internet|err_connection|internet connection appears to be offline|service unavailable|\b502\b|\b503\b|\b504\b/.test(raw);
}

type Change = { status: string; attempts: number; error?: string };

/** Only on hydration. A failed or interrupted request cannot acquire a new retry budget. */
export function restorePendingChanges<T extends Change>(queue: T[] | undefined, maxAttempts: number): T[] {
  return (queue || []).map((item): T => {
    if (item.status !== 'synced' && (isVersionConflictError(item.error || '') || item.attempts >= maxAttempts)) {
      return { ...item, status: 'error', error: item.error || 'Sync retry limit reached' };
    }
    const failed = item.status === 'error' || item.status === 'failed';
    // Only requeue retryable work that still has attempts left (and interrupted
    // in-flight items). Exhausted and terminal failures stay visible across
    // reloads — resurrecting them with a wiped error hides real breakage.
    const retryable = failed
      && !isVersionConflictError(item.error || '')
      && item.attempts < maxAttempts
      && isTransientSyncErrorMessage(item.error);
    return item.status === 'syncing' || retryable
      ? {
          ...item,
          status: 'queued',
          error: undefined,
        }
      : item;
  });
}
