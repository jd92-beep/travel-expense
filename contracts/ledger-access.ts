import { currencyOfTrip } from './trip-currency';
// One revocation rule for both clients. Call only after an authenticated,
// complete trip list. In particular, an offline / disabled service returning
// [] must not be treated as a successful empty cloud ledger.
export type CachedTrip = {
  id: string;
  supabaseId?: string;
  name: string;
  archived?: boolean;
  startDate: string;
  endDate: string;
  budget?: number;
  currencies: string[];
  homeCurrency: string;
  intelligence?: { primaryCurrency?: string; source?: string };
  sharing?: { role?: string };
  itinerary?: Array<{ date: string; spots?: Array<{ id?: string; spotId?: string }> }>;
};

export type CachedLedger = {
  tripAccessRevision?: number;
  activeTripId?: string;
  trips?: CachedTrip[];
  receipts: Array<{ id: string; tripId?: string; store: string }>;
  persons: unknown[];
  peopleByTripId?: Record<string, unknown[]>;
  shareRatiosByTripId?: Record<string, Record<string, number>>;
  exchangeLotsByTripId?: Record<string, unknown>;
  storeTranslations?: Record<string, unknown>;
  itineraryOverrides?: Record<string, unknown>;
  receiptTombstones?: Record<string, { tripId: string }>;
  notionDeletedSourceIds?: string[];
  syncQueue?: Array<{ type: string; entityId: string; payload?: { tripId?: string } }>;
};

// A list fetched before a successful leave can be internally complete and
// still be stale. Never feed that response (including its profile, Notion
// side and accounting rows) to a later revision of this account's ledger.
// Do not persist a denylist: a fresh invitation may legitimately restore access.
export function tripAccessRevision(state: { tripAccessRevision?: number }) {
  const n = state.tripAccessRevision;
  return n && Number.isSafeInteger(n) && n > 0 ? n : 0;
}

export function afterObsoletePull<S extends {
  tripAccessRevision?: number; globalSyncStatus?: string;
  syncQueue?: Array<{ status: string; error?: string }>;
}>(current: S, requested: S): S | undefined {
  if (tripAccessRevision(current) === tripAccessRevision(requested)) return;
  if (current.globalSyncStatus !== 'pulling') return current;
  const queue = current.syncQueue || [];
  const failed = queue.find(q => q.status === 'error' || q.status === 'failed');
  const pending = queue.some(q => q.status === 'queued' || q.status === 'syncing');
  return {
    ...current,
    globalSyncStatus: failed ? 'error' : pending ? 'queued' : 'idle',
    syncError: failed?.error || '',
  };
}

export function pruneRevokedTrips<S extends CachedLedger>(
  state: S,
  current: S,
  requested: S,
  authorized: ReadonlySet<string>,
  defaultPeople: S['persons'],
): { state: S; removed: string[] } {
  // A concurrent save may have assigned a cloud ID *after* the list was
  // requested. That trip must survive until the next authoritative pull.
  const initial = new Set(requested.trips?.map(trip => trip.supabaseId));
  const created = new Set(current.trips?.map(trip => trip.supabaseId).filter(id => id && !initial.has(id)));
  const removed = (state.trips || []).filter(trip =>
    trip.supabaseId && !authorized.has(trip.supabaseId) && !created.has(trip.supabaseId));
  if (!removed.length) return { state, removed: [] };
  return withoutTrips(state, current, removed, defaultPeople);
}

// No network side effects or fabricated receipt tombstones. Local disposal
// has separate eligibility checks in trip-lifecycle; keep cleanup identical.
export function discardTripLedger<S extends CachedLedger>(state: S, id: string, defaults: S['persons']): S {
  const trip = state.trips?.find(t => t.id === id);
  if (!trip || trip.sharing || trip.supabaseId) return state;
  return withoutTrips(state, state, [trip], defaults).state;
}

function withoutTrips<S extends CachedLedger>(state: S, current: S, removed: CachedTrip[], defaultPeople: S['persons']) {
  const revoked = new Set(removed.map(trip => trip.id));
  const remaining = (state.trips || []).filter(trip => !revoked.has(trip.id));
  const active = remaining.find(trip => trip.id === state.activeTripId && !trip.archived)
    || remaining.find(trip => !trip.archived) || remaining[0];
  const activeTripId = active?.id || '';
  const withoutRevoked = <T>(map?: Record<string, T>) => Object.fromEntries(
    Object.entries(map || {}).filter(([id]) => !revoked.has(id)),
  );
  const peopleByTripId = withoutRevoked(state.peopleByTripId);
  const shareRatiosByTripId = withoutRevoked(state.shareRatiosByTripId);
  const drop = new Set<string>();
  const stores = new Set<string>();
  const receipts = state.receipts.filter(row => {
    if (!row.tripId || !revoked.has(row.tripId)) return true;
    drop.add(row.id);
    stores.add(row.store);
    return false;
  });
  for (const row of receipts) stores.delete(row.store);
  const spotKeys = new Set(removed.flatMap(trip => (trip.itinerary || []).flatMap(day =>
    (day.spots || []).flatMap((spot, i) => [spot.spotId, spot.id, day.date + '_' + i]))));
  // Date/index keys were shared in older backups. Never erase the retained
  // trip's override just because two journeys took place on the same date.
  if (removed.every(t => !t.supabaseId)) for (const trip of remaining) {
    for (const day of trip.itinerary || []) (day.spots || []).forEach((spot, i) => {
      for (const key of [spot.spotId, spot.id, day.date + '_' + i]) spotKeys.delete(key);
    });
  }
  const next = {
    ...state,
    tripAccessRevision: tripAccessRevision(current) + 1,
    activeTripId,
    trips: remaining.map(trip => ({ ...trip, active: trip.id === activeTripId && !trip.archived })),
    receipts, peopleByTripId, shareRatiosByTripId,
    ...(state.exchangeLotsByTripId && { exchangeLotsByTripId: withoutRevoked(state.exchangeLotsByTripId) }),
    ...(state.storeTranslations && { storeTranslations: Object.fromEntries(
      Object.entries(state.storeTranslations).filter(([name]) => !stores.has(name)),
    ) }),
    itineraryOverrides: Object.fromEntries(
      Object.entries(state.itineraryOverrides || {}).filter(([key]) => !spotKeys.has(key)),
    ),
    // Legacy single-trip hydration also reads these fields when trips is empty.
    ...(activeTripId !== state.activeTripId || revoked.has(current.activeTripId || '') ? {
      tripName: active?.name || '',
      tripDateRange: { start: active?.startDate || '', end: active?.endDate || '' },
      budget: active?.budget ?? 0,
      tripCurrency: currencyOfTrip(active, active?.homeCurrency || 'HKD'),
      customItinerary: active?.itinerary || [],
      persons: peopleByTripId[activeTripId] || defaultPeople,
      shareRatios: shareRatiosByTripId[activeTripId] || {},
    } : {}),
    receiptTombstones: Object.fromEntries(
      Object.entries(state.receiptTombstones || {}).filter(([, tombstone]) => !revoked.has(tombstone.tripId)),
    ),
    notionDeletedSourceIds: (state.notionDeletedSourceIds || []).filter(key =>
      !removed.some(trip => key.startsWith(trip.id + '::'))),
    syncQueue: (state.syncQueue || []).filter(item =>
      !(item.type === 'trip' && revoked.has(item.entityId))
      && !((item.type === 'receipt' || item.type === 'delete-receipt') && drop.has(item.entityId))
      && !(item.payload?.tripId && revoked.has(item.payload.tripId))),
  };
  return { state: next, removed: removed.map(trip => String(trip.name || '').trim()) };
}

// A successful leave RPC authorizes dropping only that ledger, even if the
// user has already switched to another trip while waiting for the response.
export function afterLeavingTrip<S extends CachedLedger>(state: S, trip: CachedTrip, defaults: S['persons']): S {
  const target = state.trips?.find(t => t.id === trip.id && t.supabaseId === trip.supabaseId);
  if (!target?.supabaseId || !target.sharing || target.sharing.role === 'owner') return state;
  const retained = new Set(state.trips?.flatMap(t => t.supabaseId && t.supabaseId !== target.supabaseId ? [t.supabaseId] : []));
  return pruneRevokedTrips(state, state, state, retained, defaults).state;
}
