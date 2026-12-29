import assert from 'node:assert/strict';
import { calendarEntry, currencySuggestion, lastDay, MAX_TRIP_DAYS, tripBudgetEntry } from '../../contracts/trip-draft';
import { currencyOfTrip } from '../../contracts/trip-currency';
import { insertTrip, switchTrip } from '../../contracts/trip-selection';
import { createTripProfile } from '../src/domain/trip/normalize';
import { buildFallbackItinerary, fallbackDestinationIdeas, mergeAnalyzedTrip } from '../src/domain/trip/ideas';

for (const [place, code] of [
  ['Seoul', 'KRW'], ['Australia', 'AUD'], ['濟州', 'KRW'], ['Denmark', 'DKK'],
  ['香港', 'HKD'], ['英國', 'GBP'], ['台北', 'TWD'], ['印度尼西亞', 'IDR'], ['羅馬尼亞', 'RON'],
  ['名古屋', 'JPY'], ['Vienna', 'EUR'], ['Canada', 'CAD'], ['首爾、新加坡', undefined],
  ['Ukraine', undefined], ['Russia', undefined], ['UK', 'GBP'], ['New Zealand', 'NZD'],
] as const) assert.equal(currencySuggestion(place), code, place);

assert.equal(lastDay('2028-02-28', 3), '2028-03-01');
assert.equal(lastDay('2027-02-29', 1), '');
assert.equal(lastDay('9999-12-31', 2), '');
assert.equal(calendarEntry('2026-03-08', '2026-03-10').count, 3);
assert.ok(calendarEntry('2026-01-01', '9999-12-31').error);
assert.ok(calendarEntry('2026-01-01', '2025-12-31').error);
assert.ok(calendarEntry('2026-02-29', '2026-03-01').error);
assert.equal(calendarEntry('2000-01-01', lastDay('2000-01-01', MAX_TRIP_DAYS)).error, '');
assert.equal(tripBudgetEntry('', 'HKD').amount, 0);
assert.equal(tripBudgetEntry('１２３.７０', 'HKD').amount, 123.7);
assert.equal(tripBudgetEntry('９９.１', 'KRW').amount, null);

const params = { name: 'Sightseeing', startDate: '2026-08-01', endDate: '2026-08-10',
  destinationSummary: 'Seoul'.repeat(30), budget: 123.7, currency: 'HKD', now: 450 };
const one = createTripProfile(params);
const two = createTripProfile(params);
assert.notEqual(one.id, two.id);
assert.notEqual(one.sourceId, two.sourceId);
assert.ok(!one.id.includes('seoul'));
const offline = buildFallbackItinerary(one, [], '市場');
assert.ok(offline.every(day => day.city !== 'Jeju'));
assert.equal(offline[0].note, '市場');
const jeju = buildFallbackItinerary({ ...one, destinationSummary: '濟州' }, fallbackDestinationIdeas('濟州'), '');
const names = jeju.flatMap(day => day.spots.map(s => s.name));
assert.ok(names.length > 1);
assert.equal(new Set(names).size, names.length);
const other = createTripProfile({ name: 'other', currency: 'KRW', destinationSummary: '濟州', startDate: '2030-09-02' });
const combined = mergeAnalyzedTrip(one, { ...other, supabaseId: 'not-ours', version: 900 }, offline, 500, 'HKD');
assert.equal(combined.id, one.id);
assert.equal(combined.version, 1);
assert.equal(combined.name, one.name);
assert.equal(combined.supabaseId, undefined);
assert.equal(currencyOfTrip(combined), 'HKD');
assert.equal(combined.budget, 123.7);
assert.equal(combined.itinerary[0].id, one.itinerary[0].id);
assert.equal(combined.itinerary.length, 10);
const original = { trips: [one], activeTripId: one.id, persons: [{ id: 'old', name: 'Previous', color: '#000', emoji: '' }],
  shareRatios: { old: 99 }, syncQueue: [{ type: 'trip', entityId: one.id, status: 'failed', error: '40001' }] };
const next = insertTrip(original, two)!;
assert.deepEqual(next.syncQueue[0], original.syncQueue[0]);
assert.notEqual(next.persons[0].id, 'old');
assert.equal(insertTrip(next, two), null);
assert.deepEqual(switchTrip(next, one.id)?.persons, original.persons);
assert.equal(next.trips.filter(trip => trip.active).length, 1);
console.log('New trips: unique IDs, exact calendar, currency, local suggestions and protected ledger fields passed.');
