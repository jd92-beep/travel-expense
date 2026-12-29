import { currencyOfTrip } from './trip-currency';
import { peopleForSwitch } from './ledger-people';

type Trip = Parameters<typeof currencyOfTrip>[0] & {
  id: string; name: string; startDate: string; endDate: string; archived?: boolean;
  budget?: number; itinerary?: unknown[];
};

// Apply all editable mirrors as a unit, whether the switch came from a tab,
// remote settings or an invitation. Selecting a trip is not a trip edit.
export function switchTrip<T extends Trip>(
  state: Parameters<typeof peopleForSwitch>[0] & { trips?: T[]; tripCurrency?: string },
  tripId: string,
) {
  const target = state.trips?.find(t => t.id === tripId && !t.archived);
  if (!target) return null;
  return {
    activeTripId: tripId,
    trips: (state.trips || []).map(item => ({ ...item, active: item.id === tripId && !item.archived })),
    tripName: target.name,
    budget: Number.isFinite(Number(target.budget)) ? Number(target.budget) : 0,
    tripCurrency: currencyOfTrip(target, state.tripCurrency),
    customItinerary: (target.itinerary || []) as NonNullable<T['itinerary']>,
    tripDateRange: { start: target.startDate, end: target.endDate },
    ...peopleForSwitch(state, tripId),
  };
}

type FreshTrip = Trip & { sourceId?: string; updatedAt: number };
type QueueRecord = { type: string; entityId: string };

// Use the newest state, not a snapshot captured before the trip editor or
// AI request opened. A fresh ID cannot supersede another trip's pending work.
export function insertTrip<T extends FreshTrip, Q extends QueueRecord>(
  state: Parameters<typeof peopleForSwitch>[0] & { trips?: T[]; tripCurrency?: string; syncQueue?: Q[] },
  trip: T,
  options: { guideParty?: boolean } = {},
) {
  const id = trip.id;
  if (!id || state.trips?.some(t => t.id === id) || state.syncQueue?.some(q => q.type === 'trip' && q.entityId === id)) return null;
  const selected = switchTrip({ ...state, trips: [...(state.trips || []), trip] }, id);
  if (!selected) return null;
  const now = trip.updatedAt;
  const item = {
    id: 'sync_' + id + '_' + now, type: 'trip', entityId: id, op: 'create',
    status: 'queued', attempts: 0, createdAt: now, updatedAt: now,
    payload: { ...options, tripId: id, sourceId: trip.sourceId || 'trip_' + id, updatedAt: now },
  } as const;
  return {
    ...selected,
    settingsUpdatedAt: now,
    syncQueue: [...(state.syncQueue || []), item],
  };
}
