import { useCallback, useLayoutEffect, useMemo, useRef, useState, type SetStateAction } from 'react';
import { bindMirrorOwner } from '../mirror-owner';
import { useReceiptWrites } from './useReceiptWrites';
import { useSnapshotWriter, type WriteAdapter } from './useSnapshotWriter';
import { withPartyEdit } from '../ledger-people';
import { enqueueChange } from '../ledger-journal';
import type { ReadBarrier } from '../device-ledger';
import type { AppState, Receipt, SyncQueueItem, TripProfile } from '../ledger-types';

export type LedgerUpdate<S> = Partial<S> | ((latest: S) => Partial<S> | null);
type LedgerAdapter<S extends AppState> = WriteAdapter<S> & {
  flushSync: (fn: () => void) => void;
  safeInitialState: (scope: string, email: string | null) => S;
  hydrateScope: (scope: string, email: string | null, onRead: (barrier: ReadBarrier, parents: string[]) => void) => Promise<S>;
  sanitizePublicDemoState: (state: S, scope: string, email: string | null) => S;
  activeTrip: (state: S) => TripProfile;
  migrateAppState: (value: unknown) => S;
  stampReceiptForTrip: (state: S, receipt: Receipt) => Receipt;
  hasCredentialBrokerSession: (state: S) => boolean;
  isReceiptTombstoned: (state: S, receipt: Receipt) => boolean;
  receiptSourceTombstoneKey: (receipt: Receipt) => string;
};

const CLOUD_SETTINGS_KEYS = new Set<keyof AppState>([
  'budget',
  'rate',
  'rateMode',
  'rateTable',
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
  'hiddenAiModels',
  'themePreference',
  'credentialBrokerUrl',
  'notionDeletedSourceIds',
]);

function shouldQueueSettings(patch: Partial<AppState>) {
  return Object.keys(patch).some((key) => CLOUD_SETTINGS_KEYS.has(key as keyof AppState));
}

// Late hydrate must not drop a pre-hydrate edit (and must not drop persisted rows either).
// Reference inequality on two non-empty arrays is always true, so merge by stable key instead:
// hydrated is the base, live items overlay it (same key = live wins; live-only keys are additions).
function mergeByKey<T>(base: T[], overlay: T[], keyOf: (item: T) => string): T[] {
  if (!overlay?.length) return base || [];
  if (!base?.length) return overlay;
  const byKey = new Map<string, T>();
  for (const item of base) byKey.set(keyOf(item), item);
  for (const item of overlay) byKey.set(keyOf(item), item);
  const merged: T[] = [];
  const seen = new Set<string>();
  for (const item of base) {
    const key = keyOf(item);
    if (seen.has(key)) continue;
    merged.push(byKey.get(key) as T);
    seen.add(key);
  }
  for (const item of overlay) {
    const key = keyOf(item);
    if (seen.has(key)) continue;
    merged.push(item);
    seen.add(key);
  }
  return merged;
}

const syncQueueKey = (item: SyncQueueItem) => `${item.type}:${item.entityId}`;

function jsonKey(value: unknown): string {
  try {
    return JSON.stringify(value ?? null);
  } catch {
    return String(value);
  }
}

function tripContentKey(trip: unknown): string {
  if (!trip || typeof trip !== 'object') return jsonKey(trip);
  const { active: _active, ...rest } = trip as Record<string, unknown>;
  return jsonKey(rest);
}

// Late hydrate: keep every field the user already changed pre-hydrate (budget edit,
// trip switch, wizard-created trip, currency toggle…), and fill only untouched fields
// from storage. `initial` is the pre-hydrate safeInitialState snapshot.
function preferPreHydrateEdits<S extends AppState>(prev: S, hydrated: S, initial: S, isReceiptTombstoned: LedgerAdapter<S>['isReceiptTombstoned']): S {
  const editedFields = Object.fromEntries(Object.keys(prev)
    .filter((key) => jsonKey(prev[key as keyof AppState]) !== jsonKey(initial[key as keyof AppState]))
    .map((key) => [key, prev[key as keyof AppState]]));

  const tripsById = new Map<string, TripProfile>();
  for (const trip of hydrated.trips || []) if (trip?.id) tripsById.set(trip.id, trip);
  const initialTripsById = new Map((initial.trips || []).map((trip) => [trip.id, trip]));
  for (const trip of prev.trips || []) {
    if (!trip?.id) continue;
    const initialTrip = initialTripsById.get(trip.id);
    // Wizard-created trip, or a trip whose content the user edited (e.g. budget).
    if (!initialTrip || tripContentKey(trip) !== tripContentKey(initialTrip)) {
      tripsById.set(trip.id, trip);
    }
  }

  const merged = {
    ...hydrated,
    ...editedFields,
    trips: [...tripsById.values()],
    receipts: mergeByKey(hydrated.receipts || [], prev.receipts || [], (r) => r.id),
    syncQueue: mergeByKey(hydrated.syncQueue || [], prev.syncQueue || [], syncQueueKey),
  };
  const deletedTrips = new Set(merged.deletedTripIds || []);
  merged.trips = merged.trips.filter((trip) => !deletedTrips.has(trip.id));
  merged.receipts = merged.receipts.filter((receipt) => !deletedTrips.has(receipt.tripId || '') && !isReceiptTombstoned(merged, receipt));
  return merged;
}

// The adapter is an app-level constant. Neither client may render, sync or
// persist a guessed initial ledger while the two mirrors are being reconciled.
export function useDeviceLedger<S extends AppState>(
  adapter: LedgerAdapter<S>, syncAvailable: boolean, storageScope: string, userEmail: string | null, userId: string,
) {
  const { safeInitialState, hydrateScope, sanitizePublicDemoState, activeTrip, migrateAppState,
    stampReceiptForTrip, hasCredentialBrokerSession, isReceiptTombstoned, receiptSourceTombstoneKey } = adapter;
  const [state, setState] = useState<S>(() => safeInitialState(storageScope, userEmail));
  const [hydratedScope, setHydratedScope] = useState('');
  const [indexedReadyScope, setIndexedReadyScope] = useState('');
  const [readFailed, setReadFailed] = useState(false);
  const [readAttempt, setReadAttempt] = useState(0);
  // Bumped on every user mutation so a late IndexedDB hydrate cannot clobber live edits
  // (e.g. History "Keep local" racing an in-flight hydrateScope).
  const mutationSeqRef = useRef(0);
  // Snapshot of the pre-hydrate initial state so a late hydrate can tell which fields
  // the user actually changed (budget/trip switch/wizard) vs still default.
  const preHydrateInitialRef = useRef<S>(state);
  const scopeIdentityRef = useRef({ scope: storageScope, userEmail });
  if (scopeIdentityRef.current.scope !== storageScope || scopeIdentityRef.current.userEmail !== userEmail) {
    // Reset before rendering the next account, including its async hydration baseline.
    // React retries this render immediately, so callers never commit the old account's
    // receipts/queue with the new session while IndexedDB is still loading.
    const initial = safeInitialState(storageScope, userEmail);
    scopeIdentityRef.current = { scope: storageScope, userEmail };
    preHydrateInitialRef.current = initial;
    mutationSeqRef.current = 0;
    setState(initial);
    setReadFailed(false);
    setHydratedScope('');
    setIndexedReadyScope('');
  }
  const scopeIdentity = scopeIdentityRef.current;

  const isStorageReady = hydratedScope === storageScope && indexedReadyScope === storageScope;
  const { startWriter, ...writer } = useSnapshotWriter(scopeIdentity, state, isStorageReady, adapter);

  const commitState = useCallback((action: SetStateAction<S>) => {
    if (scopeIdentityRef.current !== scopeIdentity) return;
    mutationSeqRef.current += 1;
    setState((current) => scopeIdentityRef.current !== scopeIdentity
      ? current
      : typeof action === 'function' ? action(current) : action);
  }, [scopeIdentity]);

  useLayoutEffect(() => {
    let alive = true;
    setIndexedReadyScope('');
    const seqAtStart = mutationSeqRef.current;
    let barrier: ReadBarrier = {};
    let parents: string[] = [];
    void hydrateScope(storageScope, userEmail, (guard, ids) => {
      barrier = guard;
      parents = ids;
    })
      .then((hydrated) => {
        if (!alive) return;
        startWriter(barrier, parents);
        setState((prev) => {
          // Boot: apply storage. If the user already edited after mount, keep their
          // navigation and any data fields they changed, but fill the rest from storage.
          if (mutationSeqRef.current === seqAtStart) return hydrated;
          return preferPreHydrateEdits(prev, hydrated, preHydrateInitialRef.current, isReceiptTombstoned);
        });
        setHydratedScope(storageScope);
        setIndexedReadyScope(storageScope);
      })
      .catch(() => {
        // Never schedule a write of demo/empty data after failing to read.
        if (alive) setReadFailed(true);
      });
    return () => { alive = false; };
  }, [storageScope, userEmail, startWriter, readAttempt, hydrateScope, isReceiptTombstoned]);

  const updateState = useCallback((change: LedgerUpdate<S>) => {
    commitState((prev) => {
      // Resolve selection and its editable mirrors against the latest trips and party.
      const patch = typeof change === 'function' ? change(prev) : change;
      if (!patch) return prev;
      const now = Date.now();
      const settingsChanged = shouldQueueSettings(patch);
      const cloudReady = prev.autoSync && settingsChanged && (syncAvailable || hasCredentialBrokerSession(prev));
      const nextQueue = cloudReady
        ? enqueueChange(prev.syncQueue, {
            type: 'settings',
            entityId: 'app-settings',
            op: 'upsert',
            payload: { updatedAt: now },
          })
        : prev.syncQueue;
      const editingParty = prev.activeTripId && (!patch.activeTripId || patch.activeTripId === prev.activeTripId)
        && (patch.persons || patch.shareRatios) && !patch.trips;
      const merged = editingParty ? withPartyEdit({ ...prev, syncQueue: nextQueue }, prev.activeTripId!, {
        persons: patch.persons || prev.persons, shareRatios: patch.shareRatios || prev.shareRatios,
      }, now, syncAvailable) : { ...prev, syncQueue: nextQueue };
      if (editingParty && prev.trips?.some(t => t.id === prev.activeTripId &&
        (t.archived || t.sharing?.role === 'editor' || t.sharing?.role === 'viewer'))) return prev;
      return sanitizePublicDemoState(migrateAppState({
        ...merged,
        ...patch,
        settingsUpdatedAt: settingsChanged ? now : prev.settingsUpdatedAt,
      }), storageScope, userEmail);
    });
  }, [syncAvailable, storageScope, userEmail, commitState, sanitizePublicDemoState, migrateAppState, hasCredentialBrokerSession]);

  const { upsertReceipt, appendReceipts, deleteReceipt, resolveReceipt } = useReceiptWrites<Receipt, SyncQueueItem, S>(
    state, commitState, adapter.flushSync, {
      trip: activeTrip(state), userId, connected: syncAvailable || hasCredentialBrokerSession(state),
      stamp: (row, queued) => stampReceiptForTrip(state, { ...row, syncStatus: queued ? 'queued' : 'local' }),
      deleted: row => isReceiptTombstoned(state, row),
      tombstoneKey: receiptSourceTombstoneKey,
      enqueue: enqueueChange,
    },
  );

  // This token distinguishes visits even when the same account signs back
  // in before a provider responds. It is never written into a snapshot.
  const binding = useMemo(() => ({ scopeIdentity }),
    [scopeIdentity, state.notionDb, state.personalNotionConnected, state.credentialSessionExpiresAt]);
  const mountedScope = useRef<typeof binding | null>(null);
  useLayoutEffect(() => {
    mountedScope.current = binding;
    return () => { mountedScope.current = null; };
  }, [binding]);
  const scopedView = useMemo(() => bindMirrorOwner(state, userId,
    () => mountedScope.current === binding && scopeIdentityRef.current === scopeIdentity
      && (userId ? scopeIdentity.scope === 'supabase:' + userId : scopeIdentity.scope === 'local')),
  [state, scopeIdentity, userId, binding]);
  return {
    state: scopedView,
    setState: commitState,
    updateState,
    upsertReceipt,
    appendReceipts,
    deleteReceipt,
    resolveReceipt,
    ...writer,
    pausePersistence: () => writer.setClearingDevice(true),
    readFailed,
    retryLoad: () => { setReadFailed(false); setReadAttempt(n => n + 1); },
    hydratedScope,
    isHydratingScope: hydratedScope !== storageScope,
    isStorageReady,
  };
}
