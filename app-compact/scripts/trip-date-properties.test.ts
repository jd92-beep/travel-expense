import assert from 'node:assert/strict';
import { createTripProfile, stampReceiptForTrip } from '../src/domain/trip/normalize';
import { DEFAULT_STATE } from '../src/lib/constants';

const original = process.env.TZ;
let cases = 0;
let prepCases = 0;
try {
  for (const zone of ['Asia/Hong_Kong', 'America/New_York', 'Europe/London', 'Australia/Lord_Howe', 'Pacific/Apia']) {
    process.env.TZ = zone;
    // DST, half-hour changes, leap day, year rollover and the 2011 dateline change.
    for (const first of ['2026-10-24', '2026-10-30', '2026-03-07', '2026-04-04', '2024-02-28', '2011-12-28', '2025-12-30']) {
      const departure = createTripProfile({ name: 'Fixture', startDate: first, endDate: first, now: 1 });
      const state = { ...DEFAULT_STATE, trips: [departure], activeTripId: departure.id };
      for (const daysBefore of [1, 29, 30, 31, 32]) {
        const stamp = new Date(first + 'T12:00:00Z');
        stamp.setUTCDate(stamp.getUTCDate() - daysBefore);
        const row = stampReceiptForTrip(state, { id: 'fare', store: 'Transit', category: 'flight',
          date: stamp.toISOString().slice(0, 10), total: 100, payment: 'cash', createdAt: 1 });
        assert.equal(row.tripLinkSource, daysBefore <= 30 ? 'prep-auto' : 'fallback-auto', `${zone}, ${first}, ${daysBefore} days`);
        prepCases++;
      }
      for (const length of [1, 2, 3, 4, 7, 15]) {
        const origin = Date.parse(first + 'T00:00:00Z');
        const expected = Array.from({ length }, (_, i) => new Date(origin + i * 86_400_000).toISOString().slice(0, 10));
        const trip = createTripProfile({ name: 'Test', startDate: first, endDate: expected.at(-1), now: 1 });
        assert.deepEqual(trip.itinerary.map(day => day.date), expected, zone + ' ' + first);
        assert.equal(new Set(trip.itinerary.map(day => day.dayId)).size, length);
        cases++;
      }
    }
  }
  console.log(`${cases} trip calendar-range and ${prepCases} receipt prep-window cases passed`);
} finally {
  if (original === undefined) delete process.env.TZ;
  else process.env.TZ = original;
}
