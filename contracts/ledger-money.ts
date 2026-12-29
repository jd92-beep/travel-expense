// Amounts enter and leave the UI in major units. Allocation, matching and
// summation use integer minor units; never round a participant independently.
const decimals = new Map<string, number>();
const formatters = new Map<number, Intl.NumberFormat>();

export function currencyDigits(currency: string): number {
  const code = currency.toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) return 2;
  let digits = decimals.get(code);
  if (digits === undefined) {
    digits = new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits ?? 2;
    decimals.set(code, digits);
  }
  return digits;
}

export function moneyText(amount: number, currency: string): string {
  const digits = currencyDigits(currency);
  let fmt = formatters.get(digits);
  if (!fmt) {
    fmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });
    formatters.set(digits, fmt);
  }
  return fmt.format(amount === 0 ? 0 : amount);
}

function decimalParts(value: number) {
  const [fixed, exp] = Math.abs(value).toString().split('e');
  const [whole, fraction = ''] = fixed.split('.');
  return { numerator: BigInt(whole + fraction), power: Number(exp || 0) - fraction.length };
}

// Decimal half-away-from-zero (including 1.005 and -1.005). Do not feed an
// already rounded amount back into the calculation. Reject out-of-range totals.
export function minorUnits(value: number, currency: string): number {
  if (!Number.isFinite(value)) throw new RangeError('金額無效');
  if (value === 0) return 0;
  const digits = currencyDigits(currency);
  const scaled = value * 10 ** digits;
  if (Number.isSafeInteger(scaled)) return scaled;
  const { numerator, power } = decimalParts(value);
  const shift = power + digits;
  const scale = 10n ** BigInt(Math.abs(shift));
  const rounded = Number(shift >= 0 ? numerator * scale : (numerator + scale / 2n) / scale);
  if (!Number.isSafeInteger(rounded)) throw new RangeError('金額超出可計算範圍');
  return rounded ? Math.sign(value) * rounded : 0;
}

export function majorUnits(value: number, currency: string): number {
  return value === 0 ? 0 : value / 10 ** currencyDigits(currency);
}

export function moneySum(values: readonly number[], currency: string): number {
  const sum = values.reduce((total, value) => total + minorUnits(value, currency), 0);
  if (!Number.isSafeInteger(sum)) throw new RangeError('合計超出可計算範圍');
  return majorUnits(sum, currency);
}

export function integerWeights(weights: number[]): bigint[] {
  const parts = weights.map(value => {
    if (!Number.isFinite(value) || value < 0) throw new RangeError('分帳比例無效');
    return decimalParts(value);
  });
  const min = parts.reduce((n, p) => Math.min(p.power, n), 0);
  return parts.map(p => p.numerator * 10n ** BigInt(p.power - min));
}

// An unspecified share is the mean of all positive shares. Explicit zero is
// an opt-out. An all-zero legacy group remains equal rather than losing debt.
export function groupWeights(ids: string[], ratios?: Record<string, number>) {
  const raw = ids.map(id => {
    const n = Number(ratios?.[id]);
    return Number.isFinite(n) && n >= 0 ? n : null;
  });
  const weights = integerWeights(raw.map(n => n ?? 0));
  const total = weights.reduce((a, b) => a + b, 0n);
  const count = BigInt(weights.filter(w => w > 0n).length);
  if (!count) return ids.map(() => 1n);
  return weights.map((w, i) => raw[i] === null ? total : w * count);
}

// Matching refunds reverse the same penny. A stable ID tie-breaker means two
// phones with different participant display orders still settle identically.
export function allocateUnits(amount: number, weights: bigint[], keys: string[]): number[] {
  if (!Number.isSafeInteger(amount) || keys.length !== weights.length || weights.some(w => w < 0n)) {
    throw new RangeError('分帳金額或比例無效');
  }
  const sum = weights.reduce((a, b) => a + b, 0n);
  if (!sum) throw new RangeError('分帳比例合計必須大於零');
  const magnitude = BigInt(Math.abs(amount));
  const parts = weights.map((w, index) => {
    const raw = w * magnitude;
    return { index, floor: Number(raw / sum), remainder: raw % sum };
  });
  const result = parts.map(p => p.floor);
  const extra = Math.abs(amount) - result.reduce((a, b) => a + b, 0);
  if (extra) {
    parts.sort((a, b) => a.remainder === b.remainder
      ? (keys[a.index] < keys[b.index] ? -1 : keys[a.index] > keys[b.index] ? 1 : a.index - b.index)
      : a.remainder > b.remainder ? -1 : 1);
    for (let i = 0; i < extra; i++) result[parts[i].index]++;
  }
  return amount < 0 ? result.map(n => n ? -n : 0) : result;
}

export function sharePercents(ids: string[], ratios?: Record<string, number>): number[] {
  return ids.length ? allocateUnits(100, groupWeights(ids, ratios), ids) : [];
}

// Preserve custom weights on a change in party size (including opt-outs).
export function newMemberWeight(values: number[]): number {
  const active = values.filter(value => Number.isFinite(value) && value > 0);
  return active.length ? active.reduce((a, b) => a + b, 0) / active.length : 1;
}
