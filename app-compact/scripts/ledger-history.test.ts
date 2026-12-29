import { merchantName } from '../../contracts/settlement';
import assert from 'node:assert/strict';
import { defaultFilters, historySubtotal, indexHistory, selectHistory } from '../../contracts/ledger-history';
import { resolveConflict, sameCloudEntry } from '../../contracts/ledger-conflict';
import { summarizeExpenses } from '../../contracts/ledger-budget';
import { majorUnits } from '../../contracts/ledger-money';
import { removeEntry, writeEntries } from '../../contracts/ledger-write';
import type { Receipt, SyncQueueItem, TripProfile } from '../src/lib/types';

const rates = { tripCurrency: 'USD', rate: 20.36, rateTable: { USD: { perHkd: 1 / 7.8 } } };
const people = [{ id: 'a', name: 'Alba' }, { id: 'b', name: 'Belle' }];
const draft: Receipt = {
  id: 'draft', store: 'Lunch', tripId: 'here', sourceId: 'stable', supabaseId: 'server', ownerId: 'owner', version: 4,
  date: '2026-12-20', total: 8.79, currency: 'USD', hkdAmount: 68.56, category: 'food', payment: 'cash', personId: 'a',
  splitMode: 'shared', payers: [{ personId: 'a', amount: 3 }, { personId: 'b', amount: 5.79 }],
  createdAt: 8, updatedAt: 17, itemsText: 'pasta', note: 'old', photoThumb: 'synthetic-photo', _photoSyncedToSupabase: false,
};
const indexed = (rows: Receipt[]) => indexHistory(rows, rates, 'USD', people, [], []);
assert.equal(merchantName('⏳ ⏳   Test  '), 'Test');
assert.equal(merchantName('⏳ '), '');
const edge = indexed([
  draft,
  { ...draft, id: 'invalid', date: '__proto__' },
  { ...draft, id: 'invalid-2', date: '2026-02-30' },
  { ...draft, id: 'later', time: '9:45' },
  { ...draft, id: 'latest', time: '13:05' },
  { ...draft, id: 'missing-rate', date: '2026-12-21', currency: 'QQQ', hkdAmount: undefined },
  { ...draft, id: 'deleted', deletedAt: 1 },
]);
const display = selectHistory(edge, '', 'all', defaultFilters);
assert.equal(display.size, 6);
assert.equal(display.groups.at(-1)?.day, '');
assert.equal(display.groups.at(-1)?.size, 2);
assert.deepEqual(display.groups[1].rows.map(r => r.row.id), ['latest', 'later', 'draft']);
assert.equal(historySubtotal(display.totals, 'USD'), 'USD 待換算 · 港幣待換算');
assert.equal(selectHistory(edge, 'synthetic-photo', 'all', defaultFilters).size, 0);
assert.equal(selectHistory(edge, 'BELLE', 'all', { ...defaultFilters, payer: 'b', to: '2026-12-20' }).size, 3);
assert.equal(selectHistory(edge, '', 'all', { ...defaultFilters, from: '2026-12-22', to: '2026-12-20' }).invalidRange, true);
const rows: Receipt[] = Array.from({ length: 20_000 }, (_, i) => ({
  ...draft, id: 'row-' + i, sourceId: 'source-' + i, photoThumb: undefined, updatedAt: i, createdAt: i,
  date: '2026-12-' + String(1 + i % 29).padStart(2, '0'),
  store: i === 39 ? '街角書店' : (i % 41 ? 'Lunch' : '⏳ Check'),
  category: i % 4 ? 'food' : 'ticket',
  recordKind: i % 31 ? 'expense' : 'settlement', total: i % 11 ? 1.25 : -5.75, hkdAmount: i % 11 ? 9.75 : -44.85,
}));
const index = indexed(rows);
const first = selectHistory(index, '', 'all', defaultFilters);
assert.equal(first.groups.reduce((sum, day) => sum + day.rows.length, 0), 60);
assert.equal(first.size, 20_000);
assert.equal(selectHistory(index, '街角', 'all', defaultFilters).groups[0].rows[0].row.id, 'row-39');
const total = summarizeExpenses(rows, rates, 'USD');
const hkd = summarizeExpenses(rows, rates, 'HKD');
assert.equal(majorUnits(first.totals.value!, 'USD'), total.total);
assert.equal(majorUnits(first.totals.home!, 'HKD'), hkd.total);
assert.equal(first.totals.count, total.count);
for (const group of selectHistory(index, '', 'all', defaultFilters, rows.length).groups) {
  assert.equal(majorUnits(group.totals.value!, 'USD'), total.dates.get(group.day));
  assert.equal(majorUnits(group.totals.home!, 'HKD'), hkd.dates.get(group.day));
}
const privateTrip = { id: 'here', supabaseId: 'trip-cloud', sharing: { role: 'owner' } } as TripProfile;
const cloud: Receipt = {
  ...draft, store: 'Cloud edited lunch', note: undefined, itemsText: 'toast', version: 8, syncRevision: 48,
  photoThumb: undefined, createdAt: 3, updatedAt: 7, syncStatus: 'synced',
};
const job: SyncQueueItem = {
  id: 'job', entityId: draft.id, type: 'receipt', op: 'update', attempts: 3, status: 'error', createdAt: 11, updatedAt: 21,
  error: '40001 version conflict', payload: { sourceId: draft.sourceId, tripId: draft.tripId, conflictVersion: 7 },
};
const sibling: SyncQueueItem = { ...job, id: 'unrelated', type: 'settings', entityId: 'settings' };
const ledger = { activeTripId: 'here', receipts: [draft], syncQueue: [job, sibling], globalSyncStatus: 'error' };
const apply = (remote = cloud, choice: 'local' | 'cloud' = 'local') =>
  resolveConflict(ledger, privateTrip, 'owner', draft, job, remote, choice, 14);
assert.equal(sameCloudEntry(draft, cloud, 'owner'), true);
for (const change of [{ sourceId: 'foreign' }, { ownerId: 'foreign' }, { version: 0 }, { version: 5 }, { version: 8.2 },
  { tripId: 'other' }, { deletedAt: 30 }, { supabaseId: 'other' }, { total: NaN }]) {
  assert.equal(apply({ ...cloud, ...change }), undefined);
}
const local = apply()!;
assert.equal(local.receipts[0].version, 8);
assert.equal(local.receipts[0].store, draft.store);
assert.equal(local.receipts[0].syncRevision, 48);
assert.equal(local.syncQueue[0].attempts, 0);
assert.equal(local.syncQueue[0].payload?.conflictVersion, undefined);
assert.equal(local.syncQueue[0].payload?.version, 8);
assert.equal(local.syncQueue[0].updatedAt, 22);
assert.equal(local.syncQueue[1], sibling);
assert.equal(local.globalSyncStatus, 'error');
const selected = apply(cloud, 'cloud')!;
assert.equal(selected.receipts[0].photoThumb, draft.photoThumb);
assert.equal(selected.receipts[0].store, cloud.store);
assert.equal(selected.receipts[0].note, undefined);
assert.equal(selected.receipts[0].updatedAt, 7);
assert.deepEqual(selected.syncQueue, [sibling]);
assert.equal(draft.store, 'Lunch');
assert.equal(job.status, 'error');
for (const wrong of [
  { ...ledger, receipts: [] }, { ...ledger, receipts: [{ ...draft, total: 999 }] },
  { ...ledger, activeTripId: 'elsewhere' }, { ...ledger, deletedTripIds: ['here'] },
  { ...ledger, syncQueue: [{ ...job }] }, { ...ledger, syncQueue: [job, { ...job, id: 'delete', type: 'delete-receipt' as const }] },
]) assert.equal(resolveConflict(wrong, privateTrip, 'owner', draft, job, cloud, 'cloud'), undefined);
assert.equal(resolveConflict(ledger, { ...privateTrip, sharing: { role: 'viewer' } }, 'owner', draft, job, cloud, 'cloud'), undefined);
const write = {
  trip: privateTrip, userId: 'owner', connected: true, stamp: (row: Receipt) => row, deleted: () => false,
  enqueue: () => { throw Error('editing cannot erase 40001'); }, tombstoneKey: () => 'draft',
};
assert.equal(writeEntries(ledger, write, [{ ...draft, store: 'shortcut' }], draft), undefined);
assert.equal(removeEntry(ledger, write, draft), undefined);
console.log('History: 20,000-row day boundaries, signed totals, bounded rendering, conflict validation and stale guards passed');
