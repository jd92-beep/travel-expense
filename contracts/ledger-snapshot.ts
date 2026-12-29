// LocalStorage, IndexedDB and support exports must never persist bearer capabilities.
type Snapshot = {
  syncPurgedTripCount?: number;
  syncPurgedTripNames?: string[];
  trips?: Array<{ sharing?: { invites?: Array<{ token?: string }> } }>;
  receipts?: Array<{ photoUrl?: string }>;
};

export function isSignedStorageUrl(url?: string): boolean {
  return typeof url === 'string' && /^https?:\/\/[^/]+\/storage\/v1\/object\/sign\//i.test(url.trim());
}

type LegacySecretFields = {
  notionToken?: unknown;
  apiKey?: unknown;
  googleKey?: unknown;
  zaiKey?: unknown;
  minimaxKey?: unknown;
  openrouterKey?: unknown;
  kimiKey?: unknown;
  kimiProxy?: unknown;
  credentialSession?: unknown;
  credentialSessionExpiresAt?: unknown;
};

export function stripSensitiveState<T extends Snapshot>(state: T): T {
  const {
    notionToken: _notionToken,
    apiKey: _apiKey,
    googleKey: _googleKey,
    zaiKey: _zaiKey,
    minimaxKey: _minimaxKey,
    openrouterKey: _openrouterKey,
    kimiKey: _kimiKey,
    kimiProxy: _kimiProxy,
    credentialSession: _credentialSession,
    credentialSessionExpiresAt: _credentialSessionExpiresAt,
    syncPurgedTripCount: _syncPurgedTripCount,
    syncPurgedTripNames: _syncPurgedTripNames,
    ...safeState
  } = state as T & LegacySecretFields;
  // Sharing invite tokens grant trip access, so keep them out of every durable snapshot.
  const sanitized = safeState as T & Snapshot;
  if (Array.isArray(sanitized.trips)) {
    sanitized.trips = sanitized.trips.map((trip) => {
      const sharing = trip.sharing;
      if (!Array.isArray(sharing?.invites) || !sharing.invites.length) return trip;
      return { ...trip, sharing: { ...sharing, invites: sharing.invites.map(({ token: _token, ...rest }) => rest) } };
    });
  }
  // Signed photo URLs are short-lived bearer capabilities. Keep them in memory only;
  // the account-bound cloud pull renews access from supabasePhotoPath after reload.
  if (Array.isArray(sanitized.receipts)) {
    sanitized.receipts = sanitized.receipts.map((receipt) => {
      if (!isSignedStorageUrl(receipt.photoUrl)) return receipt;
      const { photoUrl: _photoUrl, ...rest } = receipt;
      return rest;
    });
  }
  return sanitized as T;
}
