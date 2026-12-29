import { BackupError, MAX_BACKUP_BYTES, parseBackup } from './portable-data';

type Trip = {
  id: string; name: string; startDate: string; endDate: string; currencies: string[]; itinerary: unknown[];
  budget?: number; supabaseId?: string; sourceId?: string; sharing?: { role: string; isShared: boolean }; archived?: boolean; active?: boolean;
};
type Row = { id: string; tripId?: string; store: string; date: string; total: number; sourceId?: string; supabaseId?: string };
type Person = { id: string; name: string; color: string; emoji: string };
type Ledger = {
  activeTripId?: string; trips?: Trip[]; receipts: Row[]; tripDateRange: { start: string; end: string };
  customItinerary?: unknown[] | null;
  persons: Person[]; shareRatios: Record<string, number>; autoSync: boolean; budget: number;
  peopleByTripId?: Record<string, Person[]>; shareRatiosByTripId?: Record<string, Record<string, number>>;
  storeTranslations?: Record<string, { t: string; at: number }>;
  deletedTripIds?: string[]; notionDeletedSourceIds?: string[];
  receiptTombstones?: Record<string, { sourceId: string; tripId: string }>;
  syncQueue?: { entityId: string; payload?: { sourceId?: string; tripId?: string } }[];
};

function portableId(value: string, fallback: string, cloudId?: string) {
  // Local IDs can themselves be a remote identifier after a pull.
  return value === cloudId || /^(?:supabase_|__meta_)|::|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(value)
    ? fallback : value;
}

export function portableTripId(trip: Pick<Trip, 'id' | 'supabaseId'>) {
  return portableId(trip.id, 'portable_trip', trip.supabaseId);
}

// The caller bakes the active trip's itinerary overrides first. A portable file
// contains one ledger, NOT the device profile, invitation list or sync state.
export function portableLedger(state: Ledger) {
  const trips = state.trips || [];
  const trip = trips.length === 1 ? trips[0] : trips.find(t => t.id === state.activeTripId);
  if (!trip) throw new BackupError('請先選擇要備份的旅程');
  const rows = state.receipts.filter(r => r.tripId === trip.id || (trips.length === 1 && !r.tripId));
  const parsed = parseBackup({ ...state, trips: [trip], activeTripId: trip.id, receipts: rows }, trip);
  const key = portableTripId(trip);
  const copy = { ...parsed.trips![0], id: key };
  const stores = new Set(rows.map(r => r.store));
  const translations = Object.entries(state.storeTranslations || {}).filter(([store, item]) =>
    stores.has(store) && typeof item?.t === 'string' && Number.isFinite(item.at));
  const persons = parsed.peopleByTripId[trip.id];
  const shareRatios = parsed.shareRatiosByTripId[trip.id];
  const used = new Set<string>();
  const receipts = parsed.receipts.map((r, i) => {
    let id = portableId(r.id, 'portable_receipt_' + i, rows[i].supabaseId);
    while (used.has(id)) id = '_' + id;
    used.add(id);
    return { ...r, id, tripId: key };
  });
  return {
    activeTripId: key, tripName: copy.name, tripDateRange: { start: copy.startDate, end: copy.endDate },
    tripCurrency: copy.currencies.find(c => c !== 'HKD') || 'HKD', budget: copy.budget,
    trips: [copy], receipts, customItinerary: copy.itinerary, persons, shareRatios,
    peopleByTripId: { [key]: persons }, shareRatiosByTripId: { [key]: shareRatios },
    storeTranslations: Object.fromEntries(translations.map(([store, item]) => [store, { t: item.t, at: item.at }])),
  };
}

function scopeOf(trip: Trip, autoSync: boolean, scope: string) {
  return JSON.stringify([scope, trip.id, trip.name, trip.supabaseId, trip.sharing?.role, trip.sharing?.isShared, trip.archived, autoSync]);
}

function newBatchId() {
  // Generate once outside the React updater; repeated renders must use identical IDs.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
}

export function buildBackupImportPreview<S extends Ledger>(
  fileName: string, payload: unknown, state: S, current: Trip, scope = 'local',
) {
  const data = parseBackup(payload, { id: current.id, name: current.name, startDate: current.startDate || state.tripDateRange.start });
  if (!data.trips && (!current.id || current.archived || current.sharing?.role === 'viewer')) {
    throw new BackupError('請先切換至可編輯的旅程，再匯入收據');
  }
  // If the file was exported on this device, distinguish the copy in switchers.
  const names = new Set((state.trips || []).map(t => t.name.trim()));
  for (const trip of data.trips || []) {
    const original = trip.name.trim();
    let copy = original;
    let n = 1;
    while (names.has(copy)) {
      copy = original + (n === 1 ? '（副本）' : '（副本 ' + n + '）');
      n++;
    }
    trip.name = copy;
    names.add(copy);
  }
  const warnings: string[] = [];
  if (data.receipts.some(r => r.total < 0)) warnings.push('退款會保留負數；目前雲端未支援同步負數收據。');
  if (data.relinked && data.trips) warnings.push(String(data.relinked) + ' 筆會重新連結至目標旅程');
  const seen = new Set<string>();
  const key = (r: Row) => JSON.stringify([r.tripId, r.date, r.store, r.total]);
  if (!data.trips) state.receipts.filter(r => r.tripId === current.id).forEach(r => seen.add(key(r)));
  const duplicates = data.receipts.filter(r => {
    if (seen.has(key(r))) return true;
    seen.add(key(r));
    return false;
  }).length;
  if (duplicates) warnings.push(String(duplicates) + ' 筆日期、商戶及金額相同，仍會逐筆加入');
  return {
    fileName, safePayload: { activeTripId: data.target.id, peopleByTripId: data.peopleByTripId, shareRatiosByTripId: data.shareRatiosByTripId },
    importedTrips: data.trips, receipts: data.receipts,
    tripCount: data.trips?.length || 0, receiptCount: data.receipts.length, targetTripName: data.target.name,
    nextActiveTripId: data.target.id, warnings, currentId: current.id,
    scope: scopeOf(current, state.autoSync, scope), batch: newBatchId(), restoredAt: Date.now(),
    shared: !data.trips && !!current.sharing?.isShared, autoSync: state.autoSync,
  };
}

export type BackupImportPreview = ReturnType<typeof buildBackupImportPreview>;

export async function readBackupFile<S extends Ledger>(file: File, state: S, current: Trip, scope: string) {
  if (file.size > MAX_BACKUP_BYTES) throw new BackupError('備份超過 32 MB，請按旅程分開匯入');
  let payload: unknown;
  try { payload = JSON.parse(await file.text()); }
  catch { throw new BackupError('請選擇有效的 JSON 備份檔案'); }
  return buildBackupImportPreview(file.name, payload, state, current, scope);
}

export function stillTargets(preview: BackupImportPreview, current: Trip, autoSync: boolean, scope: string) {
  return preview.scope === scopeOf(current, autoSync, scope);
}

// New trips always get fresh local IDs, even on a clean device: the original
// owner-scoped legacy ID may already exist on a server we have not pulled yet.
// Restore only normalizes imported records. Existing queued edits, historical
// amounts, local-only photos, sync conflicts and tombstones remain untouched.
export function applyBackup<S extends Ledger>(
  state: S, preview: BackupImportPreview, current: Trip, scope: string,
  normalize: (value: unknown) => S, bake: (state: S) => unknown[] | null,
): S {
  if (!stillTargets(preview, current, state.autoSync, scope)) return state;
  const { importedTrips, safePayload, restoredAt, batch } = preview;
  const reserved = new Set<string>([...(state.deletedTripIds || []), ...(state.notionDeletedSourceIds || [])]);
  for (const row of [...state.receipts, ...state.trips || []]) {
    reserved.add(row.id);
    if (row.sourceId) reserved.add(row.sourceId);
  }
  for (const item of state.syncQueue || []) {
    reserved.add(item.entityId);
    if (item.payload?.sourceId) reserved.add(item.payload.sourceId);
    if (item.payload?.tripId) reserved.add(item.payload.tripId);
  }
  for (const item of Object.values(state.receiptTombstones || {})) {
    reserved.add(item.sourceId);
    reserved.add(item.tripId);
  }
  const allocate = (id: string) => {
    while (reserved.has(id)) id = '_' + id;
    reserved.add(id);
    return id;
  };
  // A double activation of the same confirmation must never add a second copy.
  if (reserved.has('trip_restore_' + batch + '_0') || reserved.has('restore_' + batch + '_0')) return state;
  const tripIds = new Map(importedTrips?.map((t, i) => [t.id, allocate('trip_restore_' + batch + '_' + i)]));
  const target = tripIds.get(preview.nextActiveTripId) || current.id;
  const receipts = preview.receipts.map((r, i) => {
    const tripId = tripIds.get(r.tripId) || target;
    const sourceId = allocate('restore_' + batch + '_' + i);
    // Even a seemingly unique legacy ID can match an unpulled Notion row.
    return { ...r, id: sourceId, sourceId, tripId,
      createdAt: Math.min(r.createdAt || restoredAt, restoredAt), updatedAt: restoredAt };
  });
  if (!importedTrips) {
    const normalized = normalize({ ...state, receipts });
    return { ...state, receipts: [...state.receipts, ...normalized.receipts] };
  }
  const people = { ...state.peopleByTripId };
  const shares = { ...state.shareRatiosByTripId };
  if (current.id) {
    people[current.id] = state.persons;
    shares[current.id] = state.shareRatios;
  }
  const trips = importedTrips.map(t => {
    const id = tripIds.get(t.id)!;
    const members = safePayload.peopleByTripId[t.id];
    people[id] = members.length ? members : [{ id: 'p_boss', name: 'User 1', emoji: '🙂', color: '#2D5A8E' }];
    shares[id] = safePayload.shareRatiosByTripId[t.id];
    return { ...t, id, active: id === target, createdAt: restoredAt, updatedAt: restoredAt };
  });
  const selected = trips.find(t => t.id === target)!;
  const patch = {
    activeTripId: target, tripName: selected.name, budget: selected.budget,
    tripDateRange: { start: selected.startDate, end: selected.endDate },
    tripCurrency: selected.currencies.find(c => c !== 'HKD') || 'HKD',
    persons: people[target], shareRatios: shares[target], peopleByTripId: people, shareRatiosByTripId: shares,
    customItinerary: selected.itinerary, itineraryOverrides: {}, settingsUpdatedAt: restoredAt,
  };
  const normalized = normalize({ ...state, ...patch, trips, receipts });
  const outgoing = current.id
    ? bake(state) || (current.itinerary?.length ? current.itinerary : state.customItinerary)
    : null;
  const existing = (state.trips?.length ? state.trips : current.id ? [current] : []).map(t => t.id === current.id
    ? { ...t, active: false, budget: state.budget, itinerary: outgoing || t.itinerary }
    : t.active ? { ...t, active: false } : t);
  const prior = state.receipts.map(r => !r.tripId && current.id && existing.length === 1 ? { ...r, tripId: current.id } : r);
  return {
    ...state, ...patch, customItinerary: normalized.trips?.find(t => t.id === target)?.itinerary || [],
    trips: [...existing, ...normalized.trips || []], receipts: [...prior, ...normalized.receipts],
  };
}
