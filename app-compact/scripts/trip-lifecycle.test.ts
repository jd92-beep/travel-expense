import assert from 'node:assert/strict';
import { canArchive, discardLocalTrip, legacyTripDelete, tripDisposition, type TripLibrary } from '../../contracts/trip-lifecycle';

const trip = {
  id: 'local-trip', name: '首爾週末', startDate: '2026-11-20', endDate: '2026-11-22', currencies: ['HKD','KRW'],
  homeCurrency: 'HKD', version: 1, updatedAt: 101, budget: 45_000,
  itinerary: [{ date: '2026-11-20', spots: [{ id: 'local-stop' }] }],
};
const other = { ...trip, id: 'other', name: '東京', currencies: ['JPY'], supabaseId: 'cloud', budget: 86_000,
  itinerary: [{ date: '2026-11-20', spots: [{ id: 'other-stop' }] }] };
const entry = { id: 'r1', tripId: trip.id, store: 'Cafe', total: 300, updatedAt: 124 };
const otherEntry = { ...entry, id: 'r2', tripId: other.id, supabaseId: 'r-remote' };
const work = { id: 't1', type: 'trip', entityId: trip.id, attempts: 0, updatedAt: 101, status: 'queued' };
const update = { ...work, id: 'r-job', type: 'receipt', entityId: entry.id, payload: { tripId: trip.id } };
const unaffected = { ...work, id: 'foreign-job', entityId: other.id, status: 'failed', attempts: 6 };
const base: TripLibrary = {
  activeTripId: trip.id, trips: [trip, other], receipts: [entry, otherEntry], persons: ['Mo'],
  peopleByTripId: { [trip.id]: ['Mo'], [other.id]: ['Chun'] },
  shareRatiosByTripId: { [trip.id]: { Mo: 2 }, [other.id]: { Chun: 1 } },
  exchangeLotsByTripId: { [trip.id]: [1], [other.id]: [2] }, storeTranslations: { Cafe: '咖啡' },
  itineraryOverrides: { 'local-stop': 'Gone', 'other-stop': 'Keep' },
  syncQueue: [work, update, unaffected],
};
const before = tripDisposition(base, trip.id)!;
assert.equal(before.count, 1);
assert.equal(before.reason, '');
assert.equal(discardLocalTrip(base, before, '', []), base);
assert.equal(discardLocalTrip(base, before, other.name, []), base);
for (const role of ['viewer','editor','owner','admin','unknown']) {
  assert.equal(canArchive({ ...trip, sharing: { role } }), ['owner','admin'].includes(role));
  assert(tripDisposition({ ...base, trips: [{ ...trip, sharing: { role } }, other] }, trip.id)?.reason);
}
for (const change of [
  { trips: [trip] }, { trips: [trip, { ...other, archived: true }] },
  { trips: [{ ...trip, supabaseId: 'late' }, other] }, { trips: [{ ...trip, notionPageId: 'mirror' }, other] },
  { trips: [{ ...trip, name: 'different' }, other] }, { activeTripId: other.id },
  { receipts: [otherEntry] }, { receipts: [{ ...entry, total: 310 }, otherEntry] },
  { receipts: [{ ...entry, supabaseId: 'r-late' }, otherEntry] },
  { receipts: [{ ...entry, notionPageId: 'n-late' }, otherEntry] },
  { receipts: [{ ...entry, supabasePhotoPath: 'cloud' }, otherEntry] },
  { receipts: [{ ...entry, _photoSyncedToSupabase: true }, otherEntry] },
  { receipts: [{ ...entry, syncRevision: 1 }, otherEntry] },
  { receipts: [{ ...entry, ledgerSyncStatus: 'conflict' }, otherEntry] },
  { receipts: [entry, { ...otherEntry, id: entry.id }] },
  { globalSyncStatus: 'pushing' }, { globalSyncStatus: 'pulling' },
  { syncQueue: [{ ...update, status: 'failed' }] }, { syncQueue: [{ ...work, attempts: 1 }] },
  { syncQueue: [{ ...update, status: 'syncing' }] }, { syncQueue: [{ ...update, type: 'delete-receipt' }] },
  { receiptTombstones: { gone: { tripId: trip.id } } },
]) {
  const changed = { ...base, ...change };
  assert.equal(discardLocalTrip(changed, before, trip.name, []), changed);
}
const after = discardLocalTrip(base, before, trip.name, []);
assert.deepEqual(after.trips?.map(t => t.id), [other.id]);
assert.equal(after.activeTripId, other.id);
assert.deepEqual(after.persons, ['Chun']);
assert.deepEqual(after.peopleByTripId, { other: ['Chun'] });
assert.deepEqual(after.shareRatiosByTripId, { other: { Chun: 1 } });
assert.deepEqual(after.exchangeLotsByTripId, { other: [2] });
assert.deepEqual(after.storeTranslations, base.storeTranslations);
assert.deepEqual(after.itineraryOverrides, { 'other-stop': 'Keep' });
assert.deepEqual(after.receipts, [otherEntry]);
assert.deepEqual(after.syncQueue, [unaffected]);
assert.deepEqual(after.deletedTripIds, [trip.id]);
assert.equal(base.trips?.length, 2);
assert.equal(discardLocalTrip(after, before, trip.name, []), after);
assert.equal(legacyTripDelete(after, { type: 'delete-receipt', payload: { tripId: trip.id } }), true);
assert.equal(legacyTripDelete(after, { type: 'delete-receipt', payload: { tripId: other.id } }), false);
assert.equal(legacyTripDelete(after, update), false);
console.log('Trip ownership, archiving, late changes and local-only removal passed.');
