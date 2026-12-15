import assert from 'node:assert/strict';
import { exchangeSummary, rememberedRate, rememberRatePatch, savedLots } from '../src/lib/exchangeLots.ts';
import type { AppState } from '../src/lib/types.ts';

const entry = (amount: string, rate: string, foreign = false) => ({ amount, rate, foreign });
const two = [entry('1,000', '18'), entry('3000', '20')];
assert.deepEqual(exchangeSummary(two), {
  hkd: 4000, foreign: 78000, rate: 19.5, inverse: 0.0512820513, converted: [18000, 60000],
});
assert.equal(exchangeSummary([entry('18000', '18', true), entry('60000', '20', true)])?.rate, 19.5);
assert.equal(exchangeSummary([entry('18000', '18', true), entry('3000', '20')])?.rate, 19.5);
assert.equal(exchangeSummary([entry('100', '.125'), entry('90', '0.15', true)])?.hkd, 700);
assert.equal(exchangeSummary(Array(3).fill(entry('1', '3', true)))?.hkd, 1);
assert.equal(exchangeSummary([entry('1', '1.005')])?.foreign, 1.01);
assert.equal(exchangeSummary([entry('100', '0.1270891234')])?.rate, 0.1270891234);
for (const bad of ['', '0', '-5', '.', '1.', '2,00', '1..2', '1.20000000000', '1e2', '1+1', 'Infinity', 'NaN', '9999999999999999999']) {
  assert.equal(exchangeSummary([two[0], entry('100', bad)]), null, bad);
  assert.equal(exchangeSummary([entry(bad, '10')]), null, bad);
}
assert.equal(exchangeSummary([entry('1', '1000001')]), null);
assert.equal(exchangeSummary([entry('1.002', '10')]), null);
assert.equal(exchangeSummary([entry('1000000000', '1000000')]), null);
assert.equal(exchangeSummary([]), null);
const seed = { activeTripId: 't1', rateMode: 'fixed', rateTable: { JPY: { perHkd: 20, source: 'manual' } } } as AppState;
const upgraded = { ...seed, ...rememberRatePatch(seed, 'JPY'), rateMode: 'live' as const };
assert.equal(rememberedRate(upgraded, 'JPY'), 20);
const state = { ...seed, ...rememberRatePatch(seed, 'JPY', 19.5, two) };
assert.deepEqual(savedLots(state, 'JPY'), two);
assert.equal(rememberedRate(state, 'USD'), undefined);
const other = { ...state, activeTripId: 't2' };
assert.equal(savedLots(other, 'JPY'), undefined);
assert.equal(rememberedRate(other, 'JPY'), undefined);
const second = { ...other, ...rememberRatePatch(other, 'JPY', 23) };
assert.equal(rememberedRate(second, 'JPY'), 23);
assert.equal(rememberedRate({ ...second, activeTripId: 't1' }, 'JPY'), 19.5);
assert.deepEqual(savedLots({ ...second, activeTripId: 't1' }, 'JPY'), two);
assert.deepEqual(rememberRatePatch({ ...upgraded, rateMode: 'fixed', activeTripId: 't2' }, 'JPY'), {});
const prior = { ...seed, ...rememberRatePatch(seed, 'USD', 0.128) };
assert.equal(rememberedRate({ ...prior, ...rememberRatePatch(prior, 'JPY') }, 'JPY'), 20);
const single = { ...state, ...rememberRatePatch(state, 'JPY', 21) };
assert.equal(rememberedRate(single, 'JPY'), 21);
assert.deepEqual(savedLots(single, 'JPY'), two);
console.log('Weighted exchange and per-trip memory tests passed.');
