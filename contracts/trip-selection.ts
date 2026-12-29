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
