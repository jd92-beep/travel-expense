// A personal notebook may contain multiple shared trips. Never infer identity
// from a receipt date, the first trip, or an untrusted mirror's JSON.
type Scope = {
  personalNotionConnected?: boolean;
  activeTripId?: string;
  trips?: Array<{ id: string; archived?: boolean }>;
};

export function personalDatabase(value: unknown, sharedDefault: string): string {
  const db = typeof value === 'string' ? value.trim() : '';
  const canonical = (id: string) => id.replace(/-/g, '').toLowerCase();
  return canonical(db) === canonical(sharedDefault) ? '' : db;
}

// Older connected ledgers stored the personal database on the selected
// trip, leaving the app-level field set to the shared template. Never choose
// the template or an unrelated journey just because it appears first.
export function connectedDatabase(
  state: Scope & { notionDb?: string }, selected: { id: string; notionDb?: string }, sharedDefault: string,
): string {
  return personalDatabase(state.notionDb, sharedDefault)
    || (state.personalNotionConnected === true && selected.id === state.activeTripId
      ? personalDatabase(selected.notionDb, sharedDefault) : '');
}

// An explicit queued archive may update the archived trip's own row. The
// ordinary read/backup scope below never permits an archived selection.
export function personalTripWrite(state: Scope, databaseId: string, sharedDefault: string, id: string): string | undefined {
  if (!state.personalNotionConnected) return undefined;
  if (id !== state.activeTripId || !id || id === 'default' || id === 'trip_default'
    || !personalDatabase(databaseId, sharedDefault) || !state.trips?.some(trip => trip.id === id)) {
    throw new Error('只可同步現有旅程到已連接嘅個人 Notion。');
  }
  return id;
}

export function personalMirrorTrip(state: Scope, databaseId: string, sharedDefault: string): string | undefined {
  if (!state.personalNotionConnected) return undefined;
  const id = state.activeTripId;
  if (!personalDatabase(databaseId, sharedDefault) || !id || id === 'default' || id === 'trip_default'
    || !state.trips?.some(trip => trip.id === id && !trip.archived)) return '';
  return id;
}

type MirrorPage<T> = { results?: T[]; has_more?: boolean; next_cursor?: string | null };

export async function* mirrorPages<T>(
  fetch: (cursor?: string) => Promise<MirrorPage<T>>,
): AsyncGenerator<T[]> {
  const visited = new Set<string>();
  let cursor: string | undefined;
  for (let i = 0; i < 200; i += 1) {
    const page = await fetch(cursor);
    if (!Array.isArray(page.results)) throw new Error('Notion pull incomplete: invalid page');
    yield page.results;
    if (!page.has_more) return;
    if (!page.next_cursor || visited.has(page.next_cursor)) throw new Error('Notion pull incomplete: invalid cursor');
    cursor = page.next_cursor;
    visited.add(cursor);
  }
  throw new Error('Notion pull incomplete: page limit exceeded');
}

// RLS and versioned cloud writes are authoritative. A stale personal mirror
// cannot grant access, restore old permissions or replace a newer cloud entry.
export function mergeMirrorRows<T extends { id: string; supabaseId?: string }, R extends {
  id: string; sourceId?: string; tripId?: string; supabaseId?: string;
}>(
  cloud: { trips: T[]; receipts: R[] },
  mirror: { trips: T[]; receipts: R[] },
  local: { trips?: T[]; receipts: R[] },
  cloudAccount: boolean,
): { trips: T[]; receipts: R[] } {
  if (!cloudAccount) return mirror;
  const known = new Set([...(local.trips || []), ...cloud.trips].map(trip => trip.id));
  const linked = new Set([...(local.trips || []), ...cloud.trips].filter(trip => trip.supabaseId).map(trip => trip.id));
  const key = (row: R) => JSON.stringify([row.tripId, row.sourceId || row.id]);
  const canonical = new Set([...cloud.receipts, ...local.receipts.filter(row => row.supabaseId)].map(key));
  return {
    trips: [...cloud.trips, ...mirror.trips.filter(trip => !linked.has(trip.id) && !trip.supabaseId)],
    receipts: [...cloud.receipts, ...mirror.receipts.filter(row => !!row.tripId && known.has(row.tripId) && !canonical.has(key(row)))],
  };
}
