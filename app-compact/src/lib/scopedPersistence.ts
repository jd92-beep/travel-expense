import { DEFAULT_STATE, isBoss } from './constants';
import { migrateAppState } from '../domain/trip/normalize';
import { loadIndexedState, saveIndexedState } from '../storage/indexedDb';
import {
  loadCredentials,
  loadStoredSnapshot,
  normalizeState,
  saveStoredSnapshot,
  stripSensitiveState,
} from './storage';
import { canonicalReceiptKey, canonicalTombstoneWins } from './receiptTombstones';
import type { AppState, Receipt, ReceiptTombstone } from './types';

export type SnapshotAdapter = {
  load(scope: string): Promise<unknown | null>;
  save(scope: string, state: AppState): Promise<void>;
};

// A store that failed to load may contain the only copy of an offline edit.
// Do not turn a transient read error into a destructive first write.
export type ReadBarrier = Partial<Record<'localStorage' | 'indexedDb', boolean>>;

// Local to the two device mirrors. Journal removals and revoked shared trips
// have no row timestamps. A known successor must replace, not union with,
// its stale predecessor. Unrelated writers still use the legacy merge.
export type SnapshotCursor = { writer: string; sequence: number; parents: string[] };
type StoredSnapshot = Partial<AppState> & { __compactWrite?: SnapshotCursor };
const cursorId = (cursor: SnapshotCursor) => cursor.writer + ':' + cursor.sequence;
function succeeds(a?: SnapshotCursor, b?: SnapshotCursor) {
  return !!a && !!b && (a.writer === b.writer ? a.sequence > b.sequence : a.parents.includes(cursorId(b)));
}
function readCursor(value: unknown): SnapshotCursor | undefined {
  const cursor = (value as StoredSnapshot | null)?.__compactWrite;
  return cursor && typeof cursor.writer === 'string' && cursor.writer.length <= 64
    && Number.isSafeInteger(cursor.sequence) && cursor.sequence > 0
    && Array.isArray(cursor.parents) && cursor.parents.length <= 2
    && cursor.parents.every(id => typeof id === 'string' && id.length <= 90) ? cursor : undefined;
}

export type PersistResult = {
  localStorage: 'succeeded' | 'failed';
  indexedDb: 'succeeded' | 'failed';
  status: 'succeeded' | 'degraded' | 'failed';
  error: string;
};

const snapshot = (value: unknown): Partial<AppState> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Partial<AppState> : null;

const receiptsOf = (state: Partial<AppState>) =>
  Array.isArray(state.receipts) ? state.receipts : [];

const tombstonesOf = (state: Partial<AppState>): ReceiptTombstone[] =>
  state.receiptTombstones && typeof state.receiptTombstones === 'object'
    ? Object.values(state.receiptTombstones)
    : [];

function sanitizeSnapshot(value: unknown) {
  const state = snapshot(value);
  if (value == null) return null;
  if (!state || [state.trips, state.receipts, state.syncQueue].some(list =>
    list != null && (!Array.isArray(list) || list.some(item => !item || typeof item !== 'object')))) {
    throw new Error('Malformed snapshot');
  }
  const { credentialBrokerUrl: _credentialBrokerUrl, __compactWrite: _cursor, ...safe } = stripSensitiveState(state as StoredSnapshot);
  return { state: safe, cursor: readCursor(value) };
}

// Loop instead of Math.max(...spread): a snapshot with tens of thousands of receipts
// exceeds the argument-count limit and throws RangeError, failing hydration entirely.
const freshness = (state: Partial<AppState>) => {
  let newest = Math.max(
    Number(state.settingsUpdatedAt || 0),
    Number(state.lastSyncedAt || 0),
  );
  for (const receipt of receiptsOf(state)) {
    newest = Math.max(newest, Number(receipt.updatedAt || receipt.createdAt || 0));
  }
  for (const tombstone of tombstonesOf(state)) {
    newest = Math.max(newest, Number(tombstone.deletedAt || 0));
  }
  for (const item of state.syncQueue || []) {
    newest = Math.max(newest, Number(item.updatedAt || item.createdAt || 0));
  }
  // Every copy can share a more recent trip timestamp than any journal
  // event. Use the ledger clock to break those ties, not adapter order.
  let overall = newest;
  for (const trip of state.trips || []) overall = Math.max(overall, Number(trip.updatedAt || trip.createdAt || 0));
  return { overall, ledger: newest };
};

function mergeReceipts(primary: Receipt[], secondary: Receipt[]): Receipt[] {
  // Keep the primary id: queued mutations refer to it. Notion and Supabase
  // sometimes give the very same trip/SourceID two different local ids.
  const merged = new Map<string, Receipt>();
  const bySource = new Map<string, string>();
  for (const rows of [primary, secondary]) for (const row of rows) {
    if (!row.id || row.store === undefined) continue;
    const source = row.tripId ? canonicalReceiptKey(row) : '';
    const sameId = merged.get(row.id);
    const collision = sameId?.tripId && row.tripId && sameId.tripId !== row.tripId;
    let id = (source && bySource.get(source)) || (collision ? source : row.id);
    if (collision && !bySource.has(source)) {
      while (merged.has(id)) id = 'local_' + id;
    }
    const current = merged.get(id);
    if (!current) {
      merged.set(id, id === row.id ? row : { ...row, id, sourceId: row.sourceId || row.id });
    } else {
      const newer = Number(row.updatedAt || row.createdAt || 0) > Number(current.updatedAt || current.createdAt || 0);
      const [latest, older] = newer ? [row, current] : [current, row];
      merged.set(id, {
        ...latest, id,
        tripId: latest.tripId || older.tripId,
        sourceId: latest.sourceId || older.sourceId,
        supabaseId: latest.supabaseId || older.supabaseId,
        notionPageId: latest.notionPageId || older.notionPageId,
      });
    }
    if (source) bySource.set(source, id);
  }
  return [...merged.values()];
}

function mergeTrips(primary: AppState['trips'], secondary: AppState['trips']): NonNullable<AppState['trips']> {
  const merged = new Map((primary || []).map((trip) => [trip.id, trip]));
  for (const trip of secondary || []) {
    const current = merged.get(trip.id);
    if (!current || Number(trip.updatedAt || trip.createdAt || 0) > Number(current.updatedAt || current.createdAt || 0)) merged.set(trip.id, trip);
  }
  return [...merged.values()];
}

function mergeTombstones(
  primary: ReceiptTombstone[],
  secondary: ReceiptTombstone[],
): Record<string, ReceiptTombstone> {
  const merged = new Map<string, ReceiptTombstone>();
  for (const tombstone of [...primary, ...secondary]) {
    const key = canonicalReceiptKey({ id: tombstone.supabaseId, ...tombstone });
    if (!key) continue;
    const current = merged.get(key);
    if (!current
      || Number(tombstone.deletedAt || 0) > Number(current.deletedAt || 0)
      || Number(tombstone.deletedAt || 0) === Number(current.deletedAt || 0)
        && Number(tombstone.syncRevision || 0) > Number(current.syncRevision || 0)) {
      merged.set(key, tombstone);
    }
  }
  return Object.fromEntries(merged);
}

function resolveReceiptTombstones(
  receipts: Receipt[],
  tombstones: Record<string, ReceiptTombstone>,
): { receipts: Receipt[]; tombstones: Record<string, ReceiptTombstone> } {
  const nextTombstones = { ...tombstones };
  const activeReceipts = receipts.filter((receipt) => {
    const key = canonicalReceiptKey(receipt);
    const tombstone = nextTombstones[key];
    if (!tombstone) return true;
    const receiptIsNewer = Number(receipt.updatedAt || receipt.createdAt || 0) > Number(tombstone.deletedAt || 0);
    if (receiptIsNewer && !canonicalTombstoneWins(nextTombstones, receipt)) {
      delete nextTombstones[key];
      return true;
    }
    return false;
  });
  return { receipts: activeReceipts, tombstones: nextTombstones };
}

export function sanitizePublicDemoState(state: AppState, scope: string, userEmail: string | null): AppState {
  if (!scope.startsWith('supabase:') || isBoss(userEmail)) return state;
  const demoTripId: string = DEFAULT_STATE.activeTripId || 'trip_2026_04_nagoya';
  const trips = (state.trips || []).filter((trip) => trip.id !== demoTripId);
  const activeTripId = trips.find((trip) => trip.id === state.activeTripId && !trip.archived)?.id
    || trips.find((trip) => trip.active && !trip.archived)?.id
    || trips.find((trip) => !trip.archived)?.id
    || '';
  const active = trips.find((trip) => trip.id === activeTripId);
  // Per-trip maps keyed by the demo trip id carry the demo roster/ratios — drop those keys
  // too, not just the trips array, or public users inherit demo persons on the demo trip.
  const stripDemoKey = <T,>(map: Record<string, T> | undefined): Record<string, T> | undefined => {
    if (!map || typeof map !== 'object') return map;
    if (!(demoTripId in map)) return map;
    const next = { ...map };
    delete next[demoTripId];
    return next;
  };
  return {
    ...state,
    trips: trips.map((trip) => ({
      ...trip,
      active: trip.id === activeTripId && !trip.archived,
    })),
    receipts: state.receipts.filter((receipt) => receipt.tripId !== demoTripId),
    peopleByTripId: stripDemoKey(state.peopleByTripId),
    shareRatiosByTripId: stripDemoKey(state.shareRatiosByTripId),
    exchangeLotsByTripId: stripDemoKey(state.exchangeLotsByTripId),
    activeTripId,
    budget: trips.length ? state.budget : 0,
    tripName: active?.name || (trips.length ? state.tripName : ''),
    tripDateRange: active
      ? { start: active.startDate, end: active.endDate }
      : trips.length
        ? state.tripDateRange
        // No surviving trip at all: never keep the demo name/date range/itinerary.
        : { start: '', end: '' },
    customItinerary: active
      ? (active.itinerary || null)
      : (trips.length ? state.customItinerary : null),
  };
}

export function safeInitialState(scope: string, userEmail: string | null): AppState {
  const credentials = scope === 'local' ? loadCredentials() : {};
  // Do NOT load the stored snapshot here: first paint must wait for hydrateScope's
  // canonical localStorage+IndexedDB merge (security: no poisoned pre-hydrate snapshot).
  // rateMode/rate races are handled by waiting for isStorageReady before the boot
  // live-rate fetch, and by settingsUpdatedAt field merge inside hydrateScope.
  return sanitizePublicDemoState(normalizeState(migrateAppState({
    ...DEFAULT_STATE,
    ...credentials,
  })), scope, userEmail);
}

// The synchronous mirror and the debounced IndexedDB mirror must contain
// exactly the same scrubbed state, including when the app exits mid-write.
export function prepareSnapshot(state: AppState, scope: string, email: string | null, cursor?: SnapshotCursor) {
  const safe: AppState & StoredSnapshot = stripSensitiveState(sanitizePublicDemoState(migrateAppState(state), scope, email));
  if (cursor) safe.__compactWrite = cursor;
  return safe;
}

export function createScopedPersistence(
  local: SnapshotAdapter,
  indexed: SnapshotAdapter,
) {
  return {
    async hydrateScope(scope: string, userEmail: string | null, onRead?: (barrier: ReadBarrier, parents: string[]) => void): Promise<AppState> {
      const [localResult, indexedResult] = await Promise.allSettled([
        local.load(scope).then(sanitizeSnapshot),
        indexed.load(scope).then(sanitizeSnapshot),
      ]);
      const a = localResult.status === 'fulfilled' ? localResult.value : null;
      const b = indexedResult.status === 'fulfilled' ? indexedResult.value : null;
      const aNewer = succeeds(a?.cursor, b?.cursor);
      const bNewer = succeeds(b?.cursor, a?.cursor);
      const localState = bNewer && !aNewer ? null : a?.state;
      const indexedState = aNewer && !bNewer ? null : b?.state;
      const barrier = { localStorage: localResult.status === 'rejected', indexedDb: indexedResult.status === 'rejected' };
      if (!localState && !indexedState && (barrier.localStorage || barrier.indexedDb)) {
        throw new Error('Stored ledger unreadable');
      }
      onRead?.(barrier, [a?.cursor, b?.cursor].flatMap(cursor => cursor ? [cursorId(cursor)] : []));
      const lhs = freshness(localState || {});
      const rhs = freshness(indexedState || {});
      const newest = localState && indexedState
        ? rhs.overall > lhs.overall || (rhs.overall === lhs.overall && rhs.ledger > lhs.ledger) ? indexedState : localState
        : localState || indexedState || DEFAULT_STATE;
      const other = newest === localState ? indexedState : localState;
      // Settings (rate/rateMode/theme/…) must follow settingsUpdatedAt, not overall freshness.
      // A debounced IndexedDB write can lag the localStorage mirror; a receipt-only update must
      // not let a stale rateMode/rate clobber the newer fixed-rate choice.
      // Only defined fields participate: a partial snapshot with the higher settingsUpdatedAt
      // but missing e.g. displayCurrency must not blank the value the other side holds.
      const settingsFrom = (localState?.settingsUpdatedAt || 0) >= (indexedState?.settingsUpdatedAt || 0)
        ? localState
        : indexedState;
      const settingsPatch: Partial<AppState> = {};
      if (settingsFrom) {
        const candidates: Array<keyof AppState> = [
          'settingsUpdatedAt',
          'rate',
          'rateMode',
          'rateTable',
          'exchangeLotsByTripId',
          'tripCurrency',
          'budget',
          'themePreference',
          'displayCurrency',
          'statsIncludeTransportLodging',
          'top10IncludeBigItems',
          'activeTripId',
          'tripName',
          'tripDateRange',
          'customItinerary',
          'itineraryOverrides',
          'persons',
          'shareRatios',
          'peopleByTripId',
          'shareRatiosByTripId',
          'autoSync',
          'notionDb',
          'personalNotionConnected',
          'scanModel',
          'voiceModel',
          'emailModel',
          'tripUpdateModel',
          'aiTranslationLanguage',
          'googleBackupModel',
          'hiddenAiModels',
        ];
        for (const key of candidates) {
          const value = (settingsFrom as Partial<AppState>)[key];
          if (value !== undefined) {
            (settingsPatch as Record<string, unknown>)[key] = value;
          }
        }
      }
      const receiptTombstones = mergeTombstones(
        tombstonesOf(newest),
        tombstonesOf(other || {}),
      );
      const resolved = resolveReceiptTombstones(
        mergeReceipts(receiptsOf(newest), receiptsOf(other || {})),
        receiptTombstones,
      );
      const deletedTripIds = [...new Set([...(localState?.deletedTripIds || []), ...(indexedState?.deletedTripIds || [])])];
      const deletedTrips = new Set(deletedTripIds);
      const merged = other
        ? {
            ...other,
            ...newest,
            ...settingsPatch,
            receipts: resolved.receipts.filter((receipt) => !receipt.tripId || !deletedTrips.has(receipt.tripId)),
            receiptTombstones: resolved.tombstones,
            trips: mergeTrips(newest.trips, other.trips).filter((trip) => !deletedTrips.has(trip.id)),
            deletedTripIds,
          }
        : { ...newest, ...settingsPatch, deletedTripIds,
            trips: newest.trips?.filter((trip) => !deletedTrips.has(trip.id)),
            receipts: resolved.receipts.filter((receipt) => !receipt.tripId || !deletedTrips.has(receipt.tripId)), receiptTombstones: resolved.tombstones };
      const credentials = scope === 'local' ? loadCredentials() : {};
      return sanitizePublicDemoState(normalizeState(migrateAppState({
        ...merged,
        ...credentials,
      })), scope, userEmail);
    },
    async persistScope(
      scope: string,
      userEmail: string | null,
      state: AppState,
      { barrier = {}, localWritten = false }: { barrier?: ReadBarrier; localWritten?: boolean } = {},
    ): Promise<PersistResult> {
      // Scrub demo state on the way OUT as well as on hydrate: a public supabase user's
      // snapshot must never carry the demo trip/persons/itinerary, even if demo data
      // leaked into memory (stale pendingPersist, import, or a pre-scrub state object).
      const safe = prepareSnapshot(state, scope, userEmail, readCursor(state));
      const [localResult, indexedResult] = await Promise.allSettled([
        barrier.localStorage ? Promise.reject() : localWritten ? Promise.resolve() : local.save(scope, safe),
        barrier.indexedDb ? Promise.reject() : indexed.save(scope, safe),
      ]);
      const localStorage = localResult.status === 'fulfilled' ? 'succeeded' : 'failed';
      const indexedDb = indexedResult.status === 'fulfilled' ? 'succeeded' : 'failed';
      const status = localStorage === 'succeeded' && indexedDb === 'succeeded'
        ? 'succeeded'
        : localStorage === 'succeeded' || indexedDb === 'succeeded'
          ? 'degraded'
          : 'failed';
      const error = [
        localResult.status === 'rejected' ? 'localStorage write failed' : '',
        indexedResult.status === 'rejected' ? 'IndexedDB write failed' : '',
      ].filter(Boolean).join('; ');
      return { localStorage, indexedDb, status, error };
    },
  };
}

const browserPersistence = createScopedPersistence(
  {
    async load(scope) { return loadStoredSnapshot(scope); },
    async save(scope, state) { saveStoredSnapshot(state, scope); },
  },
  {
    load: loadIndexedState,
    async save(scope, state) { await saveIndexedState(state, scope); },
  },
);

export const hydrateScope = browserPersistence.hydrateScope;
export const persistScope = browserPersistence.persistScope;
