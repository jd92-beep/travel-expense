import type { AppState, Receipt, SyncQueueItem } from './ledger-types';
import { canManuallyRetry, retryFailedChange, type JournalOutcome } from './ledger-journal';
import type { PhotoResult } from './photo-write';
import { needsPhotoWrite } from './photo-change';

// Only a deliberate Retry can start a new attempt budget. Like a receipt
// version conflict, a photo conflict needs the user's choice, not another
// network call. An acknowledged receipt stays acknowledged on a photo retry.
export function retryJournal<S extends AppState>(state: S): S {
  const conflicts = new Set(state.receipts.filter(row => row._photoChange?.conflict).map(row => row.id));
  const retrying = new Set<string>();
  const syncQueue = (state.syncQueue || []).map(item => {
    if (!canManuallyRetry(item)) return item;
    if (item.type === 'receipt') {
      if (conflicts.has(item.entityId)) return item;
      retrying.add(item.entityId);
    }
    return retryFailedChange(item);
  });
  const remaining = syncQueue.find(item => item.status === 'failed' || item.status === 'error');
  return {
    ...state,
    receipts: state.receipts.map(row => retrying.has(row.id) && needsPhotoWrite(row)
      ? { ...row, _photoSyncAttempts: 0, syncStatus: 'queued' as const } : row),
    syncQueue, globalSyncStatus: remaining ? 'error' : 'queued', syncError: remaining?.error || '',
  };
}

type Delivery = {
  active: () => boolean;
  save?: (receipt: Receipt) => Promise<Receipt>;
  photo?: (receipt: Receipt) => Promise<PhotoResult>;
  mirror?: (receipt: Receipt) => Promise<Receipt>;
  archiveMirror?: (receipt: Receipt) => Promise<void>;
  acknowledge: (receipt: Receipt) => void;
};

// Both apps use the same three-stage journal. A partial retry must not repeat
// an acknowledged receipt RPC (version increment + server mirror enqueue).
export async function pushReceiptChange(
  item: SyncQueueItem, original: Receipt, delivery: Delivery,
): Promise<JournalOutcome | undefined> {
  const { active, save, photo, mirror, archiveMirror, acknowledge } = delivery;
  if (!active()) return;
  const prior = item.payload;
  const saved = prior?.cloudSaved && !!original.supabaseId && prior.supabaseId === original.supabaseId
    && prior.version === original.version && prior.updatedAt === original.updatedAt;
  let receipt: Receipt = { ...original, syncStatus: 'syncing' };
  if (save && !saved) {
    const cloud = await save(receipt);
    if (!active()) return;
    if (cloud.id !== original.id || (original.tripId && cloud.tripId !== original.tripId)
      || (original.supabaseId && original.supabaseId !== cloud.supabaseId)) {
      throw new Error('雲端回應同收據不符，未有上載相片。');
    }
    receipt = { ...receipt, ...cloud, notionPageId: original.notionPageId || cloud.notionPageId };
  }
  if (!active()) return;
  let failure: JournalOutcome | undefined;
  try {
    if (photo && needsPhotoWrite(receipt)) {
      const result = await photo(receipt);
      if (!active()) return;
      receipt = result.receipt;
      if (result.error) failure = { kind: result.retryable ? 'retryable-error' : 'terminal-error', error: result.error };
    }
    if (receipt.visibility === 'private' && archiveMirror) {
      if (original.notionPageId || prior?.archiveMirror) await archiveMirror(original);
      receipt = { ...receipt, notionPageId: undefined, notionFileUploadId: undefined,
        _photoBodyBlockAdded: false, _photoSyncedToNotion: false };
    } else if (receipt.visibility !== 'private' && mirror && !failure) {
      receipt = await mirror({ ...receipt, notionPageId: original.notionPageId });
    }
  } catch (error) {
    if (save && active()) acknowledge(receipt);
    throw error;
  }
  if (active()) acknowledge(receipt);
  return failure;
}

// A write can finish after an edit or delete. Carry only confirmed identity
// and CAS versions into the newer action, never stale receipt content.
export function applyReceiptAcknowledgement<S extends AppState>(
  state: S, item: SyncQueueItem, original: Receipt, receipt: Receipt, hasCloud: boolean,
  tombstoneKey: (receipt: Receipt) => string,
): S {
  const receiptKey = tombstoneKey(receipt);
  const existing = state.syncQueue?.find(job => job.type === 'receipt' && job.id === item.id);
  const newerJob = existing && existing.updatedAt !== item.updatedAt;
  return {
    ...state,
    receipts: state.receipts.map((candidate): Receipt => {
      if (!existing || candidate.id !== receipt.id || (candidate.tripId && receipt.tripId && candidate.tripId !== receipt.tripId)
        || (candidate.supabaseId && receipt.supabaseId && candidate.supabaseId !== receipt.supabaseId)) return candidate;
      const originalTime = Number(item.payload?.updatedAt || original.updatedAt || original.createdAt || 0);
      if (hasCloud && candidate.version && receipt.version && candidate.version > receipt.version) return candidate;
      const edited = newerJob || Number(candidate.updatedAt || candidate.createdAt || 0) > originalTime;
      if (edited) {
        const sameAttachment = candidate.photoThumb === original.photoThumb
          && candidate._photoChange?.kind === original._photoChange?.kind
          && candidate._photoChange?.expected === original._photoChange?.expected
          && candidate.supabasePhotoPath === original.supabasePhotoPath;
        const photoApplied = hasCloud && needsPhotoWrite(original) && !needsPhotoWrite(receipt);
        const pending = candidate._photoChange;
        const attachment = photoApplied && sameAttachment ? {
          _photoChange: undefined, supabasePhotoPath: receipt.supabasePhotoPath,
          _photoSyncedToSupabase: receipt._photoSyncedToSupabase, _photoSyncAttempts: 0,
          photoUrl: receipt.photoUrl, photoThumb: receipt.photoThumb,
        } : photoApplied && pending && !pending.conflict
          && pending.expected === (original._photoChange ? original._photoChange.expected : original.supabasePhotoPath || null)
          ? { _photoChange: { ...pending, expected: receipt.supabasePhotoPath || null } } : {};
        return {
          ...candidate, ...attachment,
          supabaseId: receipt.supabaseId || candidate.supabaseId,
          ownerId: receipt.ownerId || candidate.ownerId,
          notionPageId: receipt.notionPageId || candidate.notionPageId,
          sourceId: receipt.sourceId || candidate.sourceId,
          version: Math.max(receipt.version || 0, candidate.version || 0) || undefined,
          syncRevision: Math.max(receipt.syncRevision || 0, candidate.syncRevision || 0) || undefined,
          syncStatus: 'queued',
        };
      }
      const ledger = receipt.ledgerSyncStatus;
      const syncStatus = ledger === 'notion_failed' || ledger === 'conflict' || receipt._photoChange?.conflict ? 'failed'
        : (hasCloud && needsPhotoWrite(receipt)) || ledger === 'notion_pending' || ledger === 'queued' ? 'queued' : 'synced';
      return { ...candidate, ...receipt, syncStatus };
    }),
    syncQueue: state.syncQueue?.map(pending => {
      if (pending.type === 'receipt' && pending.id === item.id && pending.updatedAt === item.updatedAt
        && hasCloud && receipt.supabaseId) {
        return { ...pending, payload: { ...pending.payload, cloudSaved: true, supabaseId: receipt.supabaseId,
          version: receipt.version, updatedAt: receipt.updatedAt } };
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
    receiptTombstones: Object.fromEntries(Object.entries(state.receiptTombstones || {}).map(([key, tombstone]) => [key,
      tombstone.pending && key === receiptKey ? { ...tombstone,
        supabaseId: receipt.supabaseId || tombstone.supabaseId,
        version: Math.max(receipt.version || 0, tombstone.version),
        syncRevision: Math.max(receipt.syncRevision || 0, tombstone.syncRevision),
      } : tombstone,
    ])),
  };
}
