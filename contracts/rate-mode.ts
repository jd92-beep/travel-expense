import { knownRate, perHkdForCurrency, storedPerHkd } from './ledger-currency';
import { type CurrencySnapshot, appRatePatchFromSnapshot, fetchLiveCurrencySnapshot, loadCurrencySnapshot, usableSnapshot, type RateState } from './market-rates';

// Shared by Settings 匯率設定, the Scan rate sheet and the receipt editor so every surface
// confirms a live/fixed choice the same way.
export const MIN_FIXED_RATE = 0;
export const MAX_FIXED_RATE = 1_000_000;

export function rateCurrency(state: RateState): string {
  return String(state.tripCurrency || 'JPY').trim().toUpperCase();
}

export function isValidFixedRate(rate: number): boolean {
  return Number.isFinite(rate) && rate > MIN_FIXED_RATE && Number.isFinite(1 / rate) && rate <= MAX_FIXED_RATE;
}

// The keypad and a plain text keyboard must reject partial, scientific or
// hexadecimal entries rather than silently treating them as a confirmed quote.
export function parseFixedRate(value: string) {
  const text = value.normalize('NFKC').trim();
  return /^(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)$/.test(text) ? Number(text.replace(/,/g, '')) : NaN;
}

export function fixedRatePatch(state: RateState, code: string, rate: number): Partial<RateState> {
  code = code.trim().toUpperCase();
  if (code === 'HKD') rate = 1;
  if (!/^[A-Z]{3}$/.test(code) || !isValidFixedRate(rate)) throw new Error('請確認貨幣及固定匯率。');
  return {
    rateMode: 'fixed',
    ...(code === 'JPY' ? { rate } : {}),
    rateTable: { ...state.rateTable, [code]: { currency: code, perHkd: rate, source: 'manual', fetchedAt: Date.now() } },
  };
}

// The rate the user typed in Settings (or the Scan sheet) while fixed mode is confirmed.
export function settingsFixedRate(state: RateState, code: string): number | undefined {
  if (state.rateMode !== 'fixed') return undefined;
  const entry = state.rateTable?.[code];
  if (code === 'HKD') return 1;
  if (entry?.source && entry.source !== 'manual') return undefined;
  return storedPerHkd(state, code);
}

// Best known market rate without a network call: cached snapshot first, then live-mode state.
export function knownLiveRate(state: RateState, code: string): number | undefined {
  if (code === 'HKD') return 1;
  const cached = Number(usableSnapshot(loadCurrencySnapshot())?.rates?.[code]);
  if (Number.isFinite(cached) && cached > 0) return cached;
  if (state.rateMode === 'fixed') return undefined;
  const entry = state.rateTable?.[code];
  const age = Date.now() - Number(entry?.fetchedAt);
  if (!entry || (entry.currency && entry.currency !== code) || entry.source === 'manual' || !Number.isFinite(age) || age < 0 || age >= 60 * 60 * 1000) return undefined;
  const rate = Number(entry.perHkd);
  return Number.isFinite(rate) && rate > 0 ? rate : undefined;
}

/** Fetches a live snapshot and returns the patch that confirms live mode, or throws. */
export async function confirmLiveRate(code: string): Promise<{ patch: Partial<RateState>; rate: number }> {
  const snapshot = await fetchLiveCurrencySnapshot();
  const rate = Number(snapshot.rates[code]);
  if (!Number.isFinite(rate) || rate <= 0) throw new Error(`未取得有效嘅 ${code} 即時匯率`);
  return { patch: { ...appRatePatchFromSnapshot(snapshot), rateMode: 'live' }, rate };
}

export function formatRate(rate: number | undefined): string {
  if (rate == null || !Number.isFinite(rate)) return '—';
  return rate.toLocaleString('en-US', { maximumFractionDigits: 8, maximumSignificantDigits: 9 });
}

// A trip may share the global mode but not have a manual quote of its own.
// Do not present a stale or built-in reference as an explicit lock.
export function accountingRate(state: RateState, code: string) {
  return knownRate(state, code) ? perHkdForCurrency(state, code) : undefined;
}

export function rateChoiceKey(state: RateState & { activeTripId?: string }) {
  const code = rateCurrency(state);
  const row = state.rateTable?.[code];
  return JSON.stringify([state.activeTripId, code, state.rateMode, row?.perHkd, row?.fetchedAt, state.rate]);
}

export function rateText(rate: number | undefined) {
  return rate == null ? '' : rate.toLocaleString('en-US', { useGrouping: false, maximumSignificantDigits: 17 });
}

export function pairLabel(snapshot: CurrencySnapshot, from: string, to: string) {
  const legs = [from, to].filter(code => code !== 'HKD');
  return ['1 HKD', ...legs.map(code => formatRate(snapshot.rates[code]) + ' ' + code)].join(' = ');
}
