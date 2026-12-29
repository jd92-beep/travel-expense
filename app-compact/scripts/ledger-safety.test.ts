import assert from 'node:assert/strict';
import { selectAllPaged, selectScopedPages } from '../../contracts/ledger-pages';
import { connectedDatabase, mirrorPages, mergeMirrorRows, personalMirrorTrip } from '../../contracts/ledger-mirror';
import { resolveTripIdentities } from '../../contracts/trip-identity';
import { mergeLedgerReceipts } from '../../contracts/ledger-merge';
import { pruneRevokedTrips } from '../../contracts/ledger-access';
import { restorePendingChanges } from '../../contracts/ledger-recovery';
import { stripSensitiveState } from '../../contracts/ledger-snapshot';

const id = (row: string) => row;
const requested: number[][] = [];
assert.deepEqual(await selectAllPaged(async (from, to) => {
  requested.push([from, to]);
  return { data: [String(from)], error: null, count: 3 };
}, 'trips', id), ['0', '1', '2']);
assert.deepEqual(requested, [[0, 999], [1, 1000], [2, 1001]], 'respect lower server caps');
for (const chunk of [
  { data: ['a'], count: 2 }, { data: ['b'], count: 3 }, { data: [], count: 2 },
  { data: [''], count: 2 }, { data: null, count: 2 }, { data: ['b'], count: 20_001 },
]) {
  await assert.rejects(() => selectAllPaged(async from =>
    ({ error: null, ...(from ? chunk : { data: ['a'], count: 2 }) }), 'trips', id), /incomplete/);
}
const ids = Array.from({ length: 130 }, (_, i) => 't' + i);
const batches: number[] = [];
assert.deepEqual(await selectScopedPages([...ids, ids[0]], 'receipts', async batch => {
  batches.push(batch.length);
  return { data: batch, count: batch.length, error: null };
}, { identity: id }), ids);
assert.deepEqual(batches, [64, 64, 2]);
await assert.rejects(() => selectScopedPages(ids, 'receipts',
  async () => ({ data: ['r'], error: null }), { identity: id }), /repeated/);
assert.deepEqual(await selectScopedPages(ids, 'optional',
  async () => ({ data: null, error: { code: '42P01' } }),
  { optionalTable: (e: any) => e.code === '42P01' }), []);
await assert.rejects(() => selectScopedPages(ids, 'receipts',
  async () => ({ data: null, error: { code: '42501' } })), { code: '42501' });

const trip = { id: 'same', supabaseId: 'a', startDate: '2027-01-01', endDate: '2027-01-02',
  currencies: ['USD'], homeCurrency: 'HKD', name: 'First' };
const visitor = { id: 'b', legacy_source_id: 'same', owner_id: 'guest' };
const owner = { id: 'a', legacy_source_id: 'same', owner_id: 'me' };
for (const rows of [[visitor, owner], [owner, visitor]]) {
  const resolved = resolveTripIdentities(rows, [], 'me');
  assert.equal(resolved.get('a'), 'same');
  assert.equal(resolved.get('b'), 'supabase_b');
  assert.equal(resolveTripIdentities([visitor], [trip], 'me').get('b'), 'supabase_b');
  assert.equal(resolveTripIdentities([visitor], [{ ...trip, id: 'kept', supabaseId: 'b' }], 'me').get('b'), 'kept');
}
const draft = { id: 'r', sourceId: 'r', store: 'Edited', tripId: 'same', updatedAt: 1 };
const cloud = { ...draft, id: 'cloud', supabaseId: 'cloud', store: 'Stale', updatedAt: 3 };
const second = { ...draft, tripId: 'other', store: 'Second' };
const queue = [{ entityId: 'r', type: 'receipt', status: 'error', attempts: 1, error: '40001 version conflict' }];
const merged = mergeLedgerReceipts({ receipts: [draft], syncQueue: queue }, [cloud, second], r => r, () => false);
assert.deepEqual(merged.map(r => r.store), ['Edited', 'Second']);
assert.equal(merged[0].supabaseId, 'cloud');
assert.notEqual(merged[0].id, merged[1].id);
assert.deepEqual(restorePendingChanges(queue, 3), queue);
assert.deepEqual(restorePendingChanges(['40001', 'network error', '429', 'timeout'].map(
  (error, i) => ({ status: 'failed', attempts: i, error })), 3).map(i => i.status),
  ['error', 'queued', 'failed', 'error']);

const privateState = {
  activeTripId: trip.id, trips: [trip], receipts: [draft], persons: ['private'],
  shareRatiosByTripId: { same: { one: 1 } }, peopleByTripId: { same: ['private'] },
  storeTranslations: { Edited: { t: 'private' } }, exchangeLotsByTripId: { same: [1] },
  syncQueue: queue, notionDeletedSourceIds: ['same::r'],
};
const created = { ...trip, id: 'new', supabaseId: 'new-cloud' };
const current = { ...privateState, trips: [trip, created] };
const result = pruneRevokedTrips(current, current, privateState, new Set(), []);
assert.deepEqual(result.removed, ['First']);
assert.equal(result.state.activeTripId, 'new', 'do not delete a concurrent creation');
assert.deepEqual(result.state.receipts, []);
assert.deepEqual(result.state.syncQueue, []);
assert.ok(!JSON.stringify(result.state).includes('private'));
assert.deepEqual(result.state.exchangeLotsByTripId, {});
assert.deepEqual(result.state.notionDeletedSourceIds, []);

const scoped = { personalNotionConnected: true, trips: [trip], activeTripId: trip.id };
const legacyPersonal = { ...scoped, notionDb: 'SH-ARED' };
const legacySelection = { ...trip, notionDb: 'personal-db' };
assert.equal(connectedDatabase(legacyPersonal, legacySelection, 'shared'), 'personal-db');
assert.equal(connectedDatabase({ ...legacyPersonal, notionDb: 'preferred' }, legacySelection, 'shared'), 'preferred');
assert.equal(connectedDatabase(legacyPersonal, { ...legacySelection, notionDb: 'shared' }, 'shared'), '');
assert.equal(connectedDatabase(legacyPersonal, { ...legacySelection, id: 'elsewhere' }, 'shared'), '');
assert.equal(personalMirrorTrip(scoped, 'mine', 'shared'), trip.id);
assert.equal(personalMirrorTrip(scoped, 'shared', 'shared'), '');
assert.equal(personalMirrorTrip({ ...scoped, activeTripId: 'unknown' }, 'mine', 'shared'), '');
const mirrored = mergeMirrorRows({ trips: [trip], receipts: [cloud] },
  { trips: [{ ...trip, name: 'Untrusted' }], receipts: [draft, second] }, privateState, true);
assert.deepEqual(mirrored, { trips: [trip], receipts: [cloud] });
for (const next_cursor of [null, 'repeated']) {
  await assert.rejects(async () => {
    for await (const _ of mirrorPages(async () => ({ results: [], next_cursor, has_more: true }))) { /* consume */ }
  }, /invalid cursor/);
}
const snapshot = { trips: [{ sharing: { invites: [{ token: 'synthetic-lease' }] } }],
  receipts: [{ photoUrl: 'https://fixture.invalid/storage/v1/object/sign/photos/file?token=synthetic-lease' }],
  credentialSession: 'synthetic-lease' };
assert.ok(!JSON.stringify(stripSensitiveState(snapshot)).includes('synthetic-lease'));
assert.equal(snapshot.trips[0].sharing.invites[0].token, 'synthetic-lease');
console.log('Ledger isolation: pagination, identity, drafts, revocation, retry, mirror and snapshot cases passed');
