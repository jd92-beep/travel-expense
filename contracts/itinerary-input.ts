import { coordinateNumber } from './coordinate';
import { calendarEntry } from './trip-draft';

// Import boundaries only. Never reclassify or delete a user's saved itinerary.
export function isTripDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// Match high-confidence boilerplate, not arbitrary words inside a place name.
// Unfamiliar names, legitimate booking numbers and travel reminders stay available for review.
const boilerplate = /^(?:unsubscribe\b|view (?:this )?(?:email|message) in (?:a |your )?browser\b|manage (?:email )?preferences\b|sent from my (?:iphone|ipad|android)\b|follow us\b|click here\b|all rights reserved\b|advertisement\b|sponsored (?:post|content|link)\b|promo code\b|廣告(?:[：:｜|\s]|$)|取消訂閱|退訂(?:郵件|電郵|電子報|訊息|$)|點擊(?:這裡|此處|連結)|追蹤我們|立即訂閱|版權所有|優惠碼[：:]|©)/i;
const embeddedCommand = /^(?:(?:please\s+)?(?:ignore|disregard|forget)\s+(?:all\s+)?(?:the\s+)?(?:above|previous|prior|system)\s+(?:instructions?|prompts?|rules?)\b|(?:system|assistant|developer)\s*(?:prompt)?\s*[:：]|(?:請)?忽略(?:以上|之前|所有|先前|前面|上面).{0,8}(?:指令|提示|規則))/i;

function isNoise(value: string) {
  const content = value.normalize('NFKC').replace(/[\u200b\u2060\ufeff]/g, '').trim()
    .replace(/^(?:[-*•·#|>_]\s*|\d{1,3}[.)、]\s+)+/, '')
    .replace(/^\d{1,2}:\d{2}\s*(?:am|pm)?\s*(?:(?:[–—~-]|至)\s*\d{1,2}:\d{2}\s*(?:am|pm)?)?\s*[:|–—*_ -]*/i, '')
    .replace(/[\s*_|]+$/, '');
  return boilerplate.test(content) || embeddedCommand.test(content)
    || /^(?:(?:https?:\/\/|www\.)\S+|mailto:\S+|[^\s@]+@[^\s@]+\.[^\s@]+)$/i.test(content)
    || /^(?:from|to|cc|bcc|reply-to|寄件者|收件者|副本)\s*:.*[^\s@]+@[^\s@]+\.[^\s@]+/i.test(content);
}

export function isTripName(value: unknown): value is string {
  return typeof value === 'string' && /[\p{L}\p{N}]/u.test(value)
    && !/<\/?[a-z][^>]*>/i.test(value) && !isNoise(value)
    && !/^(?:n\/?a|null|undefined|unknown|tbd|spot\s*#?\d+|未命名(?:地點)?|地點名稱|待定|\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}(?:\s*[-–—]\s*\d{1,2}:\d{2})?)$/i.test(value.normalize('NFKC').trim());
}

export function cleanItinerarySource(value: string) {
  let ignored = 0;
  const text = value
    .replace(/<!--[\s\S]*?-->|<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, () => { ignored++; return '\n'; })
    // Never instantiate untrusted markup (including remote images). Keep table columns,
    // lists and paragraph boundaries, but don't forward attributes or tracking pixels.
    .replace(/<\/?(?:p|div|ul|ol|tr|table|h[1-6]|br|section|footer|header|blockquote)\b[^>]*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n• ').replace(/<\/li\s*>/gi, '\n')
    .replace(/<t[dh]\b[^>]*>/gi, '| ')
    .replace(/<\/?[a-z][\w:-]*(?:\s[^>]*)?\/?>/gi, '')
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39);/gi, entity =>
      ({ '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" }[entity.toLowerCase()] || entity))
    .replace(/[\u200b\u2060\ufeff]/g, '')
    .split(/\r\n?|\n/)
    .filter(line => {
      if (!isNoise(line)) return true;
      ignored++;
      return false;
    })
    .join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { text, ignored };
}

// Weak trip-update models emit "9時30分", "９：３０", "9:30:00", "9.30am" — Timeline sorting and
// the rail clock need clean 24-hour half-width HH:MM (minutesForTime treats junk as Infinity).
export function normalizeSpotTime(value: unknown): string {
  const raw = String(value ?? '')
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/：/g, ':')
    .trim();
  if (!raw) return '';
  const m = raw.match(/^(?:上午|下午|晚上)?\s*([0-3]?\d|4[0-7])\s*[:時.]\s*([0-5]\d)(?::[0-5]\d|分)?\s*(?:am|pm)?$/i);
  if (!m) return '';
  let hour = Number(m[1]);
  if (/pm|下午|晚上/i.test(raw) && hour < 12) hour += 12;
  if (/am|上午/i.test(raw) && hour === 12) hour = 0;
  return `${String(hour).padStart(2, '0')}:${m[2]}`;
}

type Spot<K extends string> = {
  id?: string;
  spotId?: string;
  time: string;
  timeEnd?: string;
  endDate?: string;
  endTimezone?: string;
  name: string;
  type: K | 'sightseeing' | 'other';
  note?: string;
  address?: string;
  mapUrl?: string;
  lat?: number;
  lon?: number;
  timezone?: string;
  bookingRef?: string;
  sourceText?: string;
  confidence?: 'low' | 'medium' | 'high';
};
type Day<K extends string> = {
  id?: string;
  dayId?: string;
  date: string;
  day: number;
  region: string;
  city?: string;
  country?: string;
  timezone?: string;
  currency?: string;
  highlight?: string;
  note?: string;
  lodging?: {
    id?: string;
    name: string;
    address?: string;
    mapUrl?: string;
    checkIn?: string;
    checkOut?: string;
    bookingRef?: string;
    lat?: number;
    lon?: number;
    sourceText?: string;
    confidence?: 'low' | 'medium' | 'high';
  };
  spots: Spot<K>[];
};

function mapLink(value: unknown) {
  if (!value || typeof value !== 'string') return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

export function itineraryContext(
  trip: { name: string; startDate: string; endDate: string; destinationSummary: string;
    itinerary?: { date: string; spots: { name: string }[] }[] },
  partial: boolean,
) {
  // No cloud/local IDs, budget, members, addresses, notes or booking references.
  return {
    name: trip.name, startDate: trip.startDate, endDate: trip.endDate, destinationSummary: trip.destinationSummary,
    itinerary: partial ? trip.itinerary?.slice(0, 60).map(day => ({
      date: day.date, spots: day.spots.slice(0, 40).map(spot => ({ name: String(spot.name || '').slice(0, 100) })),
    })) : undefined,
  };
}

// Both clients accept the same schedule fields from untrusted AI / import data.
// Only Compact supports packing and quiz; those fields use its own small adapter.
export function validateDays<K extends string>(
  input: unknown, categories: ReadonlyArray<{ id: K }>, normalizeZone: (value: unknown) => string,
  extras?: (item: object) => object,
): { ok: true; itinerary: Day<K>[] } | { ok: false; error: string } {
  if (!Array.isArray(input)) return { ok: false, error: 'JSON 必須係 itinerary array' };
  if (input.length === 0) return { ok: false, error: 'Itinerary 不可為空' };
  const days: Day<K>[] = [];
  const dates = new Set<string>();
  for (const [idx, item] of input.entries()) {
    if (!item || typeof item !== 'object') return { ok: false, error: `Day ${idx + 1}: 格式錯誤` };
    const d = item as Partial<Day<K>>;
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
      ...extras?.(item),
      lodging: d.lodging && typeof d.lodging === 'object' ? {
        name: String(d.lodging.name || ''),
        address: d.lodging.address ? String(d.lodging.address) : '',
        mapUrl: mapLink(d.lodging.mapUrl),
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
          type: s.type === 'sightseeing' || categories.some(category => category.id === s.type) ? s.type : 'other',
          note: s.note ? String(s.note) : '',
          address: s.address ? String(s.address) : '',
          timezone: s.timezone ? normalizeZone(s.timezone) : '',
          mapUrl: mapLink(s.mapUrl),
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
  const { error } = calendarEntry(days[0].date, days[days.length - 1].date);
  return error ? { ok: false, error } : { ok: true, itinerary: days };
}

export function mergeDaySpots<T extends Spot<string>>(
  preferred: T[] | undefined,
  fallback: T[] | undefined,
): T[] {
  const preferredSpots = preferred || [];
  const fallbackSpots = fallback || [];
  const key = (s: { time?: string; name?: string }) =>
    `${String(s.time || '').trim()}|${String(s.name || '').trim().toLowerCase()}`;
  const remaining = new Set(fallbackSpots);
  const updated = preferredSpots.map(spot => {
    const old = fallbackSpots.find(s => remaining.has(s) && key(s) === key(spot)
      && (!spot.bookingRef || !s.bookingRef || s.bookingRef === spot.bookingRef));
    if (!old) return spot;
    remaining.delete(old);
    // A sparse partial edit must not erase the existing booking or detach its stable ID.
    return {
      ...old, ...spot, id: old.id || spot.id, spotId: old.spotId || spot.spotId,
      bookingRef: spot.bookingRef || old.bookingRef, note: spot.note || old.note,
      address: spot.address || old.address, mapUrl: spot.mapUrl || old.mapUrl,
      timeEnd: spot.timeEnd || old.timeEnd, endDate: spot.endDate || old.endDate,
      timezone: spot.timezone || old.timezone, endTimezone: spot.endTimezone || old.endTimezone,
      lat: spot.lat ?? old.lat, lon: spot.lon ?? old.lon,
    };
  });
  return [...updated, ...remaining];
}
