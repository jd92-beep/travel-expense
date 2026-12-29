import { useCallback, useEffect, useMemo, useRef, type Dispatch, type SetStateAction } from 'react';
import { archiveReceipt, pullAll, pullTrips, pullSettingsMeta, pushReceipt, pushSettingsMeta, pushTripPage } from './notion';
import { canUseNotionMirror } from './notionAccess';
import { recordClientHeartbeat } from './clientHeartbeat';
import { archiveSupabaseReceipt, createSharedTripOutboxSupabaseAdapter, hasSupabaseSession, isSupabaseConfigured, pullSupabaseData, pushSupabaseSettings, uploadReceiptPhoto, upsertSupabaseReceipt, upsertSupabaseTrip } from './supabase';
import { drainSharedTripOutbox } from './sharedTripNotionOutbox';
import { filterSupersededTripQueue, isReceiptTombstoned, mergePulledData, rawReceiptSourceId, receiptSourceTombstoneKey } from './syncMerge';
import { canManuallyRetry, isVersionConflictError, retryFailedChange, enqueueChange, isTransientSyncErrorMessage, settleChange, type JournalOutcome } from './changeJournal';
import { DEFAULT_STATE, MAX_SYNC_RETRY_ATTEMPTS, normalizeAiModelSettings } from './constants';
import { switchTrip } from '../domain/trip/normalize';
import type { AppState, Receipt, SyncEngineState, SyncQueueItem, TripProfile } from './types';
import type { Session } from '@supabase/supabase-js';

const DEBOUNCE_MS = 3000;
const BACKGROUND_INTERVAL_MS = 120_000;
const MIN_SYNC_INTERVAL_MS = 30_000;
// A stale-access-token race right after foregrounding (visibilitychange/interval/reconnect/boot)
// looks identical to a genuinely dead session at the moment of the very first request, but
// supabase-js's autoRefreshToken mints a fresh access_token within ~1s of noticing the old one
// is expired. Auto-triggered syncs get exactly one quiet retry after this delay before the red
// banner paints; a manually-clicked retry does not (the user is already looking at the banner
// and expects an immediate, honest result).
export const AUTO_SYNC_AUTH_RETRY_DELAY_MS = 2500;

type SyncOptions = { auto?: boolean };

function redactError(error: unknown) {
  let raw = 'Sync failed';
  if (error instanceof Error) {
    raw = error.message;
  } else if (error && typeof error === 'object') {
    raw = (error as any).message || (error as any).error_description || (error as any).error || JSON.stringify(error);
  } else {
    raw = String(error || 'Sync failed');
  }
  const code = (error as { code?: string } | null)?.code;
  return (code === '40001' || code === '42501' ? code + ' ' + raw : String(raw))
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/ntn_[A-Za-z0-9._-]+/g, '[redacted-notion-token]')
    .replace(/sk-[A-Za-z0-9._-]+/g, '[redacted-key]')
    .replace(/([?&](?:token|key|signature)=)[^&\s]+/gi, '$1[redacted]')
    .slice(0, 220);
}

// A transient network hiccup (offline, radio waking on a cold open, DNS/first-request
// flakiness, request timeout) is NOT an actionable failure — the 120s interval + reconnect
// listener heal it within seconds. Surfacing it as the persistent red "sync error" banner is a
// false alarm; that's the "open the app after a few hours and it always shows sync error" bug —
// the first request after the phone's radio has slept just flakes once. Reserve the banner for
// genuinely actionable errors (auth expired → re-login, permission denied, real data conflicts).
export function isTransientSyncError(error: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  return isTransientSyncErrorMessage(error);
}

function queueKey(item: SyncQueueItem) {
  return `${item.type}:${item.entityId}`;
}

function dedupeQueue(queue: SyncQueueItem[]) {
  const latest = new Map<string, SyncQueueItem>();
  for (const item of queue) {
    if (item.status === 'synced') continue;
    const prev = latest.get(queueKey(item));
    // Keep the newest op but preserve earlier payload metadata (notionPageId/supabaseId/sourceId)
    // so a fresh re-enqueue doesn't drop the link info an earlier item had captured. Explicit
    // `undefined` values in the newer payload must not wipe that metadata either.
    if (prev) {
      const merged: Record<string, unknown> = { ...(prev.payload || {}) };
      for (const [key, value] of Object.entries(item.payload || {})) {
        if (value !== undefined) merged[key] = value;
      }
      latest.set(queueKey(item), { ...item, payload: merged as SyncQueueItem['payload'] });
    } else {
      latest.set(queueKey(item), item);
    }
  }
  return [...latest.values()].sort((a, b) => a.createdAt - b.createdAt);
}

function pendingCount(queue: SyncQueueItem[] = []) {
  return queue.filter((item) => item.status !== 'synced' && item.status !== 'failed' && item.status !== 'error').length;
}

function failedCount(queue: SyncQueueItem[] = []) {
  return queue.filter((item) => item.status === 'failed' || item.status === 'error').length;
}

function usesSharedLedger(state: AppState, receipt: Receipt): boolean {
  const trip = (state.trips || []).find((candidate) => candidate.id === receipt.tripId);
  return !!trip?.sharing?.isShared;
}

export function useSyncEngine(
  state: AppState,
  setState: Dispatch<SetStateAction<AppState>>,
  supabaseSession?: Session | null,
) {
  const stateRef = useRef(state);
  const processingRef = useRef(false);
  const debounceRef = useRef<number | null>(null);
  const tripPullDebounceRef = useRef<number | null>(null);
  const hydratedTripPullRef = useRef(false);
  const lastPulledTripIdRef = useRef('');
  const lastPushSucceededRef = useRef(true);
  const syncingRef = useRef(false);
  const pullingRef = useRef(false);
  const needsSyncAfterCurrentRef = useRef(false);
  const syncRef = useRef<() => Promise<void>>(async () => {});
  const aliveRef = useRef(true);
  // Trips whose push failed with an access/RLS denial. Persisted across push/pull cycles so the
  // backfill sweep in pull() doesn't eternally re-queue receipts that will always fail.
  // Cleared for a trip when a push for that trip succeeds (e.g. after a re-invite).
  const accessDeniedTripsRef = useRef(new Set<string>());
  // Receipt IDs that have exhausted MAX_SYNC_RETRY_ATTEMPTS at least once this session.
  // The backfill sweep skips these so it doesn't reset attempts to 0 and create an
  // infinite loop. Cleared for a receipt when its push eventually succeeds.
  const backfillSuspendedRef = useRef(new Set<string>());

  stateRef.current = state;
  const supabaseSessionRef = useRef<Session | null | undefined>(supabaseSession);
  supabaseSessionRef.current = supabaseSession;
  const accountId = supabaseSession?.user?.id || '';
  const accountIdRef = useRef(accountId);
  const operationGenerationRef = useRef(0);
  if (accountIdRef.current !== accountId) {
    accountIdRef.current = accountId;
    operationGenerationRef.current += 1;
    processingRef.current = false;
    pullingRef.current = false;
    syncingRef.current = false;
    needsSyncAfterCurrentRef.current = false;
    hydratedTripPullRef.current = false;
    accessDeniedTripsRef.current.clear();
    backfillSuspendedRef.current.clear();
  }
  const isOperationCurrent = useCallback((generation: number) =>
    aliveRef.current && generation === operationGenerationRef.current, []);

  useEffect(() => {
    void recordClientHeartbeat(supabaseSession);
  }, [supabaseSession?.user?.id, supabaseSession?.access_token]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      operationGenerationRef.current += 1;
      processingRef.current = false;
      pullingRef.current = false;
      syncingRef.current = false;
      needsSyncAfterCurrentRef.current = false;
      if (tripPullDebounceRef.current) window.clearTimeout(tripPullDebounceRef.current);
    };
  }, []);

  const scheduleSyncAfterCurrent = useCallback(() => {
    needsSyncAfterCurrentRef.current = true;
  }, []);

  const runDeferredSync = useCallback(() => {
    if (!aliveRef.current || processingRef.current || pullingRef.current || syncingRef.current || !needsSyncAfterCurrentRef.current) return;
    needsSyncAfterCurrentRef.current = false;
    const generation = operationGenerationRef.current;
    window.setTimeout(() => {
      if (isOperationCurrent(generation)) void syncRef.current();
    }, 0);
  }, [isOperationCurrent]);

  const engineState = useMemo<SyncEngineState>(() => ({
    status: state.globalSyncStatus || 'idle',
    lastSyncedAt: state.lastSyncedAt || 0,
    pendingCount: pendingCount(state.syncQueue),
    failedCount: failedCount(state.syncQueue),
    error: state.syncError || undefined,
    purgedTripCount: state.syncPurgedTripCount,
    purgedTripNames: state.syncPurgedTripNames,
  }), [state.globalSyncStatus, state.lastSyncedAt, state.syncQueue, state.syncError, state.syncPurgedTripCount, state.syncPurgedTripNames]);

  const updateSyncState = useCallback((patch: {
    status: SyncEngineState['status'];
    lastSyncedAt?: number;
    error?: string;
  }) => {
    if (!aliveRef.current) return;
    setState((current) => ({
      ...current,
      globalSyncStatus: patch.status,
      // The purge notice has its own actions; only 知道了 or a newer purge replaces it.
      lastSyncedAt: patch.lastSyncedAt !== undefined ? patch.lastSyncedAt : current.lastSyncedAt,
      syncError: patch.error !== undefined ? patch.error : current.syncError,
    }));
  }, [setState]);

  const dismissPurgedNotice = useCallback(() => {
    if (!aliveRef.current) return;
    setState((current) => ({
      ...current,
      syncPurgedTripCount: undefined,
      syncPurgedTripNames: undefined,
    }));
  }, [setState]);

  const settleQueueItem = useCallback((item: SyncQueueItem, outcome: JournalOutcome) => {
    if (!aliveRef.current) return;
    const guardedOutcome = { ...outcome, expectedUpdatedAt: item.updatedAt };
    setState((current) => ({
      ...current,
      syncQueue: settleChange(current.syncQueue || [], item.id, guardedOutcome).queue,
    }));
  }, [setState]);

  const applyReceiptSyncResult = useCallback((item: SyncQueueItem, receipt: Receipt) => {
    if (!aliveRef.current) return;
    const capturedSession = supabaseSessionRef.current;
    setState((current) => ({
      ...current,
      receipts: current.receipts.map((candidate) => {
        if (candidate.id !== receipt.id) return candidate;
        const queueUpdatedAt = Number(item.payload?.updatedAt || receipt.updatedAt || receipt.createdAt || 0);
        // Missing local timestamps must not look "newer than the queue item" (was Date.now()).
        // Treat them as 0 so only a real mid-flight edit takes the keep-local branch.
        const currentUpdatedAt = Number(candidate.updatedAt || candidate.createdAt || 0);
        if (queueUpdatedAt && currentUpdatedAt > queueUpdatedAt) {
          // Mid-flight local edit wins content. The photo flag must follow the LOCAL photo:
          // a push that just synced the OLD photo must not mark a newly-replaced photo as
          // synced (same contract as mergePulledReceipts). `false || true` used to clear the
          // re-upload need and silently drop the new image.
          const localPhotoUnsynced = !!candidate.photoThumb && !candidate._photoSyncedToSupabase;
          return {
            ...candidate,
            supabaseId: receipt.supabaseId || candidate.supabaseId,
            notionPageId: receipt.notionPageId || candidate.notionPageId,
            sourceId: receipt.sourceId || candidate.sourceId,
            version: Math.max(receipt.version || 0, candidate.version || 0) || undefined,
            syncRevision: Math.max(receipt.syncRevision || 0, candidate.syncRevision || 0) || undefined,
            _photoSyncedToSupabase: localPhotoUnsynced
              ? false
              : (candidate._photoSyncedToSupabase || receipt._photoSyncedToSupabase),
            supabasePhotoPath: localPhotoUnsynced ? candidate.supabasePhotoPath : receipt.supabasePhotoPath || candidate.supabasePhotoPath,
            syncStatus: hasSupabaseSession(capturedSession) || canUseNotionMirror(current, false, (capturedSession as any)?.user?.email || null) ? 'queued' : 'local',
          };
        }
        const photoPending = hasSupabaseSession(capturedSession) && receipt.photoThumb && !receipt._photoSyncedToSupabase;
        const nextSyncStatus = photoPending || receipt.ledgerSyncStatus === 'notion_pending' || receipt.ledgerSyncStatus === 'queued'
          ? 'queued'
          : receipt.ledgerSyncStatus === 'notion_failed' || receipt.ledgerSyncStatus === 'conflict'
            ? 'failed'
            : 'synced';
        return { ...candidate, ...receipt, _photoSyncedToSupabase: candidate._photoSyncedToSupabase || receipt._photoSyncedToSupabase, supabasePhotoPath: receipt.supabasePhotoPath || candidate.supabasePhotoPath, syncStatus: nextSyncStatus };
      }),
      // If a receipt was deleted while this request was in flight, carry its
      // newly-created cloud identity/version to the delete instead of losing it.
      syncQueue: current.syncQueue?.map((pending) => {
        if (pending.type === 'receipt' && pending.id === item.id && pending.updatedAt === item.updatedAt && receipt.supabaseId && hasSupabaseSession(capturedSession)) {
          return { ...pending, payload: { ...pending.payload, cloudSaved: true,
            supabaseId: receipt.supabaseId, version: receipt.version, updatedAt: receipt.updatedAt } };
        }
        return pending.type === 'delete-receipt' && pending.entityId === receipt.id ? {
          ...pending,
          updatedAt: Math.max(Date.now(), pending.updatedAt + 1),
          payload: { ...pending.payload,
            supabaseId: receipt.supabaseId || pending.payload?.supabaseId,
            notionPageId: receipt.notionPageId || pending.payload?.notionPageId,
            version: receipt.version || pending.payload?.version,
            syncRevision: receipt.syncRevision || pending.payload?.syncRevision,
          },
        } : pending;
      }),
      receiptTombstones: Object.fromEntries(Object.entries(current.receiptTombstones || {}).map(([key, tombstone]) => [key,
        tombstone.pending && key === receiptSourceTombstoneKey(receipt) ? { ...tombstone,
          supabaseId: receipt.supabaseId || tombstone.supabaseId,
          version: Math.max(receipt.version || 0, tombstone.version),
          syncRevision: Math.max(receipt.syncRevision || 0, tombstone.syncRevision),
        } : tombstone,
      ])),
    }));
  }, [setState]);

  const applyTripSyncResult = useCallback((item: SyncQueueItem, trip: TripProfile) => {
    if (!aliveRef.current) return;
    setState((current) => ({
      ...current,
      trips: (current.trips || []).map((candidate) => {
        if (candidate.id !== trip.id) return candidate;
        const queueUpdatedAt = Number(item.payload?.updatedAt || trip.updatedAt || trip.createdAt || 0);
        // Same missing-timestamp rule as receipts: never invent Date.now() as "local newer".
        const currentUpdatedAt = Number(candidate.updatedAt || candidate.createdAt || 0);
        // Mid-flight trip edit: keep local newer content; only adopt cloud identity.
        // Next local edit re-queues a fresh payload (same contract as before).
        if (queueUpdatedAt && currentUpdatedAt > queueUpdatedAt) {
          return {
            ...candidate,
            supabaseId: trip.supabaseId || candidate.supabaseId,
            notionPageId: trip.notionPageId || candidate.notionPageId,
            sourceId: trip.sourceId || candidate.sourceId,
          };
        }
        return { ...candidate, ...trip };
      }),
    }));
  }, [setState]);

  const settlePushStatus = useCallback((failures: number, lastError?: string) => {
    if (!aliveRef.current) return;
    setState((current) => {
      const failedItem = (current.syncQueue || []).find((item) => item.status === 'failed' || item.status === 'error');
      const hasFailure = failures > 0 || !!failedItem;
      const pending = pendingCount(current.syncQueue);
      lastPushSucceededRef.current = !hasFailure && !pending;
      return {
        ...current,
        globalSyncStatus: hasFailure ? 'error' : (pending ? 'queued' : 'synced'),
        lastSyncedAt: hasFailure || pending ? current.lastSyncedAt || 0 : Date.now(),
        syncError: failures ? lastError || '' : failedItem?.error || '',
      };
    });
  }, [setState]);

  const yieldToStateFlush = useCallback(() => new Promise<void>((resolve) => {
    if (!aliveRef.current) {
      resolve();
      return;
    }
    // One-macrotask yield so in-flight setState can flush. Not cancellable — do not
    // return a cleanup from this executor (the return value is ignored).
    window.setTimeout(resolve, 0);
  }), []);

  const processItem = useCallback(async (item: SyncQueueItem): Promise<JournalOutcome | undefined> => {
    const generation = operationGenerationRef.current;
    const current = stateRef.current;
    const session = supabaseSessionRef.current;
    const supabaseSession = hasSupabaseSession(session) ? session : null;
    const hasNotionSync = canUseNotionMirror(current, !!supabaseSession, session?.user?.email || null);
    if (item.type === 'receipt') {
      const receipt = current.receipts.find((candidate) => candidate.id === item.entityId);
      if (!receipt) {
        // Entity vanished before push. Do NOT record a false "succeeded" — keep it visible.
        return { kind: 'terminal-error', error: 'Local receipt missing at push time' };
      }
      const sharedLedger = usesSharedLedger(current, receipt);
      // Partial retries must not repeat a successful RPC: it bumps the version,
      // changes updated_at and re-enqueues shared mirror work on the server.
      const saved = item.payload?.cloudSaved && !!receipt.supabaseId
        && item.payload.supabaseId === receipt.supabaseId
        && item.payload.version === receipt.version && item.payload.updatedAt === receipt.updatedAt;
      let synced = supabaseSession && !saved
        ? { ...receipt, ...await upsertSupabaseReceipt(supabaseSession, current, { ...receipt, syncStatus: 'syncing' }) }
        : { ...receipt, syncStatus: 'syncing' as const };
      if (!isOperationCurrent(generation)) return;
      let photoError = '';
      if (receipt.photoThumb && !receipt._photoSyncedToSupabase && supabaseSession) {
        try {
          const receiptUuid = synced.supabaseId || synced.id;
          const { publicUrl, storagePath } = await uploadReceiptPhoto(supabaseSession, receiptUuid, receipt.photoThumb, 'image/jpeg', receipt.supabasePhotoPath);
          synced = { ...synced, photoUrl: publicUrl, supabasePhotoPath: storagePath, _photoSyncedToSupabase: true, _photoSyncAttempts: 0 };
        } catch (photoErr) {
          // Track image failures separately; the journal bounds the entire mutation.
          const attempts = Number(receipt._photoSyncAttempts || 0) + 1;
          synced = { ...synced, _photoSyncedToSupabase: false, _photoSyncAttempts: attempts };
          photoError = redactError(photoErr);
          console.warn(`[SyncEngine] Supabase photo upload failed (photo attempt ${attempts}/${MAX_SYNC_RETRY_ATTEMPTS})`);
        }
      }
      if (!isOperationCurrent(generation)) return;
      try {
        if (hasNotionSync && !sharedLedger && (!photoError || receipt.visibility === 'private')) {
          if (receipt.visibility === 'private') {
            if (receipt.notionPageId) await archiveReceipt(current, receipt);
            synced = { ...synced, notionPageId: undefined };
          } else {
            synced = await pushReceipt(current, { ...synced, notionPageId: receipt.notionPageId });
          }
        }
      } catch (error) {
        if (supabaseSession && isOperationCurrent(generation)) applyReceiptSyncResult(item, synced);
        throw error;
      }
      if (!isOperationCurrent(generation)) return;
      applyReceiptSyncResult(item, synced);
      return photoError ? {
        kind: /too large|is empty|invalid character|permission denied|42501/i.test(photoError) ? 'terminal-error' : 'retryable-error',
        error: photoError,
      } : undefined;
    }
    if (item.type === 'delete-receipt') {
      const tombstone = {
        id: item.entityId,
        store: '',
        total: 0,
        date: current.tripDateRange.start,
        category: 'other',
        payment: 'cash',
        notionPageId: item.payload?.notionPageId,
        supabaseId: item.payload?.supabaseId,
        tripId: item.payload?.tripId,
        sourceId: rawReceiptSourceId(item.payload?.sourceId || item.entityId, item.payload?.tripId),
        version: item.payload?.version,
        syncRevision: item.payload?.syncRevision,
      } as Receipt;
      if (hasSupabaseSession(session)) await archiveSupabaseReceipt(session, current, tombstone, item.payload?.tripSupabaseId);
      if (!isOperationCurrent(generation)) return;
      if (hasNotionSync && !usesSharedLedger(current, tombstone)) await archiveReceipt(current, tombstone);
      return;
    }
    if (item.type === 'trip') {
      const trip = current.trips?.find((candidate) => candidate.id === item.entityId);
      // Never fall back to activeTrip(current): when the queued trip is gone (deleted locally),
      // upserting the ACTIVE trip under this queue item would push the wrong trip to the cloud.
      if (!trip) {
        return {
          kind: 'terminal-error',
          error: `同步旅程失敗：本機已搵唔到旅程 ${String(item.entityId).slice(0, 12)}（可能已刪除）；已停止重試，未有改動其他旅程。`,
        };
      }
      let synced = hasSupabaseSession(session) ? await upsertSupabaseTrip(session, current, trip) : trip;
      if (!isOperationCurrent(generation)) return;
      if (hasNotionSync) synced = await pushTripPage(current, synced);
      if (!isOperationCurrent(generation)) return;
      applyTripSyncResult(item, synced);
      return;
    }
    if (item.type === 'settings') {
      if (hasSupabaseSession(session)) await pushSupabaseSettings(session, current);
      if (!isOperationCurrent(generation)) return;
      if (hasNotionSync) await pushSettingsMeta(current);
      return;
    }
    if (hasNotionSync) await pushSettingsMeta(current);
  }, [applyReceiptSyncResult, applyTripSyncResult, isOperationCurrent]);

  const push = useCallback(async (options?: SyncOptions) => {
    const generation = operationGenerationRef.current;
    if (!isOperationCurrent(generation)) return;
    console.log('[SyncEngine] push() started');
    if (processingRef.current) {
      lastPushSucceededRef.current = false;
      scheduleSyncAfterCurrent();
      return;
    }
    if (pullingRef.current) {
      scheduleSyncAfterCurrent();
      return;
    }
    if (!navigator.onLine) {
      lastPushSucceededRef.current = false;
      updateSyncState({ status: 'offline', error: '' });
      console.log('[SyncEngine] push() skipped — offline');
      return;
    }
    if (!hasSupabaseSession(supabaseSessionRef.current) && !canUseNotionMirror(stateRef.current, false, (supabaseSessionRef.current as any)?.user?.email || null)) {
      lastPushSucceededRef.current = false;
      updateSyncState({ status: pendingCount(stateRef.current.syncQueue) ? 'queued' : 'idle', error: '' });
      return;
    }
    processingRef.current = true;
    updateSyncState({ status: 'pushing', error: '' });
    try {
      let failures = 0;
      let lastError = '';
      // Trips whose push already failed with an access/RLS denial THIS sweep. Every receipt
      // push re-ensures its trip first (upsertSupabaseReceipt → upsertSupabaseTrip), so one
      // revoked shared trip with N queued receipts would otherwise fire N doomed trip upserts
      // per sweep (observed live: 61 receipts × 2 POSTs per boot). Access denial is permanent
      // within a session — fail the remaining siblings locally without touching the network.
      // NOTE: accessDeniedTripsRef persists across push/pull cycles to prevent the backfill
      // sweep from re-queueing receipts whose trip is permanently blocked.
      const accessDeniedTrips = accessDeniedTripsRef.current;
      const tripKeyForItem = (item: SyncQueueItem): string => String(
        (item.payload as { tripId?: string } | undefined)?.tripId
        || (item.type === 'receipt' ? stateRef.current.receipts.find((r) => r.id === item.entityId)?.tripId : '')
        || (item.type === 'trip' ? item.entityId : '')
        || '',
      );
      for (const item of dedupeQueue(stateRef.current.syncQueue || [])) {
        if (!isOperationCurrent(generation)) return;
        if (!(stateRef.current.syncQueue || []).some((current) => current.id === item.id && current.updatedAt === item.updatedAt)) continue;
        if (item.status === 'failed' || item.status === 'error' || item.attempts >= MAX_SYNC_RETRY_ATTEMPTS) continue;
        const tripKey = tripKeyForItem(item);
        if (tripKey && accessDeniedTrips.has(tripKey)) {
          failures += 1;
          lastError = lastError || '旅程存取權失效：請旅程擁有者重新邀請。';
          settleQueueItem(item, { kind: 'terminal-error', error: lastError });
          continue;
        }
        settleQueueItem(item, { kind: 'syncing' });
        try {
          const outcome = await processItem(item);
          if (!isOperationCurrent(generation)) return;
          settleQueueItem(item, outcome || { kind: 'succeeded' });
          // Recovery: if a trip push succeeds now (e.g. after re-invite or rehome),
          // clear the denied flag so future receipts for this trip can sync.
          const successTripKey = tripKeyForItem(item);
          if (successTripKey) accessDeniedTrips.delete(successTripKey);
          // Also clear the generic backfill suspension for this receipt.
          if (item.type === 'receipt') backfillSuspendedRef.current.delete(item.entityId);
        } catch (error) {
          if (!isOperationCurrent(generation)) return;
          lastError = redactError(error);
          const lowerError = lastError.toLowerCase();
          const isAuthError = lowerError.includes('session') ||
                              lastError.includes('401') ||
                              lowerError.includes('unauthorized') ||
                              lowerError.includes('expired');
          // Concurrent-edit version conflict (RPC raises 40001) — surface a clear, accurate message
          // instead of a raw error so the user knows their edit didn't overwrite the newer server copy.
          const isVersionConflict = lowerError.includes('40001') ||
                                    lowerError.includes('version conflict') ||
                                    lastError.includes('版本衝突');
          // Access/RLS denial (revoked shared-trip membership, upsert colliding with someone
          // else's row). Permanent for this session — retrying cannot fix it, only a fresh
          // invite can. Matches both raw Postgres wording and upsertSupabaseTrip's translation.
          const isAccessError = /row-level security|42501|permission denied|存取權/i.test(lastError);
          if (isAccessError && tripKey) accessDeniedTrips.add(tripKey);

          const retryable = isTransientSyncError(error) && !isAuthError && !isVersionConflict && !isAccessError;
          if (retryable) {
            settleQueueItem(item, { kind: 'retryable-error', error: lastError });
            continue;
          }

          // Quiet retry: only for auto-triggered syncs (see AUTO_SYNC_AUTH_RETRY_DELAY_MS above).
          // A genuinely dead refresh_token will fail again after the wait and fall through to the
          // normal error handling below, so the banner still surfaces real auth failures.
          if (isAuthError && options?.auto) {
            await new Promise((resolve) => window.setTimeout(resolve, AUTO_SYNC_AUTH_RETRY_DELAY_MS));
            if (!isOperationCurrent(generation)) return;
            const retryItem = stateRef.current.syncQueue?.find((candidate) => candidate.id === item.id && candidate.updatedAt === item.updatedAt);
            if (!retryItem) continue;
            try {
              const outcome = await processItem(retryItem);
              if (!isOperationCurrent(generation)) return;
              settleQueueItem(item, outcome || { kind: 'succeeded' });
              continue;
            } catch (retryError) {
              if (!isOperationCurrent(generation)) return;
              lastError = redactError(retryError);
            }
          }

          failures += 1;
          const safeMessage = isVersionConflict
            // Prefix with 版本衝突 so changeJournal's terminalError() and History's
            // isVersionConflictError() both match the STORED message — without it the
            // Cantonese copy below lacks 40001/版本衝突 and restoreJournal resurrects the
            // conflict on reload while History never shows the conflict resolver.
            ? '版本衝突：有人啱啱改咗呢筆單，你嘅修改未有套用。請下拉同步後再改一次。'
            : lastError;
          settleQueueItem(item, {
            kind: 'terminal-error',
            error: safeMessage,
          });

          if (isAuthError) {
            continue;
          }
        }
      }
      if (isOperationCurrent(generation)) {
        setState((current) => {
          if (!isOperationCurrent(generation)) return current;
          const before = dedupeQueue(current.syncQueue || []);
          // Keep exhausted receipt IDs out of backfill so durable failures cannot be replaced
          // by fresh attempts=0 items.
          for (const item of before) {
            if (item.type === 'receipt' && item.attempts >= MAX_SYNC_RETRY_ATTEMPTS) {
              backfillSuspendedRef.current.add(item.entityId);
            }
          }
          return {
            ...current,
            syncQueue: before,
          };
        });
      }
      await yieldToStateFlush();
      if (!isOperationCurrent(generation)) return;
      settlePushStatus(failures, lastError || undefined);
    } finally {
      if (isOperationCurrent(generation)) {
        processingRef.current = false;
        runDeferredSync();
      }
    }
  }, [settleQueueItem, updateSyncState, processItem, settlePushStatus, setState, yieldToStateFlush, scheduleSyncAfterCurrent, runDeferredSync, isOperationCurrent]);

  const pull = useCallback(async () => {
    const generation = operationGenerationRef.current;
    if (!isOperationCurrent(generation)) return;
    if (pullingRef.current) {
      scheduleSyncAfterCurrent();
      return;
    }
    if (processingRef.current) {
      scheduleSyncAfterCurrent();
      return;
    }
    if (!navigator.onLine) {
      updateSyncState({ status: 'offline', error: '' });
      return;
    }
    if (!hasSupabaseSession(supabaseSessionRef.current) && !canUseNotionMirror(stateRef.current, false, (supabaseSessionRef.current as any)?.user?.email || null)) {
      updateSyncState({ status: pendingCount(stateRef.current.syncQueue) ? 'queued' : 'idle', error: '' });
      return;
    }
    pullingRef.current = true;
    updateSyncState({ status: 'pulling', error: '' });
    try {
      const cloudSession = hasSupabaseSession(supabaseSessionRef.current) ? supabaseSessionRef.current : null;
      const hasCloudSync = !!cloudSession;
      const hasNotionSync = canUseNotionMirror(stateRef.current, hasCloudSync, cloudSession?.user?.email || null);
      const [supabaseResult, tripsResult, receiptsResult, settingsResult] = await Promise.allSettled([
        cloudSession ? pullSupabaseData(cloudSession, stateRef.current) : Promise.resolve({ trips: [], receipts: [], tombstones: [], settings: undefined }),
        hasNotionSync ? pullTrips(stateRef.current) : Promise.resolve([]),
        hasNotionSync ? pullAll(stateRef.current) : Promise.resolve([]),
        hasNotionSync && !hasCloudSync ? pullSettingsMeta(stateRef.current) : Promise.resolve(null),
      ]);
      if (!isOperationCurrent(generation)) return;
      const supabaseData = supabaseResult.status === 'fulfilled' ? supabaseResult.value : { trips: [], receipts: [], tombstones: [] };
      const trips = [...supabaseData.trips, ...(tripsResult.status === 'fulfilled' ? tripsResult.value : [])];
      const receipts = [...supabaseData.receipts, ...(receiptsResult.status === 'fulfilled' ? receiptsResult.value : [])];
      const settingsCandidates = [
        supabaseData.settings,
        settingsResult.status === 'fulfilled' ? settingsResult.value : null,
      ].filter((candidate): candidate is Partial<AppState> => !!candidate);
      settingsCandidates.sort((a, b) => Number(a.settingsUpdatedAt || 0) - Number(b.settingsUpdatedAt || 0));
      const settings = settingsCandidates.length ? settingsCandidates[settingsCandidates.length - 1] : null;
      const pullRejections = [supabaseResult, tripsResult, receiptsResult, settingsResult]
        .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
        .map((result) => result.reason);
      const pullErrors = pullRejections.map(redactError);
      // Only a non-transient rejection should paint the red banner; a network blip stays quiet
      // and self-heals on the next interval/reconnect tick.
      const hardPullError = pullRejections.some((reason) => !isTransientSyncError(reason));
      const mergedAt = Date.now();
      // Queue drops must not use a pre-merge snapshot keyed only by remote.id:
      // (1) stateRef.current can be stale when a local edit is batched with this setState,
      //     so a still-live edit gets its queue item dropped and never pushes;
      // (2) mergePulledReceipts matches by supabaseId/sourceId/trip+source and KEEPS the
      //     local id, so remote.id never equals item.entityId for those rows.
      // Instead, after merge, drop only receipt queue items whose payload is strictly
      // older than the merged receipt (remote won). A payload with no updatedAt is left alone.
      const nextSyncedAt = pullErrors.length ? stateRef.current.lastSyncedAt || 0 : mergedAt;
      // Removed-member / deleted-trip purge: only when the Supabase pull SUCCEEDED, treat its
      // trip list as authoritative. A locally cached cloud-backed trip (has supabaseId) that is
      // absent from the authorized result means access was revoked or the trip was deleted — drop
      // it (and its receipts) so a removed member doesn't keep stale shared data. Never purge on a
      // failed pull or in Notion-only mode (guarded by cloudPullOk).
      const cloudPullOk = !!cloudSession && supabaseResult.status === 'fulfilled';
      // A successful configured pull can legitimately be empty after revocation/deletion.
      // The unconfigured client also returns empty arrays, but has no server authority.
      const cloudPullAuthoritative = cloudPullOk && isSupabaseConfigured();
      const authorizedSupabaseIds = new Set(
        supabaseData.trips.map((trip) => trip.supabaseId).filter((id): id is string => !!id),
      );
      let computedPending = 0;
      // One-sync-cycle banner when this pull purged trips (membership revoked / trip deleted),
      // so the removal is visible instead of silently dropping shared records.
      if (isOperationCurrent(generation)) {
        setState((current) => {
          if (!isOperationCurrent(generation)) return current;
          let purgedTripCount = 0;
          let purgedTripNames: string[] = [];
          const mergedBase = mergePulledData(current, receipts, trips, supabaseData.tombstones);
          let finalState = mergedBase;
          if (settings) {
            const remoteTs = Number(settings.settingsUpdatedAt || 0);
            const localTs = Number(current.settingsUpdatedAt || 0);
            const pendingSettings = current.syncQueue?.some((item) => item.type === 'settings' && item.status !== 'synced');
            if (remoteTs > localTs && !pendingSettings) {
              const rawSettingsTrips = Array.isArray(settings.trips) ? settings.trips : [];
              const settingsTrips = cloudPullAuthoritative
                ? rawSettingsTrips.filter((trip) => !trip?.supabaseId || authorizedSupabaseIds.has(trip.supabaseId))
                : rawSettingsTrips;
              const tripsById = new Map((finalState.trips || []).map((trip) => [trip.id, trip]));
              for (const trip of settingsTrips) {
                if (trip?.id) tripsById.set(trip.id, { ...tripsById.get(trip.id), ...trip });
              }
              const mergedTrips = (settingsTrips.length ? [...tripsById.values()] : finalState.trips) || [];
              const settingsActiveTripId = typeof settings.activeTripId === 'string' &&
                mergedTrips.some((trip) => trip.id === settings.activeTripId && !trip.archived
                  && (!cloudPullAuthoritative || !trip.supabaseId || authorizedSupabaseIds.has(trip.supabaseId)))
                ? settings.activeTripId
                : undefined;
              const activeTripId = settingsActiveTripId ?? finalState.activeTripId;
              if (settingsActiveTripId && settingsActiveTripId !== finalState.activeTripId) {
                // Same projection as a local switch: an empty destination must
                // not inherit the outgoing trip's itinerary, budget or people.
                const selected = switchTrip({ ...finalState, trips: mergedTrips }, settingsActiveTripId);
                if (selected) finalState = { ...finalState, ...selected };
              }
              // An unknown/deleted active trip cannot donate its budget, currency
              // or companions to the unrelated trip that remains selected.
              const validScope = !settings.activeTripId || !!settingsActiveTripId;
              finalState = {
                ...finalState,
                budget: validScope ? settings.budget ?? finalState.budget : finalState.budget,
                rate: validScope ? settings.rate ?? finalState.rate : finalState.rate,
                rateMode: validScope ? settings.rateMode ?? finalState.rateMode : finalState.rateMode,
                // rateTable must travel with rate/rateMode: perHkdForCurrency checks rateTable[code]
                // BEFORE falling back to `rate`, so pulling a newer rate/rateMode without also pulling
                // rateTable would leave this device's stale local table entry silently winning.
                rateTable: validScope ? settings.rateTable ?? finalState.rateTable : finalState.rateTable,
                tripCurrency: validScope ? settings.tripCurrency ?? finalState.tripCurrency : finalState.tripCurrency,
                notionDb: settings.notionDb ?? finalState.notionDb,
                personalNotionConnected: settings.personalNotionConnected ?? finalState.personalNotionConnected,
                autoSync: settings.autoSync ?? finalState.autoSync,
                activeTripId,
                trips: mergedTrips.map((trip) => ({
                  ...trip,
                  active: trip.id === activeTripId && !trip.archived,
                  budget: validScope && trip.id === activeTripId && !trip.archived && settings.budget !== undefined ? settings.budget : trip.budget
                })),
                persons: validScope ? settings.persons ?? finalState.persons : finalState.persons,
                shareRatios: validScope ? settings.shareRatios ?? finalState.shareRatios : finalState.shareRatios,
                itineraryOverrides: {
                  ...(finalState.itineraryOverrides || {}),
                  ...(validScope ? settings.itineraryOverrides : {}),
                },
                statsIncludeTransportLodging: settings.statsIncludeTransportLodging ?? finalState.statsIncludeTransportLodging,
                top10IncludeBigItems: settings.top10IncludeBigItems ?? finalState.top10IncludeBigItems,
                ...normalizeAiModelSettings({
                  scanModel: settings.scanModel ?? finalState.scanModel,
                  voiceModel: settings.voiceModel ?? finalState.voiceModel,
                  emailModel: settings.emailModel ?? finalState.emailModel,
                  tripUpdateModel: settings.tripUpdateModel ?? finalState.tripUpdateModel,
                  googleBackupModel: settings.googleBackupModel ?? finalState.googleBackupModel,
                }),
                aiTranslationLanguage: settings.aiTranslationLanguage ?? finalState.aiTranslationLanguage,
                hiddenAiModels: settings.hiddenAiModels ?? finalState.hiddenAiModels,
                themePreference: settings.themePreference ?? finalState.themePreference,
                credentialBrokerUrl: settings.credentialBrokerUrl ?? finalState.credentialBrokerUrl,
                // Deletion tombstones are an append-only log, not a last-writer-wins setting:
                // union both sides or a newer settings push from another device silently drops
                // this device's deletes and a Notion pull resurrects them.
                notionDeletedSourceIds: settings.notionDeletedSourceIds
                  ? Array.from(new Set([
                      ...(finalState.notionDeletedSourceIds || []),
                      ...settings.notionDeletedSourceIds,
                    ])).slice(-500)
                  : finalState.notionDeletedSourceIds,
                settingsUpdatedAt: remoteTs,
                settingsPulledAt: mergedAt,
              };
            }
            // Trip-scoped participants are shared independently of each user's
            // private profile timestamp. Keep non-active trips ready for a switch.
            if (settings.peopleByTripId) {
              const peopleByTripId = { ...finalState.peopleByTripId };
              const shareRatiosByTripId = { ...finalState.shareRatiosByTripId };
              for (const trip of finalState.trips || []) {
                const people = settings.peopleByTripId[trip.id];
                if (!people?.length || (pendingSettings && trip.id === current.activeTripId)) continue;
                const canEdit = trip.sharing?.role !== 'viewer' && trip.sharing?.role !== 'editor';
                if (canEdit && !current.autoSync && localTs > remoteTs && peopleByTripId[trip.id]?.length) continue;
                peopleByTripId[trip.id] = people;
                shareRatiosByTripId[trip.id] = settings.shareRatiosByTripId?.[trip.id] || {};
                if (trip.id === finalState.activeTripId) {
                  finalState = { ...finalState, persons: people, shareRatios: shareRatiosByTripId[trip.id] };
                }
              }
              finalState = { ...finalState, peopleByTripId, shareRatiosByTripId };
            }
          }
          if (cloudPullAuthoritative) {
            const purgedTripIds = new Set(
              (finalState.trips || [])
                .filter((trip) => trip.supabaseId && !authorizedSupabaseIds.has(trip.supabaseId))
                .map((trip) => trip.id),
            );
            if (purgedTripIds.size) {
              purgedTripNames = (finalState.trips || [])
                .filter((trip) => purgedTripIds.has(trip.id))
                .map((trip) => String(trip.name || '').trim())
                .filter(Boolean);
              const remainingTrips = (finalState.trips || []).filter((trip) => !purgedTripIds.has(trip.id));
              const removedReceiptIds = new Set(
                (finalState.receipts || []).filter((receipt) => receipt.tripId && purgedTripIds.has(receipt.tripId)).map((receipt) => receipt.id),
              );
              const remainingReceipts = (finalState.receipts || []).filter((receipt) => !receipt.tripId || !purgedTripIds.has(receipt.tripId));
              const nextTrip = remainingTrips.find((trip) => trip.id === finalState.activeTripId && !trip.archived)
                || remainingTrips.find((trip) => !trip.archived) || remainingTrips[0];
              const nextActiveTripId = nextTrip?.id || '';
              const removedSpotKeys = new Set((finalState.trips || []).filter((trip) => purgedTripIds.has(trip.id))
                .flatMap((trip) => (trip.itinerary || []).flatMap((day) =>
                  (day.spots || []).flatMap((spot, idx) => [spot.spotId, spot.id, `${day.date}_${idx}`]))));
              const peopleByTripId = Object.fromEntries(
                Object.entries(finalState.peopleByTripId || {}).filter(([tripId]) => !purgedTripIds.has(tripId)),
              );
              const shareRatiosByTripId = Object.fromEntries(
                Object.entries(finalState.shareRatiosByTripId || {}).filter(([tripId]) => !purgedTripIds.has(tripId)),
              );
              finalState = {
                ...finalState,
                trips: remainingTrips.map((trip) => ({ ...trip, active: trip.id === nextActiveTripId && !trip.archived })),
                receipts: remainingReceipts,
                activeTripId: nextActiveTripId,
                peopleByTripId,
                shareRatiosByTripId,
                // Empty trips + stale compatibility fields are interpreted as a
                // legacy single trip on the next boot, resurrecting revoked data.
                itineraryOverrides: Object.fromEntries(
                  Object.entries(finalState.itineraryOverrides || {}).filter(([key]) => !removedSpotKeys.has(key)),
                ),
                ...(nextActiveTripId !== finalState.activeTripId || purgedTripIds.has(current.activeTripId || '') ? {
                  tripName: nextTrip?.name || '',
                  tripDateRange: { start: nextTrip?.startDate || '', end: nextTrip?.endDate || '' },
                  budget: nextTrip?.budget ?? 0,
                  tripCurrency: nextTrip?.currencies?.find((code) => code !== 'HKD') || nextTrip?.homeCurrency || 'HKD',
                  customItinerary: nextTrip?.itinerary || [],
                  persons: peopleByTripId[nextActiveTripId] || DEFAULT_STATE.persons,
                  shareRatios: shareRatiosByTripId[nextActiveTripId] || {},
                } : {}),
                receiptTombstones: Object.fromEntries(
                  Object.entries(finalState.receiptTombstones || {}).filter(([, tombstone]) => !purgedTripIds.has(tombstone.tripId)),
                ),
                notionDeletedSourceIds: (finalState.notionDeletedSourceIds || []).filter(
                  (key) => ![...purgedTripIds].some((tripId) => key.startsWith(`${tripId}::`)),
                ),
                syncQueue: (finalState.syncQueue || []).filter((item) =>
                  !removedReceiptIds.has(item.entityId)
                  && !(item.type === 'trip' && purgedTripIds.has(item.entityId))
                  && !(item.payload?.tripId && purgedTripIds.has(item.payload.tripId))),
              };
              console.warn('[SyncEngine] purged revoked/deleted trips from local cache:', purgedTripIds.size);
              purgedTripCount = purgedTripIds.size;
            }
          }
          // Server truth beats the local flag: if this pull shows no storage photo for a
          // receipt we thought was uploaded, the object was deleted server-side (storage wipe,
          // account migration). Clear the flag so the sweep re-uploads from photoThumb.
          if (cloudPullAuthoritative && !('photoMetadataAvailable' in supabaseData && supabaseData.photoMetadataAvailable === false)) {
            const serverPhotoSupabaseIds = new Set(
              supabaseData.receipts
                .filter((receipt) => receipt.supabasePhotoPath && receipt.supabaseId)
                .map((receipt) => receipt.supabaseId as string),
            );
            finalState = {
              ...finalState,
              receipts: (finalState.receipts || []).map((receipt) =>
                receipt.photoThumb && receipt._photoSyncedToSupabase && receipt.supabaseId && !serverPhotoSupabaseIds.has(receipt.supabaseId)
                  ? { ...receipt, _photoSyncedToSupabase: false, _photoSyncAttempts: 0 }
                  : receipt),
            };
          }
          const serverTombstoneKeys = new Set(supabaseData.tombstones.map((tombstone) =>
            receiptSourceTombstoneKey({ id: tombstone.supabaseId, sourceId: tombstone.sourceId, tripId: tombstone.tripId })));
          const mergedReceiptById = new Map((finalState.receipts || []).map((receipt) => [receipt.id, receipt]));
          const cloudVersions = new Map(supabaseData.receipts.map((receipt) => [receipt.supabaseId, receipt.version]));
          let freshQueue = filterSupersededTripQueue(
            finalState.syncQueue || [],
            current.trips || [],
            trips,
          )
            .map((item) => {
              if (item.type !== 'receipt' || !isVersionConflictError(item.error)) return item;
              const id = mergedReceiptById.get(item.entityId)?.supabaseId;
              const version = id && cloudVersions.get(id);
              return version ? { ...item, payload: { ...item.payload, conflictVersion: version } } : item;
            })
            .filter((item) => {
              // Stale-payload drop (replaces the pre-merge overwrittenIds snapshot): only when
              // the post-merge receipt is strictly newer than the queued payload. A live local
              // edit keeps payload.updatedAt === receipt.updatedAt and is never dropped.
              if (item.type !== 'receipt' || item.status === 'error' || item.status === 'failed') return true;
              const payloadUpdatedAt = Number(item.payload?.updatedAt || 0);
              if (!payloadUpdatedAt) return true;
              const merged = mergedReceiptById.get(item.entityId);
              if (!merged) return true;
              const mergedUpdatedAt = Number(merged.updatedAt || merged.createdAt || 0);
              return !(mergedUpdatedAt > payloadUpdatedAt);
            })
            .filter((item) => {
              if (item.type !== 'receipt' && item.type !== 'delete-receipt') return true;
              const key = item.payload?.tombstoneKey || receiptSourceTombstoneKey({
                id: item.payload?.sourceId || item.entityId,
                sourceId: item.payload?.sourceId,
                tripId: item.payload?.tripId,
              });
              return !serverTombstoneKeys.has(key);
            });
          if (cloudPullOk && finalState.autoSync) {
            const queuedTripIds = new Set(freshQueue.filter((item) => item.type === 'trip').map((item) => item.entityId));
            const itineraryRepairs = (finalState.trips || []).filter((trip) => trip._itineraryNeedsRepair && !queuedTripIds.has(trip.id));
            if (itineraryRepairs.length) {
              freshQueue = itineraryRepairs.reduce((queue, trip) => enqueueChange(queue, {
                type: 'trip',
                entityId: trip.id,
                op: 'update',
                payload: {
                  sourceId: trip.sourceId || `trip_${trip.id}`,
                  updatedAt: trip.updatedAt,
                },
              }), freshQueue);
            }
          }
          if (cloudPullOk && finalState.autoSync) {
            const queuedTripIds = new Set(freshQueue.filter((item) => item.type === 'trip').map((item) => item.entityId));
            const localTrips = (finalState.trips || []).filter((trip) =>
              !trip.archived
              && !trip.supabaseId
              && !queuedTripIds.has(trip.id)
              && trip.sharing?.role !== 'viewer'
              && trip.sharing?.role !== 'editor');
            if (localTrips.length) {
              freshQueue = localTrips.slice(0, 100).reduce((queue, trip) => enqueueChange(queue, {
                type: 'trip',
                entityId: trip.id,
                op: 'upsert',
                payload: { sourceId: trip.sourceId || trip.id, updatedAt: trip.updatedAt },
              }), freshQueue);
            }
          }
          // Backfill sweep: heal receipts that never reached Supabase — created before cloud
          // login, marked synced in the Notion-only era, or whose queue item was dropped after
          // MAX_SYNC_RETRY_ATTEMPTS. After merge, anything still missing supabaseId (or with an
          // un-uploaded photo) is provably absent server-side, so re-queue it. Push is
          // idempotent (findReceiptUuid matches by trip+source_id), so this never duplicates.
          // ponytail: unbounded photo re-tries are rate-limited to one attempt per pull cycle.
          if (cloudPullOk && finalState.autoSync) {
            const queuedIds = new Set(freshQueue.filter((item) => item.type === 'receipt').map((item) => item.entityId));
            // Break the backfill infinite loop: skip receipts whose trip is permanently
            // access-denied. Without this, the sweep re-queues them with attempts=0,
            // push fails, and the cycle repeats forever (the 61-item bug).
            const deniedTrips = accessDeniedTripsRef.current;
            const suspended = backfillSuspendedRef.current;
            const needsBackfill = (finalState.receipts || []).filter((receipt) =>
              !queuedIds.has(receipt.id)
              && !isReceiptTombstoned(finalState, receipt)
              && (!receipt.supabaseId || (!!receipt.photoThumb && !receipt._photoSyncedToSupabase))
              && !(receipt.tripId && deniedTrips.has(receipt.tripId))
              && !suspended.has(receipt.id));
            if (needsBackfill.length) {
              freshQueue = needsBackfill.slice(0, 200).reduce((queue, receipt) => enqueueChange(queue, {
                type: 'receipt',
                entityId: receipt.id,
                op: 'update',
                payload: {
                  supabaseId: receipt.supabaseId,
                  notionPageId: receipt.notionPageId,
                  sourceId: receipt.sourceId || receipt.id,
                  tripId: receipt.tripId,
                  version: receipt.version,
                  syncRevision: receipt.syncRevision,
                  updatedAt: receipt.updatedAt,
                },
              }), freshQueue);
            }
          }
          computedPending = pendingCount(freshQueue);
          const failedItem = freshQueue.find((item) => item.status === 'error' || item.status === 'failed');
          return {
            ...finalState,
            syncQueue: freshQueue,
            // Transient-only pull failures don't earn the red banner: stay 'queued'/'idle' and let
            // the retry loop heal it. lastSyncedAt already isn't advanced on any error (nextSyncedAt).
            globalSyncStatus: hardPullError || failedItem ? 'error' : (computedPending ? 'queued' : (pullErrors.length ? 'idle' : 'synced')),
            lastSyncedAt: failedItem || computedPending ? current.lastSyncedAt || 0 : nextSyncedAt,
            syncError: hardPullError ? pullErrors.join(' | ') : failedItem?.error || '',
            syncPurgedTripCount: purgedTripCount || current.syncPurgedTripCount,
            syncPurgedTripNames: purgedTripCount ? (purgedTripNames.length ? purgedTripNames : undefined) : current.syncPurgedTripNames,
          };
        });
      }
    } catch (error) {
      if (!isOperationCurrent(generation)) return;
      const message = redactError(error);
      // Same rule as the partial-failure path: a transient network error must not paint the
      // persistent red banner on a cold boot — keep it soft and let the retry loop heal it.
      if (isTransientSyncError(error)) {
        updateSyncState({ status: pendingCount(stateRef.current.syncQueue) ? 'queued' : 'idle', error: '' });
      } else {
        updateSyncState({ status: 'error', error: message });
      }
    } finally {
      if (isOperationCurrent(generation)) {
        pullingRef.current = false;
        runDeferredSync();
      }
    }
  }, [updateSyncState, setState, scheduleSyncAfterCurrent, runDeferredSync, isOperationCurrent]);

  const pushSettings = useCallback(async () => {
    const generation = operationGenerationRef.current;
    if (!isOperationCurrent(generation)) return;
    const current = stateRef.current;
    const session = supabaseSessionRef.current;
    const hasNotionSync = canUseNotionMirror(current, hasSupabaseSession(session), session?.user?.email || null);
    if (!navigator.onLine) {
      updateSyncState({ status: 'offline', error: '' });
      return;
    }
    if (!hasSupabaseSession(session) && !hasNotionSync) {
      updateSyncState({ status: pendingCount(current.syncQueue) ? 'queued' : 'idle', error: '' });
      return;
    }
    updateSyncState({ status: 'pushing', error: '' });
    try {
      if (hasSupabaseSession(session)) await pushSupabaseSettings(session, current);
      if (!isOperationCurrent(generation)) return;
      if (hasNotionSync) await pushSettingsMeta(current);
      if (!isOperationCurrent(generation)) return;
      updateSyncState({ status: pendingCount(stateRef.current.syncQueue) ? 'queued' : 'synced', lastSyncedAt: Date.now(), error: '' });
    } catch (error) {
      if (!isOperationCurrent(generation)) return;
      updateSyncState({ status: 'error', error: redactError(error) });
      throw error;
    }
  }, [updateSyncState, isOperationCurrent]);

  const sync = useCallback(async (options?: SyncOptions) => {
    const generation = operationGenerationRef.current;
    if (!isOperationCurrent(generation)) return;
    if (syncingRef.current) {
      scheduleSyncAfterCurrent();
      return;
    }
    syncingRef.current = true;
    console.log('[SyncEngine] sync() started');
    try {
      await push(options);
      await yieldToStateFlush();
      if (!isOperationCurrent(generation)) return;
      if (!navigator.onLine) {
        return;
      }
      if (!hasSupabaseSession(supabaseSessionRef.current) && !canUseNotionMirror(stateRef.current, false, (supabaseSessionRef.current as any)?.user?.email || null)) {
        return;
      }
      await pull();
      if (!isOperationCurrent(generation)) return;
      // Owner/admin drains the shared-trip Notion outbox (receipt_sync_jobs) when online with
      // Notion connected. Transport failures stay observable without blocking the main sync.
      const cloudSession = hasSupabaseSession(supabaseSessionRef.current) ? supabaseSessionRef.current : null;
      if (cloudSession && isSupabaseConfigured() && canUseNotionMirror(stateRef.current, true, cloudSession.user?.email || null)) {
        await yieldToStateFlush();
        if (!isOperationCurrent(generation)) return;
        const tripIds = (stateRef.current.trips || [])
          .filter((trip) => trip.supabaseId
            && (trip.sharing?.role === 'owner' || trip.sharing?.role === 'admin'))
          .map((trip) => trip.supabaseId as string);
        const outbox = await drainSharedTripOutbox({
          state: stateRef.current,
          tripIds,
          workerId: cloudSession.user.id,
        }, {
          supabase: createSharedTripOutboxSupabaseAdapter(cloudSession, stateRef.current),
          notion: {
            async upsert(notionState, receipt) { await pushReceipt(notionState, receipt); },
            archive: archiveReceipt,
          },
        }).catch(() => null);
        if (outbox?.transportError) {
          console.warn(`[SyncEngine] Notion outbox transport failure: ${outbox.transportError}`);
        }
      }
    } finally {
      if (isOperationCurrent(generation)) {
        syncingRef.current = false;
        runDeferredSync();
      }
    }
  }, [pull, push, yieldToStateFlush, scheduleSyncAfterCurrent, runDeferredSync, isOperationCurrent]);
  syncRef.current = sync;

  const retryFailedItems = useCallback(() => {
    if (!aliveRef.current) return;
    const generation = operationGenerationRef.current;
    for (const item of stateRef.current.syncQueue || []) {
      if (!canManuallyRetry(item)) continue;
      const tripId = String(
        item.payload?.tripId
        || (item.type === 'receipt' ? stateRef.current.receipts.find((receipt) => receipt.id === item.entityId)?.tripId : '')
        || (item.type === 'trip' ? item.entityId : ''),
      );
      if (tripId) accessDeniedTripsRef.current.delete(tripId);
      if (item.type === 'receipt') backfillSuspendedRef.current.delete(item.entityId);
    }
    setState((current) => {
      const queue = current.syncQueue || [];
      const remaining = queue.find(item => isVersionConflictError(item.error));
      const retryPhotoIds = new Set(queue
        .filter((item) => canManuallyRetry(item) && item.type === 'receipt')
        .map((item) => item.entityId));
      return {
        ...current,
        receipts: current.receipts.map((receipt) => retryPhotoIds.has(receipt.id) && receipt.photoThumb && !receipt._photoSyncedToSupabase
          ? { ...receipt, _photoSyncAttempts: 0 }
          : receipt),
        syncQueue: queue.map(retryFailedChange),
        globalSyncStatus: remaining ? 'error' : 'queued',
        syncError: remaining?.error || '',
      };
    });
    setTimeout(() => {
      if (isOperationCurrent(generation)) void sync({ auto: true });
    }, 100);
  }, [setState, sync, isOperationCurrent]);

  useEffect(() => {
    if (!aliveRef.current || !state.activeTripId) return;
    if (!hydratedTripPullRef.current) {
      hydratedTripPullRef.current = true;
      lastPulledTripIdRef.current = state.activeTripId;
      return;
    }
    if (lastPulledTripIdRef.current === state.activeTripId) return;
    lastPulledTripIdRef.current = state.activeTripId;
    if (!navigator.onLine || (!hasSupabaseSession(supabaseSessionRef.current) && !canUseNotionMirror(state, false, (supabaseSessionRef.current as any)?.user?.email || null))) return;
    if (tripPullDebounceRef.current) window.clearTimeout(tripPullDebounceRef.current);
    tripPullDebounceRef.current = window.setTimeout(() => {
      tripPullDebounceRef.current = null;
      if (!aliveRef.current) return;
      void pull();
    }, 700);
    return () => {
      if (tripPullDebounceRef.current) window.clearTimeout(tripPullDebounceRef.current);
    };
  }, [state.activeTripId, state.credentialSession, state.credentialSessionExpiresAt, pull, supabaseSession]);

  useEffect(() => {
    if (!state.autoSync || !pendingCount(state.syncQueue) || (!hasSupabaseSession(supabaseSession) && !canUseNotionMirror(state, false, (supabaseSession as any)?.user?.email || null))) return;
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => void push({ auto: true }), DEBOUNCE_MS);
    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, [push, state.autoSync, state.credentialSession, state.credentialSessionExpiresAt, state.syncQueue, supabaseSession]);

  useEffect(() => {
    const onOnline = () => {
      if (stateRef.current.autoSync) void sync({ auto: true });
    };
    const onVisibility = () => {
      if (!document.hidden && stateRef.current.autoSync && Date.now() - (stateRef.current.lastSyncedAt || 0) >= MIN_SYNC_INTERVAL_MS) void sync({ auto: true });
    };
    const timer = window.setInterval(() => {
      if (stateRef.current.autoSync && Date.now() - (stateRef.current.lastSyncedAt || 0) >= MIN_SYNC_INTERVAL_MS) void sync({ auto: true });
    }, BACKGROUND_INTERVAL_MS);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [sync]);

  return useMemo(() => ({ engineState, pull, push, pushSettings, sync, retryFailedItems, dismissPurgedNotice }), [engineState, pull, push, pushSettings, sync, retryFailedItems, dismissPurgedNotice]);
}
