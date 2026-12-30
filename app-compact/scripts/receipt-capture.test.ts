import assert from 'node:assert/strict';
import { batchDraft, capturedAmount, capturedMoney, extractedRows, indexCaptures, offlineLines, reviewBatch } from '../../contracts/receipt-batch';
import { removeEntry, writeEntries, type Entry, type Mutation, type WriteOptions } from '../../contracts/ledger-write';
import { canonicalReceiptKey } from '../src/lib/receiptTombstones';
import { receiptEditable } from '../../contracts/repayment';

const codes = ['HKD', 'USD', 'JPY', 'KWD'];
for (const [value, expected] of [
  ['1,250.10', 1250.1], ['￥１，２８０', 1280], ['１２３円', 123], ['HK$ 44.30', 44.3],
  [-19.9, -19.9], ['−１２．２０', -12.2], ['USD -4.60', -4.6], ['- $0.21', -0.21],
  ['2026-12-30', 0], ['Fee 120', 0], ['1.50 + 3.50', 0], ['5,50', 0], ['1e3', 0],
  [null, 0], [Infinity, 0], [1e10, 0], ['--12', 0], [{ amount: 50 }, 0],
] as const) assert.equal(capturedAmount(value), expected, String(value));
const ok = (code: string) => codes.includes(code);
assert.deepEqual(capturedMoney('USD 40.25', undefined, ok), { total: 40.25, currency: 'USD', originalCurrency: 'USD' });
assert.equal(capturedMoney('USD 130', 'JPY', ok).total, 0);
assert.equal(capturedMoney(25, 'XYZ', ok).total, 0);
assert.equal(capturedMoney('500', '', ok).currency, undefined);
for (const data of [null, false, {}, [], [{ store: 'A' }, null], ['raw prose'], [['a']]]) assert.throws(() => extractedRows(data));

const date = '2028-02-29';
const trip = { id: 'a', supabaseId: 'remote-a', sharing: { role: 'owner' } };
const row = { id: 'old', tripId: 'a', sourceId: 'a::book', ownerId: 'me', store: 'Café', currency: 'HKD',
  date, total: 42, updatedAt: 10, version: 2, syncRevision: 17, bookingRef: ' Ref-1 ', supabaseId: 'remote-expense' };
const outside = { ...row, id: 'other', sourceId: 'foreign', tripId: 'b', supabaseId: 'remote-b', total: 15 };
const stored = [row, outside];
const index = indexCaptures(stored, 'a');
const primary = (day: string) => day === date ? 'HKD' : 'JPY';
const text = ['Café 42', '電車 1,120 JPY', '2028-02-30 晚餐 10', '紅茶 3.6 JPY', '早餐 1.239 KWD',
  '書店 6.50 USD', '未知', '2028-03-01 櫻花園 1300', '的士 12 XYZ', 'Café 15 HKD'].join('\n');
const fresh = () => offlineLines(text, date, primary, 'me', trip.id);
assert.throws(() => offlineLines('A 1\n'.repeat(101), date, primary, 'me', 'a'));
assert.throws(() => offlineLines('\t \n', date, primary, 'me', 'a'));
const drafts = fresh();
drafts[5].selected = false;
const review = reviewBatch(drafts, index, 'a', codes);
assert.deepEqual(review.complete.map(r => r.total), [1120, 1.239, 1300, 15]);
assert.deepEqual(review.amounts, ['JPY 2,420', 'KWD 1.239', 'HKD 15.00']);
assert.deepEqual(review.keep.map(r => r.id), [0, 2, 3, 5, 6, 8].map(i => drafts[i].id));
assert.equal(review.entries[0].duplicate, true);
assert.ok(review.entries[2].error.includes('日期'));
assert.ok(review.entries[3].error.includes('整數'));
assert.ok(review.entries[8].error.includes('幣種'));
assert.ok(review.complete.every(r => !('selected' in r || 'input' in r || 'acceptDuplicate' in r) && !r.store.startsWith('⏳')));
const approved = { ...drafts[0], acceptDuplicate: review.entries[0].match };
assert.equal(reviewBatch([approved], index, 'a', codes).complete.length, 1);
assert.equal(reviewBatch([{ ...approved, bookingRef: 'REF-1' }], index, 'a', codes).complete.length, 0);
assert.equal(reviewBatch([approved], index, 'a', codes, [{ id: 'gone' }]).complete.length, 0);
assert.equal(reviewBatch([{ ...approved, sourceId: 'book' }], index, 'a', codes).complete.length, 0);
assert.equal(reviewBatch(fresh(), index, 'b', codes).complete.length, 0);
const partial = batchDraft({ id: 'capture', store: '', total: 0, date: '', photoThumb: 'preview',
  source: 'react-email-image', note: 'Error: not part of an expense' }, 'a', 'JPY');
const repaired = reviewBatch([{ ...partial, store: '修理', input: '100', date }], index, 'a', codes);
assert.equal(repaired.complete[0].store, '⏳ 修理');
assert.equal(repaired.complete[0].note, '');
assert.equal(repaired.complete[0].photoThumb, 'preview');

type Job = Mutation & { status: string };
const unrelated: Job = { type: 'receipt', entityId: 'other', op: 'update', payload: { tripId: 'b' }, status: 'failed' };
const db = { trips: [trip, { id: 'b' }], receipts: stored, autoSync: true, syncQueue: [unrelated] };
const adapter: WriteOptions<Entry, Job> = {
  userId: 'me', trip, connected: true, deleted: r => r.id === 'tombstone',
  stamp: (r, queued) => ({ ...r, updatedAt: 88, syncStatus: queued ? 'queued' : 'local' }),
  tombstoneKey: canonicalReceiptKey,
  enqueue: (jobs, change) => [...(jobs || []), { ...change, status: 'queued' }],
};
const initial = JSON.stringify(db);
const next = writeEntries(db, adapter, review.complete)!;
assert.equal(next.receipts.length, 6);
assert.equal(next.syncQueue!.length, 5);
assert.equal(next.syncQueue![0], unrelated);
assert.ok(next.syncQueue!.slice(1).every(q => q.payload.tripId === 'a' && q.op === 'create'));
assert.equal(writeEntries(next, adapter, review.complete), undefined);
assert.equal(writeEntries(db, adapter, [row]), undefined);
const hidden = { ...row, visibility: 'private' };
assert.equal(writeEntries(db, adapter, [hidden], row)!.syncQueue!.at(-1)?.payload.archiveMirror, true);
assert.equal(writeEntries(db, adapter, [{ ...review.complete[0], visibility: 'private' }])!.syncQueue!.at(-1)?.payload.archiveMirror, undefined);
const correction = { ...row, total: 79 };
assert.equal(writeEntries(db, adapter, [correction], row)!.receipts[0].total, 79);
for (const invalid of [{ id: 'old' }, { sourceId: 'book' }, { id: 'tombstone' }, { tripId: 'b' },
  { ownerId: 'other' }, { supabaseId: 'remote-expense' }]) {
  assert.equal(writeEntries(db, adapter, [review.complete[1], { ...review.complete[0], ...invalid }]), undefined);
}
for (const badTrip of [{ ...trip, archived: true }, { ...trip, sharing: { role: 'viewer' } }, { id: 'b' }]) {
  assert.equal(receiptEditable(row, badTrip, 'me'), false);
  assert.equal(writeEntries(db, { ...adapter, trip: badTrip }, [correction], row), undefined);
  assert.equal(removeEntry(db, { ...adapter, trip: badTrip }, row), undefined);
}
for (const change of [{ updatedAt: 123 }, { total: 7 }, { version: 7 }, { syncRevision: 19 }, { ownerId: 'other' }]) {
  const moved = { ...db, receipts: [{ ...row, ...change }, outside] };
  assert.equal(writeEntries(moved, adapter, [correction], row), undefined);
  assert.equal(removeEntry(moved, adapter, row), undefined);
}
const linked = { ...row, supabaseId: 'already-linked' };
const manual = { ...db, receipts: [linked], autoSync: false };
const savedManual = writeEntries(manual, adapter, [{ ...linked, total: 77 }], linked)!;
assert.equal(savedManual.syncQueue?.at(-1)?.payload.supabaseId, 'already-linked');
assert.equal(savedManual.syncQueue?.at(-1)?.status, 'queued');
const skew = { ...linked, updatedAt: 909 };
const later = writeEntries({ ...manual, receipts: [skew] }, adapter, [{ ...skew, total: 79 }], skew)!;
assert.equal(later.receipts[0].updatedAt, 910);
assert.equal(later.syncQueue?.at(-1)?.payload.updatedAt, 910);
assert.equal(writeEntries(manual, adapter, review.complete)?.syncQueue, db.syncQueue);
assert.equal(writeEntries(manual, { ...adapter, connected: false }, [linked], linked)?.syncQueue, db.syncQueue);
const removed = removeEntry({ ...db, autoSync: false }, adapter, row)!;
assert.deepEqual(removed.receipts, [outside]);
assert.equal(removed.syncQueue![1].payload.tombstoneKey, 'a::book');
assert.equal(removed.syncQueue![1].payload.tripSupabaseId, 'remote-a');
assert.equal(writeEntries(removed, adapter, [correction], row), undefined);
assert.equal(JSON.stringify(db), initial);

for (let i = 0; i < 300; i++) {
  const size = 1 + i % 47;
  const group = Array.from({ length: size }, (_, k) => ({
    ...drafts[1], id: 'r' + i + '-' + k, selected: (i + k) % 4 !== 0,
    input: (i + k) % 5 ? String(100 + k) : '12.3',
  }));
  const plan = reviewBatch(group, index, 'a', codes);
  const all = [...plan.complete, ...plan.keep];
  assert.equal(all.length, size);
  assert.equal(new Set(all.map(r => r.id)).size, size);
  assert.ok(plan.complete.every(r => Number.isInteger(r.total) && r.total >= 100));
  if (plan.complete.length) {
    const result = writeEntries(db, adapter, plan.complete)!;
    assert.equal(result.receipts.length, stored.length + plan.complete.length);
    assert.equal(result.syncQueue!.length, db.syncQueue.length + plan.complete.length);
  }
}
console.log('Capture: 300 edit/selection partitions, source scope, pending recovery, signs, stale writes and atomic journal passed.');
