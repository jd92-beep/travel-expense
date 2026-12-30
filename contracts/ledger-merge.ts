// Both clients consume the same Supabase rows, Notion mirror rows and local drafts.
// Stamping and tombstone policy remain client callbacks, not storage dependencies.
type Receipt = {
  id: string;
  tripId?: string;
  sourceId?: string;
  supabaseId?: string;
  notionPageId?: string;
  version?: number;
  createdAt?: number;
  updatedAt?: number;
  _photoChange?: import('./ledger-types').Receipt['_photoChange'];
  photoThumb?: string;
  photoUrl?: string;
  supabasePhotoPath?: string;
  _photoSyncedToSupabase?: boolean;
  syncStatus?: string;
};

export function rawReceiptSourceId(value: unknown, tripId?: string): string {
  const text = String(value || '').trim();
  const tripPrefix = tripId ? `${tripId}::` : '';
  if (tripPrefix && text.startsWith(tripPrefix)) return text.slice(tripPrefix.length);
  const scopedIdx = text.indexOf('::');
  return scopedIdx >= 0 ? text.slice(scopedIdx + 2) : text;
}

function receiptTripSourceKey(receipt: Pick<Receipt, 'id' | 'sourceId' | 'tripId'>): string {
  const sourceId = rawReceiptSourceId(receipt.sourceId || receipt.id, receipt.tripId);
  return receipt.tripId && sourceId ? `${receipt.tripId}::${sourceId}` : '';
}

function receiptUpdatedAt(receipt: Receipt) {
  return Number(receipt.updatedAt || receipt.createdAt || 0);
}

export function mergeLedgerReceipts<R extends Receipt>(
  state: { receipts: R[]; deletedTripIds?: string[]; syncQueue?: Array<{ type: string; status: string; entityId: string; payload?: unknown }> },
  pulledReceipts: R[],
  stamp: (receipt: R) => R,
  isDeleted: (receipt: R) => boolean,
): R[] {
  const deletedTrips = new Set(state.deletedTripIds || []);
  const byId = new Map(state.receipts.map((receipt) => [receipt.id, receipt]));
  // The queue holds references, not draft content. Never overwrite an unacknowledged
  // edit on pull, including the pull immediately following a 40001 or network failure.
  const pending = new Set((state.syncQueue || [])
    .filter((item) => item.type === 'receipt' && item.status !== 'synced' && !(item.payload as { cloudSaved?: boolean } | undefined)?.cloudSaved)
    .map((item) => item.entityId));
  const idBySupabaseId = new Map(
    state.receipts
      .filter((receipt) => receipt.supabaseId)
      .map((receipt) => [receipt.supabaseId as string, receipt.id]),
  );
  const idByPageId = new Map(
    state.receipts
      .filter((receipt) => receipt.notionPageId)
      .map((receipt) => [receipt.notionPageId as string, receipt.id]),
  );
  const idByTripSource = new Map(
    state.receipts
      .map((receipt) => [receiptTripSourceKey(receipt), receipt.id] as const)
      .filter(([key]) => key),
  );
  // Legacy Notion rows may not have a tripId. Raw SourceID matching is only safe when the candidate
  // is unique and unscoped; canonical identity is always (TripID, SourceID).
  const rawKeyOf = (r: Pick<Receipt, 'id' | 'sourceId' | 'tripId'>) => rawReceiptSourceId(r.sourceId || r.id, r.tripId);
  const idsByRawSource = new Map<string, string[]>();
  const indexRawSource = (key: string, id: string) => {
    if (!key) return;
    const ids = idsByRawSource.get(key) || [];
    if (!ids.includes(id)) idsByRawSource.set(key, [...ids, id]);
  };
  for (const receipt of state.receipts) indexRawSource(rawKeyOf(receipt), receipt.id);
  for (const remoteReceipt of pulledReceipts) {
    if ((remoteReceipt.tripId && deletedTrips.has(remoteReceipt.tripId)) || isDeleted(remoteReceipt)) continue;
    const tripSourceKey = receiptTripSourceKey(remoteReceipt);
    const rawSourceKey = rawKeyOf(remoteReceipt);
    const rawCandidates = rawSourceKey ? idsByRawSource.get(rawSourceKey) || [] : [];
    const legacyCandidates = remoteReceipt.tripId
      ? rawCandidates.filter((id) => !byId.get(id)?.tripId)
      : rawCandidates;
    const uniqueLegacyId = legacyCandidates.length === 1 ? legacyCandidates[0] : undefined;
    // Notion uses SourceID as its local ID. The same SourceID can exist in two
    // trips; a plain ID collision must not overwrite the first trip's record.
    const sameId = byId.get(remoteReceipt.id);
    const compatible = (candidate?: Receipt) => candidate
      && (!remoteReceipt.tripId || !candidate.tripId || candidate.tripId === remoteReceipt.tripId)
      && (!remoteReceipt.sourceId || !candidate.sourceId || rawKeyOf(candidate) === rawSourceKey);
    const cachedId = remoteReceipt.notionPageId && idByPageId.get(remoteReceipt.notionPageId);
    // Page IDs are not stable account identifiers. Never let a stale cache
    // beat a canonical (trip, source) match, or link two different trips.
    const matchedId = (remoteReceipt.supabaseId ? idBySupabaseId.get(remoteReceipt.supabaseId) : undefined)
      || idByTripSource.get(tripSourceKey)
      || (cachedId && compatible(byId.get(cachedId)) ? cachedId : undefined)
      || (compatible(sameId) ? remoteReceipt.id : uniqueLegacyId);
    const localReceipt = matchedId ? byId.get(matchedId) : undefined;
    if (!localReceipt) {
      let id = sameId ? tripSourceKey || 'remote_' + remoteReceipt.id : remoteReceipt.id;
      while (byId.has(id)) id = 'remote_' + id;
      byId.set(id, stamp({ ...remoteReceipt, id, syncStatus: remoteReceipt.syncStatus || 'synced' }));
      if (remoteReceipt.supabaseId) idBySupabaseId.set(remoteReceipt.supabaseId, id);
      if (remoteReceipt.notionPageId) idByPageId.set(remoteReceipt.notionPageId, id);
      if (tripSourceKey) idByTripSource.set(tripSourceKey, id);
      indexRawSource(rawSourceKey, id);
      continue;
    }
    const localUpdated = receiptUpdatedAt(localReceipt);
    const remoteUpdated = receiptUpdatedAt(remoteReceipt);
    const pendingPhoto = !!localReceipt._photoChange || (!!localReceipt.photoThumb && !localReceipt._photoSyncedToSupabase)
      || (localReceipt._photoSyncedToSupabase === false && !localReceipt.supabasePhotoPath && !localReceipt.photoUrl);
    const olderVersion = !!(remoteReceipt.supabaseId && remoteReceipt.supabaseId === localReceipt.supabaseId
      && remoteReceipt.version && localReceipt.version && remoteReceipt.version < localReceipt.version);
    const changedPath = !!remoteReceipt.supabasePhotoPath && remoteReceipt.supabasePhotoPath !== localReceipt.supabasePhotoPath;
    // A thumbnail belongs to a specific object, not the lifetime of a receipt.
    // Keep offline changes (including removal) and never infer a missing
    // attachment from a partial mirror row or an older ledger version.
    const photo = pendingPhoto || olderVersion ? {
      _photoChange: localReceipt._photoChange,
      photoThumb: localReceipt.photoThumb,
      photoUrl: localReceipt.photoUrl,
      supabasePhotoPath: localReceipt.supabasePhotoPath,
      _photoSyncedToSupabase: pendingPhoto ? false : localReceipt._photoSyncedToSupabase,
    } : {
      photoThumb: changedPath ? remoteReceipt.photoThumb : localReceipt.photoThumb || remoteReceipt.photoThumb,
      photoUrl: changedPath ? remoteReceipt.photoUrl : remoteReceipt.photoUrl || localReceipt.photoUrl,
      supabasePhotoPath: remoteReceipt.supabasePhotoPath || localReceipt.supabasePhotoPath,
      _photoSyncedToSupabase: changedPath || remoteReceipt._photoSyncedToSupabase || localReceipt._photoSyncedToSupabase,
    };
    if (remoteUpdated > localUpdated && !olderVersion && !pending.has(localReceipt.id)) {
      byId.set(localReceipt.id, stamp({
        ...localReceipt,
        ...remoteReceipt,
        id: localReceipt.id, tripId: remoteReceipt.tripId || localReceipt.tripId,
        // A newer Notion mirror row has no Supabase identity; retain the canonical link.
        supabaseId: remoteReceipt.supabaseId || localReceipt.supabaseId,
        notionPageId: remoteReceipt.notionPageId || localReceipt.notionPageId,
        sourceId: remoteReceipt.sourceId || localReceipt.sourceId,
        ...photo,
        syncStatus: remoteReceipt.syncStatus || 'synced',
      }));
    } else {
      // Identity and rotating signed URLs can arrive with an equal/older timestamp.
      // Adopt these links without replacing newer local content or its pending status.
      byId.set(localReceipt.id, {
        ...localReceipt,
        supabaseId: remoteReceipt.supabaseId || localReceipt.supabaseId,
        notionPageId: remoteReceipt.notionPageId || localReceipt.notionPageId,
        sourceId: remoteReceipt.sourceId || localReceipt.sourceId,
        ...photo,
      });
    }
    if (remoteReceipt.supabaseId) idBySupabaseId.set(remoteReceipt.supabaseId, localReceipt.id);
    if (remoteReceipt.notionPageId) idByPageId.set(remoteReceipt.notionPageId, localReceipt.id);
    if (tripSourceKey) idByTripSource.set(tripSourceKey, localReceipt.id);
    indexRawSource(rawSourceKey, localReceipt.id);
  }
  return [...byId.values()];
}
