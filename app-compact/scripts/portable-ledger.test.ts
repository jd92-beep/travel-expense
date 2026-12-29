import assert from 'node:assert/strict';
import { MAX_BACKUP_BYTES, BackupError, validateBackupSchema } from '../../contracts/portable-data';
import { applyBackup, buildBackupImportPreview, portableLedger, readBackupFile } from '../../contracts/portable-ledger';
import { mergeLedgerReceipts } from '../../contracts/ledger-merge';
import { activeTrip, migrateAppState, switchTrip } from '../src/domain/trip/normalize';
import { DEFAULT_STATE } from '../src/lib/constants';
import { bakeItineraryOverrides } from '../src/lib/domain';
import type { AppState, Receipt, TripProfile } from '../src/lib/types';

const day = { date: '2026-12-01', day: 1, region: 'Osaka', spots: [{ time: '10:00', name: 'Museum', type: 'ticket' as const }] };
const home: TripProfile = {
  id: 'local', name: 'Unrelated local', startDate: day.date, endDate: day.date,
  homeCurrency: 'HKD', currencies: ['HKD', 'USD'], timezones: ['Asia/Tokyo'], destinationSummary: 'Osaka',
  itinerary: [day], budget: 100, active: true, version: 3, createdAt: 1, updatedAt: 2,
};
const receipt: Receipt = {
  id: 'r', store: 'Lunch', total: 10.12, currency: 'USD', date: day.date, category: 'food', payment: 'cash',
  tripId: home.id, sourceId: 'r', createdAt: 1, updatedAt: 4, syncStatus: 'error',
};
const state: AppState = {
  ...DEFAULT_STATE, autoSync: false, activeTripId: home.id, trips: [home], receipts: [receipt],
  persons: [{ id: 'known', name: 'Original', color: '#444444', emoji: '👜' }], shareRatios: { known: 5 },
  budget: 100, tripName: home.name, tripDateRange: { start: home.startDate, end: home.endDate },
  itineraryOverrides: { [day.date + '_0']: { note: 'preserve me' } },
  deletedTripIds: ['deleted'], syncQueue: [
    { id: 'edit', entityId: receipt.id, type: 'receipt', status: 'failed', attempts: 8, error: '40001',
      createdAt: 1, updatedAt: 2, op: 'update', payload: { sourceId: 'r', tripId: home.id, version: 4 } },
  ],
  receiptTombstones: { deleted: { supabaseId: 'deleted', sourceId: 't', tripId: 'deleted', version: 1, syncRevision: 1, deletedAt: 4 } },
};
const marker = 'untrusted-field-must-not-survive';
const target = {
  ...home, name: 'Imported', budget: 0, supabaseId: marker, notionDb: marker, sharing: { invites: [{ token: marker }] },
  _itineraryNeedsRepair: true, itinerary: [{ ...day, dayId: marker, lodging: { name: 'Hotel', session: marker },
    spots: [{ ...day.spots[0], spotId: marker, custom: marker, mapUrl: 'javascript:' + marker }] }],
};
const refund = {
  ...receipt, total: -3.21, originalAmount: -3.21, currency: 'USD', exchangeRate: 0.12, hkdAmount: -26.75,
  _photoSyncedToSupabase: true, tripDayId: marker, tripVersion: 100, spotId: marker, version: 90,
  supabaseId: marker, sourceId: marker, ownerId: marker, photoThumb: marker, photoUrl: marker, createdByEmail: marker,
  mapUrl: 'https://maps.apple.com/?token=' + marker, personId: 'p', visibility: 'private' as const, splitMode: 'private' as const,
  lineItems: [{ desc: 'Tea', amount: -3.21, id: marker, session: marker }],
  payers: [{ personId: 'p', amount: -3.21, token: marker }], splits: [{ personId: 'p', pct: 100, token: marker }],
};
const guest = { name: 'New', id: 'p', emoji: '🎒', color: '#eee', role: marker };
const incoming = {
  trips: [target], activeTripId: home.id, receipts: [refund], persons: [guest], shareRatios: { p: 2, unrelated: 4 },
  peopleByTripId: { deleted: [{ ...guest, name: marker }] }, shareRatiosByTripId: { deleted: { p: 99 } },
  credentialSession: marker, autoSync: true, personalNotionConnected: true, proxy: marker,
  receiptTombstones: { bad: marker }, deletedTripIds: [home.id], syncQueue: [{ entityId: marker }],
  exchangeLotsByTripId: { local: marker }, itineraryOverrides: { injected: marker }, themePreference: marker,
};
const preview = buildBackupImportPreview('test.json', incoming, state, home);
const apply = (original: AppState, plan = preview, scope = 'local') =>
  applyBackup(original, plan, activeTrip(original), scope, migrateAppState, bakeItineraryOverrides);
const clean = portableLedger(incoming as unknown as AppState);
assert(!JSON.stringify(clean).includes(marker));
assert(!JSON.stringify(preview).includes(marker));
assert.equal(clean.receipts[0].lineItems?.[0].desc, 'Tea');
assert.equal(clean.receipts[0].visibility, 'private');
assert.deepEqual(clean.shareRatios, { p: 2 });
assert.deepEqual(clean.receipts[0].payers, [{ personId: 'p', amount: -3.21 }]);
const originalJson = JSON.stringify(state);
const after = apply(state);
assert.equal(JSON.stringify(state), originalJson);
assert.equal(after.receipts[0], state.receipts[0]);
for (const field of ['receiptTombstones', 'syncQueue', 'deletedTripIds', 'autoSync', 'proxy', 'themePreference', 'credentialSession'] as const) {
  assert.equal(after[field], state[field]);
}
assert.equal(after.budget, 0);
assert.equal(after.trips?.length, 2);
assert.equal(after.receipts.length, 2);
assert.equal(after.persons[0].name, guest.name);
assert.equal(after.receipts[1].hkdAmount, -26.75);
assert.equal(after.receipts[1].visibility, 'private');
assert.equal(after.receipts[1].tripId, after.activeTripId);
assert.notEqual(after.activeTripId, home.id);
assert.notEqual(after.receipts[1].id, receipt.id);
assert.equal(after.receipts[1].sourceId, after.receipts[1].id);
assert.equal(after.receipts[1].version, 1);
assert.equal(after.receipts[1].tripVersion, 1);
assert(!JSON.stringify(after).includes(marker));
assert.equal(apply(state, preview, 'different-account'), state);
const changed = { ...state, autoSync: true };
assert.equal(apply(changed), changed);
const back = switchTrip(after, home.id)!;
assert.deepEqual(back.persons, state.persons);
assert.deepEqual(back.shareRatios, state.shareRatios);
assert.equal(back.budget, state.budget);
assert.equal(back.customItinerary?.[0].spots[0].note, 'preserve me');
const legacyItinerary: AppState = { ...state, trips: [{ ...home, itinerary: [] }], customItinerary: [day], itineraryOverrides: {} };
assert.deepEqual(apply(legacyItinerary).trips![0].itinerary, [day]);
const collision = buildBackupImportPreview('name.json', { trips: [home] }, state, home);
assert.equal(collision.targetTripName, home.name + '（副本）');
assert.equal(apply(state, collision).tripName, collision.targetTripName);
const empty = apply(state, buildBackupImportPreview('empty.json', { trips: [target], receipts: [] }, state, home));
assert.deepEqual(empty.receipts, state.receipts);
assert(!empty.receipts.some(r => r.tripId === empty.activeTripId));
const legacy = buildBackupImportPreview('old.json', { ...incoming, trips: undefined }, state, home);
const lateEdit = { ...state, receipts: [receipt, { ...receipt, id: 'late' }] };
const appended = apply(lateEdit, legacy);
assert.equal(appended.receipts[1].id, 'late');
assert.equal(appended.receipts[2].tripId, home.id);
assert.equal(appended.budget, 100);
assert.equal(appended.persons, state.persons);
assert.equal(apply(appended, legacy), appended);
const merged = mergeLedgerReceipts(appended, [{ ...receipt, supabaseId: 's', updatedAt: 12 }], r => r, () => false);
assert.equal(merged.length, 3);
assert.equal(merged.find(r => r.id === appended.receipts[2].id)?.total, -3.21);
assert.throws(() => buildBackupImportPreview('old', { receipts: [receipt] }, state,
  { ...home, sharing: { role: 'viewer', isShared: true } }), BackupError);
await assert.rejects(readBackupFile({ size: MAX_BACKUP_BYTES + 1 } as File, state, home, 'local'), BackupError);
for (const bad of [
  [], {}, { receipts: [] }, { receipts: [receipt, null] }, { trips: [home, home] }, { trips: [{ ...home, id: '__proto__' }] },
  { ...incoming, persons: [{ id: 'constructor', name: '' }] }, { ...incoming, trips: [{ ...target, itinerary: [{ ...day, spots: {} }] }] },
  { trips: [target, { ...target, id: 'other' }], receipts: [{ ...receipt, tripId: 'missing' }] },
  ...[{ date: '2026-02-29' }, { total: Infinity }, { exchangeRate: -1 }, { amount: 3, total: null }, { currency: 'invalid' },
    { total: '' }, { store: 123 }, { payers: [null] }, { splits: [{ personId: 'p', pct: {} }] }, { visibility: 'private', isSettlement: true }]
    .map(patch => ({ receipts: [receipt, { ...receipt, ...patch }] })),
]) assert.equal(validateBackupSchema(bad), false);

for (let seed = 0; seed < 240; seed++) {
  // Same local/cloud IDs, alternating trip order, signed cents, legacy rows and a
  // queued edit collide. Re-importing a full file must not change earlier copies.
  const other = { ...target, name: 'Second', id: 'deleted', active: false };
  const trips = seed % 2 ? [other, target] : [target, other];
  const rows = Array.from({ length: 1 + seed % 9 }, (_, i) => ({
    ...receipt, currency: 'HKD', total: (seed - 120) * (i + 1) / 100, tripId: trips[i % 2].id,
  }));
  const plan = buildBackupImportPreview('repeat.json', { trips, receipts: rows, activeTripId: other.id }, state, home);
  const first = apply(state, plan);
  assert.equal(first.receipts.length, state.receipts.length + rows.length);
  assert.equal(first.tripName, 'Second');
  assert.equal(first.trips!.length, 3);
  assert.equal(new Set(first.receipts.map(r => r.id)).size, first.receipts.length);
  assert.deepEqual(first.receipts.slice(1).map(r => r.total), rows.map(r => r.total));
  assert(!first.receipts.some(r => first.deletedTripIds!.includes(r.tripId!)));
  const firstBackup = portableLedger(first);
  assert(firstBackup.receipts.every(r => r.tripId === first.activeTripId));
  const second = apply(first, buildBackupImportPreview('again.json', firstBackup, first, activeTrip(first)));
  assert.deepEqual(second.receipts.slice(0, first.receipts.length), first.receipts);
  assert.notEqual(second.activeTripId, first.activeTripId);
}
console.log('portable ledger: schema, identity, ownership, stale preview and 240 repeat-restore cases passed');
