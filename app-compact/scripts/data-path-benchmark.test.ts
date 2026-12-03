import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { DEFAULT_STATE } from '../src/lib/constants';
import { fmt, getItinerary, receiptCsv } from '../src/lib/domain';
import { createTripProfile } from '../src/domain/trip/normalize';
import type { AppState, Receipt } from '../src/lib/types';

// All inputs are synthetic. Hashing is outside the timing window and verifies identical output across revisions.
const trip = createTripProfile({
  name: 'Fixture week', destinationSummary: 'Japan', startDate: '2026-10-04', endDate: '2026-10-10', now: 1,
});
trip.itinerary = trip.itinerary.map(day => ({
  ...day,
  spots: Array.from({ length: 6 }, (_, i) => ({ name: 'Stop ' + i, time: (10 + i) + ':00', type: 'sightseeing' })),
}));
const receipts = Array.from({ length: 1_000 }, (_, i): Receipt => ({
  id: 'receipt-' + i, tripId: trip.id, date: trip.itinerary[i % 7].date,
  store: 'Store ' + i, currency: 'JPY', total: i * 13.25, category: 'food', payment: 'cash',
  splitMode: 'shared', createdAt: i, regionSnapshot: 'Japan',
}));
const state: AppState = { ...DEFAULT_STATE, trips: [trip], activeTripId: trip.id, customItinerary: trip.itinerary, receipts };
const legacy = { ...state, receipts: receipts.map(({ regionSnapshot: _region, ...receipt }) => receipt) };

function measure(label: string, operation: () => string) {
  const expected = operation();
  const samples = Array.from({ length: 9 }, () => {
    const start = performance.now();
    const actual = operation();
    const ms = performance.now() - start;
    if (actual !== expected) throw new Error(label + ' produced inconsistent output');
    return ms;
  }).sort((a, b) => a - b);
  console.log(JSON.stringify({ label, medianMs: samples[4], minMs: samples[0], maxMs: samples[8],
    sha256: createHash('sha256').update(expected).digest('hex') }));
}

measure('format 2,000 amounts (history fields)', () => receipts.map(r => fmt(r.total) + ' ' + fmt(r.total / 20)).join('\n'));
measure('select 7-day / 42-stop itinerary', () => JSON.stringify(getItinerary(state)));
measure('CSV: 1,000 receipts with region snapshots', () => receiptCsv(state));
measure('CSV: 1,000 receipts without region snapshots', () => receiptCsv(legacy));

const longTrip = createTripProfile({ name: 'Long stay', destinationSummary: 'Japan',
  startDate: '2026-04-01', endDate: '2026-04-28', now: 1 });
longTrip.itinerary = longTrip.itinerary.map(day => ({ ...day, spots: trip.itinerary[0].spots }));
const longStay = { ...legacy, trips: [longTrip], activeTripId: longTrip.id, customItinerary: longTrip.itinerary,
  receipts: legacy.receipts.map((r, i) => ({ ...r, tripId: longTrip.id, date: longTrip.itinerary[i % 28].date })) };
measure('CSV: 28-day trip, 1,000 receipts without region snapshots', () => receiptCsv(longStay));
