// Both clients must retain the signed historical snapshot on import and reload.
import { calculatorResult } from './calculator';
import { currencyDigits } from './ledger-money';

type ExchangeState = { rate: number; rateTable?: Record<string, { perHkd: number; source?: string; currency?: string }> };
type ReceiptMoney = { total: number; currency?: string; exchangeRate?: number; exchangeRatePinned?: boolean; hkdAmount?: number };

export const FALLBACK_PER_HKD: Record<string, number> = {
  HKD: 1,
  JPY: 20.36,
  KRW: 175,
  USD: 0.128,
  TWD: 4,
  CNY: 0.92,
  EUR: 0.118,
  GBP: 0.1,
  AUD: 0.195,
  SGD: 0.173,
  THB: 4.7,
  MYR: 0.6,
  VND: 3250,
  CAD: 0.175,
  NZD: 0.21,
  CHF: 0.114,
  PHP: 7.2,
  // --- Phase 1 expansion: coarse offline fallbacks only (units of currency per 1 HKD).
  // Live fetch (open.er-api, ~160 codes) always overrides these when available — these
  // exist purely so the app never silently treats these currencies as 1:1 HKD offline.
  CZK: 2.9,
  DKK: 0.87,
  NOK: 1.35,
  SEK: 1.32,
  PLN: 0.5,
  HUF: 45,
  RON: 0.58,
  TRY: 5.2,
  ISK: 17.5,
  AED: 0.47,
  SAR: 0.48,
  ILS: 0.43,
  INR: 11,
  IDR: 2050,
  EGP: 6.3,
};

// Do not label an offline reference rate as one the traveller has set.
// Older ledgers have an untagged JPY scalar. Some snapshots repeat a named
// manual foreign quote there instead. A named JPY quote always takes priority,
// and existing per-receipt snapshots are independent of this lookup.
export function storedPerHkd(state: ExchangeState, currency: string): number | undefined {
  const code = String(currency || 'JPY').toUpperCase();
  if (code === 'HKD') return 1;
  const entry = state.rateTable?.[code];
  if (entry?.currency && String(entry.currency).toUpperCase() !== code) return undefined;
  const explicit = Number(entry?.perHkd);
  if (Number.isFinite(explicit) && explicit > 0 && Number.isFinite(1 / explicit)) return explicit;
  if (code !== 'JPY') return undefined;
  const legacy = Number(state.rate);
  if (!Number.isFinite(legacy) || legacy <= 0 || !Number.isFinite(1 / legacy)) return undefined;
  if (state.rateTable && Object.entries(state.rateTable).some(([name, quote]) =>
    name !== 'JPY' && name !== 'HKD' && quote?.source === 'manual' && Number(quote.perHkd) === legacy)) return undefined;
  return legacy;
}

export function perHkdForCurrency(state: ExchangeState, currency = 'JPY'): number {
  const code = String(currency || 'JPY').toUpperCase();
  return storedPerHkd(state, code) ?? (FALLBACK_PER_HKD[code] || 1);
}

// Use the keypad's exact decimal arithmetic even on half-cent boundaries. Tiny rates
// can stringify in exponential notation, which the keypad intentionally rejects.
function decimalOperand(value: number) {
  const text = String(value);
  return text.includes('e') ? value.toLocaleString('en-US', { useGrouping: false, maximumSignificantDigits: 21 }) : text;
}

export function knownRate(state: ExchangeState, currency: string): boolean {
  const code = currency.toUpperCase();
  return storedPerHkd(state, code) != null || Object.prototype.hasOwnProperty.call(FALLBACK_PER_HKD, code);
}

// One final rounding at the target currency's precision, not a rounded
// intermediate HKD amount and not a whole dollar for every currency.
export function convertAmount(value: number, from: string, to: string, state: ExchangeState): number {
  const digits = currencyDigits(to);
  if (digits < 0 || digits > 4 || !Number.isFinite(value)) return NaN;
  let expression = decimalOperand(value);
  if (from !== to) {
    if (!knownRate(state, from) || !knownRate(state, to)) return NaN;
    expression += '×' + decimalOperand(perHkdForCurrency(state, to)) + '÷' + decimalOperand(perHkdForCurrency(state, from));
  }
  return Number(calculatorResult(expression, digits as 0 | 1 | 2 | 3 | 4) ?? NaN);
}

export function receiptHkd(amount: number, perHkd: number, storedHkd?: number): number {
  // Historical snapshots were rounded to whole HKD. Keep those values on reload;
  // only a new amount/rate, a missing snapshot or a stale pin needs recalculation.
  if (storedHkd && storedHkd === Math.round(amount / perHkd)) return storedHkd;
  return Number(calculatorResult(`${decimalOperand(amount)}÷${decimalOperand(perHkd)}`, 2) ?? NaN);
}

export function receiptForeign(hkdAmount: number, perHkd: number): number {
  return Number(calculatorResult(`${decimalOperand(hkdAmount)}×${decimalOperand(perHkd)}`, 2) ?? NaN);
}

export function getReceiptHkdAmount(r: ReceiptMoney, state: ExchangeState): number {
  // Normalize case once: stored 'hkd'/'jpy' must not miss the identity/branch checks.
  const cur = String(r.currency || 'JPY').toUpperCase();
  const total = Number(r.total) || 0;
  if (!Number.isFinite(total) || total === 0) return 0;
  if (cur === 'HKD') {
    return Number(r.total) || 0;
  }

  // 鎖定匯率：用户手動釘死嘅匯率永遠優先，唔做自我修復、唔用而家嘅匯率覆蓋。
  const pinnedRate = r.exchangeRatePinned ? Number(r.exchangeRate) : 0;
  if (pinnedRate > 0 && Number.isFinite(pinnedRate)) {
    return receiptHkd(total, pinnedRate, r.hkdAmount);
  }

  const storedRate = Number(r.exchangeRate);
  const hasStoredRate = Number.isFinite(storedRate) && storedRate > 0;
  const storedHkd = typeof r.hkdAmount === 'number' && Number.isFinite(r.hkdAmount) ? r.hkdAmount : 0;

  // 自我修復只信「行內數據」：退款亦保留原有負數 HKD 快照，只拿行內
  // 自帶匯率 (r.exchangeRate) 校驗，偏差 >10% 先重算。唔好單憑今日市場匯率覆寫歷史
  // 金額 —— 市場波動唔等於舊數據被污染。
  if (storedHkd !== 0 && Math.sign(storedHkd) === Math.sign(total)) {
    if (!hasStoredRate) return storedHkd;
    const rate = storedRate;
    const ratio = (Number(r.total) || 0) / storedHkd;
    const percentDiff = Math.abs(ratio - rate) / rate;
    return percentDiff < 0.10 ? storedHkd : receiptHkd(total, rate, storedHkd);
  }

  const rate = hasStoredRate ? storedRate : perHkdForCurrency(state, cur);
  return receiptHkd(total, rate);
}

export function getReceiptTripAmount(r: ReceiptMoney, state: ExchangeState, resolvedTripCurrency: string): number {
  const cur = String(r.currency || 'JPY').toUpperCase();
  const target = String(resolvedTripCurrency || 'JPY').toUpperCase();
  if (cur === target) {
    return Number(r.total) || 0;
  }
  const hkdAmt = getReceiptHkdAmount(r, state);
  if (target === 'HKD') return hkdAmt;
  const value = convertAmount(hkdAmt, 'HKD', target, state);
  return Number.isFinite(value) ? value : receiptForeign(hkdAmt, perHkdForCurrency(state, target));
}

export function receiptSnapshot(state: ExchangeState, receipt: ReceiptMoney, currency: string) {
  const total = Number(receipt.total) || 0;
  const storedRate = Number(receipt.exchangeRate);
  const storedHkd = Number(receipt.hkdAmount);
  // A legacy row can contain both amounts without its original rate. Derive that rate
  // from the row so changing the trip rate cannot rewrite a purchase or a refund on reload.
  const impliedRate = total / storedHkd;
  const hasSnapshot = Number.isFinite(impliedRate) && impliedRate > 0;
  const isHkd = currency.toUpperCase() === 'HKD';
  const rate = isHkd ? 1
    : Number.isFinite(storedRate) && storedRate > 0 ? storedRate
      : hasSnapshot ? impliedRate : perHkdForCurrency(state, currency);
  const hkdAmount = isHkd ? total : hasSnapshot && !receipt.exchangeRatePinned
    ? storedHkd
    : receiptHkd(total, rate, storedHkd);
  return { exchangeRate: rate, hkdAmount };
}
