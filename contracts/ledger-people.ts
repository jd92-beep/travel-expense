import { newMemberWeight } from './ledger-money';

export type Person = { id: string; name: string; emoji: string; color: string };
export type PeopleState = {
  activeTripId?: string;
  persons: Person[];
  shareRatios: Record<string, number>;
  peopleByTripId?: Record<string, Person[]>;
  shareRatiosByTripId?: Record<string, Record<string, number>>;
};

// Top-level people and ratios are the editable snapshot of ONE selected trip.
export function peopleForSwitch(state: PeopleState, target: string): Required<Omit<PeopleState, 'activeTripId'>> {
  const peopleByTripId = { ...state.peopleByTripId };
  const shareRatiosByTripId = { ...state.shareRatiosByTripId };
  if (state.activeTripId && state.persons?.length) {
    peopleByTripId[state.activeTripId] = state.persons;
    shareRatiosByTripId[state.activeTripId] = state.shareRatios || {};
  }
  const hasSnapshot = Object.keys(peopleByTripId).length > 0;
  const saved = peopleByTripId[target];
  return {
    persons: saved?.length ? saved : hasSnapshot
      ? [{ id: 'p_boss', name: 'User 1', emoji: '👦', color: '#CC2929' }]
      : state.persons,
    shareRatios: shareRatiosByTripId[target] || (hasSnapshot ? {} : state.shareRatios),
    peopleByTripId, shareRatiosByTripId,
  };
}

export type PartyTrip = { archived?: boolean; id: string; supabaseId?: string; sharing?: { role?: string } };
type AccountingRow = {
  trip_id: string; person_id: string; name: string; emoji: string | null;
  color: string | null; share_ratio: number | null; archived: boolean | null;
};

// Persist the same default implied by the settlement calculation. Converting
// a missing weight to 1 on push would turn (50,50,missing) into (50,50,1).
export function resolvedWeights(people: Person[], source: Record<string, number> = {}): Record<string, number> {
  const missing = newMemberWeight(people.map(p => Number(source[p.id])));
  return Object.fromEntries(people.map(p => {
    const weight = source[p.id];
    return [p.id, weight != null && Number.isFinite(Number(weight)) && weight >= 0 ? Number(weight) : missing];
  }));
}

export function accountingSnapshots(trips: PartyTrip[], rows: AccountingRow[], activeId?: string): Partial<PeopleState> {
  const byCloudId = new Map(trips.filter(t => t.supabaseId).map(t => [t.supabaseId, t.id]));
  const peopleByTripId: Record<string, Person[]> = Object.create(null);
  const shareRatiosByTripId: Record<string, Record<string, number>> = Object.create(null);
  for (const r of rows) {
    const id = byCloudId.get(r.trip_id);
    if (!id || r.archived || !r.person_id) continue;
    (peopleByTripId[id] ||= []).push({ id: r.person_id, name: r.name, emoji: r.emoji || '👤', color: r.color || '#1E4D6B' });
    const ratios = shareRatiosByTripId[id] ||= Object.create(null);
    if (r.share_ratio != null) ratios[r.person_id] = Number(r.share_ratio);
  }
  const ids = Object.keys(peopleByTripId);
  if (!ids.length) return {};
  for (const id of ids) shareRatiosByTripId[id] = resolvedWeights(peopleByTripId[id], shareRatiosByTripId[id]);
  return {
    peopleByTripId, shareRatiosByTripId,
    ...(activeId && peopleByTripId[activeId]
      ? { persons: peopleByTripId[activeId], shareRatios: shareRatiosByTripId[activeId] }
      : {}),
  };
}

// Shared accounting data may change independently of the current user's
// profile timestamp. Never use one trip's participants for another trip.
export function mergeAccountingSnapshots<T extends PeopleState & { trips?: PartyTrip[] }>(
  state: T, current: PeopleState & {
    autoSync: boolean;
    syncQueue?: Array<{ entityId: string; status: string; payload?: { guideParty?: boolean; party?: PartyDelta; tripId?: string } }>;
  }, settings: Partial<PeopleState>,
  pendingSettings: boolean, localIsNewer: boolean,
): T {
  if (!settings.peopleByTripId) return state;
  const peopleByTripId = { ...state.peopleByTripId };
  const shareRatiosByTripId = { ...state.shareRatiosByTripId };
  let active: Partial<PeopleState> = {};
  for (const trip of state.trips || []) {
    const people = settings.peopleByTripId[trip.id];
    if (!people?.length) continue;
    const canEdit = trip.sharing?.role !== 'viewer' && trip.sharing?.role !== 'editor';
    if (canEdit && current.syncQueue?.some(q => q.entityId === trip.id && q.payload?.guideParty && q.status !== 'synced')) continue;
    const delta = canEdit && current.syncQueue?.find(q => q.payload?.tripId === trip.id && q.payload?.party && q.status !== 'synced')?.payload?.party;
    if (delta && (!delta.cloudId || delta.cloudId === trip.supabaseId)) {
      const before = partyForTrip(current, trip.id);
      if (before) {
        const merged = overlayPendingPeople(before, { persons: people, shareRatios: settings.shareRatiosByTripId?.[trip.id] || {} }, delta);
        peopleByTripId[trip.id] = merged.persons;
        shareRatiosByTripId[trip.id] = merged.shareRatios;
        if (trip.id === state.activeTripId) active = merged;
      }
      continue;
    }
    if (canEdit && pendingSettings && trip.id === current.activeTripId) continue;
    if (canEdit && !current.autoSync && localIsNewer && (peopleByTripId[trip.id]?.length || trip.id === current.activeTripId)) continue;
    peopleByTripId[trip.id] = people;
    shareRatiosByTripId[trip.id] = settings.shareRatiosByTripId?.[trip.id] || {};
    if (trip.id === state.activeTripId) active = { persons: people, shareRatios: shareRatiosByTripId[trip.id] };
  }
  return { ...state, ...active, peopleByTripId, shareRatiosByTripId };
}

type Party = Pick<PeopleState, 'persons' | 'shareRatios'>;
export type PartyDelta = { cloudId?: string; changed: string[]; removed: string[] };
type PartyChange = {
  entityId: string; type: string; status: string; updatedAt: number; createdAt: number;
  payload?: { party?: PartyDelta; tripId?: string };
};
export type PartyLedger = PeopleState & {
  trips?: PartyTrip[]; syncQueue?: PartyChange[]; settingsUpdatedAt?: number;
};

export function partyForTrip(state: PeopleState, id: string): Party | undefined {
  if (!id) return;
  if (state.activeTripId === id) return { persons: state.persons, shareRatios: state.shareRatios };
  const persons = state.peopleByTripId?.[id];
  if (persons?.length) return { persons, shareRatios: state.shareRatiosByTripId?.[id] || {} };
}

// Never diff two different trips' people. Pure so the same merge can handle
// a name edit, a ratio adjustment, or an invitation completed after switching.
export function withPartyEdit<S extends PartyLedger>(state: S, id: string, next: Party, now: number, cloud: boolean): S {
  const trip = state.trips?.find(t => t.id === id);
  const before = partyForTrip(state, id);
  if (!before || !next.persons.length || trip?.archived || trip?.sharing?.role === 'viewer' || trip?.sharing?.role === 'editor') return state;
  const snapshot = {
    ...state, ...(state.activeTripId === id && next),
    peopleByTripId: { ...state.peopleByTripId, [id]: next.persons },
    shareRatiosByTripId: { ...state.shareRatiosByTripId, [id]: next.shareRatios },
    settingsUpdatedAt: now,
  };
  if (!cloud || !trip) return snapshot;
  const key = 'party:' + id;
  const existing = state.syncQueue?.find(q => q.type === 'settings' && q.entityId === key && q.status !== 'synced');
  const previous = new Map(before.persons.map(person => [person.id, person]));
  const oldWeights = resolvedWeights(before.persons, before.shareRatios);
  const nextWeights = resolvedWeights(next.persons, next.shareRatios);
  const changed = new Set(existing?.payload?.party?.changed);
  const removed = new Set(existing?.payload?.party?.removed);
  let dirty = false;
  for (const p of next.persons) {
    const prev = previous.get(p.id);
    previous.delete(p.id);
    if (prev && prev.name === p.name && prev.color === p.color && prev.emoji === p.emoji
      && oldWeights[p.id] === nextWeights[p.id]) continue;
    changed.add(p.id);
    removed.delete(p.id);
    dirty = true;
  }
  for (const removedId of previous.keys()) {
    changed.delete(removedId);
    removed.add(removedId);
    dirty = true;
  }
  if (!dirty) return snapshot;
  // Different revision from a still-running request, including same-ms edits.
  const updatedAt = Math.max(now, (existing?.updatedAt || 0) + 1);
  const change = {
    type: 'settings', op: 'upsert', id: 'sync_' + key + '_' + updatedAt, entityId: key,
    status: 'queued', attempts: 0, createdAt: existing?.createdAt || updatedAt, updatedAt,
    payload: { tripId: id, updatedAt, party: { cloudId: existing?.payload?.party?.cloudId || trip.supabaseId, changed: [...changed], removed: [...removed] } },
  };
  return { ...snapshot, syncQueue: [...(state.syncQueue || []).filter(q => q.type !== 'settings' || q.entityId !== key), change] };
}

// Keep unrelated additions on the server. A profile refresh, trip switch or
// stale local list must never imply "archive everyone else".
function overlayPendingPeople(local: Party, remote: Party, delta: PartyDelta): Party {
  const changed = new Set(delta.changed), removed = new Set(delta.removed);
  const localById = new Map(local.persons.map(p => [p.id, p]));
  const merged = new Map<string, Person>();
  for (const person of remote.persons) {
    if (removed.has(person.id)) continue;
    merged.set(person.id, changed.has(person.id) ? localById.get(person.id) || person : person);
  }
  for (const p of local.persons) if (changed.has(p.id) && !removed.has(p.id)) merged.set(p.id, p);
  const persons = [...merged.values()];
  const weights = resolvedWeights(local.persons, local.shareRatios);
  return {
    persons,
    shareRatios: Object.fromEntries(persons.map(p =>
      [p.id, changed.has(p.id) ? weights[p.id] : remote.shareRatios[p.id]])),
  };
}

export function pendingPartyWrite(state: PartyLedger, item: PartyChange) {
  const { tripId, party } = item.payload || {};
  const trip = state.trips?.find(t => t.id === tripId);
  const local = trip && partyForTrip(state, trip.id);
  if (!trip || !local || !party || item.entityId !== 'party:' + trip.id) throw new Error('搵唔到原本旅程嘅分帳名單。');
  if (trip.archived || (party.cloudId && party.cloudId !== trip.supabaseId)) throw new Error('原本旅程已封存或連結已更改。');
  if (trip.sharing && !['admin', 'owner'].includes(trip.sharing.role || '')) throw new Error('分帳名單存取權已變更。');
  if (!trip.supabaseId) throw new Error('旅程未連接雲端，分帳名單等待同步。');
  const changed = new Set(party.changed);
  const active = new Set(local.persons.map(p => p.id));
  const removed = party.removed.filter(id => id && !active.has(id));
  return {
    trip, removed,
    unchanged: local.persons.filter(p => !changed.has(p.id)),
    persons: local.persons.filter(p => changed.has(p.id)),
    shareRatios: resolvedWeights(local.persons, local.shareRatios),
  };
}
