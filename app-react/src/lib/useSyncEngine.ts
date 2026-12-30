import { mirrorStep } from '../../../contracts/sync-display';
import { pushReceiptChange, applyReceiptAcknowledgement, retryJournal } from '../../../contracts/receipt-push';
import { reconcilePhotoRemovals } from '../../../contracts/photo-change';
import { settleChange, type JournalOutcome } from '../../../contracts/ledger-journal';
import { mergeRateSettings } from '../../../contracts/rate-settings';
import { legacyTripDelete } from '../../../contracts/trip-lifecycle';
import { deliverGuide, guideFailure, mergePushedTrip } from '../../../contracts/guide-delivery';
import { useGuideDispatch } from '../../../contracts/ui/useGuideDispatch';
import { switchTrip } from '../../../contracts/trip-selection';
import { mergeAccountingSnapshots } from '../../../contracts/ledger-people';
import { mergeMirrorRows } from '../../../contracts/ledger-mirror';
import { DEFAULT_STATE, MAX_SYNC_RETRY_ATTEMPTS } from './constants';
import { isVersionConflictError, isTransientSyncErrorMessage } from '../../../contracts/ledger-recovery';
import { afterObsoletePull, pruneRevokedTrips } from '../../../contracts/ledger-access';
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { archiveReceipt, pullMirrorLedger, pullSettingsMeta, pushReceipt, pushSettingsMeta, pushTripPage } from './notion';
import { canUseNotionMirror } from './notionAccess';
import { syncReceiptPhoto, archiveSupabaseReceipt, createSupabaseTripInvite, seedTripParty, hasSupabaseSession, isSupabaseConfigured, pullSupabaseData, pushSupabaseSettings, pushTripParty, upsertSupabaseReceipt, upsertSupabaseTrip } from './supabase';
import { filterSupersededTripQueue, mergePulledData, rawReceiptSourceId, receiptSourceTombstoneKey } from './syncMerge';
import type { AppState, Receipt, SyncEngineState, SyncQueueItem, TripProfile } from './types';
import type { Session } from '@supabase/supabase-js';

const DEBOUNCE_MS = 3000;
const BACKGROUND_INTERVAL_MS = 120_000;
const MIN_SYNC_INTERVAL_MS = 30_000;

function redactError(error: unknown) {
  let raw = 'Sync failed';
  if (error instanceof Error) {
    raw = error.message;
  } else if (error && typeof error === 'object') {
    raw = (error as any).message || (error as any).error_description || (error as any).error || JSON.stringify(error);
  } else {
    raw = String(error || 'Sync failed');
  }
  const code = String((error as { code?: unknown } | null)?.code || '');
  return (code === '40001' || code === '42501' ? code + ' ' + raw : String(raw))
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/ntn_[A-Za-z0-9._-]+/g, '[redacted-notion-token]')
    .replace(/sk-[A-Za-z0-9._-]+/g, '[redacted-key]')
    .slice(0, 220);
}

function queueKey(item: SyncQueueItem) {
  return `${item.type}:${item.entityId}`;
}

function dedupeQueue(queue: SyncQueueItem[]) {
  const latest = new Map<string, SyncQueueItem>();
  for (const item of queue) {
    if (item.status === 'synced') continue;
    latest.set(queueKey(item), item);
  }
  return [...latest.values()].sort((a, b) => a.createdAt - b.createdAt);
}

function pendingCount(queue: SyncQueueItem[] = []) {
  return queue.filter((item) => item.status !== 'synced' && item.status !== 'failed' && item.status !== 'error').length;
}

function usesSharedLedger(state: AppState, receipt: Receipt): boolean {
  const trip = (state.trips || []).find((candidate) => candidate.id === receipt.tripId);
  return !!trip?.sharing?.isShared;
}

export function useSyncEngine(
  state: AppState,
  setState: Dispatch<SetStateAction<AppState>>,
  supabaseSession?: Session | null,
  onGuideNotice?: (message: string) => void,
  storageReady = true,
) {
  const requestedGuides = useRef(new Set<string>());
  const stateRef = useRef(state);
  const processingRef = useRef(false);
  const debounceRef = useRef<number | null>(null);
  const tripPullDebounceRef = useRef<number | null>(null);
  const hydratedTripPullRef = useRef(false);
  const lastPulledTripIdRef = useRef('');
  const lastPushSucceededRef = useRef(true);
  const syncingRef = useRef(false);
  const aliveRef = useRef(true);

  stateRef.current = state;
  const supabaseSessionRef = useRef<Session | null | undefined>(supabaseSession);
  supabaseSessionRef.current = supabaseSession;
  const accountId = supabaseSession?.user?.id || '';
  const accountIdRef = useRef(accountId);
  const operationGenerationRef = useRef(0);
  const pullingRef = useRef(false);
  // A boot pull during invitation delivery never opts other work into sync.
  const deferred = useRef<'sync' | 'pull' | null>(null);
  const pullRef = useRef<() => Promise<void>>(async () => undefined);
  const syncRef = useRef<() => Promise<void>>(async () => undefined);
  if (accountIdRef.current !== accountId) {
    accountIdRef.current = accountId;
    deferred.current = null;
    operationGenerationRef.current++;
    processingRef.current = pullingRef.current = syncingRef.current = false;
    requestedGuides.current.clear();
    hydratedTripPullRef.current = false;
  }
  const isOperationCurrent = useCallback((generation: number) =>
    aliveRef.current && operationGenerationRef.current === generation, []);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      deferred.current = null;
      operationGenerationRef.current++;
      pullingRef.current = false;
      processingRef.current = false;
      syncingRef.current = false;
      if (tripPullDebounceRef.current) window.clearTimeout(tripPullDebounceRef.current);
    };
  }, []);

  const engineState = useMemo<SyncEngineState>(() => ({
    status: state.globalSyncStatus || 'idle',
    lastSyncedAt: state.lastSyncedAt || 0,
    pendingCount: pendingCount(state.syncQueue),
    failedCount: (state.syncQueue || []).filter(item => item.status === 'error' || item.status === 'failed').length,
    error: state.syncError || undefined,
  }), [state.globalSyncStatus, state.lastSyncedAt, state.syncQueue, state.syncError]);

  const updateSyncState = useCallback((patch: {
    status: SyncEngineState['status'];
    lastSyncedAt?: number;
    error?: string;
  }) => {
    if (!aliveRef.current) return;
    setState((current) => ({
      ...current,
      globalSyncStatus: patch.status,
      lastSyncedAt: patch.lastSyncedAt !== undefined ? patch.lastSyncedAt : current.lastSyncedAt,
      syncError: patch.error !== undefined ? patch.error : current.syncError,
    }));
  }, [setState]);

  const markQueueItem = useCallback((item: SyncQueueItem, patch: Partial<SyncQueueItem>) => {
    if (!aliveRef.current) return;
    setState((current) => ({
      ...current,
      syncQueue: (current.syncQueue || []).map((queued) => queued.id === item.id && queued.updatedAt === item.updatedAt ? { ...queued, ...patch } : queued),
    }));
  }, [setState]);

  const removeQueueItem = useCallback((item: SyncQueueItem) => {
    if (!aliveRef.current) return;
    setState((current) => ({
      ...current,
      syncQueue: (current.syncQueue || []).filter((queued) => queued.id !== item.id || queued.updatedAt !== item.updatedAt),
    }));
  }, [setState]);

  const applyTripSyncResult = useCallback((item: SyncQueueItem, trip: TripProfile) => {
    if (!aliveRef.current) return;
    setState((current) => ({
      ...current,
      trips: (current.trips || []).map(candidate => mergePushedTrip(candidate, item, trip)),
    }));
  }, [setState]);

  const settlePushStatus = useCallback((failures: number, lastError?: string) => {
    if (!aliveRef.current) return;
    const prior = stateRef.current.syncQueue?.find(q => q.status === 'error' || q.status === 'failed');
    if (!failures && prior) { failures = 1; lastError = prior.error; }
    lastPushSucceededRef.current = failures === 0;
    updateSyncState({
      status: failures ? 'error' : (pendingCount(stateRef.current.syncQueue) ? 'queued' : 'synced'),
      lastSyncedAt: failures ? stateRef.current.lastSyncedAt || 0 : Date.now(),
      error: failures ? lastError : '',
    });
  }, [updateSyncState]);

  const yieldToStateFlush = useCallback(() => new Promise<void>((resolve) => {
    if (!aliveRef.current) {
      resolve();
      return;
    }
    window.setTimeout(resolve, 0);
  }), []);

  const resume = useCallback((generation: number) => {
    if (!isOperationCurrent(generation) || !deferred.current || processingRef.current || pullingRef.current || syncingRef.current) return;
    const kind = deferred.current;
    deferred.current = null;
    window.setTimeout(() => {
      if (isOperationCurrent(generation)) void (kind === 'pull' ? pullRef.current : syncRef.current)();
    }, 0);
  }, [isOperationCurrent]);

  const processItem = useCallback(async (item: SyncQueueItem): Promise<JournalOutcome | undefined> => {
    const generation = operationGenerationRef.current;
    const current = stateRef.current;
    const session = supabaseSessionRef.current;
    const supabaseSession = hasSupabaseSession(session) ? session : null;
    const hasNotionSync = canUseNotionMirror(current, !!supabaseSession, session?.user?.email || null);
    if (item.type === 'receipt') {
      const receipt = current.receipts.find((candidate) => candidate.id === item.entityId);
      if (!receipt) return { kind: 'terminal-error', error: 'Local receipt missing at push time' };
      const mirror = hasNotionSync && !usesSharedLedger(current, receipt);
      const active = () => isOperationCurrent(generation);
      return pushReceiptChange(item, receipt, {
        active,
        save: supabaseSession ? value => upsertSupabaseReceipt(supabaseSession, current, value) : undefined,
        photo: supabaseSession ? value => syncReceiptPhoto(supabaseSession, value, active) : undefined,
        mirror: mirror ? value => mirrorStep(hasSupabaseSession(session), () => pushReceipt(current, value)) : undefined,
        archiveMirror: mirror ? async value => { await mirrorStep(hasSupabaseSession(session), () => archiveReceipt(current, value)); } : undefined,
        acknowledge: result => setState(latest => active()
          ? applyReceiptAcknowledgement(latest, item, receipt, result, !!supabaseSession, receiptSourceTombstoneKey)
          : latest),
      });
    }
    if (item.type === 'delete-receipt') {
      if (legacyTripDelete(current, item)) throw new Error('舊版移除旅程時產生嘅刪除要求已攔截。未有刪除雲端開支。');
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
      if (hasNotionSync && !usesSharedLedger(current, tombstone)) await mirrorStep(hasSupabaseSession(session), () => archiveReceipt(current, tombstone));
      return;
    }
    if (item.type === 'trip') {
      const trip = current.trips?.find((candidate) => candidate.id === item.entityId);
      if (!trip) throw new Error('Original trip is no longer available; other trips were not modified');
      const requested = requestedGuides.current.delete(item.entityId);
      let synced = hasSupabaseSession(session) ? await upsertSupabaseTrip(session, current, trip) : trip;
      if (!isOperationCurrent(generation)) return;
      if (item.payload?.guideParty && hasSupabaseSession(session)) {
        applyTripSyncResult(item, synced);
        await deliverGuide(synced, requested, {
          state: () => isOperationCurrent(generation) ? stateRef.current : undefined,
          seed: party => seedTripParty(session, party, synced),
          create: draft => createSupabaseTripInvite(session, synced, draft),
          update: merge => setState(prev => ({ ...prev, trips: prev.trips?.map(merge) })),
          notice: onGuideNotice,
        });
        if (!isOperationCurrent(generation) || !hasNotionSync) return;
      }
      if (hasNotionSync) {
        // Bind this explicit journal item to its own trip, not whichever
        // notebook is open by the time the queue drains.
        try {
          synced = await mirrorStep(hasSupabaseSession(session), () => pushTripPage({ ...current, activeTripId: item.entityId }, synced));
        } catch (error) {
          if (hasSupabaseSession(session) && isOperationCurrent(generation) && session.user.id === supabaseSessionRef.current?.user?.id) {
            applyTripSyncResult(item, synced);
          }
          throw error;
        }
      }
      if (isOperationCurrent(generation)) applyTripSyncResult(item, synced);
      return;
    }
    if (item.type === 'settings') {
      if (item.payload?.party) {
        if (!hasSupabaseSession(session)) throw new Error('請先登入，分帳名單未同步。');
        // A preceding trip create may just have attached its server ID.
        await yieldToStateFlush();
        if (!isOperationCurrent(generation)) return;
        const latest = stateRef.current;
        if (!latest.syncQueue?.some(q => q.id === item.id && q.updatedAt === item.updatedAt)) return;
        await pushTripParty(session, latest, item);
        return;
      }
      if (hasSupabaseSession(session)) await pushSupabaseSettings(session, current, false);
      if (isOperationCurrent(generation) && hasNotionSync) await mirrorStep(hasSupabaseSession(session), () => pushSettingsMeta(current));
      return;
    }
    if (hasNotionSync) await mirrorStep(hasSupabaseSession(session), () => pushSettingsMeta(current));
  }, [isOperationCurrent, setState, onGuideNotice, yieldToStateFlush, applyTripSyncResult]);

  const push = useCallback(async (options?: { guideTripId?: string }) => {
    const generation = operationGenerationRef.current;
    if (!isOperationCurrent(generation)) return;
    console.log('[SyncEngine] push() started');
    if (pullingRef.current) { deferred.current = 'sync'; return; }
    if (processingRef.current) {
      lastPushSucceededRef.current = false;
      console.log('[SyncEngine] push() skipped — already processing');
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
      console.log('[SyncEngine] push() skipped — no broker session');
      return;
    }
    processingRef.current = true;
    updateSyncState({ status: 'pushing', error: '' });
    try {
      let failures = 0;
      let lastError = '';
      for (const item of dedupeQueue(stateRef.current.syncQueue || [])) {
        if (options?.guideTripId && (item.type !== 'trip' || item.entityId !== options.guideTripId)) continue;
        if (!isOperationCurrent(generation)) return;
        if (item.status === 'failed' || item.status === 'error' || item.attempts >= MAX_SYNC_RETRY_ATTEMPTS || isVersionConflictError(item.error)) {
          failures += 1;
          lastError = item.error || 'Sync retry limit reached';
          continue;
        }
        // A prior await may have been followed by a local edit or deletion.
        if (!stateRef.current.syncQueue?.some(change => change.id === item.id && change.updatedAt === item.updatedAt)) continue;
        markQueueItem(item, { status: 'syncing' });
        try {
          const outcome = await processItem(item);
          if (!isOperationCurrent(generation)) return;
          if (outcome) {
            setState(latest => isOperationCurrent(generation) ? {
              ...latest, syncQueue: settleChange(latest.syncQueue || [], item.id,
                { ...outcome, expectedUpdatedAt: item.updatedAt }).queue,
            } : latest);
            if (outcome.kind === 'terminal-error' || (outcome.kind === 'retryable-error' && item.attempts + 1 >= MAX_SYNC_RETRY_ATTEMPTS)) {
              failures++;
              lastError = outcome.error;
            }
            continue;
          }
          if (!isOperationCurrent(generation)) return;
          removeQueueItem(item);
        } catch (error) {
          if (!isOperationCurrent(generation)) return;
          lastError = (item.payload?.guideParty || item.payload?.party) ? guideFailure(error) : redactError(error);
          const nextAttempts = item.attempts + 1;
          if (item.payload?.guideParty && isTransientSyncErrorMessage(lastError) && nextAttempts < MAX_SYNC_RETRY_ATTEMPTS) {
            markQueueItem(item, { status: 'queued', attempts: nextAttempts, error: lastError });
            continue;
          }
          failures += 1;
          const isAuthError = lastError.toLowerCase().includes('session') ||
                              lastError.includes('401') ||
                              lastError.toLowerCase().includes('unauthorized') ||
                              lastError.toLowerCase().includes('expired');

          markQueueItem(item, {
            status: 'error', // Keep as error status, do not drop!
            attempts: nextAttempts,
            error: lastError,
          });

          if (isAuthError) {
            console.log('[SyncEngine] Auth error detected mid-push, halting queue');
            break;
          }
        }
      }
      if (isOperationCurrent(generation)) {
        setState((current) => ({
          ...current,
          syncQueue: dedupeQueue(current.syncQueue || []),
        }));
      }
      await yieldToStateFlush();
      if (!isOperationCurrent(generation)) return;
      console.log(`[SyncEngine] push() complete — failures: ${failures}, pending: ${pendingCount(stateRef.current.syncQueue)}`);
      settlePushStatus(failures, lastError || undefined);
    } finally {
      if (isOperationCurrent(generation)) {
        processingRef.current = false;
        resume(generation);
      }
    }
  }, [isOperationCurrent, resume, markQueueItem, updateSyncState, processItem, removeQueueItem, settlePushStatus, setState, yieldToStateFlush]);

  const pull = useCallback(async () => {
    const generation = operationGenerationRef.current;
    if (!isOperationCurrent(generation)) return;
    if (pullingRef.current) return;
    if (processingRef.current) { deferred.current ??= 'pull'; return; }
    console.log('[SyncEngine] pull() started');
    if (!navigator.onLine) {
      updateSyncState({ status: 'offline', error: '' });
      console.log('[SyncEngine] pull() skipped — offline');
      return;
    }
    if (!hasSupabaseSession(supabaseSessionRef.current) && !canUseNotionMirror(stateRef.current, false, (supabaseSessionRef.current as any)?.user?.email || null)) {
      updateSyncState({ status: pendingCount(stateRef.current.syncQueue) ? 'queued' : 'idle', error: '' });
      console.log('[SyncEngine] pull() skipped — no broker session');
      return;
    }
    pullingRef.current = true;
    updateSyncState({ status: 'pulling', error: '' });
    try {
      const cloudSession = hasSupabaseSession(supabaseSessionRef.current) ? supabaseSessionRef.current : null;
      const hasCloudSync = !!cloudSession;
      const hasNotionSync = canUseNotionMirror(stateRef.current, hasCloudSync, cloudSession?.user?.email || null);
      const requested = stateRef.current;
      const [supabaseResult, mirrorResult, settingsResult] = await Promise.allSettled([
        cloudSession ? pullSupabaseData(cloudSession, stateRef.current) : Promise.resolve({ trips: [], receipts: [], tombstones: [], settings: undefined }),
        hasNotionSync ? mirrorStep(hasCloudSync, () => pullMirrorLedger(requested)) : Promise.resolve({ trips: [], receipts: [] }),
        hasNotionSync && !hasCloudSync ? pullSettingsMeta(stateRef.current) : Promise.resolve(null),
      ]);
      const supabaseData = supabaseResult.status === 'fulfilled' ? supabaseResult.value : { trips: [], receipts: [], tombstones: [] };
      const { trips, receipts } = mergeMirrorRows<TripProfile, Receipt>(supabaseData,
        mirrorResult.status === 'fulfilled' ? mirrorResult.value : { trips: [], receipts: [] },
        requested, hasCloudSync);
      const settingsCandidates = [
        supabaseData.settings,
        settingsResult.status === 'fulfilled' ? settingsResult.value : null,
      ].filter((candidate): candidate is Partial<AppState> => !!candidate);
      settingsCandidates.sort((a, b) => Number(a.settingsUpdatedAt || 0) - Number(b.settingsUpdatedAt || 0));
      const settings = settingsCandidates.length ? settingsCandidates[settingsCandidates.length - 1] : null;
      const pullErrors = [supabaseResult, mirrorResult, settingsResult]
        .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
        .map((result) => redactError(result.reason));
      const mergedAt = Date.now();
      if (!isOperationCurrent(generation)) return;
      const serverTombstoneKeys = new Set(supabaseData.tombstones.map((tombstone) =>
        receiptSourceTombstoneKey({ id: tombstone.supabaseId, sourceId: tombstone.sourceId, tripId: tombstone.tripId })));
      const cloudPullOk = !!cloudSession && supabaseResult.status === 'fulfilled' && isSupabaseConfigured();
      const authorizedSupabaseIds = new Set(
        supabaseData.trips.map((trip) => trip.supabaseId).filter((id): id is string => !!id),
      );
      if (isOperationCurrent(generation)) {
        setState((current) => {
          if (!isOperationCurrent(generation)) return current;
          const stale = afterObsoletePull(current, requested);
          if (stale) return stale;
          const mergedBase = mergePulledData(current, receipts, trips, supabaseData.tombstones);
          let finalState = mergedBase;
          if (settings) {
            const remoteTs = Number(settings.settingsUpdatedAt || 0);
            const localTs = Number(current.settingsUpdatedAt || 0);
            const pendingSettings = current.syncQueue?.some(item => item.type === 'settings' && item.status !== 'synced');
            if (remoteTs > localTs && !pendingSettings) {
              const rawSettingsTrips = Array.isArray(settings.trips) ? settings.trips : [];
              const settingsTrips = cloudPullOk
                ? rawSettingsTrips.filter(trip => !trip?.supabaseId || authorizedSupabaseIds.has(trip.supabaseId))
                : rawSettingsTrips;
              const tripsById = new Map((finalState.trips || []).map((trip) => [trip.id, trip]));
              const hidden = new Set(current.deletedTripIds || []);
              for (const trip of settingsTrips) {
                if (trip?.id && !hidden.has(trip.id) && !tripsById.get(trip.id)?.supabaseId) tripsById.set(trip.id, { ...tripsById.get(trip.id), ...trip });
              }
              const mergedTrips = (settingsTrips.length ? [...tripsById.values()] : finalState.trips) || [];
              const settingsActiveTripId = typeof settings.activeTripId === 'string' &&
                mergedTrips.some((trip) => trip.id === settings.activeTripId && !trip.archived)
                ? settings.activeTripId
                : undefined;
              const activeTripId = settingsActiveTripId ?? finalState.activeTripId;
              if (settingsActiveTripId && settingsActiveTripId !== finalState.activeTripId) {
                const selected = switchTrip({ ...finalState, trips: mergedTrips }, settingsActiveTripId);
                if (selected) finalState = { ...finalState, ...selected };
              }
              const validScope = !settings.activeTripId || !!settingsActiveTripId;
              finalState = {
                ...finalState,
                budget: validScope ? settings.budget ?? finalState.budget : finalState.budget,
                ...(validScope && mergeRateSettings(finalState, settings)),
                tripCurrency: validScope ? settings.tripCurrency ?? finalState.tripCurrency : finalState.tripCurrency,
                notionDb: settings.notionDb ?? finalState.notionDb,
                personalNotionConnected: settings.personalNotionConnected ?? finalState.personalNotionConnected,
                autoSync: settings.autoSync ?? finalState.autoSync,
                activeTripId,
                trips: mergedTrips.map((trip) => ({
                  ...trip,
                  active: trip.id === activeTripId && !trip.archived,
                  budget: validScope && trip.id === activeTripId && !trip.archived && settings.budget !== undefined ? settings.budget : trip.budget,
                })),
                persons: validScope ? settings.persons ?? finalState.persons : finalState.persons,
                shareRatios: validScope ? settings.shareRatios ?? finalState.shareRatios : finalState.shareRatios,
                itineraryOverrides: {
                  ...(finalState.itineraryOverrides || {}),
                  ...(validScope ? settings.itineraryOverrides : {}),
                },
                statsIncludeTransportLodging: settings.statsIncludeTransportLodging ?? finalState.statsIncludeTransportLodging,
                top10IncludeBigItems: settings.top10IncludeBigItems ?? finalState.top10IncludeBigItems,
                scanModel: settings.scanModel ?? finalState.scanModel,
                voiceModel: settings.voiceModel ?? finalState.voiceModel,
                emailModel: settings.emailModel ?? finalState.emailModel,
                tripUpdateModel: settings.tripUpdateModel ?? finalState.tripUpdateModel,
                aiTranslationLanguage: settings.aiTranslationLanguage ?? finalState.aiTranslationLanguage,
                googleBackupModel: settings.googleBackupModel ?? finalState.googleBackupModel,
                themePreference: settings.themePreference ?? finalState.themePreference,
                credentialBrokerUrl: settings.credentialBrokerUrl ?? finalState.credentialBrokerUrl,
                notionDeletedSourceIds: settings.notionDeletedSourceIds ?? finalState.notionDeletedSourceIds,
                settingsUpdatedAt: remoteTs,
                settingsPulledAt: mergedAt,
              };
            }
            finalState = mergeAccountingSnapshots(finalState, current, settings, !!pendingSettings, localTs > remoteTs);
          }
          // Use the queue at commit time, never a pre-request snapshot. Pending
          // receipt edits are already protected by mergeLedgerReceipts.
          const syncQueue = filterSupersededTripQueue(current.syncQueue || [], current.trips || [], trips)
            .filter(item => {
              if (item.type !== 'receipt' && item.type !== 'delete-receipt') return true;
              const key = item.payload?.tombstoneKey || receiptSourceTombstoneKey({
                id: item.entityId, sourceId: item.payload?.sourceId, tripId: item.payload?.tripId,
              });
              return !serverTombstoneKeys.has(key);
            });
          finalState = { ...finalState, syncQueue };
          if (cloudPullOk) {
            if (!('photoMetadataAvailable' in supabaseData && supabaseData.photoMetadataAvailable === false)) {
              finalState = { ...finalState, receipts: reconcilePhotoRemovals(finalState.receipts, supabaseData.receipts) };
            }
            finalState = pruneRevokedTrips(finalState, current, requested, authorizedSupabaseIds, DEFAULT_STATE.persons).state;
          }
          const failure = finalState.syncQueue?.find(item => item.status === 'error' || item.status === 'failed');
          const syncError = failure ? failure.error || 'Sync failed' : pullErrors.join(' | ');
          return {
            ...finalState,
            syncNoticeAcknowledged: !syncError && !pendingCount(finalState.syncQueue) ? undefined : current.syncNoticeAcknowledged,
            globalSyncStatus: syncError ? 'error' : (pendingCount(finalState.syncQueue) ? 'queued' : 'synced'),
            lastSyncedAt: pullErrors.length ? current.lastSyncedAt : mergedAt,
            syncError,
          };
        });
      }
      console.log(`[SyncEngine] pull() complete — trips: ${trips.length}, receipts: ${receipts.length}, settings: ${settings ? 'yes' : 'no'}, errors: ${pullErrors.length}`);
    } catch (error) {
      if (!isOperationCurrent(generation)) return;
      const message = redactError(error);
      console.log('[SyncEngine] pull() error:', message);
      updateSyncState({ status: 'error', error: message });
    } finally {
      if (isOperationCurrent(generation)) {
        pullingRef.current = false;
        resume(generation);
      }
    }
  }, [isOperationCurrent, resume, updateSyncState, setState]);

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
      if (isOperationCurrent(generation) && hasNotionSync) await mirrorStep(hasSupabaseSession(session), () => pushSettingsMeta(current));
      if (!isOperationCurrent(generation)) return;
      updateSyncState({ status: pendingCount(stateRef.current.syncQueue) ? 'queued' : 'synced', lastSyncedAt: Date.now(), error: '' });
    } catch (error) {
      if (!isOperationCurrent(generation)) return;
      updateSyncState({ status: 'error', error: redactError(error) });
      throw error;
    }
  }, [isOperationCurrent, updateSyncState]);

  const sync = useCallback(async () => {
    const generation = operationGenerationRef.current;
    if (!isOperationCurrent(generation)) return;
    if (processingRef.current || pullingRef.current) { deferred.current = 'sync'; return; }
    if (syncingRef.current) {
      console.log('[SyncEngine] sync() skipped — already syncing');
      return;
    }
    syncingRef.current = true;
    console.log('[SyncEngine] sync() started');
    try {
      await push();
      await yieldToStateFlush();
      if (!isOperationCurrent(generation)) return;
      if (!navigator.onLine) {
        console.log('[SyncEngine] Offline — skipping pull');
        return;
      }
      if (!hasSupabaseSession(supabaseSessionRef.current) && !canUseNotionMirror(stateRef.current, false, (supabaseSessionRef.current as any)?.user?.email || null)) {
        console.log('[SyncEngine] No cloud session — skipping pull');
        return;
      }
      console.log('[SyncEngine] Running pull()...');
      await pull();
    } finally {
      if (isOperationCurrent(generation)) {
        syncingRef.current = false;
        resume(generation);
      }
    }
  }, [isOperationCurrent, resume, pull, push, yieldToStateFlush]);

  syncRef.current = sync;
  pullRef.current = pull;

  // Drain after React commits the requeued journal, not on a timer that can
  // fire against the previous render or after an account switch.
  const retryGeneration = useRef<number | null>(null);
  const retryFailedItems = useCallback(() => {
    const generation = operationGenerationRef.current;
    if (!isOperationCurrent(generation)) return;
    retryGeneration.current = generation;
    setState(current => isOperationCurrent(generation) ? retryJournal(current) : current);
  }, [setState, isOperationCurrent]);

  useEffect(() => {
    const generation = retryGeneration.current;
    if (generation === null) return;
    retryGeneration.current = null;
    if (isOperationCurrent(generation)) void syncRef.current?.();
  }, [state.syncQueue, isOperationCurrent]);

  // A failed or delayed device read is not an empty account. Do not sync
  // defaults in response to an online, foreground or active-trip event.
  useEffect(() => {
    if (!storageReady || !aliveRef.current || !state.activeTripId) return;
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
      console.log('[SyncEngine] activeTripId changed, triggering debounced pull sync...');
      void pull();
    }, 700);
    return () => {
      if (tripPullDebounceRef.current) window.clearTimeout(tripPullDebounceRef.current);
    };
  }, [storageReady, state.activeTripId, state.credentialSession, state.credentialSessionExpiresAt, pull, supabaseSession]);

  useEffect(() => {
    if (!storageReady || !state.autoSync || !pendingCount(state.syncQueue) || (!hasSupabaseSession(supabaseSession) && !canUseNotionMirror(state, false, (supabaseSession as any)?.user?.email || null))) return;
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => void push(), DEBOUNCE_MS);
    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, [storageReady, push, state.autoSync, state.credentialSession, state.credentialSessionExpiresAt, state.syncQueue, supabaseSession]);

  useEffect(() => {
    if (!storageReady) return;
    const onOnline = () => {
      if (stateRef.current.autoSync) void sync();
    };
    const onVisibility = () => {
      if (!document.hidden && stateRef.current.autoSync && Date.now() - (stateRef.current.lastSyncedAt || 0) >= MIN_SYNC_INTERVAL_MS) void sync();
    };
    const timer = window.setInterval(() => {
      if (stateRef.current.autoSync && Date.now() - (stateRef.current.lastSyncedAt || 0) >= MIN_SYNC_INTERVAL_MS) void sync();
    }, BACKGROUND_INTERVAL_MS);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [storageReady, sync]);

  const requestGuide = useGuideDispatch(state.syncQueue, requestedGuides, push, processingRef, pullingRef);
  return useMemo(() => ({ requestGuide, engineState, pull, push, pushSettings, sync, retryFailedItems }), [requestGuide, engineState, pull, push, pushSettings, sync, retryFailedItems]);
}
