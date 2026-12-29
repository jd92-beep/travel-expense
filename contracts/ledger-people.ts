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
