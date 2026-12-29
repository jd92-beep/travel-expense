import { activeTrip, scopedReceiptsForTrip } from '../domain/trip/normalize';
import { bakeItineraryOverrides, downloadJson, getItinerary } from './domain';
import { stripPortableBackupState } from './storage';
import type { AppState } from './types';

// The emergency action and Settings export the same active-trip-only file.
// Read from memory, not the possibly stale copy that just failed to save.
export function downloadCurrentTrip(state: AppState) {
  const currentTrip = activeTrip(state);
  const itinerary = bakeItineraryOverrides(state) || getItinerary(state);
  const safe = stripPortableBackupState({
    ...state, activeTripId: currentTrip.id, trips: [{ ...currentTrip, itinerary }],
    customItinerary: itinerary, receipts: scopedReceiptsForTrip(state, currentTrip),
  });
  downloadJson(currentTrip.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').slice(0, 70) + '-backup.json', safe);
}
