import { tripAccessRevision } from '../../../contracts/ledger-access';
import { withPartyEdit } from '../../../contracts/ledger-people';
import { restorePendingChanges } from '../../../contracts/ledger-recovery';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { migrateAppState, stampReceiptForTrip } from '../domain/trip/normalize';
import { DEFAULT_STATE, isBoss, MAX_SYNC_RETRY_ATTEMPTS } from './constants';
import { hasCredentialBrokerSession } from './credentialBroker';
import { clearStoredCredentials, hasStoredState, loadState, saveState } from './storage';
import { clearIndexedState, loadIndexedState } from '../storage/indexedDb';
import { clearDeviceTrust } from '../security/deviceTrust';
import { clearTrustedDevice } from '../security/trustedDevice';
import { clearCurrencyCache } from './currency';
import { receiptSourceTombstoneKey } from './syncMerge';
import type { AppState, Receipt, SyncQueueItem } from './types';

function queueItem(type: SyncQueueItem['type'], entityId: string, op: SyncQueueItem['op'], payload?: SyncQueueItem['payload']): SyncQueueItem {
  const now = Date.now();
  return {
    id: `sync_${now}_${Math.random().toString(16).slice(2)}`,
    type,
    entityId,
    op,
    status: 'queued',
    attempts: 0,
    createdAt: now,
    updatedAt: now,
    payload,
  };
}

function enqueueSyncItem(queue: SyncQueueItem[] | undefined, item: SyncQueueItem) {
  return [
    ...(queue || []).filter((queued) => queued.type !== item.type || queued.entityId !== item.entityId),
    item,
  ];
}

const CLOUD_SETTINGS_KEYS = new Set<keyof AppState>([
  'budget',
  'rate',
  'tripCurrency',
  'notionDb',
  'personalNotionConnected',
  'autoSync',
  'activeTripId',
  'persons',
  'shareRatios',
  'itineraryOverrides',
  'statsIncludeTransportLodging',
  'top10IncludeBigItems',
  'scanModel',
  'voiceModel',
  'emailModel',
  'tripUpdateModel',
  'aiTranslationLanguage',
  'googleBackupModel',
  'themePreference',
  'credentialBrokerUrl',
  'notionDeletedSourceIds',
]);

function shouldQueueSettings(patch: Partial<AppState>) {
  return Object.keys(patch).some((key) => CLOUD_SETTINGS_KEYS.has(key as keyof AppState));
}

function stateFreshness(state: Partial<AppState>): number {
  let receiptFreshness = 0;
  if (Array.isArray(state.receipts)) {
    for (const receipt of state.receipts) {
      const stamp = Number(receipt.updatedAt || receipt.createdAt || 0);
      if (Number.isFinite(stamp) && stamp > receiptFreshness) receiptFreshness = stamp;
    }
  }
  return Math.max(
    Number(state.settingsUpdatedAt || 0),
    Number(state.lastSyncedAt || 0),
    receiptFreshness,
  );
}

function isPublicSupabaseScope(storageScope: string, userEmail: string | null): boolean {
  return storageScope.startsWith('supabase:') && !isBoss(userEmail);
}

function withoutPublicDemoTrip(state: AppState, storageScope: string, userEmail: string | null): AppState {
  if (!isPublicSupabaseScope(storageScope, userEmail)) return state;
  const demoTripId = DEFAULT_STATE.activeTripId;
  const trips = (state.trips || []).filter((trip) => trip.id !== demoTripId);
  const activeTripId = trips.find((trip) => trip.id === state.activeTripId && !trip.archived)?.id
    || trips.find((trip) => trip.active && !trip.archived)?.id
    || trips.find((trip) => !trip.archived)?.id
    || '';
  const active = trips.find((trip) => trip.id === activeTripId);
  return {
    ...state,
    trips: trips.map((trip) => ({ ...trip, active: trip.id === activeTripId && !trip.archived })),
    receipts: (state.receipts || []).filter((receipt) => receipt.tripId !== demoTripId),
    activeTripId,
    tripName: active?.name || (trips.length ? state.tripName : ''),
    tripDateRange: active ? { start: active.startDate, end: active.endDate } : state.tripDateRange,
    customItinerary: active?.itinerary || (trips.length ? state.customItinerary : null),
  };
}

function restoreQueue(state: AppState): AppState {
  const syncQueue = restorePendingChanges(state.syncQueue, MAX_SYNC_RETRY_ATTEMPTS);
  const failure = syncQueue.find(item => item.status === 'failed' || item.status === 'error');
  return { ...state, syncQueue, ...(failure && !(state.syncError && ['offline', 'error'].includes(state.globalSyncStatus || ''))
    && { globalSyncStatus: 'error', syncError: failure.error || 'Sync failed' }) };
}

function migrateScopedState(input: unknown, storageScope: string, userEmail: string | null): AppState {
  return withoutPublicDemoTrip(migrateAppState(input), storageScope, userEmail);
}

export function useAppState(syncAvailable = false, storageScope = 'local', userEmail: string | null = null) {
  const [state, setState] = useState<AppState>(() => {
    return restoreQueue(withoutPublicDemoTrip(loadState(storageScope), storageScope, userEmail));
  });
  const [hydratedScope, setHydratedScope] = useState('');
  const skipNextSaveRef = useRef(false);
  const activeScopeRef = useRef(storageScope);
  const disabledPersistenceScopesRef = useRef(new Set<string>());

  useLayoutEffect(() => {
    let alive = true;
    if (activeScopeRef.current !== storageScope) {
      disabledPersistenceScopesRef.current.delete(storageScope);
      activeScopeRef.current = storageScope;
    }
    skipNextSaveRef.current = true;
    const hasPrimarySnapshot = hasStoredState(storageScope);
    const filteredState = restoreQueue(withoutPublicDemoTrip(loadState(storageScope), storageScope, userEmail));
    setState(filteredState);
    loadIndexedState(storageScope).then((indexed) => {
      if (!alive || !indexed) return;
      setState((prev) => {
        // Never roll back a user edit or a completed pull while IDB was opening.
        const changedLedger = prev.receipts !== filteredState.receipts || prev.trips !== filteredState.trips
          || prev.syncQueue !== filteredState.syncQueue || prev.settingsUpdatedAt !== filteredState.settingsUpdatedAt;
        // A high timestamp on an old expense must not undo a confirmed leave.
        const accessDelta = tripAccessRevision(indexed) - tripAccessRevision(prev);
        const indexedWins = !changedLedger && (!hasPrimarySnapshot || accessDelta > 0
          || (accessDelta === 0 && stateFreshness(indexed) > stateFreshness(prev)));
        if (indexedWins) {
          console.log('[useAppState] Hydrated newer state from IndexedDB');
          return restoreQueue(migrateScopedState({ ...prev, ...indexed }, storageScope, userEmail));
        }
        return prev;
      });
    }).catch(() => {
      // localStorage remains the compatibility fallback.
    }).finally(() => { if (alive) setHydratedScope(storageScope); });
    return () => {
      alive = false;
    };
  }, [storageScope, userEmail]);

  useEffect(() => {
    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false;
      return;
    }
    if (hydratedScope !== storageScope || disabledPersistenceScopesRef.current.has(storageScope)) return;
    try {
      saveState(migrateScopedState(state, storageScope, userEmail), storageScope);
    } catch (error) {
      console.warn('[useAppState] Persist failed:', error instanceof Error ? error.message : String(error));
    }
  }, [state, storageScope, hydratedScope]);

  const pausePersistence = useCallback(() => {
    disabledPersistenceScopesRef.current.add(storageScope);
  }, [storageScope]);

  const updateState = useCallback((patch: Partial<AppState>) => {
    setState((prev) => {
      const now = Date.now();
      const settingsChanged = shouldQueueSettings(patch);
      const cloudReady = prev.autoSync && settingsChanged && (syncAvailable || hasCredentialBrokerSession(prev));
      const nextQueue = cloudReady
        ? enqueueSyncItem(prev.syncQueue, queueItem('settings', 'app-settings', 'upsert', { updatedAt: now }))
        : prev.syncQueue;
      const editingParty = prev.activeTripId && (!patch.activeTripId || patch.activeTripId === prev.activeTripId)
        && (patch.persons || patch.shareRatios) && !patch.trips;
      const merged = editingParty ? withPartyEdit({ ...prev, syncQueue: nextQueue }, prev.activeTripId!, {
        persons: patch.persons || prev.persons, shareRatios: patch.shareRatios || prev.shareRatios,
      }, now, syncAvailable) : { ...prev, syncQueue: nextQueue };
      if (editingParty && prev.trips?.some(t => t.id === prev.activeTripId &&
        (t.archived || t.sharing?.role === 'editor' || t.sharing?.role === 'viewer'))) return prev;
      return migrateScopedState({
        ...merged,
        ...patch,
        settingsUpdatedAt: settingsChanged ? now : prev.settingsUpdatedAt,
      }, storageScope, userEmail);
    });
  }, [syncAvailable, storageScope, userEmail]);

  const upsertReceipt = useCallback((receipt: Receipt) => {
    setState((prev) => {
      const shouldQueue = prev.autoSync && (syncAvailable || hasCredentialBrokerSession(prev));
      const stamped = stampReceiptForTrip(prev, {
        ...receipt,
        syncStatus: shouldQueue ? 'queued' : 'local',
      });
      const idx = prev.receipts.findIndex((r) => r.id === receipt.id);
      const syncQueue = prev.autoSync && (syncAvailable || hasCredentialBrokerSession(prev))
        ? enqueueSyncItem(prev.syncQueue, queueItem('receipt', stamped.id, idx < 0 ? 'create' : 'update', {
            notionPageId: stamped.notionPageId,
            supabaseId: stamped.supabaseId,
            tripId: stamped.tripId,
            sourceId: stamped.sourceId || stamped.id,
            version: stamped.version,
            syncRevision: stamped.syncRevision,
            updatedAt: stamped.updatedAt,
          }))
        : prev.syncQueue;
      if (idx < 0) return { ...prev, receipts: [...prev.receipts, stamped], syncQueue };
      const next = prev.receipts.slice();
      next[idx] = { ...next[idx], ...stamped };
      return { ...prev, receipts: next, syncQueue };
    });
  }, [syncAvailable]);

  const deleteReceipt = useCallback((receipt: Receipt) => {
    const rawSourceId = receipt.sourceId || receipt.id;
    const tombstoneKey = receiptSourceTombstoneKey(receipt);
    const deletedAt = Date.now();
    setState((prev) => ({
      ...prev,
      receipts: prev.receipts.filter((r) => r.id !== receipt.id),
      notionDeletedIds: receipt.notionPageId
        ? [...(prev.notionDeletedIds || []), receipt.notionPageId].slice(-500)
        : prev.notionDeletedIds,
      notionDeletedSourceIds: tombstoneKey
        ? [...(prev.notionDeletedSourceIds || []), tombstoneKey].slice(-500)
        : prev.notionDeletedSourceIds,
      receiptTombstones: {
        ...(prev.receiptTombstones || {}),
        [tombstoneKey]: {
          supabaseId: receipt.supabaseId || receipt.id,
          sourceId: rawSourceId,
          tripId: receipt.tripId || prev.activeTripId || '',
          version: Math.max(1, Number(receipt.version) || 1),
          syncRevision: Math.max(0, Number(receipt.syncRevision) || 0),
          deletedAt,
          pending: true,
        },
      },
      syncQueue: prev.autoSync && (syncAvailable || hasCredentialBrokerSession(prev))
        ? enqueueSyncItem(prev.syncQueue, queueItem('delete-receipt', receipt.id, 'delete', {
            notionPageId: receipt.notionPageId,
            supabaseId: receipt.supabaseId,
            tripId: receipt.tripId,
            tripSupabaseId: prev.trips?.find(trip => trip.id === receipt.tripId)?.supabaseId,
            sourceId: rawSourceId,
            tombstoneKey,
            version: receipt.version,
            syncRevision: receipt.syncRevision,
            updatedAt: receipt.updatedAt,
          }))
        : prev.syncQueue,
    }));
  }, [syncAvailable]);

  const resetLocal = useCallback(async () => {
    await clearIndexedState(storageScope);
    await clearTrustedDevice();
    clearStoredCredentials();
    clearDeviceTrust();
    clearCurrencyCache();
    setState(withoutPublicDemoTrip({ ...DEFAULT_STATE, receipts: [] }, storageScope, userEmail));
  }, [storageScope, userEmail]);

  return { state, setState, updateState, upsertReceipt, deleteReceipt, resetLocal, pausePersistence, hydratedScope, isHydratingScope: hydratedScope !== storageScope };
}
