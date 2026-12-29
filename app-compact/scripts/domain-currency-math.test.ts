import assert from 'node:assert/strict';
import {
  budgetDayCount,
  computeSettlements,
  dailyBudgetAmount,
  getReceiptHkdAmount,
  getReceiptTripAmount,
  getResolvedTripCurrency,
  getTripPhase,
  roundZeroSum,
  sharePercents,
  todayForReceipts,
} from '../src/lib/domain.ts';
import { amountToHkd, formatReceiptAmount, hkdToCurrency, perHkdForCurrency, receiptForeign, receiptHkd } from '../src/lib/currency.ts';
import { migrateAppState, stampReceiptForTrip } from '../src/domain/trip/normalize.ts';
import { settingsFixedRate } from '../src/lib/rateMode.ts';
import type { AppState, Receipt } from '../src/lib/types.ts';

const baseState = {
  rate: 20.36,
  tripCurrency: 'JPY',
  budget: 0,
  tripDateRange: { start: '2026-04-20', end: '2026-04-25' },
  trips: [{
    id: 'trip_a',
    name: 'Nagoya',
    startDate: '2026-04-20',
    endDate: '2026-04-25',
    currencies: ['HKD', 'JPY'],
    timezones: ['Asia/Tokyo'],
    active: true,
  }],
  activeTripId: 'trip_a',
  persons: [{ id: 'p_a', name: 'A', emoji: 'a', color: '#000' }, { id: 'p_b', name: 'B', emoji: 'b', color: '#111' }],
} as unknown as AppState;

function receipt(patch: Partial<Receipt>): Receipt {
  return {
    id: 'r1',
    store: 's',
    total: 1000,
    date: '2026-04-20',
    category: 'food',
    payment: 'cash',
    personId: 'p_a',
    splitMode: 'shared',
    createdAt: 1,
    ...patch,
  } as Receipt;
}

// --- currency case normalization ---
assert.equal(getReceiptHkdAmount(receipt({ total: 2036, currency: 'hkd' }), baseState), 2036,
  "lowercase 'hkd' must take the HKD identity branch (was converted via rate)");
assert.equal(getReceiptTripAmount(receipt({ total: 1000, currency: 'jpy' }), baseState, 'JPY'), 1000,
  "lowercase 'jpy' receipt on a JPY trip must be identity (was round-tripped via HKD)");
assert.equal(
  getResolvedTripCurrency({ ...baseState, trips: [{ ...(baseState as any).trips[0], currencies: ['hkd', 'jpy'] }] } as AppState, (baseState as any).trips[0]),
  'JPY',
  "lowercase 'hkd' entry must not win the non-HKD pick",
);

// --- rate floor: pinned rate below 0.1 (GBP-class) must not clamp to 0.1 ---
const pinned = receipt({ total: 100, currency: 'GBP', exchangeRate: 0.095, exchangeRatePinned: true, hkdAmount: 1053 });
assert.equal(getReceiptHkdAmount(pinned, baseState), Math.round(100 / 0.095),
  'pinned rate 0.095 must convert with the real rate, not the 0.1 floor');
assert.equal(stampReceiptForTrip(baseState, pinned).hkdAmount, 1053, 'legacy whole HKD snapshot survives rehydration');
assert.equal(stampReceiptForTrip(baseState, { ...pinned, hkdAmount: undefined }).hkdAmount, 1052.63);
assert.equal(receiptHkd(20.1, 20), 1.01, 'decimal half-cent rounds away from zero');
assert.equal(receiptHkd(-20.1, 20), -1.01);
assert.equal(receiptHkd(0.01, 1e-7), 100000);
assert.equal(receiptForeign(1.5, 0.67), 1.01);
assert.equal(formatReceiptAmount(1000.33), '1,000.33');
assert.equal(formatReceiptAmount(1000), '1,000');
for (const exchangeRatePinned of [false, true]) {
  const split = receipt({ total: 33.33, currency: 'JPY', exchangeRate: 20, exchangeRatePinned });
  const first = stampReceiptForTrip(baseState, split);
  const reloaded = migrateAppState({ ...baseState, rate: 25, receipts: [first] }).receipts[0];
  assert.equal(first.hkdAmount, 1.67);
  assert.equal(reloaded.hkdAmount, 1.67);
  assert.equal(getReceiptHkdAmount(reloaded, baseState), 1.67);
  assert.equal(getReceiptTripAmount(reloaded, baseState, 'HKD'), 1.67);
  assert.equal(getReceiptTripAmount(reloaded, baseState, 'JPY'), 33.33);
  const old = stampReceiptForTrip(baseState, { ...split, hkdAmount: 2 });
  assert.equal(getReceiptHkdAmount(old, baseState), 2, 'legacy snapshot survives even with >10% rounding difference');
}
const stampedPound = stampReceiptForTrip(baseState, receipt({ total: 95, currency: 'GBP', exchangeRate: 0.095, exchangeRatePinned: true }));
assert.equal(stampedPound.exchangeRate, 0.095, 'stamping must not replace a valid small rate');
assert.equal(stampedPound.hkdAmount, 1000, '95 GBP at 0.095 GBP/HKD is exactly HKD 1000');
assert.equal(getReceiptHkdAmount(receipt({ total: 5, currency: 'GBP', exchangeRate: 0.005, exchangeRatePinned: true }), baseState), 1000,
  'valid rates must not acquire a new hidden lower bound');
for (const badRate of [NaN, Infinity, -2, 0]) {
  const stamped = stampReceiptForTrip(baseState, receipt({ total: 2036, currency: 'JPY', exchangeRate: badRate }));
  assert.equal(stamped.exchangeRate, 20.36);
  assert.equal(stamped.hkdAmount, 100);
}
assert.equal(stampReceiptForTrip(baseState, receipt({ total: 95, currency: 'HKD', exchangeRate: 0.095 })).hkdAmount, 95,
  'HKD always uses identity conversion, even with an invalid legacy currency rate');

// --- zero / negative totals ---
assert.equal(getReceiptHkdAmount(receipt({ total: 0, currency: 'JPY' }), baseState), 0);
assert.equal(getReceiptHkdAmount(receipt({ total: -500, currency: 'JPY' }), baseState), -24.56,
  'negative totals convert (refund) rather than NaN');

// --- multi-currency trip amount via HKD anchor ---
const krw = receipt({ total: 175000, currency: 'KRW' });
const krwHkd = getReceiptHkdAmount(krw, baseState); // 175000 / 175 fallback
assert.equal(krwHkd, 1000);
assert.equal(getReceiptTripAmount(krw, baseState, 'JPY'), Math.round(hkdToCurrency(1000, 'JPY', baseState)));

// --- missing rate: perHkdForCurrency must not 1:1 a missing exotic as HKD when fallback exists ---
const usdLedger: AppState = {
  ...baseState, tripCurrency: 'USD', rateMode: 'fixed', rate: 0.13,
  rateTable: { USD: { currency: 'USD', perHkd: 0.13, source: 'manual', fetchedAt: 1000 } },
};
assert.equal(perHkdForCurrency(usdLedger, 'USD'), 0.13);
assert.equal(perHkdForCurrency(usdLedger, 'jpy'), 20.36);
assert.equal(settingsFixedRate(usdLedger, 'JPY'), undefined, 'an offline reference is not a confirmed rate');
assert.equal(settingsFixedRate(usdLedger, 'EUR'), undefined);
assert.equal(settingsFixedRate(usdLedger, 'USD'), 0.13);
assert.equal(stampReceiptForTrip(usdLedger, receipt({ total: 300, currency: 'JPY' })).hkdAmount, 14.73);
assert.equal(stampReceiptForTrip(usdLedger, receipt({ total: 300, currency: 'JPY', exchangeRate: 15, hkdAmount: 20 })).hkdAmount, 20);
assert.equal(perHkdForCurrency({ ...usdLedger, rate: 19 }, 'JPY'), 19, 'an independent historical JPY scalar remains valid');
assert.equal(perHkdForCurrency({ ...usdLedger, rateTable: {
  ...usdLedger.rateTable, JPY: { currency: 'JPY', perHkd: 0.13, source: 'manual', fetchedAt: 1001 },
} }, 'JPY'), 0.13, 'an explicit JPY rate wins even if equal to another currency');
assert.equal(perHkdForCurrency({ ...usdLedger, rateTable: {
  ...usdLedger.rateTable, JPY: usdLedger.rateTable!.USD,
} }, 'JPY'), 20.36, 'a mismatched currency tag does not override the reference rate');
assert.equal(perHkdForCurrency(baseState, 'KRW'), 175);
assert.equal(amountToHkd(175000, 'KRW', baseState), 1000);
assert.equal(hkdToCurrency(1000, 'KRW', baseState), 175000);

// --- trip date math: no crash on missing tripDateRange ---
const bare = { ...baseState, tripDateRange: undefined as any, trips: [{ ...(baseState as any).trips[0], startDate: '', endDate: '' }] } as unknown as AppState;
assert.doesNotThrow(() => todayForReceipts(bare), 'todayForReceipts must not crash without tripDateRange');
assert.equal(getTripPhase(bare, '2026-04-20'), 'trip', 'empty bounds must not classify every date as post');

// --- dailyBudget shared helper ---
const itin = [{ date: '2026-04-20' }, { date: '2026-04-21' }] as any[];
assert.equal(budgetDayCount({ ...baseState, budget: 6000 } as AppState, itin), 6, 'a sparse itinerary must not inflate daily allowance');
assert.equal(dailyBudgetAmount({ ...baseState, budget: 6000 } as AppState, itin), 1000);
assert.equal(dailyBudgetAmount({ ...baseState, budget: 6000 } as AppState, []), Math.round(6000 / 6), 'falls back to trip date span');

// --- settlement / split edge cases ---
const settled = computeSettlements({
  ...baseState,
  receipts: [
    receipt({ id: 'r1', total: 1000, personId: 'p_a', splitMode: 'shared' }),
    receipt({ id: 'r2', total: 0, personId: 'p_b', splitMode: 'shared' }),
    receipt({ id: 'r3', total: -200, personId: 'p_a', splitMode: 'shared' }),
  ],
} as AppState);
assert.equal(settled.sharedTotal, 800, 'negative (refund) shared receipt nets against the shared total');
assert.equal(settled.sharedByPayer[0], 800);

const zeros = computeSettlements({
  ...baseState,
  shareRatios: { p_a: 0, p_b: 0 },
  receipts: [receipt({ total: 1000, personId: 'p_a', splitMode: 'shared' })],
} as AppState);
assert.equal(zeros.transfers.length, 1, 'all-zero ratios still settle via equal split');
assert.equal(zeros.transfers[0].amount, 500);

// --- roundZeroSum keeps integer totals exact ---
const rounded = roundZeroSum([0.4, 0.4, -0.3]);
assert.equal(rounded.reduce((a, b) => a + b, 0), Math.round(0.5));
assert.ok(rounded.every((v) => Number.isInteger(v)));

// --- sharePercents sums to 100 and matches settlement's missing-key rule ---
const percents = sharePercents(['p_a', 'p_b', 'p_c'], { p_a: 50, p_b: 50 });
assert.equal(percents.reduce((a, b) => a + b, 0), 100);
assert.deepEqual(percents, [34, 33, 33], 'unset person takes the mean of positive ratios (50) → equal thirds, remainder to first');
const legacy = sharePercents(['p_a', 'p_b'], { p_a: 1, p_b: 1 });
assert.deepEqual(legacy, [50, 50]);


// Missing-rate legacy rows must keep their purchase/refund snapshot across hydration
// and subsequent changes to the live rate. Exercise the full migration/read path.
for (const sign of [-1, 1]) {
  for (const originalAmount of [32, 99, 1_000, 4_371]) {
    for (const snapshotHkd of [3, 5, 75, 223]) {
      const original = receipt({ total: sign * originalAmount, hkdAmount: sign * snapshotHkd, currency: 'JPY' });
      const first = migrateAppState({ ...baseState, rate: 25, receipts: [original] }).receipts[0];
      const second = migrateAppState({ ...baseState, rate: 10, receipts: [first] }).receipts[0];
      assert.equal(first.hkdAmount, original.hkdAmount);
      assert.equal(second.hkdAmount, original.hkdAmount);
      assert.equal(getReceiptHkdAmount(second, baseState), original.hkdAmount);
      assert.equal(second.exchangeRate, originalAmount / snapshotHkd);
    }
  }
}

console.log('domain-currency-math: all assertions passed');
