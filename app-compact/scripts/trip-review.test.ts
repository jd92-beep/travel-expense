import assert from 'node:assert/strict';
import { applyReview, reviewBlock, reviewKey } from '../../contracts/trip-review';
import { pastedBudget } from '../../contracts/itinerary-proposal';
import { itineraryContext } from '../../contracts/itinerary-input';
import { validateItinerary } from '../src/lib/domain';
import { DEFAULT_STATE } from '../src/lib/constants';
import type { AppState, TripProfile, SyncQueueItem } from '../src/lib/types';

const current: TripProfile = {
  id: 'current', version: 5, itineraryVersion: 8, createdAt: 35, updatedAt: 55, active: true,
  name: '旅程 A', startDate: '2026-07-05', endDate: '2026-07-06', homeCurrency: 'HKD', currencies: ['HKD','JPY'],
  destinationSummary: 'Tokyo', budget: 23_000, timezones: ['Asia/Tokyo'],
  sharing: { isShared: true, role: 'owner', memberCount: 3 }, sourceId: 'ledger-a',
  supabaseId: 'cloud-a', notionPageId: 'page-a', notionDb: 'db-a',
  itinerary: [{ date: '2026-07-05', day: 1, region: 'Tokyo', spots: [
    { name: 'Park', time: '08:00', type: 'other', bookingRef: 'do-not-share', note: 'private', address: 'not for provider' },
  ] }],
};
const other = { ...current, active: false, name: '旅程 B', id: 'other', supabaseId: 'cloud-b', sourceId: 'ledger-b' };
const pending: SyncQueueItem = { id: 'job', type: 'trip', op: 'update', status: 'queued', entityId: current.id,
  updatedAt: 65, createdAt: 20, attempts: 0, payload: { tripId: current.id, cloudSaved: true } };
const settings: SyncQueueItem = { ...pending, id: 's1', entityId: 'app-settings', type: 'settings', op: 'upsert',
  status: 'failed', error: '40001', attempts: 3 };
const state: AppState = { ...DEFAULT_STATE, trips: [current, other], activeTripId: current.id, receipts: [],
  syncQueue: [pending, settings], persons: [{ id: 'old', name: 'Existing traveller', color: 'red', emoji: '' }],
  shareRatios: { old: 55 }, peopleByTripId: {}, shareRatiosByTripId: {}, tripCurrency: 'JPY',
  itineraryOverrides: { stop: { note: 'latest' } },
};
const base = reviewKey(state, current);
const draft = { ...current, name: 'Updated', supabaseId: 'wrong', sourceId: 'wrong', createdAt: 99, budget: 12,
  notionDb: 'wrong', notionPageId: 'wrong', version: 450, itineraryVersion: 40, sharing: undefined, currencies: ['CAD'] };
const updated = applyReview(state, current, base, draft, 50);
assert.equal(updated.trips![0].name, 'Updated');
assert.equal(updated.budget, current.budget);
assert.equal(updated.tripCurrency, 'JPY');
assert.equal(updated.trips![0].version, 6);
assert.equal(updated.trips![0].itineraryVersion, 9);
assert(updated.trips![0].updatedAt > pending.updatedAt);
for (const key of ['createdAt','sourceId','supabaseId','sharing','notionDb','notionPageId','currencies'] as const) {
  assert.deepEqual(updated.trips![0][key], current[key]);
}
assert.equal(updated.syncQueue!.filter(q => q.type === 'trip').length, 1);
assert.equal(updated.syncQueue!.find(q => q.type === 'trip')?.payload?.cloudSaved, undefined);
assert.deepEqual(updated.syncQueue!.find(q => q.type === 'settings'), settings);
assert.equal(applyReview(state, current, base, draft, 70, 'mirror-result').trips![0].notionPageId, 'mirror-result');
for (const trip of [
  { ...current, archived: true }, { ...current, version: 6 }, { ...current, budget: 999 },
  { ...current, itinerary: [] }, { ...current, notionDb: 'elsewhere' }, { ...current, sharing: { ...current.sharing!, role: 'viewer' as const } },
]) {
  const changed = { ...state, trips: [trip, other] };
  assert.equal(applyReview(changed, trip, base, draft, 70), changed);
}
for (const latest of [
  { ...state, activeTripId: other.id }, { ...state, trips: [other] },
  { ...state, itineraryOverrides: {} }, { ...state, tripUpdateModel: 'elsewhere' },
  { ...state, tripAccessRevision: 999 },
]) assert.equal(applyReview(latest, current, base, draft, 70), latest);
for (const job of [
  { ...pending, attempts: 3 }, { ...pending, status: 'failed' as const }, { ...pending, error: '40001' },
]) {
  const changed = { ...state, syncQueue: [job] };
  assert(reviewBlock(changed, current));
  assert.equal(applyReview(changed, current, reviewKey(changed, current), draft, 70), changed);
}
assert.equal(applyReview(state, current, base, other, 71), state);
const added = applyReview(state, current, base, { ...draft, id: 'fresh' }, 75);
const fresh = added.trips!.find(t => t.id === 'fresh')!;
assert.equal(added.activeTripId, fresh.id);
assert.equal(fresh.sourceId, 'trip_fresh');
for (const key of ['sharing','supabaseId','notionDb','notionPageId'] as const) assert.equal(fresh[key], undefined);
assert.equal(fresh.version, 1);
assert.deepEqual(added.peopleByTripId![current.id], state.persons);
assert.notDeepEqual(added.persons, state.persons);
assert.deepEqual(added.shareRatios, {});
assert.deepEqual(added.syncQueue!.find(item => item.id === pending.id), pending);
assert.equal(current.name, '旅程 A');
assert.deepEqual(itineraryContext(current, true).itinerary, [{ date: '2026-07-05', spots: [{ name: 'Park' }] }]);
assert.equal(itineraryContext(current, false).itinerary, undefined);
for (const label of ['Trip budget: JPY 15,400', '總預算：ＪＰＹ １５４００', '預算 jpy 15400']) {
  assert.equal(pastedBudget(label, 'JPY'), 15400);
}
for (const ambiguous of ['JPY 100', '預算 JPY 10.2', '每日預算 JPY 300', '預算 1000', '預算 USD 200', '預算 JPY 50 per person', '預算 JPY 50\n預算 JPY 70']) {
  assert.equal(pastedBudget(ambiguous, 'JPY'), 0);
}
assert.equal(pastedBudget('Budget USD 12.78', 'USD'), 12.78);
assert.equal(validateItinerary([{ date: '2026-01-01', spots: [] }, { date: '9999-12-31', spots: [] }]).ok, false);
console.log('Itinerary review: preview isolation, pending conflicts, no foreign metadata, fresh parties and budget evidence.');
