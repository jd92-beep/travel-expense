import assert from 'node:assert/strict';
import {
  appRatePatchFromSnapshot, clearCurrencyCache, convertReference, fetchLiveCurrencySnapshot, loadCurrencySnapshot,
  marketSource, pairSnapshot, parseReferenceAmount, usableSnapshot, type CurrencySnapshot, type RateState,
} from '../../contracts/market-rates';
import { accountingRate, fixedRatePatch, parseFixedRate, settingsFixedRate } from '../../contracts/rate-mode';
import { mergeRateSettings, readRateSettings } from '../../contracts/rate-settings';

const now = Date.now();
const rates = { HKD: 1, JPY: 21.24567891234, USD: 0.125 };
const snapshot: CurrencySnapshot = { source: marketSource, base: 'HKD', fetchedAt: now, rates };
const ledger: RateState = { rate: 17, rateMode: 'live', rateTable: { USD: { currency: 'USD', perHkd: 0.1, source: 'manual', fetchedAt: now } } };
const fixed: RateState = { ...ledger, rateMode: 'fixed' };
assert.equal(appRatePatchFromSnapshot(snapshot).rate, rates.JPY);
assert.equal(convertReference(10.05, 'HKD', 'USD', fixed, snapshot), 1.01);
assert.equal(convertReference(10.05, 'HKD', 'USD', ledger, snapshot), 1.26);
assert.equal(convertReference(1, 'USD', 'JPY', ledger, snapshot), 170);
assert.equal(convertReference(1, 'USD', 'JPY', fixed, snapshot), 170);
assert.equal(pairSnapshot(ledger, snapshot, 'USD', 'EUR'), null);
assert.equal(convertReference(10, 'USD', 'EUR', ledger, snapshot), 11.8);
assert.equal(convertReference(10, 'USD', 'ZZZ', ledger, snapshot), NaN);
assert.equal(accountingRate(ledger, 'ZZZ'), undefined);
assert.equal(settingsFixedRate(fixed, 'EUR'), undefined);
assert.equal(settingsFixedRate(fixed, 'USD'), .1);
assert.equal(fixedRatePatch(ledger, 'HKD', 25).rateTable?.HKD.perHkd, 1);
assert.equal(fixedRatePatch(ledger, 'usd', .12).rate, undefined);
assert.equal(parseReferenceAmount(' －１２，０００.５０ '), -12000.5);
assert.equal(parseFixedRate('1,234.5678912'), 1234.5678912);
for (const text of ['0xff', 'Infinity', '1e5', '1,23', '9..9', '1.2xyz']) {
  assert.equal(parseReferenceAmount(text), NaN);
  assert.equal(parseFixedRate(text), NaN);
}
for (const time of [now - 3600001, now + 3600000, Infinity, NaN]) {
  assert.equal(usableSnapshot({ ...snapshot, fetchedAt: time }), null);
}
assert.equal(usableSnapshot({ ...snapshot, updatedAt: now, nextUpdateAt: now }), null);
assert.equal(usableSnapshot({ ...snapshot, updatedAt: now - 4 * 86400000 }), null);
assert.equal(usableSnapshot({ ...snapshot, updatedAt: now + 3600000 }), null);
assert.equal(usableSnapshot({ ...snapshot, rates: { HKD: 2, JPY: 19 } }), null);
assert.deepEqual(mergeRateSettings(fixed, { rate: 88 }), {});
assert.deepEqual(mergeRateSettings(fixed, { rateMode: 'live' }), {});
assert.equal(mergeRateSettings(ledger, { rate: 20 }).rateTable?.JPY.perHkd, 20);
assert.equal(mergeRateSettings(ledger, { rate: 20, rateTable: appRatePatchFromSnapshot(snapshot).rateTable }).rate, rates.JPY);
for (const perHkd of [-1, 0, 1e-310, NaN, Infinity, '4', {}, []]) {
  assert.deepEqual(readRateSettings({ rateMode: 'live', rate: 42, rateTable: { USD: { currency: 'USD', perHkd } } }), {});
}
const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const originalFetch = globalThis.fetch;
let last = '';
try {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: () => last, setItem: (_key: string, raw: string) => { last = raw; }, removeItem: () => { last = ''; },
  } });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  globalThis.fetch = async () => {
    await gate;
    return Response.json({ result: 'success', rates });
  };
  const late = fetchLiveCurrencySnapshot();
  clearCurrencyCache();
  release();
  await assert.rejects(late, /已清除/);
  assert.equal(loadCurrencySnapshot(), null);
  const next = await fetchLiveCurrencySnapshot();
  assert.deepEqual(loadCurrencySnapshot(), JSON.parse(JSON.stringify(next)));
} finally {
  globalThis.fetch = originalFetch;
  if (original) Object.defineProperty(globalThis, 'localStorage', original);
  else Reflect.deleteProperty(globalThis, 'localStorage');
}
console.log('rate contracts: fixed choices, exact money, partial snapshots, timestamps and reset passed');
