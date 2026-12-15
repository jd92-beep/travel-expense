import type { AppState, ExchangeLot } from './types';

export const MAX_LOTS = 100;
const SCALE = 10_000_000_000n; // ten decimal places per rate, matching the keypad
const MAX_CENTS = BigInt(Number.MAX_SAFE_INTEGER);

function decimal(text: string, places: number, max: bigint) {
  if (typeof text !== 'string' || text.length > 32) return null;
  const raw = text.trim();
  if (!/^(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?|\.\d+)$/.test(raw)) return null;
  const [whole, fraction = ''] = raw.replace(/,/g, '').split('.');
  if (fraction.length > places) return null;
  const n = BigInt(whole + fraction.padEnd(places, '0'));
  return n > 0n && n <= max ? n : null;
}

const round = (n: bigint, d: bigint) => (n + d / 2n) / d;
const asMoney = (n: bigint, d: bigint) => Number(round(n, d)) / 100;
const asRate = (n: bigint, d: bigint) => Number(round(n * SCALE, d)) / Number(SCALE);

/** Each row is either HKD paid or foreign cash received; rates are always foreign units per HKD.
 * Keep exact fractions through the final division. Never average row rates or add rounded costs. */
export function exchangeSummary(lots: ExchangeLot[]) {
  if (!lots.length || lots.length > MAX_LOTS) return null;
  let hkd = 0n, denominator = 1n, foreign = 0n;
  const converted: number[] = [];
  for (const lot of lots) {
    if (!lot || typeof lot.foreign !== 'boolean') return null;
    const amount = decimal(lot.amount, 2, 100_000_000_000n);
    const rate = decimal(lot.rate, 10, 1_000_000n * SCALE);
    if (!amount || !rate) return null;
    if (lot.foreign) {
      // Add amount/rate to the exact HKD total and retain the foreign amount as entered.
      hkd = hkd * rate + amount * SCALE * denominator;
      denominator *= rate;
      foreign += amount * SCALE;
      converted.push(asMoney(amount * SCALE, rate));
    } else {
      hkd += amount * denominator;
      foreign += amount * rate;
      converted.push(asMoney(amount * rate, SCALE));
    }
    if (hkd > MAX_CENTS * denominator || foreign > MAX_CENTS * SCALE) return null;
  }
  return {
    hkd: asMoney(hkd, denominator),
    foreign: asMoney(foreign, SCALE),
    rate: asRate(foreign * denominator, hkd * SCALE),
    inverse: asRate(hkd * SCALE, foreign * denominator),
    converted,
  };
}

export function rememberedRate(state: AppState, code: string): number | undefined {
  const rate = state.activeTripId && state.exchangeLotsByTripId?.[state.activeTripId]?.[code]?.rate;
  return typeof rate === 'number' && Number.isFinite(rate) && rate > 0 && rate <= 1_000_000 ? rate : undefined;
}

export function savedLots(state: AppState, code: string): ExchangeLot[] | undefined {
  const lots = state.activeTripId && state.exchangeLotsByTripId?.[state.activeTripId]?.[code]?.lots;
  return Array.isArray(lots) && exchangeSummary(lots) ? lots : undefined;
}

// One patch with the confirmed mode change; never write half-completed exchanges.
// Preserve pre-upgrade manual entries when a live refresh replaces the rate table.
export function rememberRatePatch(state: AppState, code: string, rate?: number, lots?: ExchangeLot[]): Partial<AppState> {
  const id = state.activeTripId;
  if (!id || code === 'HKD') return {};
  if (rate == null) {
    const entry = state.rateTable?.[code];
    if (state.rateMode !== 'fixed' || entry?.source !== 'manual' || rememberedRate(state, code)) return {};
    // The legacy table is global. Do not copy another trip's remembered rate under this trip.
    if (Object.values(state.exchangeLotsByTripId ?? {}).some(trip => trip?.[code]?.rate === entry.perHkd)) return {};
    rate = entry.perHkd;
  }
  if (!Number.isFinite(rate) || rate <= 0 || rate > 1_000_000) return {};
  const current = state.exchangeLotsByTripId;
  return { exchangeLotsByTripId: {
    ...current,
    [id]: { ...current?.[id], [code]: { rate, lots: lots ?? savedLots(state, code) } },
  } };
}
