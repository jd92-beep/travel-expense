import { newMemberWeight } from './ledger-money';

type Person = { id: string; name: string; emoji: string; color: string };
type PeopleState = {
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

type Trip = { id: string; supabaseId?: string; sharing?: { role?: string } };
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

export function accountingSnapshots(trips: Trip[], rows: AccountingRow[], activeId?: string): Partial<PeopleState> {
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
export function mergeAccountingSnapshots<T extends PeopleState & { trips?: Trip[] }>(
  state: T, current: PeopleState & {
    autoSync: boolean;
    syncQueue?: { entityId: string; status: string; payload?: { guideParty?: boolean } }[];
  }, settings: Partial<PeopleState>,
  pendingSettings: boolean, localIsNewer: boolean,
): T {
  if (!settings.peopleByTripId) return state;
  const peopleByTripId = { ...state.peopleByTripId };
  const shareRatiosByTripId = { ...state.shareRatiosByTripId };
  let active: Partial<PeopleState> = {};
  for (const trip of state.trips || []) {
    const people = settings.peopleByTripId[trip.id];
    if (!people?.length || (pendingSettings && trip.id === current.activeTripId)) continue;
    const canEdit = trip.sharing?.role !== 'viewer' && trip.sharing?.role !== 'editor';
    if (canEdit && current.syncQueue?.some(q => q.entityId === trip.id && q.payload?.guideParty && q.status !== 'synced')) continue;
    if (canEdit && !current.autoSync && localIsNewer && (peopleByTripId[trip.id]?.length || trip.id === current.activeTripId)) continue;
    peopleByTripId[trip.id] = people;
    shareRatiosByTripId[trip.id] = settings.shareRatiosByTripId?.[trip.id] || {};
    if (trip.id === state.activeTripId) active = { persons: people, shareRatios: shareRatiosByTripId[trip.id] };
  }
  return { ...state, ...active, peopleByTripId, shareRatiosByTripId };
}
