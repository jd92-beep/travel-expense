import assert from 'node:assert/strict';
import { budgetCurrencies, budgetDisplayCurrency, budgetEntry, budgetSnapshot, chartRange, dailyAverage,
  expenseBuckets, summarizeExpenses, travelWindow } from '../../contracts/ledger-budget';
import { convertAmount } from '../../contracts/ledger-currency';
import { currencyOfTrip, tripEditKey } from '../../contracts/trip-currency';
import { minorUnits } from '../../contracts/ledger-money';

const state = { rate: 20.36, tripCurrency: 'USD', budget: 100, rateTable: {
  USD: { perHkd: 0.125 }, GBP: { perHkd: 0.09376 }, KWD: { perHkd: 0.04 },
} };
const start = '2026-03-07', today = '2026-03-08', end = '2026-03-09';
const calendar = { startDate: start, endDate: end, itinerary: [{ date: start }, { date: end }] };
const expense = { total: 10.01, store: 'Lunch', currency: 'USD', date: today, category: 'food', payment: 'cash' };
const refund = { ...expense, total: -1.82, category: 'misc', payment: 'purse' };
const early = { ...expense, date: '2026-03-02', total: 20, category: 'flight' };
const actual = [expense, refund, early, { ...expense, date: start, total: 13.45 }];
const rows = [...actual, { ...expense, store: '⏳ OCR', total: 900 }, { ...expense, isSettlement: true, total: 5 },
  { ...expense, recordKind: 'settlement', total: 2 }, { ...expense, deletedAt: 1, total: 12 }];
const summary = summarizeExpenses(rows, state, 'USD');
const hk = summarizeExpenses(rows, state, 'HKD');
const daily = (date: string) => budgetSnapshot(summary, state, 'USD', calendar, date);
assert.deepEqual(travelWindow(calendar, today), { phase: 'during', elapsed: 2, remaining: 2, count: 3 });
assert.equal(travelWindow({ itinerary: [...calendar.itinerary, { date: '2026-02-30' }] }, today).count, 3);
assert.equal(travelWindow({ startDate: '2024-02-28', endDate: '2024-03-01' }, '2024-02-29').count, 3);
assert.equal(travelWindow({ startDate: '2026-02-29', endDate: '2026-03-01' }, today).phase, 'undated');
assert.equal(travelWindow({ startDate: end, endDate: start }, today).count, 0);
assert.equal(travelWindow(calendar, '2026-03-06').remaining, 3);
assert.equal(travelWindow(calendar, end).remaining, 1);
assert.equal(summary.count, 4);
assert.equal(summary.total, 41.64);
assert.equal(summary.dates.get(today), 8.19);
assert.equal(hk.total, 333.12);
assert.equal(summary.trend[0][0], '2026-03-02');
assert.equal(daily(today).balance, 58.36);
assert.equal(daily(today).allowance, 33.27);
assert.equal(daily(today).available, 25.08);
assert.equal(daily(end).available, 58.36);
assert.equal(daily('2026-03-06').available, 19.45);
assert.equal(daily('2026-03-10').available, 0);
assert.equal(daily('2026-03-10').average, 13.88);
assert.equal(daily('2026-03-10').daysLeft, 0);
assert.equal(budgetSnapshot(summary, { ...state, budget: 0 }, 'USD', calendar, today).enabled, false);
assert.equal(budgetSnapshot(summary, { ...state, budget: 41.64 }, 'USD', calendar, today).over, false);
assert.equal(budgetSnapshot(summary, { ...state, budget: 41.63 }, 'USD', calendar, today).over, true);
assert.equal(budgetSnapshot(summary, { ...state, budget: 41.63 }, 'USD', calendar, today).balance, -0.01);
assert.equal(budgetSnapshot(summary, { ...state, budget: 41.63 }, 'USD', calendar, today).percentage, '>100%');
assert.equal(budgetSnapshot(summary, { ...state, budget: 41.65 }, 'USD', calendar, today).percentage, '<100%');
assert.equal(budgetSnapshot(summary, { ...state, budget: 42 }, 'USD', calendar, today).dayOver, 3.92);
assert.equal(budgetSnapshot(summary, { ...state, budget: Number.MAX_SAFE_INTEGER }, 'USD', calendar, today).unavailable, true);
assert.equal(budgetSnapshot(hk, state, 'USD', calendar, today).budget, 800);
assert.equal(budgetSnapshot(hk, state, 'ZZZ', calendar, today).unavailable, true);
const unknown = summarizeExpenses([{ ...expense, currency: 'ZZZ' }], state, 'HKD');
assert.equal(unknown.unpriced, 1);
assert.equal(budgetSnapshot(unknown, state, 'USD', calendar, today).enabled, false);
assert.equal(summarizeExpenses([{ ...expense, currency: 'ZZZ', hkdAmount: 42 }], state, 'HKD').total, 42);
assert.equal(summarizeExpenses([{ ...expense, currency: 'ZZZ', exchangeRatePinned: true, exchangeRate: .5 }], state, 'HKD').total, 20.02);
assert.equal(summarizeExpenses([{ ...expense, date: '' }], state, 'USD').trend.length, 0);
assert.equal(summarizeExpenses([{ ...expense, date: '' }], state, 'USD').total, 10.01);
assert.equal(summarizeExpenses([{ ...expense, date: '', hkdAmount: 65 }], state, 'HKD').total, 65);
assert.equal(summarizeExpenses([{ ...expense, total: Infinity }], state, 'USD').unpriced, 1);
const prices = expenseBuckets([{ id: 'cash', name: '現金', color: 'blue' }], summary, hk, 'payments');
assert.deepEqual(prices.map(p => [p.id, p.total, p.totalHkd]), [['cash', 43.46, 347.68], ['unknown', -1.82, -14.56]]);
const net = summarizeExpenses([expense, { ...expense, total: -10.01 }], state, 'USD');
assert.equal(net.categories.get('food'), 0);
assert.equal(dailyAverage(-1.05, 2, 'USD'), -0.53);
assert.equal(dailyAverage(1.05, 2, 'USD'), 0.53);
assert.deepEqual(chartRange([['a', -10], ['b', 30]], 20).bar(-10), { bottom: 0, height: 25 });
assert.deepEqual(chartRange([['a', -10], ['b', 30]], 20).bar(20), { bottom: 25, height: 50 });
assert.equal(chartRange([['a', -10]], 0).peak, undefined);
assert.equal(convertAmount(100, 'HKD', 'GBP', state), 9.38);
assert.equal(convertAmount(1.005, 'HKD', 'HKD', state), 1.01);
assert.equal(convertAmount(-1.005, 'HKD', 'HKD', state), -1.01);
assert.equal(convertAmount(1.01, 'HKD', 'KWD', state), .04);
assert.equal(convertAmount(0.003, 'KWD', 'HKD', state), 0.08);
assert.equal(convertAmount(42000, 'JPY', 'HKD', state), 2062.87);
assert.deepEqual(budgetEntry('2,062.87', state, 'JPY', 'HKD', 42000), { value: 42000 });
assert.deepEqual(budgetEntry('0', state, 'JPY', 'HKD', 42000), { value: 0 });
assert.deepEqual(budgetEntry('100', state, 'GBP', 'HKD', 0), { value: 9.38 });
assert.deepEqual(budgetEntry('0.001', state, 'KWD', 'KWD', 0), { value: .001 });
assert.deepEqual(budgetEntry('１，０００.５０', state, 'USD', 'USD', 0), { value: 1000.5 });
assert.ok(budgetEntry('.01', state, 'KWD', 'HKD', 0).error);
assert.ok(budgetEntry('8.1', state, 'JPY', 'JPY', 20).error);
for (const text of [' ', '', '-', '¥', '.001', '1.00001', '-1', '11,00', '2e5', 'NaN', '1000000001']) {
  assert.ok(budgetEntry(text, state, 'USD', 'HKD', 100).error, text);
}
assert.deepEqual(budgetCurrencies('HKD', ['HKD'], [], state), ['HKD']);
assert.deepEqual(budgetCurrencies('JPY', ['hkd', 'JPY', 'ZZZ', 'KWD', 'GBP', 'USD', 'EUR', 'CNY'], rows, state),
  ['HKD', 'JPY', 'KWD', 'GBP', 'USD', 'EUR']);
assert.equal(budgetDisplayCurrency('EUR', 'USD', ['HKD', 'USD']), 'USD');
assert.equal(currencyOfTrip({ currencies: ['HKD'] }, 'JPY'), 'HKD');
assert.equal(currencyOfTrip({ currencies: ['HKD', 'USD'], intelligence: { primaryCurrency: 'hkd', source: 'manual' } }), 'HKD');
assert.notEqual(tripEditKey({ id: 'x', budget: 5 }), tripEditKey({ id: 'x', budget: 6 }));
assert.notEqual(tripEditKey({ id: 'x', sharing: { role: 'editor' } }), tripEditKey({ id: 'x', sharing: { role: 'viewer' } }));

for (const currency of ['JPY', 'USD', 'KWD']) {
  const divisor = currency === 'JPY' ? 1 : currency === 'USD' ? 100 : 1000;
  for (let i = 1; i <= 450; ++i) {
    const budget = (10001 + i * 11) / divisor;
    const startSpend = (i * 13) % 8000;
    const spend = ((i * 7919) % 11000) - 1800;
    const r = { ...expense, currency };
    const stats = summarizeExpenses([{ ...r, date: start, total: startSpend / divisor }, { ...r, total: spend / divisor }], state, currency);
    const b = budgetSnapshot(stats, { ...state, budget }, currency, calendar, today);
    const left = 10001 + i * 11 - startSpend - spend;
    assert.equal(minorUnits(b.balance, currency), left);
    assert.equal(minorUnits(b.available, currency), Math.max(0, Math.floor((10001 + i * 11 - startSpend) / 2) - spend));
    assert.equal(b.over, left < 0);
    const entered = String(convertAmount(budget, currency, 'HKD', state));
    assert.equal(budgetEntry(entered, state, currency, 'HKD', budget).value, budget);
  }
}
console.log('Budget dates, quotes, historical balances, refunds, sparse charts and 1,350 allowance cases passed.');
