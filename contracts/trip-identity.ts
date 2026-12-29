// Legacy IDs are scoped to an owner, not globally unique. Two hosts may share
// trips called "trip_1" with the same account, even after one access grant ends.
type CloudTrip = {
  id: string;
  owner_id?: string | null;
  legacy_source_id?: string | null;
  app_metadata?: unknown;
};
type LocalTrip = { id: string; supabaseId?: string };

function identity(row: CloudTrip): string {
  const hint = (row.app_metadata as { localTripId?: unknown } | null)?.localTripId;
  const proposed = (typeof hint === 'string' ? hint.trim() : '') || row.legacy_source_id || '';
  return proposed && !['__proto__', 'prototype', 'constructor'].includes(proposed) && !proposed.includes('::')
    ? proposed : 'supabase_' + row.id;
}

export function resolveTripIdentities(rows: CloudTrip[], existing: LocalTrip[], userId: string): Map<string, string> {
  const byCloud = new Map(existing.filter(t => t.supabaseId).map(t => [t.supabaseId, t.id]));
  const reserved = new Set(existing.map(t => t.id));
  const unlinked = new Set(existing.filter(t => !t.supabaseId).map(t => t.id));
  const result = new Map<string, string>();
  // Own trips can link to a legacy unlinked local ledger. A new guest trip
  // must never inherit that ledger's drafts or an old host's cached receipts.
  for (const row of [...rows].sort((a, b) =>
    Number(b.owner_id === userId) - Number(a.owner_id === userId) || a.id.localeCompare(b.id))) {
    const known = byCloud.get(row.id);
    let id = known || identity(row);
    if (!known && reserved.has(id) && !(row.owner_id === userId && unlinked.has(id))) {
      id = 'supabase_' + row.id;
      while (reserved.has(id)) id = '_' + id;
    }
    result.set(row.id, id);
    unlinked.delete(id);
    reserved.add(id);
  }
  return result;
}
