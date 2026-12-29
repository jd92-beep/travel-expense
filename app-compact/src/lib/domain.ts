import { getReceiptHkdAmount, getReceiptTripAmount } from '../../../contracts/ledger-currency';
export { getReceiptHkdAmount, getReceiptTripAmount } from '../../../contracts/ledger-currency';
import { dayAxisMinute } from './plannerLayout';
import { settleLedger, isRepayment } from '../../../contracts/settlement';
import { csvCell } from '../../../contracts/ledger-csv';
export { csvCell } from '../../../contracts/ledger-csv';
export { sharePercents } from '../../../contracts/ledger-money';
export { isExpenseReceipt, isRepayment } from '../../../contracts/settlement';
import { itineraryMapQuery } from './journeyTools';
import { packingSuggestions, dayQuestions } from './journeyActivities';
import { CATEGORIES, ITINERARY, PAYMENTS } from './constants';
import { activeTrip, normalizeItinerary, normalizeSpotTime, normalizeZone, scopedReceiptsForTrip } from '../domain/trip/normalize';
import { canonicalizeItineraryRange, isNagoyaCanonicalRange } from '../domain/trip/itineraryContract';
import { isTripDate, isTripName } from '../domain/trip/itineraryInput';
import { coordinateNumber } from './geo';
import { enqueueChange } from './changeJournal';
import type { AppState, CategoryId, ItineraryDay, ItinerarySpot, PaymentId, Person, Receipt, SettlementSnapshot, TripPhase, TripProfile } from './types';

const wholeAmountFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
export const fmt = (n: number | string | undefined) => wholeAmountFormatter.format(Number(n) || 0);

export const categoryById = (id: CategoryId | string | undefined) =>
  CATEGORIES.find((c) => c.id === id) || CATEGORIES[CATEGORIES.length - 1];

export const paymentById = (id: PaymentId | string | undefined) =>
  PAYMENTS.find((p) => p.id === id) || PAYMENTS[0];


function isIsoDate(value: string | undefined): value is string {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function getItinerary(state: AppState): ItineraryDay[] {
  const trip = activeTrip(state);
  const start = trip.startDate || state.tripDateRange?.start;
  const end = trip.endDate || state.tripDateRange?.end;
  const currency = getResolvedTripCurrency(state, trip);
  const defaultTrip = isNagoyaCanonicalRange({
    id: trip.id, name: `${trip.name} ${state.tripName || ''}`, destinationSummary: trip.destinationSummary,
    startDate: start, endDate: end,
  });
  const fallback = defaultTrip ? ITINERARY : [];
  const source = trip.itinerary?.length ? trip.itinerary : state.customItinerary?.length ? state.customItinerary : fallback;
  if (!isIsoDate(start) || !isIsoDate(end) || end < start) return normalizeItinerary(source, trip.id, currency);
  return canonicalizeItineraryRange({
    tripId: trip.id,
    startDate: start,
    endDate: end,
    itinerary: source,
    fallbackItinerary: [...(state.customItinerary || []), ...fallback],
    fallbackCurrency: currency,
    fallbackRegion: trip.destinationSummary || trip.name,
    fallbackTimezone: trip.timezones?.[0],
  }).itinerary;
}

export function validateItinerary(input: unknown): { ok: true; itinerary: ItineraryDay[] } | { ok: false; error: string } {
  if (!Array.isArray(input)) return { ok: false, error: 'JSON 必須係 itinerary array' };
  if (input.length === 0) return { ok: false, error: 'Itinerary 不可為空' };
  const days: ItineraryDay[] = [];
  const dates = new Set<string>();
  for (const [idx, item] of input.entries()) {
    if (!item || typeof item !== 'object') return { ok: false, error: `Day ${idx + 1}: 格式錯誤` };
    const d = item as Partial<ItineraryDay>;
    if (!isTripDate(d.date)) return { ok: false, error: `Day ${idx + 1}: date 必須係有效日期 YYYY-MM-DD` };
    if (dates.has(d.date)) return { ok: false, error: d.date + ' 日期重複，請先合併同日行程。' };
    dates.add(d.date);
    if (!Array.isArray(d.spots)) return { ok: false, error: `Day ${idx + 1}: spots 必須係 array` };
    if (d.spots.some(spot => !isTripName(spot?.name))) {
      return { ok: false, error: d.date + ' 有行程點缺少有效名稱。' };
    }
    if (d.spots.some(spot => spot.endDate && !isTripDate(spot.endDate))) {
      return { ok: false, error: d.date + ' 有無效抵達日期。' };
    }
    const times = [d.lodging?.checkIn, d.lodging?.checkOut, ...d.spots.flatMap(spot => [spot.time, spot.timeEnd])];
    if (times.some(time => time && !normalizeSpotTime(time))) {
      return { ok: false, error: d.date + ' 有無效時間，請用 HH:MM 格式或留空。' };
    }
    days.push({
      date: String(d.date),
      day: Number(d.day) || idx + 1,
      region: String(d.region || d.city || `Day ${idx + 1}`),
      city: d.city ? String(d.city) : '',
      country: d.country ? String(d.country) : '',
      timezone: d.timezone ? normalizeZone(d.timezone) : '',
      currency: d.currency ? String(d.currency) : '',
      highlight: d.highlight ? String(d.highlight) : '',
      note: typeof d.note === 'string' ? d.note : '',
      ...(d.packing && { packing: packingSuggestions(d.packing) }),
      ...(d.quiz && { quiz: dayQuestions({ ...d, spots: d.spots.filter(s => s && typeof s === 'object') } as ItineraryDay) }),
      lodging: d.lodging && typeof d.lodging === 'object' ? {
        name: String(d.lodging.name || ''),
        address: d.lodging.address ? String(d.lodging.address) : '',
        mapUrl: d.lodging.mapUrl ? String(d.lodging.mapUrl) : '',
        checkIn: normalizeSpotTime(d.lodging.checkIn),
        checkOut: normalizeSpotTime(d.lodging.checkOut),
        bookingRef: d.lodging.bookingRef ? String(d.lodging.bookingRef) : '',
        lat: coordinateNumber(d.lodging.lat, 90),
        lon: coordinateNumber(d.lodging.lon, 180),
        sourceText: d.lodging.sourceText ? String(d.lodging.sourceText) : '',
        confidence: d.lodging.confidence === 'high' || d.lodging.confidence === 'medium' || d.lodging.confidence === 'low' ? d.lodging.confidence : undefined,
      } : undefined,
      spots: d.spots.map((s) => {
        return {
          time: normalizeSpotTime(s.time),
          endDate: typeof s.endDate === 'string' ? s.endDate : undefined,
          endTimezone: s.endTimezone ? normalizeZone(s.endTimezone) : undefined,
          timeEnd: normalizeSpotTime(s.timeEnd),
          name: s.name.trim(),
          type: s.type === 'sightseeing' || CATEGORIES.some(category => category.id === s.type) ? s.type : 'other',
          note: s.note ? String(s.note) : '',
          address: s.address ? String(s.address) : '',
          timezone: s.timezone ? normalizeZone(s.timezone) : '',
          mapUrl: s.mapUrl ? String(s.mapUrl) : '',
          lat: coordinateNumber(s.lat, 90),
          lon: coordinateNumber(s.lon, 180),
          bookingRef: s.bookingRef ? String(s.bookingRef) : '',
          sourceText: s.sourceText ? String(s.sourceText) : '',
          confidence: s.confidence === 'high' || s.confidence === 'medium' || s.confidence === 'low' ? s.confidence : undefined,
        };
      }),
    });
  }
  days.sort((a, b) => a.date.localeCompare(b.date));
  days.forEach((day, i) => { day.day = i + 1; });
  return { ok: true, itinerary: days };
}

export function downloadJson(filename: string, value: unknown): void {
  downloadBlob(filename, new Blob([JSON.stringify(value, null, 2)], { type: 'application/json;charset=utf-8' }));
}

export function downloadBlob(filename: string, blob: Blob): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}

export function todayYmd(timeZone = 'Asia/Hong_Kong', atMs: number = Date.now()): string {
  const zone = normalizeZone(timeZone) || 'Asia/Hong_Kong';
  let safeZone = zone;
  try {
    new Intl.DateTimeFormat('en', { timeZone: safeZone }).format(new Date(atMs));
  } catch {
    safeZone = 'Asia/Hong_Kong';
  }
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(atMs));
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function todayForReceipts(state: AppState, precomputedItinerary?: ItineraryDay[]): string {
  const trip = activeTrip(state);
  const zone = trip.timezones?.[0]
    || (precomputedItinerary || getItinerary(state))[0]?.timezone
    || '';
  // Keep HKT as fallback when no trip timezone.
  if (!zone) return todayYmd('Asia/Hong_Kong');

  // A purchase before/after a trip still belongs to its real local calendar date.
  // Clamping whole adjacent days silently changed dates in ReceiptEditor and Stats.
  return todayYmd(zone);
}

/** Shared daily-budget divisor: itinerary days, else trip date-span, else trend days. */
export function budgetDayCount(state: AppState, itinerary: ItineraryDay[], trendLength = 0): number {
  if (itinerary.length) return Math.max(1, itinerary.length);
  const trip = activeTrip(state);
  const start = trip.startDate || state.tripDateRange?.start;
  const end = trip.endDate || state.tripDateRange?.end;
  if (isIsoDate(start) && isIsoDate(end) && end >= start) {
    const span = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1;
    if (span > 0) return span;
  }
  return Math.max(1, trendLength || 1);
}

/** Shared daily-budget amount so Home and Stats always show the same number. */
export function dailyBudgetAmount(state: AppState, itinerary: ItineraryDay[], trendLength = 0): number {
  return Math.round((Number(state.budget) || 0) / budgetDayCount(state, itinerary, trendLength));
}

export function getTripPhase(state: AppState, date?: string): TripPhase {
  if (!date) return 'trip';
  const trip = activeTrip(state);
  const start = trip.startDate || state.tripDateRange?.start || '';
  const end = trip.endDate || state.tripDateRange?.end || '';
  // Empty bounds must not classify every date as 'post' (date > '' is always true).
  if (start && date < start) return 'prep';
  if (end && date > end) return 'post';
  return 'trip';
}

export function getPersons(state: AppState): Person[] {
  const fallbackPersons = [
    { id: 'p_boss', name: 'User 1', emoji: '👦', color: '#CC2929' },
  ];
  const rawPersons = state.persons && state.persons.length ? state.persons : fallbackPersons;
  const seen = new Set<string>();
  const persons = rawPersons.filter((person) => {
    if (!person.id || seen.has(person.id)) return false;
    seen.add(person.id);
    return true;
  });
  return persons.length ? persons : fallbackPersons;
}

export function displayStore(receipt: Receipt): string {
  return receipt.store?.startsWith('⏳ ') ? receipt.store.slice(2) : receipt.store || '';
}

export function isPendingReceipt(receipt: Receipt): boolean {
  return receipt.store?.startsWith('⏳ ') || false;
}

export function getResolvedTripCurrency(state: AppState, trip: any): string {
  // Case-insensitive skip of HKD: a lowercase 'hkd' entry must not win the
  // "first non-HKD currency" pick and then fail every === 'HKD' comparison.
  if (trip.currencies && trip.currencies.length > 0) {
    const cur = trip.currencies.find((c: string) => String(c || '').toUpperCase() !== 'HKD');
    if (cur) return String(cur).toUpperCase();
  }
  const intelligentCurrency = String(trip.intelligence?.primaryCurrency || '').toUpperCase();
  if (intelligentCurrency && intelligentCurrency !== 'HKD') return intelligentCurrency;
  return String(state.tripCurrency || 'JPY').toUpperCase();
}

export function receiptRegion(state: AppState, receipt: Receipt, itinerary?: ItineraryDay[]): string {
  if (receipt.regionSnapshot) return receipt.regionSnapshot;
  if (receipt.region) return receipt.region;
  const day = (itinerary ?? getItinerary(state)).find((d) => d.date === receipt.date);
  if (day) return day.region;
  const phase = getTripPhase(state, receipt.date);
  if (phase === 'prep') return '準備階段';
  if (phase === 'post') return '返程後';
  return '—';
}

function overrideKey(date: string, idx: number) {
  return `${date}_${idx}`;
}

export function setItineraryOverride(state: AppState, date: string, idx: number, patch: Partial<ItinerarySpot> | null): AppState {
  const itineraryOverrides = { ...(state.itineraryOverrides || {}) };
  const day = getItinerary(state).find((item) => item.date === date);
  const spot = day?.spots[idx];
  const key = spot?.spotId || spot?.id || overrideKey(date, idx);
  if (patch) itineraryOverrides[key] = patch;
  else {
    delete itineraryOverrides[key];
    delete itineraryOverrides[overrideKey(date, idx)];
  }
  return { ...state, itineraryOverrides };
}

// Write an edited itinerary into the ACTIVE trip itself (version bump + trip/settings sync),
// so edits propagate to shared-trip members and other devices — unlike itineraryOverrides,
// which live in personal settings and get wiped by AI trip updates / JSON imports.
export function applyItineraryEdit(state: AppState, nextItinerary: ItineraryDay[]): AppState {
  const now = Date.now();
  const trip = activeTrip(state);
  const nextTrip: TripProfile = {
    ...trip,
    itinerary: nextItinerary,
    version: (trip.version || 0) + 1,
    itineraryVersion: (trip.itineraryVersion ?? trip.version ?? 0) + 1,
    updatedAt: now,
  };
  const baseTrips = state.trips?.length ? state.trips : [trip];
  const trips = baseTrips.some((t) => t.id === trip.id)
    ? baseTrips.map((t) => (t.id === trip.id ? nextTrip : t))
    : [...baseTrips, nextTrip];
  const queue = enqueueChange(state.syncQueue, {
    type: 'trip', entityId: trip.id, op: 'update',
    payload: { sourceId: nextTrip.sourceId || `trip_${trip.id}`, updatedAt: now },
  });
  return {
    ...state,
    trips,
    customItinerary: nextItinerary,
    settingsUpdatedAt: now,
    syncQueue: enqueueChange(queue, { type: 'settings', entityId: 'app-settings', op: 'update', payload: { updatedAt: now } }),
  };
}

// Swap the CONTENT of two itinerary days (region/spots/lodging/…). Dates and Day numbers
// stay in place — this answers "Day 3 and Day 5 should trade places".
export function swapItineraryDays(itinerary: ItineraryDay[], dateA: string, dateB: string): ItineraryDay[] {
  const ia = itinerary.findIndex((d) => d.date === dateA);
  const ib = itinerary.findIndex((d) => d.date === dateB);
  if (ia < 0 || ib < 0 || ia === ib) return itinerary;
  const content = (d: ItineraryDay) => ({
    region: d.region,
    city: d.city,
    country: d.country,
    timezone: d.timezone,
    currency: d.currency,
    highlight: d.highlight,
    note: d.note,
    lodging: d.lodging,
    spots: d.spots,
  });
  const next = itinerary.slice();
  next[ia] = { ...itinerary[ia], ...content(itinerary[ib]) };
  next[ib] = { ...itinerary[ib], ...content(itinerary[ia]) };
  return next;
}

// One-shot migration: fold legacy per-spot overrides (personal memo layer) into the trip
// itinerary so they survive AI updates and become visible to shared-trip members.
// Returns null when there is nothing to bake.
export function bakeItineraryOverrides(state: AppState): ItineraryDay[] | null {
  const overrides = state.itineraryOverrides || {};
  if (!Object.keys(overrides).length) return null;
  const itinerary = getItinerary(state);
  if (!itinerary.length) return null;
  return itinerary.map((day) => ({
    ...day,
    spots: (day.spots || []).map((spot, idx) => ({
      ...spot,
      ...(overrides[spot.spotId || spot.id || overrideKey(day.date, idx)] || overrides[overrideKey(day.date, idx)] || {}),
    })),
  }));
}

// Time-less spots sort AFTER timed spots: '' < any time string, so a plain localeCompare
// would poison the first position (and the day's now-rail). Sort is stable, so order is
// preserved within the timed and time-less groups.
export function compareSpotsByTime(a: Pick<ItinerarySpot, 'time'>, b: Pick<ItinerarySpot, 'time'>): number {
  const missing = (value?: string) => (value ? 0 : 1);
  return missing(a.time) - missing(b.time) || String(a.time || '').localeCompare(String(b.time || ''));
}

export function getScheduleSpots(state: AppState, day: ItineraryDay, precomputedReceipts?: Receipt[]): Array<ItinerarySpot & { _spotIdx: number; receiptId?: string }> {
  const tripReceipts = precomputedReceipts || scopedReceiptsForTrip(state, activeTrip(state));
  const base = (day.spots || []).map((spot, idx) => ({
    ...spot,
    ...(state.itineraryOverrides?.[spot.spotId || spot.id || overrideKey(day.date, idx)] || state.itineraryOverrides?.[overrideKey(day.date, idx)] || {}),
    _spotIdx: idx,
  }));
  const spots: Array<ItinerarySpot & { _spotIdx: number; receiptId?: string }> = [...base];

  if (day.lodging?.name && day.lodging.checkIn && !spots.some(s => s.type === 'lodging' && s.name.includes(day.lodging!.name))) {
    const stay = day.lodging;
    spots.push({ name: stay.name, type: 'lodging', time: stay.checkIn || '', address: stay.address,
      mapUrl: stay.mapUrl, bookingRef: stay.bookingRef, timezone: day.timezone, _spotIdx: -1 });
  }

  const lodgingReceipt = tripReceipts.find((r) => r.date === day.date && r.category === 'lodging');
  if (lodgingReceipt) {
    const hotelSpot = {
      time: lodgingReceipt.time || spots.find(s => s.type === 'lodging')?.time || '',
      name: displayStore(lodgingReceipt),
      type: 'lodging' as const,
      note: lodgingReceipt.note || lodgingReceipt.bookingRef || '',
      address: lodgingReceipt.address || base.find((s) => s.type === 'lodging')?.address || '',
      _spotIdx: -1,
      receiptId: lodgingReceipt.id,
    };
    const idx = spots.findIndex((s) => s.type === 'lodging');
    if (idx >= 0) spots[idx] = hotelSpot;
    else spots.push(hotelSpot);
  }

  for (const r of tripReceipts.filter((item) => item.date === day.date && item.category === 'transport')) {
    if (r.bookingRef && spots.some((s) => s.receiptId === r.id)) continue;
    const time = r.time || '';
    const idx = spots.findIndex((s) => s.type === 'transport' && s.time === time);
    const flightSpot = { time, name: displayStore(r), type: 'transport' as const, note: r.note || r.bookingRef || '', address: r.address || '', _spotIdx: -1, receiptId: r.id };
    if (idx >= 0) spots[idx] = { ...spots[idx], ...flightSpot, timezone: spots[idx].timezone };
    else spots.push(flightSpot);
  }

  const minute = new Map(spots.map(spot => [spot, dayAxisMinute(spot, day) ?? Infinity]));
  return spots.sort((a, b) => minute.get(a)! - minute.get(b)! || compareSpotsByTime(a, b));
}

export function dayLooseReceipts(
  state: AppState,
  day: ItineraryDay,
  precomputedSpots?: Array<ItinerarySpot & { _spotIdx: number; receiptId?: string }>,
  precomputedReceipts?: Receipt[],
): Receipt[] {
  const spots = precomputedSpots || getScheduleSpots(state, day, precomputedReceipts);
  const spotIds = new Set(spots.map((s) => s.receiptId).filter(Boolean));
  const tripReceipts = precomputedReceipts || scopedReceiptsForTrip(state, activeTrip(state));
  return tripReceipts.filter((r) => r.date === day.date && !spotIds.has(r.id));
}

function isAppleMobile(): boolean {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export function mapsUrl(name: string, address?: string): string {
  const q = encodeURIComponent([name, address].filter(Boolean).join(' '));
  const google = `https://www.google.com/maps/search/?api=1&query=${q}`;
  if (isAppleMobile()) return `https://maps.apple.com/?q=${q}`;
  if (/Android/i.test(navigator.userAgent)) {
    return `intent://www.google.com/maps/search/?api=1&query=${q}#Intent;scheme=https;package=com.google.android.apps.maps;S.browser_fallback_url=${encodeURIComponent(google)};end`;
  }
  return google;
}

export function itineraryMapUrl(spot: Pick<ItinerarySpot, 'name' | 'address' | 'mapUrl' | 'timezone' | 'lat' | 'lon'>, day?: ItineraryDay) {
  return safeExternalUrl(spot.mapUrl, mapsUrl(itineraryMapQuery(spot, day)));
}

export function safeExternalUrl(value: unknown, fallback = ''): string {
  const raw = String(value || '').trim();
  if (!raw) return fallback;
  try {
    const url = new URL(raw, window.location.origin);
    const protocol = url.protocol.toLowerCase();
    const host = url.hostname.toLowerCase();
    if (url.username || url.password || url.port) return fallback;
    if (protocol === 'intent:' && host === 'www.google.com' && url.pathname === '/maps/search/') {
      const query = url.searchParams.get('query');
      return query ? mapsUrl(query) : fallback;
    }
    if (protocol === 'https:' && (['maps.apple.com', 'maps.app.goo.gl'].includes(host)
      || host === 'maps.google.com' && url.pathname === '/'
      || ['www.google.com', 'google.com', 'maps.google.com'].includes(host) && /^\/maps(?:\/|$)/.test(url.pathname))) return url.href;
    if (protocol === 'https:' && host === 'goo.gl' && url.pathname.startsWith('/maps/')) return url.href;
    if (['maps:', 'geo:'].includes(protocol)) return raw;
  } catch {
    return fallback;
  }
  return fallback;
}

export function safePhotoUrl(value: unknown, fallback = '', _depth = 0): string {
  let raw = String(value || '').trim();
  if (!raw) {
    return fallback && _depth < 2 ? safePhotoUrl(fallback, '', _depth + 1) : '';
  }

  // 1. Cleanup duplicate/nested data URL prefixes (e.g. data:image/jpeg;base64,data:image/jpeg;base64,...)
  raw = raw.replace(/^(?:data:image\/(?:png|jpe?g|webp|gif);base64,)+data:image\//i, 'data:image/');

  // 2. If it is a pure base64 string (no data: or http prefix, fits base64 characters), wrap it automatically
  if (/^[a-z0-9+/=\s]{30,}$/i.test(raw) && !raw.startsWith('data:') && !raw.startsWith('http')) {
    raw = `data:image/jpeg;base64,${raw}`;
  }

  // 3. Relax length limit to 5MB and trim whitespace/newlines before validating format
  const cleanRaw = raw.replace(/[\r\n\s]/g, '');
  if (cleanRaw.length <= 5_000_000 && /^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/=]+$/i.test(cleanRaw)) {
    return cleanRaw;
  }

  try {
    const url = new URL(raw, window.location.origin);
    if (url.protocol === 'https:') {
      return url.href;
    }
  } catch {
    return fallback && _depth < 2 ? safePhotoUrl(fallback, '', _depth + 1) : '';
  }

  return fallback && _depth < 2 ? safePhotoUrl(fallback, '', _depth + 1) : '';
}

// Round a (near) zero-sum float array to integers that STILL sum to the same rounded total,
// via largest-remainder on the fractional parts. Used to make settlement transfers exact.
export function roundZeroSum(values: number[]): number[] {
  const floors = values.map((v) => Math.floor(v));
  const target = Math.round(values.reduce((a, b) => a + b, 0));
  let residual = target - floors.reduce((a, b) => a + b, 0);
  const order = values
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; residual > 0 && k < order.length; k += 1, residual -= 1) floors[order[k].i] += 1;
  return floors;
}

// A receipt may be owner-only ('private' visibility) ONLY when it cannot affect anyone else's
// balance: personal split (payer bears 100%) without a cross-person beneficiary. This keeps every
// pairwise debt computable identically by both parties from the records each of them can see.
export function canBePrivateReceipt(r: Pick<Receipt, 'splitMode' | 'beneficiaryId' | 'personId'>): boolean {
  return r.splitMode === 'private' && (!r.beneficiaryId || r.beneficiaryId === r.personId);
}

export function computeSettlements(state: AppState): SettlementSnapshot {
  const trip = activeTrip(state);
  const currency = getResolvedTripCurrency(state, trip);
  return settleLedger(getPersons(state), scopedReceiptsForTrip(state, trip), state.shareRatios, currency,
    row => getReceiptTripAmount(row, state, currency));
}

/** Spreadsheet-friendly, lossless multiline cells; amounts use the same resolver as the UI. */
export function receiptCsv(state: AppState, photos: Record<string, { file: string; status: string }> = {}): string {
  const rows: unknown[][] = [['日期', '時間', '旅程', '店名', '類別', '支付', '原金額', '貨幣', '金額(legacy)', 'HKD', '付款人', '地區', '地址', 'Booking Ref', '備註', '品項', '紀錄 ID', '紀錄種類', '紀錄金額', '紀錄貨幣', '匯率(每 HKD)', '匯率已鎖定', '匯率來源', '分帳模式', '分帳方法', '受益人', '可見範圍', '階段', '辨識狀態', '來源', '收據圖片檔案', '圖片狀態']];
  const persons = getPersons(state);
  const firstId = persons[0].id;
  const trips = state.trips || [];
  const currentTrip = activeTrip(state);
  const receipts = scopedReceiptsForTrip(state, currentTrip).sort((a, b) =>
    `${a.date} ${a.time || ''}`.localeCompare(`${b.date} ${b.time || ''}`) || a.id.localeCompare(b.id));
  const itinerary = receipts.some(r => !r.regionSnapshot && !r.region) ? getItinerary(state) : [];
  for (const r of receipts) {
    const person = persons.find((p) => p.id === (r.personId || firstId));
    const trip = trips.find((item) => item.id === r.tripId);
    rows.push([
      r.date,
      r.time || '',
      trip?.name || currentTrip.name || r.tripId || '',
      displayStore(r),
      categoryById(r.category).name,
      paymentById(r.payment).name,
      String(r.originalAmount ?? r.total ?? 0),
      r.originalCurrency || r.currency || state.tripCurrency,
      String(r.total || 0),
      // Same resolver as every on-screen total (pinned rate + stale-snapshot repair).
      String(getReceiptHkdAmount(r, state)),
      r.payers?.length ? r.payers.map((payer) => `${persons.find((p) => p.id === payer.personId)?.name || payer.personId} (${payer.amount} ${r.currency || state.tripCurrency})`).join('; ') : person ? `${person.emoji} ${person.name}` : r.personId || '',
      receiptRegion(state, r, itinerary),
      r.address || '',
      r.bookingRef || '',
      r.note || '',
      r.itemsText || '',
      r.id,
      isPendingReceipt(r) ? '待辨識' : isRepayment(r) ? '還款' : '開支',
      r.total,
      r.currency || state.tripCurrency,
      r.exchangeRate ?? '',
      r.exchangeRatePinned ? '是' : '否',
      r.rateSource || '',
      r.splitMode || 'shared',
      r.splitType || (r.splits?.length ? 'equal' : ''),
      persons.find((p) => p.id === r.beneficiaryId)?.name || r.beneficiaryId || '',
      r.visibility || 'trip',
      r.phase || '',
      isPendingReceipt(r) ? '待辨識' : '已記錄',
      r.source || '',
      photos[r.id]?.file || '',
      photos[r.id]?.status || '未包含圖片',
    ]);
  }
  return '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export function exportCsv(state: AppState): void {
  const currentTrip = activeTrip(state);
  downloadBlob(
    `${(currentTrip.name || 'travel-expense').replace(/[^\w\u4e00-\u9fff-]+/g, '-')}-receipts-${todayYmd()}.csv`,
    new Blob([receiptCsv(state)], { type: 'text/csv;charset=utf-8' }),
  );
}

export function openMapExternal(mapUrl: string | undefined, name: string, address?: string): void {
  let target = safeExternalUrl(mapUrl, mapsUrl(name, address));
  const url = new URL(target);
  if (url.protocol === 'https:' && ['www.google.com', 'google.com', 'maps.google.com'].includes(url.hostname)) {
    const isSearch = url.pathname.startsWith('/maps/search/') || url.hostname === 'maps.google.com' || /^\/maps\/?$/.test(url.pathname);
    const query = url.searchParams.get('query') || url.searchParams.get('q');
    // Platform search rewrites must not discard a verified branch or a route.
    if (isSearch && query && !url.searchParams.has('query_place_id') && !url.searchParams.has('destination')
      && (isAppleMobile() || /Android/i.test(navigator.userAgent))) target = mapsUrl(query);
  }
  if (isAppleMobile() && ((navigator as Navigator & { standalone?: boolean }).standalone || window.matchMedia('(display-mode: standalone)').matches)) {
    window.location.assign(target);
    return;
  }
  const link = document.createElement('a');
  link.href = target;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
  }
}
