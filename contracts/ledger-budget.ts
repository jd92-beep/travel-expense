import { convertAmount, getReceiptTripAmount, knownRate, perHkdForCurrency } from './ledger-currency';
import { currencyDigits, majorUnits, minorUnits, moneySum } from './ledger-money';
import { amountEntry } from './repayment';
import { isExpenseReceipt } from './settlement';

type Rates = Parameters<typeof convertAmount>[3] & { tripCurrency?: string };
type Calendar = { startDate?: string; endDate?: string; itinerary?: { date?: string }[] };
type Entry = Parameters<typeof getReceiptTripAmount>[0] & Parameters<typeof isExpenseReceipt>[0] & {
  date: string; originalCurrency?: string; category?: string; payment?: string;
};
type Period = 'before' | 'during' | 'after' | 'undated';
const day = 86_400_000;

function dayNumber(value?: string) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time / day : NaN;
}

// A partial itinerary, a day with no receipts, DST and pre-trip purchases
// cannot change the number of travel days. Today is a destination-local date.
export function travelWindow(calendar: Calendar, today: string) {
  let start = dayNumber(calendar.startDate);
  let end = dayNumber(calendar.endDate);
  if (!(end >= start)) {
    const dates = (calendar.itinerary || []).map(d => dayNumber(d.date)).filter(Number.isFinite);
    if (dates.length) {
      start = Math.min(...dates);
      end = Math.max(...dates);
    }
  }
  const now = dayNumber(today);
  const count = end >= start ? end - start + 1 : 0;
  const phase: Period = !count || !Number.isFinite(now) ? 'undated' : now < start ? 'before' : now > end ? 'after' : 'during';
  return {
    phase, count,
    elapsed: phase === 'after' ? count : phase === 'during' ? now - start + 1 : 0,
    remaining: phase === 'before' ? count : phase === 'during' ? end - now + 1 : 0,
  };
}

export function dailyAverage(total: number, count: number, currency: string) {
  if (count < 1 || !Number.isFinite(total)) return 0;
  const units = minorUnits(total, currency);
  return majorUnits(Math.sign(units) * Math.round(Math.abs(units) / count), currency);
}

export function hasLargeCost(row: { category?: string }) {
  return row.category === 'flight' || row.category === 'lodging' || row.category === 'transport';
}

/** Shared calendar bucket for summaries, search and undated imports. */
export function ledgerDay(date?: string) {
  return Number.isFinite(dayNumber(date)) ? date! : '';
}

// Compute one comparable amount (including a signed credit). A missing rate
// must never masquerade as an HKD price; zero is distinct from unpriced.
export function ledgerUnits(r: Entry, state: Rates, currency: string): number | null {
  const source = String(r.currency || r.originalCurrency || state.tripCurrency || 'JPY').toUpperCase();
  if (!Number.isFinite(Number(r.total))) return null;
  if (source !== currency && (!knownRate(state, currency)
    || !(knownRate(state, source) || Number(r.exchangeRate) > 0 || Number(r.hkdAmount)))) return null;
  try {
    const value = getReceiptTripAmount(r.currency ? r : { ...r, currency: source }, state, currency);
    return minorUnits(value, currency);
  } catch { return null; }
}

// Use integer amounts at the same boundary as settlement. Also retain actual
// saved HKD values for breakdowns; a current FX quote is not historical cost.
export function summarizeExpenses<T extends Entry>(receipts: T[], state: Rates, currency: string) {
  const totals = new Map<string, number>();
  const categories = new Map<string, number>();
  const payments = new Map<string, number>();
  const members = new Map<T, number>();
  let total = 0, unpriced = 0, count = 0;
  const amount = (units: number) => majorUnits(units, currency);
  const add = (dest: Map<string, number>, key: string, units: number) => dest.set(key, (dest.get(key) || 0) + units);
  for (const r of receipts) {
    if (!isExpenseReceipt(r)) continue;
    count++;
    const units = ledgerUnits(r, state, currency);
    if (units == null || !Number.isSafeInteger(total + units)) { unpriced++; continue; }
    total += units;
    members.set(r, amount(units));
    add(totals, ledgerDay(r.date), units);
    add(categories, r.category || '', units);
    add(payments, r.payment || '', units);
  }
  const major = (map: Map<string, number>) => new Map(Array.from(map, ([key, n]) => [key, amount(n)]));
  const dates = major(totals);
  return {
    currency, total: amount(total), count, unpriced, dates, categories: major(categories), payments: major(payments),
    trend: [...dates.entries()].filter(([date]) => !!date).sort(([a], [b]) => a.localeCompare(b)), amounts: members,
  };
}

export type ExpenseSummary = ReturnType<typeof summarizeExpenses>;

// The display quote applies only to the budget. Amounts spent in HKD retain
// each receipt's original snapshot. Never convert the stored budget on view.
export function budgetSnapshot(summary: Pick<ExpenseSummary, 'currency' | 'total' | 'dates' | 'unpriced'>,
  state: Rates & { budget: number }, tripCurrency: string, calendar: Calendar, today: string) {
  const { currency, total: spent, unpriced } = summary;
  const dates = travelWindow(calendar, today);
  const todaySpent = summary.dates.get(today) || 0;
  const original = Number(state.budget) || 0;
  const budget = original > 0 ? convertAmount(original, tripCurrency, currency, state) : 0;
  const safe = (n: number) => Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER / (10 ** currencyDigits(currency));
  const unavailable = !safe(budget) || !safe(budget - spent) || !safe(budget - spent + todaySpent)
    || (original > 0 && budget === 0) || unpriced > 0;
  const enabled = !unavailable && budget > 0;
  const units = (value: number) => minorUnits(value, currency);
  const amount = (value: number) => majorUnits(value, currency);
  const left = enabled ? units(budget) - units(spent) : 0;
  const todayUnits = units(todaySpent);
  // Divide what was available at the start of today, then subtract today's
  // spend. Spending $1 reduces today's allowance by $1, not by $1 / days.
  const pool = dates.phase === 'during' ? left + todayUnits : left;
  const allowance = enabled && dates.remaining ? Math.floor(Math.max(0, pool) / dates.remaining) : 0;
  const todayLeft = dates.phase === 'during' ? Math.min(left, allowance - todayUnits) : allowance;
  const fraction = enabled ? units(spent) * 100 / units(budget) : 0;
  const percent = Math.round(fraction);
  const percentage = percent === 0 && fraction !== 0 ? (fraction > 0 ? '<1%' : '>-1%')
    : percent === 100 && left !== 0 ? (left < 0 ? '>100%' : '<100%') : percent + '%';
  const averageDays = dates.phase === 'during' ? dates.elapsed : dates.count;
  return {
    currency, tripCurrency, original, unavailable, unpriced, enabled, budget: Number.isFinite(budget) ? budget : 0, spent, todaySpent,
    over: enabled && left < 0, percent, percentage, progress: Math.min(100, Math.max(0, fraction)),
    phase: dates.phase, count: dates.count, elapsed: dates.elapsed, daysLeft: dates.remaining, balance: amount(left),
    daily: enabled ? dailyAverage(budget, dates.count, currency) : 0,
    average: dailyAverage(spent, averageDays, currency),
    dailyRemaining: enabled && dates.remaining ? amount(Math.floor(Math.max(0, left) / dates.remaining)) : 0,
    allowance: amount(allowance),
    available: enabled && dates.remaining ? amount(Math.max(0, todayLeft)) : 0,
    dayOver: enabled && dates.phase === 'during' && todayLeft < 0 ? amount(-todayLeft) : 0,
    approximate: tripCurrency !== currency,
  };
}
export type BudgetSnapshot = ReturnType<typeof budgetSnapshot>;

export function budgetEntry(text: string, state: Rates, tripCurrency: string, currency: string, original: number) {
  const typed = amountEntry(text, currency);
  const quote = convertAmount(original, tripCurrency, currency, state);
  if (typed == null) return { error: '請輸入有效的 ' + currency + ' 預算（最多 ' + currencyDigits(currency) + ' 位小數）。' };
  if (!Number.isFinite(quote) || (quote === 0 && original > 0)) return { error: '請轉到旅程幣種 ' + tripCurrency + ' 編輯預算。' };
  if (typed === quote) return { value: original };
  const value = convertAmount(typed, currency, tripCurrency, state);
  return !Number.isFinite(value) || value > 1_000_000_000 || (typed > 0 && value === 0)
    ? { error: '折算後金額超出範圍，請用 ' + tripCurrency + ' 輸入。' }
    : { value };
}

export function budgetCurrencies(tripCurrency: string, tripCodes: string[], receipts: Entry[], state: Rates) {
  const codes = new Set(['HKD', tripCurrency]);
  const include = (code?: string) => {
    const normalized = String(code || '').toUpperCase();
    if (knownRate(state, normalized) && /^[A-Z]{3}$/.test(normalized)) codes.add(normalized);
  };
  for (const code of tripCodes) if (codes.size < 6) include(code);
  for (const row of receipts) {
    if (codes.size >= 6) break;
    if (isExpenseReceipt(row)) include(row.currency || row.originalCurrency);
  }
  return [...codes];
}

export function budgetRateKey(state: Rates, from: string, to: string) {
  return [from, to, perHkdForCurrency(state, from), perHkdForCurrency(state, to)].join(':');
}

type Bucket = { id: string; name: string; color: string; icon?: string };

// Match categories by stable ID, not by their translated display text. An
// unfamiliar payment is still money. Keep zero-net buckets and net refunds.
export function expenseBuckets(catalog: readonly Bucket[], summary: ExpenseSummary, hkd: ExpenseSummary, field: 'categories' | 'payments') {
  const index = new Map(catalog.map(b => [b.id, b]));
  const source = summary[field], converted = hkd[field];
  const buckets = catalog.filter(b => source.has(b.id)).map(b => ({
    ...b, total: source.get(b.id)!, totalHkd: converted.get(b.id) ?? 0,
  }));
  const other = [...source.keys()].filter(id => !index.has(id));
  if (other.length) buckets.push({
    id: 'unknown', name: field === 'categories' ? '未分類' : '其他方式', color: '#64748b',
    total: moneySum(other.map(id => source.get(id)!), summary.currency),
    totalHkd: moneySum(other.map(id => converted.get(id) || 0), 'HKD'),
  });
  return buckets;
}

export function budgetDisplayCurrency(preference: string | undefined, primary: string, available: string[]) {
  return preference && available.includes(preference) ? preference : preference ? primary : 'HKD';
}

// The zero axis can be anywhere between the top (only refunds) and the
// bottom (only charges). Express all coordinates in one chart space.
export function chartRange(trend: Array<[string, number]>, daily: number) {
  let low = 0, high = Math.max(daily, 0);
  let peak: [string, number] | undefined;
  for (const point of trend) {
    if (point[1] < low) low = point[1];
    if (point[1] > high) high = point[1];
    if (point[1] > (peak?.[1] || 0)) peak = point;
  }
  const span = high - low || 1;
  return {
    peak, zero: -low / span * 100, line: (daily - low) / span * 100,
    bar: (value: number) => ({ bottom: (Math.min(0, value) - low) / span * 100, height: Math.abs(value) / span * 100 }),
  };
}
