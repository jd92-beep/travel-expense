import { convertAmount as convertMoney, knownRate, perHkdForCurrency } from './ledger-currency';
export { FALLBACK_PER_HKD, perHkdForCurrency, receiptForeign, receiptHkd } from './ledger-currency';

// One cache and rate convention for both web clients and the Android shell.
// The legacy scalar is JPY per HKD; a manual USD quote must never become that scalar.
export type ExchangeRateEntry = {
  currency: string;
  perHkd: number;
  source: string;
  fetchedAt: number;
};
export type RateState = {
  rate: number;
  rateMode?: 'live' | 'fixed';
  rateTable?: Record<string, ExchangeRateEntry>;
  tripCurrency?: string;
};

export const SUPPORTED_CURRENCIES = [
  'JPY', 'HKD', 'USD', 'KRW', 'TWD', 'CNY', 'EUR', 'GBP', 'AUD', 'SGD', 'THB', 'MYR', 'VND', 'CAD', 'NZD', 'CHF', 'PHP',
  // Phase 1 multi-currency expansion: Europe / Middle East / India / SEA.
  'CZK', 'DKK', 'NOK', 'SEK', 'PLN', 'HUF', 'RON', 'TRY', 'ISK', 'AED', 'SAR', 'ILS', 'INR', 'IDR', 'EGP',
] as const;

export type CurrencyCode = typeof SUPPORTED_CURRENCIES[number];

const CURRENCY_PREFIX: Record<string, string> = {
  HKD: 'HK$',
  JPY: '¥',
  KRW: '₩',
  USD: 'US$',
  TWD: 'NT$',
  CNY: '¥',
  EUR: '€',
  GBP: '£',
  AUD: 'A$',
  SGD: 'S$',
  THB: '฿',
  MYR: 'RM',
  VND: '₫',
  CAD: 'C$',
  NZD: 'NZ$',
  CHF: 'CHF',
  PHP: '₱',
  // --- Phase 1 expansion.
  CZK: 'Kč ',
  DKK: 'DKr ',
  NOK: 'NKr ',
  SEK: 'SKr ',
  PLN: 'zł ',
  HUF: 'Ft ',
  RON: 'lei ',
  TRY: '₺',
  ISK: 'IKr ',
  AED: 'AED ',
  SAR: 'SAR ',
  ILS: '₪',
  INR: '₹',
  IDR: 'Rp ',
  EGP: 'EGP ',
};

export interface CurrencySnapshot {
  base: 'HKD';
  rates: Record<string, number>;
  fetchedAt: number;
  source: string;
  // Provider publication time is distinct from the local retrieval time. Older caches omit it.
  updatedAt?: number;
  nextUpdateAt?: number;
}

const CACHE_KEY = 'boss-japan-tracker:react-currency';
const MAX_AGE = 60 * 60 * 1000; // 1 hour cache
const MAX_PUBLICATION_AGE = 3 * 24 * MAX_AGE;
const REQUEST_TIMEOUT = 8_000;
let pendingSnapshot: Promise<CurrencySnapshot> | undefined;
let generation = 0;
export const marketSource = 'https://www.exchangerate-api.com';

export function validQuote(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && Number.isFinite(1 / value);
}

function validTimestamp(value: unknown): value is number {
  return typeof value === 'number' && value > 0 && Number.isFinite(new Date(value).getTime());
}

function assertRates(data: unknown): Record<string, number> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('匯率資料格式不正確。');
  const { HKD, JPY } = data as Record<string, unknown>;
  if (HKD !== 1 || !validQuote(JPY)) throw new Error('FX 回覆缺少有效 HKD 基準匯率');
  return Object.fromEntries(Object.entries(data)
    .filter(([code, rate]) => /^[A-Z]{3}$/.test(code) && validQuote(rate)));
}

export function amountToHkd(amount: number, currency: string, state: RateState): number {
  const code = String(currency || 'JPY').toUpperCase();
  const value = Number(amount) || 0;
  if (code === 'HKD') return value;
  return value / perHkdForCurrency(state, code);
}

export function hkdToCurrency(amountHkd: number, currency: string, state: RateState): number {
  const code = String(currency || 'JPY').toUpperCase();
  const value = Number(amountHkd) || 0;
  if (code === 'HKD') return value;
  return value * perHkdForCurrency(state, code);
}

export function rateTableFromSnapshot(snapshot: CurrencySnapshot): Record<string, ExchangeRateEntry> {
  const now = Number(snapshot.fetchedAt) || Date.now();
  return Object.fromEntries(
    Object.entries(snapshot.rates || {})
      .filter(([code, rate]) => /^[A-Z]{3}$/.test(code) && validQuote(rate))
      .map(([code, rate]) => [
        code.toUpperCase(),
        {
          currency: code.toUpperCase(),
          perHkd: Number(rate),
          source: snapshot.source || 'unknown',
          fetchedAt: now,
        },
      ]),
  );
}

export function appRatePatchFromSnapshot(snapshot: CurrencySnapshot) {
  if (!validQuote(snapshot.rates.JPY)) throw new Error('未取得有效嘅 JPY 匯率。');
  return { rate: snapshot.rates.JPY, rateTable: rateTableFromSnapshot(snapshot) };
}

export function currencyPrefix(currency: string): string {
  const code = String(currency || '').toUpperCase();
  return CURRENCY_PREFIX[code] || `${code} `;
}

// Show entered cents even for currencies whose ISO cash unit is a whole number.
const receiptFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
export function formatReceiptAmount(amount: number | string | undefined): string {
  return receiptFormatter.format(Number(amount) || 0);
}

// Reuse per-currency formatters for receipt lists; ISO 4217 minor units preserve HKD cents.
const amountFormatters = new Map<string, Intl.NumberFormat>();

export function formatCurrencyAmount(amount: number, currency: string): string {
  const code = String(currency || '').toUpperCase();
  const prefix = currencyPrefix(code);
  const value = Number(amount) || 0;
  let formatter = amountFormatters.get(code);
  if (!formatter) {
    const decimals = /^[A-Z]{3}$/.test(code)
      ? new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits
      : 2;
    formatter = new Intl.NumberFormat('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    amountFormatters.set(code, formatter);
  }
  const formatted = formatter.format(value);
  return prefix.endsWith(' ') ? `${prefix}${formatted}` : `${prefix} ${formatted}`;
}

export function isCurrencyCode(value: string): value is CurrencyCode {
  return (SUPPORTED_CURRENCIES as readonly string[]).includes(value);
}

export function loadCurrencySnapshot(): CurrencySnapshot | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CurrencySnapshot;
    if (!parsed || parsed.base !== 'HKD' || !validTimestamp(parsed.fetchedAt)) return null;
    parsed.rates = assertRates(parsed.rates);
    // Never forward arbitrary text or URLs from localStorage into a profile.
    parsed.source = marketSource;
    for (const time of [parsed.updatedAt, parsed.nextUpdateAt]) {
      if (time != null && !validTimestamp(time)) return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearCurrencyCache(strict = false): void {
  generation++;
  pendingSnapshot = undefined;
  try {
    localStorage.removeItem(CACHE_KEY);
    if (strict && localStorage.getItem(CACHE_KEY) !== null) throw new Error('Currency cache retained');
  } catch {
    if (strict) throw new Error('Currency cache clearance incomplete');
  }
}

function persistCurrencySnapshot(snapshot: CurrencySnapshot): CurrencySnapshot {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(snapshot));
  } catch {
    // Currency cache is opportunistic; conversion still works with in-memory data.
  }
  return snapshot;
}

async function fetchExchangeRateSnapshot(request: number): Promise<CurrencySnapshot> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
  try {
    const response = await fetch('https://open.er-api.com/v6/latest/HKD', {
      signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer',
    });
    if (!response.ok) throw new Error(`FX ${response.status}`);
    const data = await response.json();
    if (data?.result !== 'success' || (data.base_code && data.base_code !== 'HKD')) {
      throw new Error('FX 回覆缺少有效 HKD 基準匯率');
    }
    const rates = assertRates(data.rates);
    const timestamp = (seconds: unknown) => {
      if (seconds == null) return undefined;
      if (typeof seconds !== 'number' || !validTimestamp(seconds * 1000)) throw new Error('匯率發布時間無效。');
      return seconds * 1000;
    };
    const snapshot: CurrencySnapshot = {
      base: 'HKD', rates, fetchedAt: Date.now(), source: marketSource,
      updatedAt: timestamp(data.time_last_update_unix), nextUpdateAt: timestamp(data.time_next_update_unix),
    };
    if (!usableSnapshot(snapshot)) throw new Error('匯率資料已過期或發布時間無效，請稍後再試。');
    if (request !== generation) throw new Error('已清除匯率資料，請重新整理。');
    const latest = usableSnapshot(loadCurrencySnapshot());
    if (latest?.updatedAt && snapshot.updatedAt && latest.updatedAt > snapshot.updatedAt) {
      throw new Error('收到較舊的匯率，已保留原有資料。');
    }
    return persistCurrencySnapshot(snapshot);
  } catch (error) {
    if (controller.signal.aborted) throw new Error('匯率請求逾時，請重試。');
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

// One shared request for overlapping boot, Settings and calculator refreshes. Explicit refreshes
// still contact the provider; a completed response is not silently reused as a new fetch.
export function fetchLiveCurrencySnapshot(): Promise<CurrencySnapshot> {
  const request = generation;
  pendingSnapshot ||= fetchExchangeRateSnapshot(request).finally(() => {
    if (request === generation) pendingSnapshot = undefined;
  });
  return pendingSnapshot;
}

export function usableSnapshot(snapshot: CurrencySnapshot | null): CurrencySnapshot | null {
  if (!snapshot || snapshot.base !== 'HKD' || snapshot.rates?.HKD !== 1 || !validQuote(snapshot.rates.JPY)) return null;
  if (!validTimestamp(snapshot.fetchedAt) || (snapshot.nextUpdateAt != null && !validTimestamp(snapshot.nextUpdateAt))) return null;
  if (snapshot.nextUpdateAt != null && snapshot.updatedAt != null && snapshot.nextUpdateAt <= snapshot.updatedAt) return null;
  const now = Date.now();
  const age = now - snapshot.fetchedAt;
  if (!Number.isFinite(age) || age < 0 || age >= MAX_AGE) return null;
  if (snapshot.updatedAt != null && (!Number.isFinite(snapshot.updatedAt)
    || snapshot.updatedAt > now + 5 * 60 * 1000 || now - snapshot.updatedAt > MAX_PUBLICATION_AGE)) return null;
  return snapshot;
}

// Never mix a fresh leg with a stale one. Only price from a snapshot containing
// both legs; otherwise use the same accounting basis as the ledger, labelled
// as such. In particular, unknown foreign currencies aren't worth one HKD.
export function pairSnapshot(state: RateState, snapshot: CurrencySnapshot | null, from: string, to: string) {
  if (state.rateMode === 'fixed') return null;
  const fresh = usableSnapshot(snapshot);
  if (!fresh || !validQuote(fresh.rates[from]) || !validQuote(fresh.rates[to])) return null;
  return fresh;
}

export function parseReferenceAmount(raw: string): number {
  const value = raw.normalize('NFKC').trim();
  return /^[+-]?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)$/.test(value)
    ? Number(value.replace(/,/g, '')) : NaN;
}

// A raw cross-rate is also used by the keypad. It must not be rounded to cents.
export function convertAmount(amount: number, from: string, to: string, state: RateState, snapshot: CurrencySnapshot | null): number {
  from = from.toUpperCase();
  to = to.toUpperCase();
  if (from === to) return amount;
  const fresh = pairSnapshot(state, snapshot, from, to);
  if (fresh) return amount / fresh.rates[from] * fresh.rates[to];
  if (!knownRate(state, from) || !knownRate(state, to)) return NaN;
  return hkdToCurrency(amountToHkd(amount, from, state), to, state);
}

// Monetary output follows the same exact arithmetic as budget and ledger;
// only the final amount is rounded, at the target currency's precision.
export function convertReference(amount: number, from: string, to: string, state: RateState, snapshot: CurrencySnapshot | null) {
  from = from.toUpperCase();
  to = to.toUpperCase();
  const fresh = pairSnapshot(state, snapshot, from, to);
  if (!fresh) return convertMoney(amount, from, to, state);
  const rateTable = { [from]: { perHkd: fresh.rates[from] }, [to]: { perHkd: fresh.rates[to] } };
  return convertMoney(amount, from, to, { rate: fresh.rates.JPY, rateTable });
}
