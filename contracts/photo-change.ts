import type { Receipt } from './ledger-types';

export function hasCloudPhoto(receipt: Receipt) {
  return !!(receipt.supabasePhotoPath || receipt._photoChange?.expected
    || (receipt.supabaseId && (receipt._photoSyncedToSupabase || receipt.photoUrl)));
}

export function changePhoto(receipt: Receipt, thumb?: string): Receipt {
  const expected = receipt._photoChange ? receipt._photoChange.expected : receipt.supabasePhotoPath || null;
  // A legacy "synced" flag is not permission to delete an unknown file.
  // With no previous path the writer must ask if it observes a cloud link.
  const change = thumb || hasCloudPhoto(receipt) || receipt._photoChange
    ? { kind: thumb ? 'replace' as const : 'unlink' as const, expected, conflict: receipt._photoChange?.conflict }
    : undefined;
  return {
    ...receipt,
    photoThumb: thumb || '', photoUrl: '', supabasePhotoPath: undefined,
    _photoChange: change, _photoSyncedToSupabase: change ? false : undefined, _photoSyncAttempts: 0,
    _photoSyncedToNotion: false, _photoBodyBlockAdded: false, notionFileUploadId: undefined,
  };
}

export function resolvePhotoChange(receipt: Receipt, choice: 'mine' | 'cloud'): Receipt {
  const action = receipt._photoChange;
  if (!action?.conflict) return receipt;
  const path = action.conflict.current;
  if (choice === 'mine') return {
    ...receipt,
    _photoChange: { ...action, expected: path, conflict: undefined },
    _photoSyncAttempts: 0,
  };
  return {
    ...receipt,
    photoThumb: '', photoUrl: '', supabasePhotoPath: path || undefined,
    _photoChange: undefined, _photoSyncedToSupabase: path ? true : undefined, _photoSyncAttempts: 0,
    _photoSyncedToNotion: false, _photoBodyBlockAdded: false, notionFileUploadId: undefined,
  };
}

export function needsPhotoWrite(receipt: Receipt) {
  return !!receipt._photoChange || (!!receipt.photoThumb && !receipt._photoSyncedToSupabase);
}

// Only confirmed full metadata may retire a previously known cloud object.
// Older clients with a flag but no path keep their legacy repair behavior.
export function reconcilePhotoRemovals<R extends Receipt>(local: R[], remote: Receipt[]): R[] {
  const server = new Map<string, Receipt | null>();
  for (const row of remote) {
    if (row.supabaseId) server.set(row.supabaseId, server.has(row.supabaseId) ? null : row);
  }
  return local.map(receipt => {
    const current = receipt.supabaseId && server.get(receipt.supabaseId);
    if (!current || current.deletedAt || receipt.deletedAt || current.supabasePhotoPath
      || !current.ownerId || current.ownerId !== receipt.ownerId || !current.tripId || current.tripId !== receipt.tripId
      || receipt._photoSyncedToSupabase === false
      || (receipt.version && (!current.version || current.version < receipt.version))
      || !receipt.supabasePhotoPath || needsPhotoWrite(receipt)) return receipt;
    return {
      ...receipt,
      photoThumb: undefined, photoUrl: undefined, supabasePhotoPath: undefined,
      _photoSyncedToSupabase: undefined, _photoSyncAttempts: 0,
    };
  });
}
