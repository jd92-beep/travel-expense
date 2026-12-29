import { tripEditKey } from './trip-currency';
import { isVersionConflictError } from './ledger-recovery';
import type { TripChange, TripLibrary } from './trip-lifecycle';
import type { ManagerTrip } from './trip-management';
import type { PeopleState } from './ledger-people';
import { insertTrip, switchTrip } from './trip-selection';

type ReviewTrip = ManagerTrip & { createdAt: number };
type ReviewState = TripLibrary & PeopleState & { itineraryOverrides?: unknown; tripUpdateModel?: string; settingsUpdatedAt?: number };

function unresolved(q: TripChange) {
  return q.status === 'failed' || q.status === 'error' || q.attempts >= 3 || isVersionConflictError(q.error);
}

export function reviewBlock(state: TripLibrary, trip: ManagerTrip): string {
  if (trip.archived) return '旅程已封存，請先還原。';
  if (trip.sharing?.role === 'viewer') return '你只可以查看呢個旅程。';
  if (state.syncQueue?.some(q => q.type === 'trip' && q.entityId === trip.id && unresolved(q))) {
    return '有未解決嘅旅程同步問題，請先檢查同步中心。';
  }
  return '';
}

// Include legacy edits made without a version bump. This key is strictly
// in memory: it can contain itinerary details and must not go into telemetry.
export function reviewKey(state: ReviewState, trip: ManagerTrip) {
  return JSON.stringify([
    state.activeTripId, tripEditKey(trip), trip.sourceId, trip.notionPageId, trip.notionDb, trip.itinerary,
    state.itineraryOverrides, state.tripAccessRevision, state.tripUpdateModel, reviewBlock(state, trip),
  ]);
}

// A preview is not a TripProfile replacement. Account, sharing and ledger
// metadata come from the CURRENT record, never from generated text. A new
// trip must have a fresh local id and its own (initially empty) party.
export function applyReview<T extends ReviewTrip, S extends ReviewState & { trips?: T[] }>(
  state: S, current: T, base: string, draft: T, timestamp: number, linkedPage?: string,
): S {
  if (reviewKey(state, current) !== base || reviewBlock(state, current) || !draft.id ||
      (state.activeTripId && state.activeTripId !== current.id)) return state;
  const trips: T[] = state.trips?.length ? state.trips : [current];
  if (!trips.some(t => t.id === current.id)) return state;
  const queue = state.syncQueue || [];
  const previous = queue.find(q => q.type === 'trip' && q.entityId === draft.id);
  const now = Math.max(timestamp, (current.updatedAt || 0) + 1, (previous?.updatedAt || 0) + 1, (state.settingsUpdatedAt || 0) + 1);
  const existing = draft.id === current.id;
  const details = {
    id: draft.id, name: draft.name, destinationSummary: draft.destinationSummary,
    startDate: draft.startDate, endDate: draft.endDate, itinerary: draft.itinerary,
    timezones: draft.timezones, active: true, archived: false, updatedAt: now,
    ...(linkedPage && { notionPageId: linkedPage }),
  };
  let result: S;
  if (existing) {
    const next = {
      ...current, ...details,
      budget: current.budget || draft.budget || 0,
      version: (current.version || 1) + 1,
      itineraryVersion: (current.itineraryVersion ?? current.version ?? 1) + 1,
    };
    const updated = trips.map(t => t.id === next.id ? next : t);
    const selection = switchTrip({ ...state, trips: updated }, next.id);
    if (!selection) return state;
    const payload = { ...previous?.payload, tripId: next.id, sourceId: next.sourceId || 'trip_' + next.id, updatedAt: now };
    delete payload.cloudSaved;
    const change = {
      ...previous, id: previous?.id || 'sync_' + next.id + '_' + now, type: 'trip',
      entityId: next.id, op: 'update', status: 'queued', attempts: 0, error: undefined,
      createdAt: previous?.createdAt ?? now, updatedAt: now, payload,
    };
    result = { ...state, ...selection, syncQueue: [...queue.filter(q => q.type !== 'trip' || q.entityId !== next.id), change] };
  } else {
    if (state.deletedTripIds?.includes(draft.id) || state.receipts.some(r => r.tripId === draft.id) ||
        state.peopleByTripId?.[draft.id] || state.shareRatiosByTripId?.[draft.id]) return state;
    const fresh = {
      ...details, version: 1, itineraryVersion: 1, createdAt: now, sourceId: 'trip_' + draft.id,
      homeCurrency: 'HKD', currencies: draft.currencies, intelligence: draft.intelligence,
      budget: Number.isFinite(draft.budget) ? Math.max(0, draft.budget || 0) : 0,
    };
    const selection = insertTrip<ReviewTrip, TripChange>({ ...state, trips }, fresh);
    if (!selection) return state;
    result = { ...state, ...selection };
  }
  // Never turn a settings conflict into a retry as a side effect of applying a trip.
  const settings = queue.filter(q => q.type === 'settings' && q.entityId === 'app-settings');
  if (!settings.some(unresolved)) {
    const changed = Math.max(now, (settings[0]?.updatedAt || 0) + 1);
    result = { ...result, syncQueue: [
      ...(result.syncQueue || []).filter(q => q.type !== 'settings' || q.entityId !== 'app-settings'),
      { id: settings[0]?.id || 'sync_settings_' + changed, type: 'settings', entityId: 'app-settings', op: 'upsert',
        status: 'queued', attempts: 0, createdAt: settings[0]?.createdAt ?? changed, updatedAt: changed, payload: { updatedAt: now } },
    ] };
  }
  return { ...result, settingsUpdatedAt: now, itineraryOverrides: {} };
}
