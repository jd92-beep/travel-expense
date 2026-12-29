import assert from 'node:assert/strict';
import { csvCell } from '../../contracts/ledger-csv';
import { accountingSnapshots, mergeAccountingSnapshots, resolvedWeights } from '../../contracts/ledger-people';
import { allocateUnits, groupWeights, majorUnits, minorUnits, moneySum, moneyText, newMemberWeight } from '../../contracts/ledger-money';
import { isExpenseReceipt, matchBalances, refersToPerson, settleLedger, settlementText, type SettlementLine } from '../../contracts/settlement';

const a = { id: 'a', name: 'Ada' }, b = { id: 'b', name: 'Bai' }, c = { id: 'c', name: 'Chi' };
const people = [a, b];
const row = (fields: Partial<SettlementLine> = {}): SettlementLine => ({
  id: 'r1', date: '2026-12-29', personId: a.id, total: 10.01, currency: 'USD', store: 'Only visible to owner', ...fields,
});
const settle = (rows: SettlementLine[], persons = people, currency = 'USD') =>
  settleLedger(persons, rows, undefined, currency, r => r.total);
const payment = row({ personId: 'b', beneficiaryId: 'a', recordKind: 'settlement', splitMode: 'private', total: 1.19 });
assert.equal(minorUnits(-1.005, 'usd'), -101);
assert.equal(minorUnits(2.675, 'HKD'), 268);
assert.equal(minorUnits(0.5, 'JPY'), 1);
assert.equal(moneyText(0.123, 'KWD'), '0.123');
assert.equal(moneySum([0.1, 0.2, -0.29], 'USD'), 0.01);
assert.throws(() => minorUnits(Number.MAX_SAFE_INTEGER, 'USD'));
assert.deepEqual(allocateUnits(5, groupWeights(['a', 'b', 'c'], { a: 0, b: 50 }), ['a', 'b', 'c']), [0, 3, 2]);
assert.equal(newMemberWeight([0, 20, 61]), 40.5);
assert.deepEqual(settle([row()]).transfers, [{ from: b, to: a, amount: 5 }]);
assert.deepEqual(settle([row()], [b, a]).transfers, settle([row()]).transfers);
assert.deepEqual(settle(Array.from({ length: 10 }, () => row({ total: 0.01 }))).transfers, [{ from: b, to: a, amount: 0.05 }]);
assert.deepEqual(settle([row({ total: 1.007, currency: 'KWD' })], people, 'KWD').transfers, [{ from: b, to: a, amount: 0.503 }]);
assert.deepEqual(settle([row({ total: -10.01 })]).transfers, [{ from: a, to: b, amount: 5 }]);
const subset = row({ splitType: 'equal', splits: [{ personId: 'b' }, { personId: 'c' }] });
assert.deepEqual(settle([subset], [a, b, c]).transfers, [{ from: b, to: a, amount: 5.01 }, { from: c, to: a, amount: 5 }]);
const weighted = row({ splitType: 'shares', splits: [{ personId: 'a', weight: 3 }, { personId: 'b', weight: 1 }] });
const pct = row({ splitType: 'percent', splits: [{ personId: 'a', pct: 75 }, { personId: 'b', pct: 25 }] });
const exact = row({ splitType: 'exact', splits: [{ personId: 'a', amount: 7.51 }, { personId: 'b', amount: 2.5 }] });
const adjusted = row({ splitType: 'adjustment', splits: [{ personId: 'a', adjust: 5.01 }, { personId: 'b' }] });
const itemized = row({ splitType: 'itemized', splits: [{ personId: 'a', amount: 7.51 }, { personId: 'b', amount: 2.4 }, { personId: 'b', amount: 0.1 }] });
for (const expense of [weighted, pct, exact, adjusted, itemized]) {
  const partial = settle([expense, payment]);
  assert.equal(partial.sharedTotal, 10.01);
  assert.equal(partial.paymentCount, 1);
  assert.deepEqual(partial.transfers, [{ from: b, to: a, amount: 1.31 }]);
  assert.equal(settlementText(partial), '分帳建議 · USD\nBai → Ada  USD 1.31');
  assert.deepEqual(settle([expense, { ...payment, total: 2.5 }]).transfers, []);
  const reversed = settle([expense, { ...expense, total: -10.01 }]);
  assert.deepEqual(reversed.problems, []);
  assert.deepEqual(reversed.transfers, []);
}
const multiple = { ...exact, payers: [{ personId: 'a', amount: 6.01 }, { personId: 'b', amount: 4 }] };
assert.deepEqual(settle([multiple]).transfers, [{ from: a, to: b, amount: 1.5 }]);
const converted = settleLedger(people, [multiple], undefined, 'JPY', () => 1483);
assert.equal(converted.sharedTotal, 1483);
assert.deepEqual(converted.sharedByPayer, [890, 593]);
assert.deepEqual(converted.balances.map(p => p.shouldPayShared), [1113, 370]);
const personal = row({ splitMode: 'private', beneficiaryId: 'b', total: 4.19 });
assert.deepEqual(settle([personal]).privateByOwner, [0, 4.19]);
assert.deepEqual(settle([personal]).paidByPerson, [4.19, 0]);
assert.deepEqual(settle([personal]).transfers, [{ from: b, to: a, amount: 4.19 }]);
const privateRow = { ...personal, visibility: 'private' };
assert.deepEqual(settle([privateRow]).transfers, []);
assert.deepEqual(settle([privateRow]).crossPrivate, []);
assert.deepEqual(settle([payment, privateRow]).transfers, [{ from: a, to: b, amount: 1.19 }]);
for (const invalid of [
  row({ personId: 'other' }), { ...personal, beneficiaryId: 'other' }, row({ ledgerSyncStatus: 'conflict' }),
  row({ splitType: 'shares', splits: [{ personId: 'a', weight: 0 }] }),
  row({ splitType: 'percent', splits: [{ personId: 'b', pct: 99.99 }] }),
  row({ splitType: 'equal', splits: [{ personId: 'bad' }] }), row({ total: NaN }),
  { ...payment, beneficiaryId: 'b' }, { ...payment, total: 0 }, { ...multiple, total: 10 }, { ...exact, total: 10.02 },
]) {
  const blocked = settle([weighted, invalid]);
  assert.equal(blocked.problems.length, 1);
  assert.deepEqual(blocked.transfers, []);
  assert.equal(settlementText(blocked), '');
}
assert.equal(settle([weighted], [a, { ...b, name: ' ADA ' }]).problems.length, 1);
assert.ok(refersToPerson(personal, b.id));
assert.ok(refersToPerson(subset, c.id));
assert.ok(refersToPerson(multiple, b.id));
assert.ok(refersToPerson(row({ personId: undefined }), a.id, a.id));
assert.ok(!refersToPerson(row(), b.id));
assert.ok(isExpenseReceipt(privateRow));
for (const r of [payment, row({ category: 'settlement' }), row({ isSettlement: true }), row({ store: '⏳ OCR' }), row({ deletedAt: 123 })]) {
  assert.ok(!isExpenseReceipt(r));
}
assert.deepEqual(settle([weighted, row({ store: '⏳ OCR' }), row({ deletedAt: 123 })]), settle([weighted]));
const group = Array.from({ length: 135 }, (_, i) => ({ id: String(i), name: 'Traveller ' + i }));
assert.equal(matchBalances(group, [134, ...Array(134).fill(-1)], 'JPY').length, 134);

// Seeded, reproducible property check: conservation across currencies, signs,
// fractional weights, number of travellers, ties and different display orders.
let seed = 122949;
const rand = (max: number) => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) % max;
for (let round = 0; round < 1200; round++) {
  const persons = group.slice(0, rand(14) + 2);
  const currency = ['USD', 'JPY', 'KWD'][rand(3)];
  const pick = () => persons[rand(persons.length)].id;
  const rows = Array.from({ length: rand(20) + 1 }, () => row({
    personId: pick(), total: majorUnits(rand(2000001) - 1000000, currency), currency,
    ...(rand(2) ? { splitType: 'shares', splits: persons.map(p => ({ personId: p.id, weight: (rand(500) + 1) / 10 })) } : {}),
  }));
  const result = settle(rows, persons, currency);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.transfers, settle(rows, [...persons].reverse(), currency).transfers);
  assert.equal(moneySum(result.balances.map(p => p.shouldPayShared), currency), result.sharedTotal);
  assert.equal(moneySum(result.sharedByPayer, currency), result.sharedTotal);
  const remaining = new Map(result.balances.map(p => [p.id, minorUnits(p.balance, currency)]));
  for (const t of result.transfers) {
    const units = minorUnits(t.amount, currency);
    assert.ok(units > 0);
    remaining.set(t.from.id, remaining.get(t.from.id)! + units);
    remaining.set(t.to.id, remaining.get(t.to.id)! - units);
  }
  assert.ok([...remaining.values()].every(n => n === 0));
}
console.log('settlement: 1200 generated ledgers + currency, allocation, privacy, invalid debt and repayment regressions passed');

const party = [a, b, c].map(person => ({ ...person, color: '#001122', emoji: 'A' }));
assert.deepEqual(resolvedWeights(party, { a: 50, b: 50 }), { a: 50, b: 50, c: 50 });
assert.deepEqual(resolvedWeights(party, { a: 0, b: 25 }), { a: 0, b: 25, c: 25 });
const journeys = [
  { id: 'first', supabaseId: 'remote-first', sharing: { role: 'owner' } },
  { id: 'second', supabaseId: 'remote-second', sharing: { role: 'viewer' } },
];
const remote = { trip_id: 'remote-first', person_id: 'a', name: 'Ada', emoji: null, color: null, share_ratio: 50, archived: false };
const snapshots = accountingSnapshots(journeys, [
  remote, { ...remote, person_id: 'c', name: 'Chi', share_ratio: null },
  { ...remote, person_id: 'gone', archived: true }, { ...remote, trip_id: 'other' },
  { ...remote, trip_id: 'remote-second', person_id: 'b', name: 'Bai' },
], 'first');
assert.deepEqual(snapshots.shareRatios, { a: 50, c: 50 });
assert.deepEqual(snapshots.persons?.map(p => p.id), ['a', 'c']);
assert.deepEqual(snapshots.peopleByTripId?.second.map(p => p.id), ['b']);
const local = { activeTripId: 'first', persons: party, shareRatios: {}, trips: journeys, autoSync: true };
const pending = mergeAccountingSnapshots(local, local, snapshots, true, false);
assert.deepEqual(pending.persons, party);
assert.deepEqual(mergeAccountingSnapshots(local, { ...local, autoSync: false }, snapshots, false, true).persons, party);
assert.deepEqual(mergeAccountingSnapshots({ ...local, activeTripId: 'second' }, local, snapshots, false, true).persons.map(p => p.id), ['b']);
assert.equal(csvCell('  =1+1'), '"\'  =1+1"');
assert.equal(csvCell('-1.23'), '"-1.23"');
assert.equal(csvCell('＠unknown'), '"\'＠unknown"');
assert.equal(csvCell('A\n"B"'), '"A\n""B"""');
