import type { Entry } from './ledger-write';
import { isVersionConflictError } from './ledger-recovery';
import { rawReceiptSourceId } from './ledger-merge';
import { receiptEditable } from './repayment';

export type ConflictJob = {
  id: string; entityId: string; type: string; op: string; status: string; error?: string; attempts: number;
  createdAt: number; updatedAt: number;
  payload?: { tripId?: string; sourceId?: string; supabaseId?: string; conflictVersion?: number };
};
export type ConflictEntry = Entry & {
  currency?: string; originalCurrency?: string; itemsText?: string; lineItems?: unknown[];
  exchangeRate?: number; exchangeRatePinned?: boolean; syncStatus?: string; ledgerSyncStatus?: string;
  _photoChange?: import('./ledger-types').Receipt['_photoChange'];
  photoThumb?: string; photoUrl?: string; supabasePhotoPath?: string; _photoSyncedToSupabase?: boolean;
  _photoSyncAttempts?: number; _photoSyncedToNotion?: boolean; _photoBodyBlockAdded?: boolean; notionFileUploadId?: string;
};
type Trip = Parameters<typeof receiptEditable>[1] & { supabaseId?: string };
export type Resolution = 'local' | 'cloud';

export function isReceiptConflict(q: Pick<ConflictJob, 'type' | 'status' | 'error'>) {
  return q.type === 'receipt' && q.status !== 'synced' && isVersionConflictError(q.error);
}

export function matchesJob(q: Pick<ConflictJob, 'type' | 'entityId' | 'payload'>, row: Entry) {
  if (q.type !== 'receipt' || row.id !== q.entityId) return false;
  const p = q.payload;
  if (p?.tripId && row.tripId && p.tripId !== row.tripId) return false;
  if (p?.supabaseId && row.supabaseId && p.supabaseId !== row.supabaseId) return false;
  return !p?.sourceId || rawReceiptSourceId(p.sourceId, p.tripId) === rawReceiptSourceId(row.sourceId || row.id, row.tripId);
}

export function sameCloudEntry(row: Entry, remote: Entry, userId: string) {
  return !!userId && !!row.tripId && !!row.supabaseId && !row.deletedAt && !remote.deletedAt
    && row.supabaseId === remote.supabaseId && row.tripId === remote.tripId
    && (!row.ownerId || row.ownerId === userId) && remote.ownerId === userId
    && rawReceiptSourceId(row.sourceId || row.id, row.tripId) === rawReceiptSourceId(remote.sourceId || remote.id, remote.tripId)
    && Number.isSafeInteger(remote.version) && Number(remote.version) >= Math.max(1, row.version || 1)
    && Number.isFinite(remote.total);
}

// Only a deliberate review of the actual cloud row can replace a draft or
// give this single failed update another attempt. A queue timestamp or an
// offline copy of a version number is not the cloud row.
export function resolveConflict<R extends ConflictEntry, Q extends ConflictJob>(
  state: { receipts: R[]; syncQueue?: Q[]; activeTripId?: string; deletedTripIds?: string[]; globalSyncStatus?: string; syncError?: string },
  trip: Trip, userId: string, draft: R, job: Q, cloud: R, choice: Resolution, timestamp = Date.now(),
) {
  const queue = state.syncQueue || [];
  if (!trip.supabaseId || state.activeTripId !== trip.id || draft.tripId !== trip.id
    || state.deletedTripIds?.includes(trip.id) || !receiptEditable(draft, trip, userId)
    || !sameCloudEntry(draft, cloud, userId) || !isReceiptConflict(job) || !matchesJob(job, draft)
    || job.op === 'delete' || !['error', 'failed'].includes(job.status)
    || Number(job.payload?.conflictVersion || 0) > Number(cloud.version)
    || !queue.includes(job) || !state.receipts.includes(draft)) return;
  if (state.receipts.some(r => r !== draft && (r.id === draft.id || r.supabaseId === draft.supabaseId ||
    (r.tripId === draft.tripId && rawReceiptSourceId(r.sourceId || r.id, r.tripId) === rawReceiptSourceId(draft.sourceId || draft.id, draft.tripId))))) return;
  if (queue.some(q => q !== job && (q.id === job.id ||
    ((q.type === 'receipt' || q.type === 'delete-receipt') && q.entityId === draft.id)))) return;

  const updatedAt = Math.max(timestamp, (draft.updatedAt || 0) + 1, job.updatedAt + 1, (cloud.updatedAt || 0) + 1);
  const identity = { id: draft.id, tripId: trip.id, tripLinkSource: 'explicit', sourceId: draft.sourceId || draft.id,
    supabaseId: draft.supabaseId, notionPageId: draft.notionPageId, ownerId: userId, createdByLabel: 'You',
    version: cloud.version, syncRevision: cloud.syncRevision };
  const next: R = choice === 'local'
    ? { ...draft, ...identity, updatedAt, syncStatus: 'queued', ledgerSyncStatus: 'queued' }
    : {
      ...cloud, ...identity,
      // Attachments are uploaded separately. Never erase a local-only image
      // or resurrect an old local note, allocation, amount or cached line item.
      photoThumb: draft.photoThumb, photoUrl: draft.photoUrl, _photoChange: draft._photoChange,
      supabasePhotoPath: draft.supabasePhotoPath, _photoSyncedToSupabase: draft._photoSyncedToSupabase,
      _photoSyncAttempts: draft._photoSyncAttempts, _photoSyncedToNotion: draft._photoSyncedToNotion,
      notionFileUploadId: draft.notionFileUploadId, _photoBodyBlockAdded: draft._photoBodyBlockAdded,
      lineItems: cloud.itemsText === draft.itemsText && cloud.total === draft.total && cloud.currency === draft.currency
        ? draft.lineItems : undefined,
      exchangeRatePinned: cloud.exchangeRate === draft.exchangeRate && cloud.currency === draft.currency
        ? draft.exchangeRatePinned : undefined,
    };
  const syncQueue: Q[] = choice === 'cloud'
    ? queue.filter(q => q !== job)
    : queue.map(q => q !== job ? q : {
      ...job, op: 'update', status: 'queued', attempts: 0, error: undefined, updatedAt,
      payload: { tripId: trip.id, sourceId: next.sourceId, supabaseId: next.supabaseId,
        notionPageId: next.notionPageId, version: next.version, syncRevision: next.syncRevision, updatedAt },
    });
  const failure = syncQueue.find(q => q.status === 'failed' || q.status === 'error');
  const pending = syncQueue.some(q => q.status === 'queued' || q.status === 'syncing');
  const busy = state.globalSyncStatus === 'pulling' || state.globalSyncStatus === 'pushing';
  return {
    receipts: state.receipts.map(row => row === draft ? next : row),
    syncQueue,
    globalSyncStatus: failure ? 'error' : busy ? state.globalSyncStatus : pending ? 'queued' : 'idle',
    syncError: failure?.error || '',
  };
}
