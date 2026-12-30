import { isReceiptConflict } from './ledger-conflict';
import { receiptEditable } from './repayment';
import { rawReceiptSourceId } from './ledger-merge';

export type Entry = {
  id: string; tripId?: string; ownerId?: string; createdByLabel?: string; sourceId?: string;
  supabaseId?: string; notionPageId?: string; version?: number; syncRevision?: number;
  visibility?: string; updatedAt?: number; store: string; total: number; date: string; deletedAt?: number;
};
type Job = {
  type: string; entityId: string; status: string;
  payload?: { tripId?: string; sourceId?: string };
};
export type Mutation = {
  type: 'receipt' | 'delete-receipt'; entityId: string; op: 'create' | 'update' | 'delete';
  payload: Pick<Entry, 'notionPageId' | 'supabaseId' | 'tripId' | 'sourceId' | 'version' | 'syncRevision' | 'updatedAt'>
    & { tripSupabaseId?: string; tombstoneKey?: string; archiveMirror?: boolean };
};
type Trip = Parameters<typeof receiptEditable>[1] & { supabaseId?: string };
export type Ledger<R extends Entry, Q extends Job> = {
  receipts: R[]; syncQueue?: Q[]; autoSync?: boolean; trips?: Trip[]; deletedTripIds?: string[];
  notionDeletedIds?: string[]; notionDeletedSourceIds?: string[];
  receiptTombstones?: Record<string, unknown>;
};
export type WriteOptions<R extends Entry, Q extends Job> = {
  trip: Trip; userId: string; connected: boolean;
  stamp: (row: R, enqueue: boolean) => R;
  deleted: (row: R) => boolean;
  tombstoneKey: (row: R) => string;
  enqueue: (queue: Q[] | undefined, change: Mutation) => Q[];
};

function originalRow<R extends Entry, Q extends Job>(state: Ledger<R, Q>, options: WriteOptions<R, Q>, expected: R) {
  const { trip, userId } = options;
  const matches = state.receipts.filter(row => row.id === expected.id);
  const current = matches[0];
  // Editing or deleting the local form is not resolution of a 40001.
  if (state.syncQueue?.some(q => q.entityId === expected.id && isReceiptConflict(q))) return;
  if (matches.length !== 1 || current.deletedAt || !receiptEditable(current, trip, userId)
    || (!current.tripId && (state.trips?.length || 0) > 1)) return;
  // Opening an editor is not a lock. A later pull, delete or change of owner
  // must not be undone by saving or deleting an old copy from a still-open form.
  if (current !== expected && JSON.stringify(current) !== JSON.stringify(expected)) return;
  return current;
}

function payload(row: Entry) {
  return { notionPageId: row.notionPageId, supabaseId: row.supabaseId, tripId: row.tripId,
    sourceId: row.sourceId || row.id, version: row.version, syncRevision: row.syncRevision, updatedAt: row.updatedAt };
}

const sourceKey = (r: Entry) => rawReceiptSourceId(r.sourceId || r.id, r.tripId);

// Only an editor with an original may update. Imports are append-only. Check
// every identity before publishing one immutable receipt + journal snapshot.
export function writeEntries<R extends Entry, Q extends Job>(
  state: Ledger<R, Q>, options: WriteOptions<R, Q>, rows: R[], expected?: R,
) {
  const { trip, userId, connected, stamp, deleted, enqueue } = options;
  if (!trip.id || !rows.length || state.deletedTripIds?.includes(trip.id)
    || !receiptEditable(null, trip, userId)) return;
  const original = expected && originalRow(state, options, expected);
  if (expected && (!original || rows.length !== 1 || rows[0].id !== original.id)) return;
  const ids = new Set<string>();
  const sources = new Set<string>();
  for (const r of state.receipts) {
    if (r === original) continue;
    ids.add(r.id);
    if (!r.tripId || r.tripId === trip.id) sources.add(sourceKey(r));
  }
  for (const job of state.syncQueue || []) {
    if (job.type !== 'receipt' && job.type !== 'delete-receipt') continue;
    if (original && job.type === 'receipt' && job.entityId === original.id) {
      if (job.payload?.tripId && job.payload.tripId !== trip.id) return;
      continue;
    }
    ids.add(job.entityId);
    if (job.payload?.tripId === trip.id && job.payload.sourceId) {
      sources.add(rawReceiptSourceId(job.payload.sourceId, trip.id));
    }
  }
  // "Manual sync" must still retain a revision for an edit to a linked
  // receipt. Otherwise the next pull can undo it, and a manual push has no
  // work to send. Only the automatic pump is gated on autoSync. Imports and
  // brand new local-only entries keep their existing consent boundary.
  const queued = connected && (!!state.autoSync || !!original?.supabaseId || !!original?.notionPageId);
  const next: R[] = [];
  for (const row of rows) {
    const source = sourceKey(row);
    if (!row.id || !source || row.deletedAt || ids.has(row.id) || sources.has(source)
      || !receiptEditable(row, trip, userId)
      || row.supabaseId !== original?.supabaseId || row.notionPageId !== original?.notionPageId
      || row.ownerId !== original?.ownerId || (original && source !== sourceKey(original))) return;
    const stamped = stamp({ ...row, tripId: trip.id, tripLinkSource: 'explicit' }, queued);
    if (stamped.tripId !== trip.id || deleted(stamped)) return;
    ids.add(row.id);
    sources.add(source);
    // The server clock can run ahead of this device. An intentional edit
    // must be distinguishable from the failed mutation it supersedes.
    const prior = original?.updatedAt;
    next.push(prior && Number.isSafeInteger(prior) && prior < Number.MAX_SAFE_INTEGER && (stamped.updatedAt || 0) <= prior
      ? { ...stamped, updatedAt: prior + 1 } : stamped);
  }
  let syncQueue = state.syncQueue;
  if (queued) {
    if (original) {
      // A public receipt can lose its device-only Notion page ID on another
      // device. Ask for a verified archive by identity only on this transition.
      const archiveMirror = original.visibility !== 'private' && next[0].visibility === 'private';
      syncQueue = enqueue(syncQueue, { type: 'receipt', entityId: original.id, op: 'update',
        payload: { ...payload(next[0]), ...(archiveMirror && { archiveMirror: true }) } });
    } else {
      // No job key can overlap. Append once rather than filtering the entire
      // existing journal for every imported row.
      const jobs = next.flatMap(r => enqueue([], { type: 'receipt', entityId: r.id, op: 'create', payload: payload(r) }));
      syncQueue = [...(syncQueue || []), ...jobs];
    }
  }
  const receipts = original
    ? state.receipts.map(r => r === original ? { ...original, ...next[0] } : r)
    : [...state.receipts, ...next];
  return { receipts, syncQueue };
}

export function removeEntry<R extends Entry, Q extends Job>(
  state: Ledger<R, Q>, options: WriteOptions<R, Q>, expected: R, now = Date.now(),
) {
  const { trip, connected, enqueue, tombstoneKey } = options;
  const row = originalRow(state, options, expected);
  if (!row || !trip.id || state.deletedTripIds?.includes(trip.id)) return;
  const scoped = { ...row, tripId: trip.id };
  const key = tombstoneKey(scoped);
  if (!key || options.deleted(scoped)) return;
  const work = (state.syncQueue || []).filter(q =>
    (q.type === 'receipt' || q.type === 'delete-receipt') && q.entityId === row.id);
  if (work.some(q => q.type === 'delete-receipt' || (q.payload?.tripId && q.payload.tripId !== trip.id))) return;
  // A single-expense deletion is durable even when delivery is switched off.
  const syncQueue = connected || row.supabaseId || row.notionPageId || work.length
    ? enqueue(state.syncQueue, { type: 'delete-receipt', entityId: row.id, op: 'delete',
      payload: { ...payload(scoped), tripSupabaseId: trip.supabaseId, tombstoneKey: key } })
    : state.syncQueue;
  return {
    receipts: state.receipts.filter(r => r !== row),
    notionDeletedIds: row.notionPageId
      ? [...new Set([...(state.notionDeletedIds || []), row.notionPageId])].slice(-500) : state.notionDeletedIds,
    notionDeletedSourceIds: [...new Set([...(state.notionDeletedSourceIds || []), key])].slice(-500),
    receiptTombstones: { ...state.receiptTombstones, [key]: {
      supabaseId: row.supabaseId || row.id, sourceId: row.sourceId || row.id, tripId: trip.id,
      version: Math.max(1, Number(row.version) || 1), syncRevision: Math.max(0, Number(row.syncRevision) || 0),
      deletedAt: now, pending: true,
    } },
    syncQueue,
  };
}
