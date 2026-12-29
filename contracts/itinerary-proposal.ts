import { isTripName } from './itinerary-input';
import { calendarEntry } from './trip-draft';
import { currencyOfTrip } from './trip-currency';
import { amountEntry } from './repayment';

type Day = { date: string; region: string; currency?: string; timezone?: string; spots: { name: string }[]; lodging?: { name: string } };
type Profile<D extends Day> = {
  id: string; name: string; destinationSummary: string; startDate: string; endDate: string;
  homeCurrency: string; currencies: string[]; timezones: string[]; version: number; itineraryVersion?: number;
  sourceId?: string; createdAt: number; itinerary: D[]; budget?: number; intelligence?: { source?: string; primaryCurrency?: string };
};
type State = { tripDateRange: { start: string; end: string }; tripCurrency: string };

// Never treat an inference (e.g. the total of a booking) as authority to
// change the ledger budget. Accept a single, labelled, same-currency total in
// the original paste. Existing budgets are edited in the trip manager only.
export function pastedBudget(source: string, currency: string) {
  const entries = source.normalize('NFKC').split(/\r?\n/).flatMap(line => {
    const match = line.trim().match(/^(?:[-*•]\s*)?(?:總預算|旅程預算|預算|(?:total\s+|trip\s+)?budget)\s*:?\s*([A-Za-z]{3})\s*([\d.,]+)$/i);
    return match ? [match] : [];
  });
  if (entries.length !== 1 || entries[0][1].toUpperCase() !== currency) return 0;
  return amountEntry(entries[0][2], currency) ?? 0;
}

// Only the adapter-specific itinerary and intelligence decoders can interpret
// a model response. Never spread model data onto a saved or newly-created trip.
export function itineraryProposal<D extends Day, T extends Profile<D>, I extends { source?: 'ai' | 'manual' | 'heuristic'; primaryCurrency: string }>(
  current: T, state: State, proposed: Partial<Profile<D>>, fallback: D[] | undefined, hints: unknown,
  intent: 'full' | 'partial', source: string,
  validate: (value: unknown) => { ok: true; itinerary: D[] } | { ok: false; error: string },
  normalize: (days: D[], id: string, currency: string) => D[],
  intelligenceFor: (input: unknown, summary: string, currency: string, zone: string) => I,
  isCurrency: (code: string) => boolean,
) {
  const input = Array.isArray(proposed.itinerary) ? proposed.itinerary : Array.isArray(fallback) ? fallback : [];
  // Filter before a client can turn a placeholder into a fake "Spot 1".
  let ignored = 0;
  const candidates = input.map(day => {
    const spots = Array.isArray(day?.spots) ? day.spots.filter(spot => isTripName(spot?.name)) : [];
    const lodging = isTripName(day?.lodging?.name) ? day.lodging : undefined;
    if (Array.isArray(day?.spots)) ignored += day.spots.length - spots.length;
    if (day?.lodging?.name && !lodging) ignored++;
    return { ...day, lodging, spots };
  });
  const result = candidates.length ? validate(candidates) : { ok: true as const, itinerary: [] };
  if (!result.ok) throw new Error(result.error);
  const days = result.itinerary;
  const startDate = String(proposed.startDate || days[0]?.date || current.startDate || state.tripDateRange.start);
  const endDate = String(proposed.endDate || days.at(-1)?.date || current.endDate || state.tripDateRange.end);
  if (days.length) {
    const { error } = calendarEntry(startDate, endDate);
    if (error) throw new Error(error);
    if (intent === 'full' && days.some(day => day.date < startDate || day.date > endDate)) {
      throw new Error('有日程超出旅程日期範圍，請核對日期。');
    }
    if (intent === 'partial') {
      const first = [days[0].date, current.startDate].filter(Boolean).sort()[0];
      const last = [days.at(-1)!.date, current.endDate].filter(Boolean).sort().at(-1)!;
      const range = calendarEntry(first, last);
      if (range.error) throw new Error(range.error);
    }
  }
  const destinationSummary = String(proposed.destinationSummary || current.destinationSummary ||
    days.map(day => day.region).slice(0, 6).join(' / ') || '未設定目的地').slice(0, 240);
  const isNewTrip = !current.id || (intent === 'full' && (startDate !== current.startDate || endDate !== current.endDate ||
    !destinationSummary.includes(current.destinationSummary.slice(0, 6))));
  const id = isNewTrip ? 'trip_' + crypto.randomUUID() : current.id;
  const suggested = [...(Array.isArray(proposed.currencies) ? proposed.currencies : []), ...days.map(day => day.currency)]
    .map(code => String(code || '').trim().toUpperCase()).filter(isCurrency);
  const defaultCode = state.tripCurrency || current.currencies?.[1] || 'JPY';
  const currencies = isNewTrip ? Array.from(new Set(['HKD', ...(suggested.length ? suggested : [defaultCode])])) : current.currencies?.length ? current.currencies : ['HKD', defaultCode];
  const primary = isNewTrip ? currencyOfTrip({ currencies }, defaultCode) : currencyOfTrip(current, defaultCode);
  const itinerary = normalize(days, id, primary);
  const raw = proposed.intelligence || hints;
  const intelligence = intelligenceFor(raw, destinationSummary, primary, itinerary[0]?.timezone || current.timezones?.[0] || 'Asia/Hong_Kong');
  const now = Date.now();
  const trip = {
    ...(isNewTrip ? {} : current),
    id, name: String(proposed.name || (isNewTrip ? destinationSummary : current.name) || '新旅程').slice(0, 80),
    destinationSummary, startDate, endDate, currencies, itinerary,
    budget: (!isNewTrip && current.budget) || pastedBudget(source, primary),
    homeCurrency: isNewTrip ? 'HKD' : current.homeCurrency || 'HKD',
    timezones: Array.from(new Set(itinerary.map(day => day.timezone || 'Asia/Hong_Kong'))),
    intelligence: { ...intelligence, primaryCurrency: primary, source: raw ? 'ai' as const : intelligence.source },
    version: isNewTrip ? 1 : current.version + 1,
    itineraryVersion: isNewTrip ? 1 : (current.itineraryVersion ?? current.version) + 1,
    active: true, archived: false,
    sourceId: (!isNewTrip && current.sourceId) || 'trip_' + id,
    createdAt: isNewTrip ? now : current.createdAt, updatedAt: now,
  };
  return { trip, ignored, isNewTrip };
}
