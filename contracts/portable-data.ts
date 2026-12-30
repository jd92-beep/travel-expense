// JSON backups are data, never application state. Rebuild each object, including
// nested lists, in both directions. Adding an app setting cannot make it portable.
type Fields = Record<string, unknown>;
export const MAX_BACKUP_BYTES = 32 * 1024 * 1024;
export const MAX_SAFE_AMOUNT = 1_000_000_000;
const categories = ['flight', 'transport', 'food', 'shopping', 'lodging', 'ticket', 'localtour', 'medicine', 'other'] as const;
const payments = ['', 'cash', 'credit', 'paypay', 'suica', 'octopus'] as const;

export function clampFinite(value: unknown, fallback: number, min = 0, max = MAX_SAFE_AMOUNT): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export class BackupError extends Error {}

function required(ok: unknown, message = '備份資料不完整或格式無效'): asserts ok {
  if (!ok) throw new BackupError(message);
}

function object(value: unknown): Fields {
  required(value && typeof value === 'object' && !Array.isArray(value));
  return value as Fields;
}

function list(value: unknown): unknown[] {
  if (value === undefined) return [];
  required(Array.isArray(value));
  return value;
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function id(value: unknown): string {
  const key = text(value);
  required(key.trim() && key.length <= 512 && !/[\u0000-\u001f]/.test(key)
    && !Object.prototype.hasOwnProperty.call(Object.prototype, key) && key !== 'prototype', '備份識別碼無效');
  return key;
}

function unique<T extends { id: string }>(rows: T[]): T[] {
  required(rows.length === new Set(rows.map(r => r.id)).size, '備份包含重複識別碼，請先核對原始資料');
  return rows;
}

function option<T extends string>(value: unknown, choices: readonly T[]): T | undefined {
  return choices.find(v => v === value);
}

function amount(value: unknown, max = MAX_SAFE_AMOUNT): number {
  required(typeof value === 'number' || (typeof value === 'string' && /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value.trim())), '備份金額格式無效');
  const n = Number(value);
  required(Number.isFinite(n) && Math.abs(n) <= max, '備份金額超出範圍');
  return n;
}

function date(value: unknown, fallback = ''): string {
  if (value == null || value === '') return fallback;
  const d = text(value);
  const parsed = Date.parse(d + 'T00:00:00Z');
  required(/^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(parsed)
    && new Date(parsed).toISOString().slice(0, 10) === d, '備份日期無效');
  return d;
}

function currency(value: unknown) {
  const code = text(value).toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : undefined;
}

function strings(value: unknown): string[] {
  return list(value).map(v => text(v)).filter(Boolean);
}

// A map is a user-opened link. Never import executable, local, signed or
// credential-bearing URLs (including old cloud object URLs).
function mapUrl(value: unknown): string | undefined {
  if (!value || typeof value !== 'string') return;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash
      || /(?:token|auth|signature|credential|api[_-]?key|secret|password)/i.test(decodeURIComponent(url.search))) return;
    if (/^(?:maps\.apple\.com|maps\.app\.goo\.gl|goo\.gl|(?:maps|www)\.google\.[a-z.]{2,8}|(?:www\.)?openstreetmap\.org)$/.test(url.hostname)) return url.href;
  } catch { /* Not a usable link. Keep the street address instead. */ }
}

function location(r: Fields) {
  return {
    name: text(r.name), address: text(r.address) || undefined, mapUrl: mapUrl(r.mapUrl),
    bookingRef: text(r.bookingRef) || undefined,
    lat: typeof r.lat === 'number' && Math.abs(r.lat) <= 90 ? r.lat : undefined,
    lon: typeof r.lon === 'number' && Math.abs(r.lon) <= 180 ? r.lon : undefined,
    confidence: option(r.confidence, ['low', 'medium', 'high'] as const),
  };
}

export function itineraryDay(value: unknown, index: number) {
  const d = object(value);
  const hotel = d.lodging == null ? undefined : object(d.lodging);
  const dayDate = date(d.date);
  required(dayDate, '行程缺少日期');
  return {
    date: dayDate, day: Number.isSafeInteger(d.day) ? Number(d.day) : index + 1, region: text(d.region),
    city: text(d.city) || undefined, country: text(d.country) || undefined,
    timezone: text(d.timezone) || undefined, currency: currency(d.currency),
    highlight: text(d.highlight) || undefined, note: text(d.note) || undefined,
    lodging: hotel && { ...location(hotel), checkIn: text(hotel.checkIn), checkOut: text(hotel.checkOut) },
    spots: list(d.spots).map(value => {
      const s = object(value);
      return {
        ...location(s), time: text(s.time), timeEnd: text(s.timeEnd) || undefined, note: text(s.note) || undefined,
        timezone: text(s.timezone) || undefined, endDate: date(s.endDate) || undefined, endTimezone: text(s.endTimezone) || undefined,
        type: option(s.type, [...categories, 'sightseeing'] as const) || 'other' as const,
      };
    }),
    packing: d.packing == null ? undefined : list(d.packing).map(value => {
      const p = object(value);
      return { label: text(p.label), note: text(p.note), suggested: p.suggested === true };
    }),
    quiz: d.quiz == null ? undefined : list(d.quiz).map(value => {
      const q = object(value);
      return { question: text(q.question), options: strings(q.options), answer: text(q.answer), evidence: text(q.evidence) };
    }),
  };
}

function tripData(value: unknown, root: Fields, selected: boolean) {
  const t = object(value);
  const name = text(t.name);
  required(name.trim(), '旅程缺少名稱');
  const days = list(t.itinerary ?? (selected ? root.customItinerary ?? [] : [])).map(itineraryDay);
  const range = selected && root.tripDateRange ? object(root.tripDateRange) : {};
  const startDate = date(t.startDate, date(range.start, days[0]?.date));
  const endDate = date(t.endDate, date(range.end, days[days.length - 1]?.date || startDate));
  required(!startDate || !endDate || (endDate >= startDate && Date.parse(endDate) - Date.parse(startDate) <= 3660 * 86400000), '旅程日期範圍無效');
  const codes = strings(t.currencies).map(currency).filter((c): c is string => !!c);
  const info = t.intelligence ? object(t.intelligence) : undefined;
  const budget = amount(t.budget ?? (selected ? root.budget : undefined) ?? 0);
  required(budget >= 0, '旅程預算不可為負數');
  return {
    id: id(t.id), name, destinationSummary: text(t.destinationSummary), startDate, endDate, budget,
    homeCurrency: currency(t.homeCurrency) || 'HKD',
    currencies: codes.length ? [...new Set(codes)] : ['HKD', currency(selected && root.tripCurrency) || 'JPY'],
    timezones: strings(t.timezones), version: 1, active: selected, itinerary: days,
    createdAt: clampFinite(t.createdAt, 0, 0, Number.MAX_SAFE_INTEGER), updatedAt: 0,
    intelligence: info && {
      countryCode: text(info.countryCode), countryName: text(info.countryName),
      primaryCurrency: currency(info.primaryCurrency) || codes[0] || 'HKD',
      themeKey: text(info.themeKey), locale: text(info.locale), timezone: text(info.timezone),
      weatherRegion: text(info.weatherRegion), homeCity: text(info.homeCity),
      tripStyle: option(info.tripStyle, ['balanced','food','shopping','culture','nature','family','business'] as const),
      weatherPreference: option(info.weatherPreference, ['balanced','rain','heat','cold','wind','uv'] as const),
      source: option(info.source, ['manual', 'heuristic', 'ai'] as const),
    },
  };
}

export function sanitizeImportedTrips(input: unknown, root: Fields = {}) {
  const rows = list(input).map(object);
  if (!rows.length) return;
  const active = rows.find(t => t.id === root.activeTripId) || rows.find(t => t.active && !t.archived) || rows[0];
  return unique(rows.map(t => tripData(t, root, t === active)));
}

type Companion = { id: string; name: string; emoji: string; color: string };
export function companions(value: unknown): Companion[] {
  return unique(list(value).map(person => {
    const p = object(person);
    required(typeof p.name === 'string');
    return {
      id: id(p.id), name: p.name, emoji: text(p.emoji) || '🙂',
      color: /^#[0-9a-f]{3,8}$/i.test(text(p.color)) ? text(p.color) : '#2D5A8E',
    };
  }));
}

function ratios(value: unknown, people: Companion[]): Record<string, number> {
  const input = value === undefined ? {} : object(value);
  const result: Record<string, number> = {};
  for (const p of people) {
    if (!Object.prototype.hasOwnProperty.call(input, p.id)) continue;
    const n = amount(input[p.id]);
    required(n >= 0, '分帳比例不可為負數');
    result[p.id] = n;
  }
  return result;
}

function receiptData(value: unknown, tripId: string, fallbackDate: string) {
  const r = object(value);
  required(typeof r.store === 'string');
  const total = amount(r.total);
  required(!r.currency || currency(r.currency), '收據貨幣格式無效');
  required(!r.originalCurrency || currency(r.originalCurrency), '原始貨幣格式無效');
  required(!r.recordKind || r.recordKind === 'expense' || r.recordKind === 'settlement', '無法辨識紀錄種類');
  required(!r.splitMode || r.splitMode === 'shared' || r.splitMode === 'private', '無法辨識收據分帳設定');
  const hkd = r.hkdAmount == null ? undefined : amount(r.hkdAmount, Number.MAX_SAFE_INTEGER / 100);
  const rate = r.exchangeRate == null ? undefined : amount(r.exchangeRate);
  required(!r.exchangeRatePinned || (rate !== undefined && rate > 0), '鎖定匯率無效');
  required(!rate || (rate > 0 && Math.abs(total / rate) <= Number.MAX_SAFE_INTEGER / 100), '收據匯率超出範圍');
  const settlement = r.recordKind === 'settlement' || r.isSettlement === true || r.category === 'settlement';
  const hidden = r.visibility === 'private';
  required(r.visibility == null || hidden || r.visibility === 'trip', '收據私隱設定無效');
  required(!hidden || (!settlement && (!r.beneficiaryId || r.personId === r.beneficiaryId)), '私人收據不可包含跨人還款');
  if (hidden) {
    for (const parts of [r.splits, r.payers]) {
      if (parts != null) required(list(parts).every(part => object(part).personId === r.personId), '私人收據不可包括其他旅伴的分攤或付款');
    }
  }
  const field = (v: unknown) => v == null || v === '' ? undefined : id(v);
  const splitType = option(r.splitType, ['equal','shares','exact','percent','adjustment','itemized'] as const);
  required(!r.splitType || splitType, '無法辨識備份內的分帳方式');
  return {
    id: id(r.id), store: r.store, total, tripId, date: date(r.date, fallbackDate),
    originalAmount: r.originalAmount == null ? total : amount(r.originalAmount),
    currency: currency(r.currency), originalCurrency: currency(r.originalCurrency),
    hkdAmount: hkd, exchangeRate: rate && rate > 0 ? rate : undefined,
    exchangeRatePinned: r.exchangeRatePinned === true || undefined, rateSource: text(r.rateSource) || undefined,
    time: text(r.time) || undefined, category: option(r.category, categories) || 'other' as const,
    payment: option(r.payment, payments) || '' as const, region: text(r.region) || undefined,
    regionSnapshot: text(r.regionSnapshot) || undefined, address: text(r.address) || undefined, mapUrl: mapUrl(r.mapUrl),
    bookingRef: text(r.bookingRef) || undefined, note: text(r.note) || undefined, itemsText: text(r.itemsText) || undefined,
    lineItems: r.lineItems == null ? undefined : list(r.lineItems).map((item, i) => {
      const l = object(item);
      return { id: 'item_' + i, desc: text(l.desc), amount: amount(l.amount), qty: l.qty == null ? undefined : amount(l.qty) };
    }),
    personId: field(r.personId), beneficiaryId: field(r.beneficiaryId),
    visibility: hidden ? 'private' as const : option(r.visibility, ['trip'] as const),
    splitMode: hidden ? 'private' as const : option(r.splitMode, ['shared', 'private'] as const), splitType,
    recordKind: settlement ? 'settlement' as const : option(r.recordKind, ['expense'] as const), isSettlement: settlement || undefined,
    splits: r.splits == null ? undefined : list(r.splits).map(value => {
      const s = object(value);
      return { personId: id(s.personId), weight: s.weight == null ? undefined : amount(s.weight),
        amount: s.amount == null ? undefined : amount(s.amount), pct: s.pct == null ? undefined : amount(s.pct),
        adjust: s.adjust == null ? undefined : amount(s.adjust) };
    }),
    payers: r.payers == null ? undefined : list(r.payers).map(value => {
      const p = object(value);
      return { personId: id(p.personId), amount: amount(p.amount) };
    }),
    phase: option(r.phase, ['prep', 'trip', 'post'] as const),
    createdAt: clampFinite(r.createdAt, 0, 0, Number.MAX_SAFE_INTEGER),
  };
}

export function parseBackup(value: unknown, current: { id: string; startDate: string; name: string }) {
  const root = object(value);
  const trips = sanitizeImportedTrips(root.trips, root);
  const target = trips?.find(t => t.active) || current;
  if (root.persons !== undefined) companions(root.persons);
  if (root.shareRatios !== undefined) object(root.shareRatios);
  const byId = new Map((trips || [current]).map(t => [t.id, t]));
  const people = root.peopleByTripId === undefined ? {} : object(root.peopleByTripId);
  const shares = root.shareRatiosByTripId === undefined ? {} : object(root.shareRatiosByTripId);
  const peopleByTripId: Record<string, Companion[]> = {};
  const shareRatiosByTripId: Record<string, Record<string, number>> = {};
  for (const trip of trips || []) {
    const selected = trip.id === target.id;
    const members = companions(selected && root.persons !== undefined ? root.persons : people[trip.id]);
    peopleByTripId[trip.id] = members;
    shareRatiosByTripId[trip.id] = ratios(selected && root.shareRatios !== undefined ? root.shareRatios : shares[trip.id], members);
  }
  // Old receipt-only backups append ONLY to the confirmed current trip. Never
  // route a file's unknown ID to an unrelated trip already on the device.
  let relinked = 0;
  const receipts = list(root.receipts).map(value => {
    const original = text(object(value).tripId);
    const trip = byId.get(original);
    if (original && !trip) relinked++;
    required(trip || byId.size === 1, '多旅程備份有收據未能配對，請先核對旅程');
    return receiptData(value, (trip || target).id, (trip || target).startDate);
  });
  required(trips?.length || receipts.length, '備份沒有可匯入的旅程或收據');
  return { trips, receipts, target, peopleByTripId, shareRatiosByTripId, relinked };
}

export function validateBackupSchema(value: unknown): boolean {
  try {
    parseBackup(value, { id: 'current', name: '', startDate: '' });
    return true;
  } catch { return false; }
}
