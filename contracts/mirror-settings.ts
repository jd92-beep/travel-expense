import { companions, itineraryDay, sanitizeImportedTrips } from './portable-data';
import { readRateSettings } from './rate-settings';
import type { AppState, ItinerarySpot, TripProfile, TripThemeKey } from './ledger-types';

type Fields = Record<string, unknown>;
function fields(value: unknown): Fields {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
}

function key(value: unknown) {
  return typeof value === 'string' && value.trim() && value.length <= 512
    && !/[\u0000-\u001f]/.test(value) && !(value in Object.prototype) && value !== 'prototype' ? value : undefined;
}

function revision(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

// Unlike a portable import, a live mirror must preserve stable itinerary IDs
// and revisions. Reuse its field allowlist, never copy grants, raw source text,
// provider credentials or cloud pointers in either direction.
export function mirrorTrip<S extends TripThemeKey>(
  trip: Pick<TripProfile<S>, 'id' | 'name' | 'itinerary'> & Partial<TripProfile<S>>,
): TripProfile<S> {
  const clean = sanitizeImportedTrips([trip])![0];
  const info = trip.intelligence;
  return {
    ...clean,
    budget: trip.budget == null ? undefined : clean.budget,
    active: trip.active === true, archived: trip.archived === true,
    version: revision(trip.version) ?? 1, itineraryVersion: revision(trip.itineraryVersion),
    updatedAt: revision(trip.updatedAt) ?? 0,
    sourceId: key(trip.sourceId) || 'trip_' + clean.id,
    intelligence: clean.intelligence && {
      ...clean.intelligence, themeKey: clean.intelligence.themeKey as S,
      confidence: info?.confidence === 'low' || info?.confidence === 'medium' || info?.confidence === 'high' ? info.confidence : undefined,
      updatedAt: revision(info?.updatedAt),
    },
    itinerary: clean.itinerary.map((day, i) => {
      const original = trip.itinerary[i];
      return {
        ...day, id: key(original.id), dayId: key(original.dayId),
        lodging: day.lodging && { ...day.lodging, id: key(original.lodging?.id) },
        spots: day.spots.map((spot, j) => ({
          ...spot, id: key(original.spots[j].id), spotId: key(original.spots[j].spotId),
        })),
      };
    }),
  };
}

function scopedOverrides(input: unknown, trip?: TripProfile) {
  const allowed = new Set<string>();
  for (const day of trip?.itinerary || []) {
    day.spots.forEach((spot, i) => {
      allowed.add(spot.spotId || spot.id || day.date + '_' + i);
      allowed.add(day.date + '_' + i);
    });
  }
  const out: Record<string, Partial<ItinerarySpot> | null> = {};
  for (const [id, value] of Object.entries(fields(input))) {
    if (!key(id) || (trip && !allowed.has(id))) continue;
    if (value === null) { out[id] = null; continue; }
    const patch = fields(value);
    const clean = itineraryDay({ date: '2000-01-01', spots: [patch] }, 0).spots[0];
    const entries = Object.entries(clean).filter(([name, val]) => name in patch && val !== undefined);
    if (entries.length) out[id] = Object.fromEntries(entries);
  }
  return out;
}

// The cloud owns account, sync and model preferences; an editable notebook
// cannot enable automatic uploads or select a paid provider. Legacy, unscoped
// notebooks may still carry the display theme and their list of local trips.
export function mirrorSettings<S extends TripThemeKey>(
  input: unknown, scope: string | undefined, timestamp: number,
): Partial<Pick<AppState<S>, 'budget' | 'rate' | 'rateTable' | 'rateMode' | 'tripCurrency' | 'activeTripId'
  | 'trips' | 'persons' | 'shareRatios' | 'itineraryOverrides' | 'settingsUpdatedAt'>> {
  const wire = fields(input);
  const raw = Array.isArray(wire.trips) ? wire.trips : [];
  if (scope !== undefined && (!scope || wire.activeTripId !== scope
    || raw.length !== 1 || fields(raw[0]).id !== scope || fields(raw[0]).archived)) {
    throw new Error('Notion 設定與現有旅程不符');
  }
  const trips = raw.map(value => mirrorTrip(value as TripProfile<S>));
  if (new Set(trips.map(t => t.id)).size !== trips.length) throw new Error('Notion 設定包含重複旅程');
  const persons = companions(wire.persons);
  const ratios: Record<string, number> = {};
  for (const p of persons) {
    const n = fields(wire.shareRatios)[p.id];
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0) ratios[p.id] = n;
  }
  return {
    ...readRateSettings(wire),
    budget: typeof wire.budget === 'number' && Number.isFinite(wire.budget) && wire.budget >= 0 ? wire.budget : undefined,
    tripCurrency: typeof wire.tripCurrency === 'string' && /^[A-Z]{3}$/.test(wire.tripCurrency) ? wire.tripCurrency : undefined,
    activeTripId: scope || key(wire.activeTripId), trips: trips.length ? trips : undefined,
    persons: persons.length ? persons : undefined, shareRatios: Object.keys(ratios).length ? ratios : undefined,
    itineraryOverrides: wire.itineraryOverrides == null ? undefined : scopedOverrides(wire.itineraryOverrides, scope ? trips[0] : undefined),
    settingsUpdatedAt: revision(wire.settingsUpdatedAt) || revision(wire.updatedAt) || revision(timestamp) || 0,
  };
}

export function settingsSnapshot(state: AppState, scope?: string) {
  const trips = (state.trips || []).filter(t => !scope || t.id === scope);
  const people = scope && state.peopleByTripId?.[scope];
  const ratios = scope && state.shareRatiosByTripId?.[scope];
  return {
    kind: 'travel-expense-settings',
    ...mirrorSettings({
      ...state, trips, persons: people || state.persons,
      shareRatios: ratios || (people ? {} : state.shareRatios),
      budget: scope ? trips[0]?.budget ?? state.budget : state.budget,
    }, scope, Date.now()),
    themePreference: !scope && typeof state.themePreference === 'string' ? state.themePreference : undefined,
  };
}
