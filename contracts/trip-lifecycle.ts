import { tripEditKey } from './trip-currency';
import { discardTripLedger, type CachedLedger, type CachedTrip } from './ledger-access';

export type OwnedTrip = CachedTrip & {
  notionPageId?: string;
  notionDb?: string;
  version?: number;
  updatedAt?: number;
};
type Entry = {
  id: string; tripId?: string; store: string; sourceId?: string; supabaseId?: string;
  notionPageId?: string; syncStatus?: string; ledgerSyncStatus?: string; updatedAt?: number;
  version?: number; total?: number; notionFileUploadId?: string; supabasePhotoPath?: string;
  syncRevision?: number; ownerId?: string; _photoSyncedToNotion?: boolean; _photoSyncedToSupabase?: boolean;
};
export type TripChange = {
  id: string; entityId: string; type: string; status: string; updatedAt: number; attempts: number;
  error?: string; createdAt?: number;
  payload?: { tripId?: string; cloudSaved?: boolean; tripSupabaseId?: string; supabaseId?: string; notionPageId?: string; party?: { cloudId?: string }; archiveFrom?: boolean };
};
export type TripLibrary = Omit<CachedLedger, 'trips' | 'receipts' | 'syncQueue'> & {
  trips?: OwnedTrip[]; receipts: Entry[]; syncQueue?: TripChange[];
  deletedTripIds?: string[]; globalSyncStatus?: string;
};

export function canArchive(trip: OwnedTrip) {
  return !trip.sharing || trip.sharing.role === 'owner' || trip.sharing.role === 'admin';
}

// Only a never-published local draft can be removed. No list of receipts,
// however complete it looks locally, is a delete_trip operation.
export function tripDisposition(state: TripLibrary, id: string) {
  const trip = state.trips?.find(t => t.id === id);
  if (!trip || !id) return;
  const entries = state.receipts.filter(r => r.tripId === id);
  const ids = new Set(entries.map(r => r.id));
  const work = (state.syncQueue || []).filter(q => q.payload?.tripId === id ||
    (q.type === 'trip' && q.entityId === id) ||
    ((q.type === 'receipt' || q.type === 'delete-receipt') && ids.has(q.entityId)));
  const linked = !!(trip.supabaseId || trip.notionPageId || trip.notionDb || trip.sharing
    || entries.some(r => r.supabaseId || r.notionPageId || r.notionFileUploadId || r.supabasePhotoPath ||
      r._photoSyncedToNotion || r._photoSyncedToSupabase || r.ownerId || (r.syncRevision || 0) > 0 || r.syncStatus === 'synced' || (r.ledgerSyncStatus && r.ledgerSyncStatus !== 'queued'))
    || work.some(q => q.payload?.supabaseId || q.payload?.notionPageId || q.payload?.tripSupabaseId || q.payload?.party?.cloudId || q.payload?.cloudSaved));
  const pending = work.some(q => q.type === 'delete-receipt' || q.status !== 'queued' || q.attempts !== 0
    || (q.payload?.tripId && q.payload.tripId !== id) || (q.type === 'trip' && q.entityId !== id) || q.error)
    || entries.some(r => r.syncStatus && !['local', 'queued'].includes(r.syncStatus))
    || Object.values(state.receiptTombstones || {}).some(t => t.tripId === id);
  const last = !state.trips?.some(t => !t.archived && t.id !== id);
  const ambiguous = ids.size !== entries.length || !trip.name.trim() || state.trips?.filter(t => t.id === id).length !== 1
    || state.receipts.some(r => !r.tripId || (r.tripId !== id && ids.has(r.id)));
  let reason = '';
  if (!canArchive(trip)) reason = '呢個旅程由其他人管理。要退出，請到旅程分享。';
  else if (linked) reason = '已連結雲端或共享成員。可以封存同還原，唔會逐筆刪除任何人嘅開支。';
  else if (last) reason = '至少要留低一個進行中嘅旅程。';
  else if (pending || ['pushing', 'pulling'].includes(state.globalSyncStatus || '')) reason = '有同步紀錄未確認，暫時保留呢個旅程。';
  else if (ambiguous) reason = '有紀錄未能確認所屬旅程。請先核對帳本。';
  const signature = JSON.stringify([
    tripEditKey(trip), state.activeTripId, trip.itinerary, state.peopleByTripId?.[id], state.shareRatiosByTripId?.[id], state.exchangeLotsByTripId?.[id],
    entries.map(r => [r.id, r.sourceId, r.version, r.updatedAt, r.total, r.store]),
    work.map(q => [q.id, q.updatedAt, q.status]), reason,
  ]);
  return { name: trip.name, id, signature, linked, count: entries.length, last, reason };
}
export type Impact = NonNullable<ReturnType<typeof tripDisposition>>;

export function discardLocalTrip<S extends TripLibrary>(state: S, before: Impact, typed: string, defaults: S['persons']): S {
  const now = tripDisposition(state, before.id);
  if (!now || now.signature !== before.signature || now.reason || !typed.trim() || typed.trim() !== now.name.trim()) return state;
  const next = discardTripLedger(state, before.id, defaults);
  return { ...next, deletedTripIds: [...new Set([...(state.deletedTripIds || []), before.id])] };
}

// A legacy whole-trip removal scheduled a batch of remote receipt deletions
// even though the trip itself was only ever hidden locally. Stop those jobs,
// not normal deletions made on a still-existing trip before switching away.
export function legacyTripDelete(state: { deletedTripIds?: string[] }, item: Pick<TripChange,'type' | 'payload'>) {
  if (item.type !== 'delete-receipt' || !state.deletedTripIds?.length) return false;
  return !item.payload?.tripId || state.deletedTripIds.includes(item.payload.tripId);
}

export const archiveConflict = '40001 旅程狀態或版本已變更，請先核對最新旅程。';

// A normal metadata update, itinerary repair or receipt backfill is never
// permission to reopen an archived trip. When changing shared visibility,
// revalidate membership before the first write, not only in the dialog.
export async function checkArchiveChange(
  trip: OwnedTrip, before: boolean | undefined, userId: string,
  row: { owner_id?: string; archived?: boolean; version?: number; itinerary_version?: number } | null,
  activeAdmin: () => Promise<boolean>,
): Promise<void> {
  const desired = !!trip.archived;
  if (before === undefined) {
    if (typeof row?.archived === 'boolean' && row.archived !== desired) throw new Error(archiveConflict);
    return;
  }
  if (!row && !trip.supabaseId && !trip.sharing) return; // Never published; first insert carries the status.
  if (typeof before !== 'boolean' || typeof row?.archived !== 'boolean' || !row.owner_id ||
      !Number.isSafeInteger(row.version) || !Number.isSafeInteger(row.itinerary_version) ||
      !canArchive(trip) || (row.owner_id !== userId && (trip.sharing?.role !== 'admin' || !await activeAdmin()))) {
    throw new Error('未能確認旅程管理權限或版本。已停止封存或還原，請重新同步。');
  }
  if (row.archived !== desired && (before !== row.archived || Number(row.version) >= Number(trip.version))) {
    throw new Error(archiveConflict);
  }
}

// The itinerary RPC may itself have advanced the row version. Compare against
// its returned revision, plus the archive status read before the request.
export function tripWriteConditions(id: string, row: { version?: number; archived?: boolean }, changed?: { version?: number } | null) {
  const version = changed?.version ?? row.version;
  return { id, ...(version != null && { version }), ...(typeof row.archived === 'boolean' && { archived: row.archived }) };
}
