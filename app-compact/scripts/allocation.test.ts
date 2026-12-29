import assert from 'node:assert/strict';
import { allocationDraft, allocationRemainder, chooseMethod, resolveAllocation, type AllocationDraft } from '../../contracts/ledger-allocation';
import { allocationFields, ALLOCATION_COLUMN, mirrorAllocationProperties, mirrorMember, readMirrorAllocation } from '../../contracts/ledger-allocation-wire';
import { amountEntry, newRepayment, privateEligible, receiptEditable, repaymentCheck } from '../../contracts/repayment';
import { isExpenseReceipt, settleLedger, type SettlementLine } from '../../contracts/settlement';

const a = { id: 'a', name: 'Ann', emoji: '🐱' }, b = { id: 'b', name: 'Anna', emoji: '🐼' }, c = { id: 'c', name: 'Ben' };
const people = [a, b, c];
const ids = people.map(p => p.id);
const group = allocationDraft(null, people);
const resolve = (draft: AllocationDraft, total = 10.01, currency = 'USD', mode: 'shared' | 'private' = 'shared', beneficiary?: string) =>
  resolveAllocation(draft, people, { a: 1, b: 2, c: 0 }, mode, a.id, total, currency, beneficiary);
const test = (condition: any) => assert.ok(condition);
const entry = { id: 'meal', store: 'Lunch', total: 10.01, date: '2026-01-01', currency: 'USD' };
const shares = chooseMethod(group, 'shares', people);
const exact = chooseMethod(group, 'exact', people);
const payers = [{ personId: 'a', amount: 6.01 }, { personId: 'b', amount: 4 }];
const multi = { multiple: true, paid: { a: '6.01', b: '4' } };
const parts = { ...shares, shares: { a: '3', b: '1' }, selected: ['a', 'b'], ...multi };
const r = resolve(parts);
assert.deepEqual(r.preview, { a: 7.51, b: 2.50, c: 0 });
assert.deepEqual(r.fields.payers, payers);
assert.deepEqual(resolve({ ...chooseMethod(group, 'equal', people), selected: ['b', 'c'] }).preview, { a: 0, b: 5.01, c: 5 });
assert.deepEqual(resolve({ ...exact, shares: { a: '3', b: '6.01', c: '1' } }).preview, { a: 3, b: 6.01, c: 1 });
assert.deepEqual(resolve({ ...chooseMethod(group, 'adjustment', people), shares: { c: '4.01' } }).preview, { a: 2, b: 2, c: 6.01 });
assert.deepEqual(resolve({ ...chooseMethod(group, 'percent', people), shares: { a: '25', b: '0', c: '75' } }).preview, { a: 2.50, b: 0, c: 7.51 });
const line: SettlementLine = { ...entry, ...r.fields };
assert.deepEqual(resolve(allocationDraft(line, people)), r);
assert.equal(resolve(parts, 10.01, 'USD', 'private', 'c').fields.beneficiaryId, 'c');
assert.equal(resolve(parts, 10.01, 'USD', 'private').fields.beneficiaryId, 'a');
assert.equal(resolve(parts, 10.01, 'USD', 'private').fields.splits, undefined);
assert.ok(resolve(group, 10.01, 'USD', 'private', 'gone').error);
const itemized = { ...entry, splitType: 'itemized', splits: [{ personId: 'a', amount: 4 },
  { personId: 'b', amount: 3.01 }, { personId: 'b', amount: 3 }] };
assert.deepEqual(resolve(allocationDraft(itemized, people)).fields.splits, itemized.splits);
assert.match(resolve(allocationDraft(itemized, people), 11).error || '', /尚欠 USD 0.99/);
assert.match(resolve({ ...parts, paid: { a: '6.01', b: '4.01' } }).error || '', /超出 USD 0.01/);
for (const invalid of [
  { ...parts, selected: [] }, { ...parts, paid: { b: '10.01' } }, { ...parts, paid: { a: '0', b: '10.01' } },
  { ...parts, shares: { a: '1' } }, { ...parts, shares: { a: '0', b: '0' } },
  { ...parts, shares: { a: '0.12345', b: '2' } }, { ...exact, shares: { a: '10.01', b: '', c: '0' } },
  { ...parts, selected: ['nobody'] }, allocationDraft({ splitType: 'unexpected' }, people),
  allocationDraft({ payers: [null] } as any, people), allocationDraft({ splits: [null] } as any, people),
]) assert.ok(resolve(invalid).error);
for (const v of ['1e4','+3','2.1x','1,00,000','3.333','-1','0.001','10_000','Infinity','NaN','1.2.3','']) {
  assert.equal(amountEntry(v, 'USD'), null);
}
assert.equal(amountEntry(' ３，４５６．０１ ', 'USD'), 3456.01);
assert.equal(amountEntry('1.200', 'USD'), 1.2);
assert.equal(amountEntry('1.1', 'JPY'), null);
assert.equal(amountEntry('1.999', 'KWD'), 1.999);
assert.equal(allocationRemainder({ a: '33.3333', b: '33.3333' }, 'c', ids, 100, '%'), '33.3334');
assert.equal(allocationRemainder({ a: '0.1', b: '0.2' }, 'c', ids, 0.3, 'USD'), '0');
assert.equal(allocationRemainder({ a: '3.01', b: '7.01' }, 'c', ids, 10.01, 'USD'), '');
assert.equal(allocationRemainder({ a: '1.2' }, 'b', ids, 200, 'JPY'), '');
assert.deepEqual(repaymentCheck('1.19', 'USD', 1.20), { amount: 1.19, remaining: 0.01 });
for (const v of ['0', '1.21', '1.203', '-1', '']) assert.ok(repaymentCheck(v, 'USD', 1.20).error);
const transfer = { from: b, to: a, amount: 1.31 };
const paid = newRepayment('journey', transfer, 1.31, 'USD', '2026-12-29', '  Taxi  ');
assert.equal(paid.note, 'Taxi');
test(!isExpenseReceipt(paid));
test(!privateEligible(paid));
test(!privateEligible({ ...line, splitMode: 'private' }));
test(privateEligible({ personId: 'a', splitMode: 'private', payers: [{ personId: 'a', amount: 1 }] }));
test(!receiptEditable({ tripId: 'other' }, { id: 'journey' }));
test(!receiptEditable(null, { id: 'journey', sharing: { role: 'viewer' } }));
test(!receiptEditable({ ownerId: 'not-user' }, { id: 'journey' }, 'user'));
test(receiptEditable({ ownerId: 'user' }, { id: 'journey' }, 'user'));
assert.throws(() => newRepayment('journey', { ...transfer, to: b }, 1, 'USD', '2026-12-29', ''));
assert.throws(() => newRepayment('journey', transfer, 2, 'USD', '2026-12-29', ''));
assert.throws(() => newRepayment('journey', transfer, 1, 'USD', '2026-02-29', ''));
assert.throws(() => newRepayment('', transfer, 1, 'USD', '2026-12-29', ''));

for (const invalid of [{ splitType: 'unknown' }, { splits: [null] }, { payers: {} }, { payers: [{ personId: 'a', amount: false }] },
  { splits: [{ personId: '__proto__' }] }, { payers: [{ amount: 5 }] }, { payers: [{ personId: 'a', amount: ' ' }] }]) {
  assert.throws(() => allocationFields(invalid));
}
assert.deepEqual(allocationFields({ payers: [{ personId: 'a', amount: '-1.23', extra: 'not allowed' }] }).payers, [{ personId: 'a', amount: -1.23 }]);
assert.equal(mirrorMember('Ann', people), a.id);
assert.equal(mirrorMember('🐼 Anna', people), b.id);
assert.equal(mirrorMember('Annabelle', people), 'unresolved-notion-member');
assert.equal(mirrorMember('Ann', people.concat({ ...a, id: 'd' })), 'unresolved-notion-member');
assert.equal(mirrorMember('', people, a.id), a.id);
assert.throws(() => mirrorAllocationProperties({ ...entry, visibility: 'private' }, 'journey', true));
assert.throws(() => mirrorAllocationProperties(line, 'journey', false));
assert.deepEqual(mirrorAllocationProperties(entry, 'journey', true), { [ALLOCATION_COLUMN]: { rich_text: [] } });
assert.deepEqual(mirrorAllocationProperties(entry, 'journey', false), {});
for (const row of [paid, line, itemized, { ...entry, personId: 'a', beneficiaryId: 'b', splitMode: 'private' }]) {
  const properties = mirrorAllocationProperties(row, 'journey', true);
  const value = properties[ALLOCATION_COLUMN]!.rich_text.map(chunk => chunk.text.content).join('');
  assert.throws(() => readMirrorAllocation(value, row.id, 'other'));
  assert.throws(() => readMirrorAllocation(value, 'other', 'journey'));
  assert.throws(() => readMirrorAllocation(value.slice(0, -1), row.id, 'journey'));
  const sanitized = readMirrorAllocation(JSON.stringify({ ...JSON.parse(value), ownerId: 'no', visibility: 'private' }), row.id, 'journey')!;
  assert.ok(!('ownerId' in sanitized) && !('visibility' in sanitized));
  const settle = (item: SettlementLine) => settleLedger(people, [item], {}, 'USD', x => x.total);
  assert.deepEqual(settle({ ...entry, ...row, ...sanitized }), settle(row));
}
for (const currency of ['JPY', 'USD', 'KWD']) {
  const scale = currency === 'JPY' ? 1 : currency === 'KWD' ? 1000 : 100;
  for (let i = 1; i <= 200; i++) {
    const total = (100 + i) / scale;
    const first = String(i / scale);
    const rest = allocationRemainder({ a: first }, 'b', ids, total, currency);
    assert.equal(rest, String(100 / scale));
    const result = resolve({ ...exact, shares: { a: first, b: rest, c: '0' }, multiple: true, paid: { a: first, b: rest } }, total, currency);
    assert.ok(!result.error);
    assert.deepEqual(result.preview, { a: Number(first), b: Number(rest), c: 0 });
  }
}
console.log('Receipt allocation and repayment checks passed (including 600 zero/two/three-decimal round trips).');
