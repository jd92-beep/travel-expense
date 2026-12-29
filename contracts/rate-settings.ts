import { marketSource, validQuote, type ExchangeRateEntry, type RateState } from './market-rates';

type MoneySettings = Pick<RateState, 'rate' | 'rateMode' | 'rateTable'>;
type WireSettings = { rate?: unknown; rateMode?: unknown; rateTable?: unknown };

// A settings read from a newer or legacy client must not replace the confirmed
// table with malformed JSON, or keep a previous table ahead of a new scalar.
function entriesFrom(value: unknown): Record<string, ExchangeRateEntry> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const entries: Record<string, ExchangeRateEntry> = {};
  for (const [key, row] of Object.entries(value)) {
    if (!/^[A-Z]{3}$/.test(key) || !row || typeof row !== 'object') return undefined;
    const { perHkd, currency, source, fetchedAt } = row;
    if (!validQuote(perHkd) || (currency && currency !== key) || (key === 'HKD' && perHkd !== 1)) return undefined;
    entries[key] = {
      currency: key, perHkd,
      source: source === marketSource || source === 'manual' || source === 'legacy' ? source : 'unknown',
      fetchedAt: typeof fetchedAt === 'number' && fetchedAt > 0 && Number.isFinite(new Date(fetchedAt).getTime()) ? fetchedAt : 0,
    };
  }
  return entries;
}

export function readRateSettings(wire: WireSettings): Partial<MoneySettings> {
  const rate = validQuote(wire.rate) ? wire.rate : undefined;
  const rateMode = wire.rateMode === 'live' || wire.rateMode === 'fixed' ? wire.rateMode : undefined;
  const rateTable = entriesFrom(wire.rateTable);
  if (wire.rate != null && !rate) return {};
  if (wire.rateMode != null && !rateMode) return {};
  if (wire.rateTable != null && !rateTable) return {};
  if (!rate && !Object.keys(rateTable || {}).length) return {};
  return {
    ...(rate ? { rate } : {}),
    ...(rateMode ? { rateMode } : {}),
    ...(rateTable ? { rateTable } : {}),
  };
}

export function mergeRateSettings(current: MoneySettings, incoming: Partial<MoneySettings>): Partial<MoneySettings> {
  const { rate, rateMode, rateTable } = readRateSettings(incoming);
  if (!rate && !rateTable) return {};
  // Older versions of the parallel client only send a JPY scalar, including
  // after an unrelated profile change. This isn't consent to unlock a rate.
  if (!rateMode && current.rateMode === 'fixed') return {};
  if (rateTable && Object.keys(rateTable).length) return {
    rate: rateTable.JPY?.perHkd ?? rate ?? current.rate, rateMode: rateMode ?? current.rateMode, rateTable,
  };
  if (!rate) return {};
  return {
    rate, rateMode: rateMode ?? current.rateMode,
    rateTable: {
      ...current.rateTable,
      JPY: { currency: 'JPY', perHkd: rate, source: rateMode === 'fixed' ? 'manual' : 'legacy', fetchedAt: 0 },
    },
  };
}
