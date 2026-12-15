import { serializeLineItems } from './receiptItems';
import { packingSuggestions, dayQuestions } from './journeyActivities';
import type { TravelTask } from './credentialBroker';
import { activeTrip, normalizeItinerary, normalizeTripIntelligence } from '../domain/trip/normalize';
import { cleanItinerarySource, isTripDate, isTripName } from '../domain/trip/itineraryInput';
import { resolveTripContext } from '../domain/trip/context';
import { brokerAiJson, redactedError } from './credentialBroker';
import { DEFAULT_AI_MODEL_ID, DEFAULT_GOOGLE_BACKUP_MODEL, AI_MODELS } from './constants';
// @ts-expect-error TS5097: Node's strip-types runner needs the extension.
import { resolveCatalogAiModelId } from './providerCatalog.ts';
import type { AppState, CategoryId, ItineraryDay, PaymentId, Receipt, ReceiptLineItem, TripDraft, TripExtractionReport, TripIntelligence, TripProfile } from './types';
import { validateItinerary } from './domain';
import { prepareScan } from './receiptImage';
import { isCurrencyCode, SUPPORTED_CURRENCIES } from './currency';


// Remove trailing commas before } or ] — the single most common JSON error from weak models.
// String-aware: a comma inside a quoted value must never be rewritten ("buy 1, get 1" etc).
function repairJson(text: string): string {
  let out = '';
  let inString = false;
  let escape = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escape) { out += ch; escape = false; continue; }
    if (ch === '\\') { out += ch; escape = true; continue; }
    if (ch === '"') { inString = !inString; out += ch; continue; }
    if (!inString && ch === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (j < text.length && (text[j] === '}' || text[j] === ']')) continue; // drop trailing comma
    }
    out += ch;
  }
  return out;
}

function extractJson(text: string): unknown {
  const cleaned = text.trim().replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
  try {
    return JSON.parse(repairJson(cleaned));
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const firstBracket = cleaned.indexOf('[');
    let start = -1;
    if (firstBrace !== -1 && firstBracket !== -1) start = Math.min(firstBrace, firstBracket);
    else if (firstBrace !== -1) start = firstBrace;
    else if (firstBracket !== -1) start = firstBracket;
    if (start === -1) throw new Error('AI 回覆唔係 JSON');

    let str = cleaned.slice(start);
    let inString = false;
    let escape = false;
    const stack: ('}' | ']')[] = [];
    let endIdx = -1;
    for (let i = 0; i < str.length; i++) {
      const char = str[i];
      // Skip the char immediately following a backslash (handles \", \\, \n, etc.)
      if (escape) { escape = false; continue; }
      if (char === '\\') { escape = true; continue; }
      if (char === '"') { inString = !inString; continue; }
      if (!inString) {
        if (char === '{') stack.push('}');
        else if (char === '[') stack.push(']');
        else if (char === '}' || char === ']') {
          if (stack.length > 0 && stack[stack.length - 1] === char) {
            stack.pop();
            if (stack.length === 0) { endIdx = i; break; }
          }
        }
      }
    }
    
    if (endIdx !== -1) {
      str = str.slice(0, endIdx + 1);
    } else {
      if (inString) throw new Error('AI 回覆 JSON 含有未關閉嘅字串');
      while (stack.length > 0) str += stack.pop();
    }
    
    try {
      return JSON.parse(repairJson(str));
    } catch {
      throw new Error('AI 回覆唔係 JSON');
    }
  }
}

// Weak models return "¥3,240", "３２４０円", "2,400" — normalize any of it to a plain number.
function toHalfWidthDigits(text: string): string {
  return text.replace(/[０-９．]/g, (ch) => (ch === '．' ? '.' : String.fromCharCode(ch.charCodeAt(0) - 0xfee0)));
}

function coerceAmount(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.abs(value) : 0;
  const digits = toHalfWidthDigits(String(value ?? '')).replace(/[^\d.]/g, '');
  if (!digits) return 0;
  const parsed = Number(digits);
  return Number.isFinite(parsed) ? Math.abs(parsed) : 0;
}

function coerceTime(value: unknown): string {
  const m = toHalfWidthDigits(String(value ?? '')).match(/([01]?\d|2[0-3])[:：時]([0-5]\d)/);
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : '';
}

// The broker normally returns parsed JSON, but if any provider path hands back raw text
// (fences, prose, trailing commas), extract it client-side instead of failing the scan.
export function coerceModelJson(raw: unknown): unknown {
  return typeof raw === 'string' ? extractJson(raw) : raw;
}

// Same, but never throws — trip stages have their own fallback chain, so an unparseable
// string is passed through (stage 1 can still use it as free text).
function coerceModelJsonSafe(raw: unknown): unknown {
  try {
    return coerceModelJson(raw);
  } catch {
    return raw;
  }
}

function parseLineItems(raw: unknown): ReceiptLineItem[] {
  if (!Array.isArray(raw)) return [];
  const items: ReceiptLineItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const r = entry as Record<string, unknown>;
    const desc = String(r.desc || r.name || r.description || '').trim();
    // coerceAmount tolerates weak-model output: "¥1,580", "１５８０円", numeric strings.
    const amount = coerceAmount(r.amount ?? r.price ?? r.total);
    if (!desc) continue;
    const qty = Math.round(coerceAmount(r.qty));
    items.push({
      id: `li_${Date.now()}_${Math.random().toString(16).slice(2)}`,
      desc,
      amount,
      qty: qty > 0 ? qty : undefined,
    });
  }
  return items;
}

function ignoredSourceWarning(count: number) {
  return '已略過 ' + count + ' 項廣告、無關內容或空白地點。請核對行程。';
}

function validCategory(value: unknown): CategoryId {
  const v = String(value || '').toLowerCase();
  if (['flight', 'transport', 'food', 'shopping', 'lodging', 'ticket', 'localtour', 'medicine', 'other'].includes(v)) return v as CategoryId;
  if (/hotel|住宿|旅館/.test(v)) return 'lodging';
  if (/train|jr|bus|交通|車|機場/.test(v)) return 'transport';
  if (/food|餐|食|便利店|拉麵/.test(v)) return 'food';
  return 'other';
}

function validPayment(value: unknown): PaymentId {
  const v = String(value || '').toLowerCase();
  if (['cash', 'credit', 'paypay', 'suica'].includes(v)) return v as PaymentId;
  if (/card|visa|master|信用/.test(v)) return 'credit';
  if (/suica|ic/.test(v)) return 'suica';
  if (/paypay/.test(v)) return 'paypay';
  return '';
}

// AI models sometimes hallucinate a currency code or return lowercase/garbage — validate
// against SUPPORTED_CURRENCIES and drop anything invalid so normalize.ts's itinerary-day
// derivation can still kick in as the fallback.
function validCurrency(value: unknown): string | undefined {
  const v = String(value || '').trim().toUpperCase();
  return isCurrencyCode(v) ? v : undefined;
}

function localCalendarYmd(timeZone = 'Asia/Hong_Kong'): string {
  const zone = timeZone || 'Asia/Hong_Kong';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const get = (type: string) => parts.find((p) => p.type === type)?.value || '';
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  }
}

function addYmdDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  if (!y || !m || !d) return ymd;
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/** Resolve Cantonese/Mandarin relative day words into absolute YYYY-MM-DD. */
export function resolveRelativeYmd(text: string, todayYmdValue: string): string | '' {
  const raw = String(text || '');
  if (/大後天|大后天/.test(raw)) return addYmdDays(todayYmdValue, 3);
  if (/後天|后天/.test(raw)) return addYmdDays(todayYmdValue, 2);
  if (/明天|聽日|听日|明日/.test(raw)) return addYmdDays(todayYmdValue, 1);
  if (/昨天|尋日|寻日|昨日/.test(raw)) return addYmdDays(todayYmdValue, -1);
  if (/今天|今日|今朝|今晚/.test(raw)) return todayYmdValue;
  const nextWeek = raw.match(/(?:下個?星期|下个?星期|下週|下周)\s*([一二三四五六日天])/);
  if (nextWeek) {
    const map: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };
    const target = map[nextWeek[1]] ?? 0;
    const [y, m, d] = todayYmdValue.split('-').map(Number);
    const now = new Date(Date.UTC(y, m - 1, d));
    const nowDow = now.getUTCDay();
    const deltaToMonday = ((1 - nowDow) + 7) % 7 || 7;
    const monday = new Date(now.getTime() + deltaToMonday * 86400000);
    const offset = target === 0 ? 6 : target - 1;
    return new Date(monday.getTime() + offset * 86400000).toISOString().slice(0, 10);
  }
  return '';
}

function ymdFromText(rawText: string, fallback: string, tripRange?: { start?: string; end?: string }): string {
  const text = toHalfWidthDigits(String(rawText || ''));
  const today = localCalendarYmd('Asia/Hong_Kong');
  const relative = resolveRelativeYmd(text, today);
  if (relative) return relative;
  const cjk = text.match(/(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})/);
  if (cjk) return `${cjk[1]}-${cjk[2].padStart(2, '0')}-${cjk[3].padStart(2, '0')}`;
  const iso = text.match(/20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}/);
  if (iso) {
    const [y, m, d] = iso[0].split(/[-/.]/);
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  const year = (fallback || '').slice(0, 4) || today.slice(0, 4);
  // Prefer a slash date that lands inside the trip range (handles DD/MM vs MM/DD).
  const slash = text.match(/(\d{1,2})\s*[/]\s*(\d{1,2})/);
  if (slash && tripRange?.start && tripRange?.end) {
    const a = Number(slash[1]);
    const b = Number(slash[2]);
    const asMd = `${year}-${String(a).padStart(2, '0')}-${String(b).padStart(2, '0')}`;
    const asDm = `${year}-${String(b).padStart(2, '0')}-${String(a).padStart(2, '0')}`;
    const inRange = (v: string) => v >= tripRange.start! && v <= tripRange.end!;
    if (inRange(asMd) && !inRange(asDm)) return asMd;
    if (inRange(asDm) && !inRange(asMd)) return asDm;
  }
  const md = text.match(/(\d{1,2})\s*[月/]\s*(\d{1,2})\s*(?:日)?/);
  if (md) {
    let a = Number(md[1]);
    let b = Number(md[2]);
    // Cantonese "15/3" is usually day/month — if first number > 12, swap.
    if (slash && a > 12 && b <= 12) {
      const tmp = a; a = b; b = tmp;
    }
    return `${year}-${String(a).padStart(2, '0')}-${String(b).padStart(2, '0')}`;
  }
  return fallback;
}

// Currency signals the local no-AI fallback can recognize, checked in order: unambiguous
// symbols/words first, the ¥/JPY family near the end (¥ is treated as JPY by long-standing
// convention here), bare ISO codes handled separately in detectCurrencyFromText. A bare
// "kr" is deliberately NOT mapped — DKK/NOK/SEK/ISK are indistinguishable, so the Nordic
// currencies must appear as explicit ISO codes to be detected.
const HEURISTIC_CURRENCY_SIGNALS: Array<[RegExp, string]> = [
  [/€/, 'EUR'],
  [/£/, 'GBP'],
  [/₹|\bRs\.?\s*[0-9]/, 'INR'],
  [/₺/, 'TRY'],
  [/₪/, 'ILS'],
  [/฿/, 'THB'],
  [/₩/, 'KRW'],
  [/₫/, 'VND'],
  [/₱/, 'PHP'],
  [/Kč/i, 'CZK'],
  [/zł/i, 'PLN'],
  [/[0-9][\s,.]*Ft\b/, 'HUF'],
  [/\bCHF\b|\bFr\.\s*[0-9]/i, 'CHF'],
  [/\bRM\s*[0-9]/, 'MYR'],
  [/\bS\$\s*[0-9]/, 'SGD'],
  [/\bRp\s*[0-9]/i, 'IDR'],
  [/円|yen|¥|\bJPY\b/i, 'JPY'],
  [/蚊|港幣|HK\$|\bHKD\b/i, 'HKD'],
];

function detectCurrencyFromText(text: string): string | undefined {
  for (const [re, code] of HEURISTIC_CURRENCY_SIGNALS) {
    if (re.test(text)) return code;
  }
  // Bare ISO codes adjacent to a number ("CZK 250" / "250 CZK") for every supported currency.
  for (const code of SUPPORTED_CURRENCIES) {
    if (new RegExp(`\\b${code}\\b\\s*[0-9]|[0-9][\\s,.]*\\b${code}\\b`, 'i').test(text)) return code;
  }
  return undefined;
}

function amountCandidatesFromText(text: string): number[] {
  const candidates: number[] = [];
  const pushAmount = (value: string) => {
    const amount = Number(value.replace(/,/g, ''));
    if (Number.isFinite(amount) && amount > 0) candidates.push(amount);
  };

  const currencyPatterns = [
    /(?:¥|JPY|円|yen|蚊|HKD|港幣|\$|€|£|₹|₺|₪|฿|₩|₫|₱|Kč|zł|CHF|Rp|RM)\s*([0-9][0-9,]*(?:\.\d+)?)/gi,
    /([0-9][0-9,]*(?:\.\d+)?)\s*(?:円|yen|jpy|蚊|hkd|港幣|Kč|zł|Ft|kr|EUR|CZK|CHF|PLN|HUF|SEK|NOK|DKK|ISK|RON|TRY|INR|ILS|AED|SAR|IDR|EGP)\b/gi,
  ];
  for (const pattern of currencyPatterns) {
    for (const match of text.matchAll(pattern)) pushAmount(match[1]);
  }
  if (candidates.length) return candidates;

  for (const match of text.matchAll(/\b([0-9][0-9,]{1,8}(?:\.\d+)?)\b/g)) {
    const index = match.index ?? 0;
    const before = text[index - 1] || '';
    const after = text[index + match[0].length] || '';
    if (/[-/:]/.test(before) || /[-/:]/.test(after)) continue;
    pushAmount(match[1]);
  }
  return candidates;
}

export function heuristicReceiptFromText(text: string, state: AppState): Receipt {
  const amount = amountCandidatesFromText(text);
  const total = amount.length ? amount[amount.length - 1] : 0;
  // normalize.ts falls back to the itinerary day's currency when this stays undefined.
  const detectedCurrency = detectCurrencyFromText(text);
  let category: CategoryId = 'other';
  if (/機票|航班|flight|airport|機場/i.test(text)) category = 'flight';
  else if (/酒店|hotel|住宿|旅館/i.test(text)) category = 'lodging';
  else if (/餐|食|飯|拉麵|壽司|便利店|family|lawson|7-?11/i.test(text)) category = 'food';
  else if (/jr|新幹線|地鐵|巴士|的士|taxi|train|交通/i.test(text)) category = 'transport';
  else if (/藥|藥妝|drug/i.test(text)) category = 'medicine';
  else if (/門票|ticket|入場/i.test(text)) category = 'ticket';
  else if (/買|購物|shop|mall/i.test(text)) category = 'shopping';

  const storeMatch = text.match(/(?:喺|係|at|from)\s*([^，,。.\n]{2,30})/i);
  const firstLine = text.split(/\n|。|，|,/).find(Boolean)?.trim();
  const timeMatch = text.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  const bookingMatch = text.match(/\b(?:booking|ref|予約|編號|訂單)[\s:#-]*([A-Z0-9-]{5,})/i);
  return {
    id: `text_${Date.now()}_${Math.random().toString(16).slice(2)}`,
    store: storeMatch?.[1]?.trim() || firstLine || '文字匯入',
    total,
    date: ymdFromText(text, state.tripDateRange.start, state.tripDateRange),
    time: timeMatch ? `${timeMatch[1].padStart(2, '0')}:${timeMatch[2]}` : '',
    bookingRef: bookingMatch?.[1] || '',
    category,
    currency: detectedCurrency,
    originalCurrency: detectedCurrency,
    payment: /card|credit|visa|信用|master/i.test(text) ? 'credit' : /suica|ic/i.test(text) ? 'suica' : /paypay/i.test(text) ? 'paypay' : 'cash',
    personId: state.persons?.[0]?.id || '',
    splitMode: 'shared',
    note: text.slice(0, 500),
    source: 'react-text',
    createdAt: Date.now(),
  };
}

interface ModelAttempt {
  provider: 'kimi' | 'google' | 'mimo' | 'volcano' | 'openrouter' | 'opencode';
  model?: string;
  label: string;
}

const TRIP_PRIMARY_TIMEOUT_MS = 15_000;
const TRIP_FALLBACK_TIMEOUT_MS = 12_000;
const TRIP_NO_LOCAL_TIMEOUT_MS = 30_000;

export function isQuotaOrRateLimitError(error: unknown): boolean {
  const status = Number((error as { status?: unknown } | null | undefined)?.status);
  if (status === 429) return true;
  const message = error instanceof Error ? error.message : String(error || '');
  return /(?:\b429\b|quota|daily limit|rate.?limit|too many requests|resource_?exhausted|用量|配額|配额|限額|限额|限流)/i.test(message);
}

function isBrokerRouteUnavailable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error || '');
  return /(?:\b404\b|not found|route|endpoint|Network error)/i.test(message);
}

function hasTravelPlan(day: ItineraryDay): boolean {
  return isTripName(day?.lodging?.name) || (Array.isArray(day?.spots) && day.spots.some(spot => isTripName(spot?.name)));
}

export function hasUsefulTripItinerary(draft: TripDraft): boolean {
  return Array.isArray(draft.trip.itinerary) && draft.trip.itinerary.some(hasTravelPlan);
}

function missingPlannedDates(extracted: unknown, current: ItineraryDay[] = []): boolean {
  if (!Array.isArray(extracted)) return false;
  const planned = new Set(extracted.filter(hasTravelPlan).map(day => day.date));
  return current.some(day => (day.spots?.length || day.lodging?.name) && !planned.has(day.date));
}

function configuredTripAttemptTimeoutMs(): number | null {
  const source = globalThis as typeof globalThis & { __TRAVEL_TRIP_ATTEMPT_TIMEOUT_MS?: unknown };
  const value = Number(source.__TRAVEL_TRIP_ATTEMPT_TIMEOUT_MS);
  return Number.isFinite(value) && value > 0 ? Math.max(100, Math.min(60_000, value)) : null;
}

function tripAttemptTimeoutMs(attempt: ModelAttempt, index: number, hasLocalDraft: boolean): number {
  const override = configuredTripAttemptTimeoutMs();
  if (override) return override;
  if (!hasLocalDraft) return TRIP_NO_LOCAL_TIMEOUT_MS;
  if (index === 0) return attempt.provider === 'mimo' ? 7_000 : TRIP_PRIMARY_TIMEOUT_MS;
  return TRIP_FALLBACK_TIMEOUT_MS;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item || '').trim()).filter(Boolean);
}

function inferTripCurrencyFromText(text: string, fallback = 'JPY'): string {
  if (/濟州|济州|韓國|韩国|south korea|korea|jeju|seoul|busan|krw/i.test(text)) return 'KRW';
  if (/日本|japan|tokyo|osaka|nagoya|kyoto|okinawa|jpy|円|日圓|日元/i.test(text)) return 'JPY';
  if (/台灣|台湾|taiwan|taipei|twd/i.test(text)) return 'TWD';
  if (/singapore|新加坡|sgd/i.test(text)) return 'SGD';
  if (/hong kong|香港|hkd/i.test(text)) return 'HKD';
  return String(fallback || 'JPY').toUpperCase();
}

function inferTripYear(text: string, state: AppState): string {
  const explicit = text.match(/\b(20\d{2})\b/);
  if (explicit) return explicit[1];
  return (activeTrip(state).startDate || state.tripDateRange.start || new Date().toISOString()).slice(0, 4);
}

function dateFromMonthDay(month: string, day: string, year: string): string {
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}

const ENGLISH_MONTHS: Record<string, string> = {
  jan: '01',
  january: '01',
  feb: '02',
  february: '02',
  mar: '03',
  march: '03',
  apr: '04',
  april: '04',
  may: '05',
  jun: '06',
  june: '06',
  jul: '07',
  july: '07',
  aug: '08',
  august: '08',
  sep: '09',
  sept: '09',
  september: '09',
  oct: '10',
  october: '10',
  nov: '11',
  november: '11',
  dec: '12',
  december: '12',
};

function normalizeTripInputText(text: string): string {
  return toHalfWidthDigits(String(text || ''))
    .replace(/<\/(tr|div|p|li|h[1-6])>/gi, '\n')
    .replace(/<\/td>/gi, ' | ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?t[dh][^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function normalizeTripTime(hour: string, minute: string, meridiem = ''): string {
  let h = Number(hour);
  const suffix = String(meridiem || '').toLowerCase().replace(/\./g, '');
  if ((suffix === 'pm' || suffix === 'p') && h < 12) h += 12;
  if ((suffix === 'am' || suffix === 'a') && h === 12) h = 0;
  return `${String(h).padStart(2, '0')}:${String(minute || '00').padStart(2, '0')}`;
}

function normalizeTripTimeLoose(raw: string): string | '' {
  const value = String(raw || '').trim();
  if (!value) return '';
  // 09:30 / 9:30 / 9：30 / 09.30 / 9時30分 / 9時30 / 0930 / overnight 26:00
  const cjk = value.match(/^([0-2]?\d|3[0-1])\s*[時时:：.．]\s*([0-5]?\d)?\s*(?:分|am|pm|AM|PM)?$/);
  if (cjk) return normalizeTripTime(cjk[1], cjk[2] || '00', /pm/i.test(value) ? 'pm' : /am/i.test(value) ? 'am' : '');
  const colon = value.match(/^([0-2]?\d|3[0-1])\s*[:：.．]\s*([0-5]\d)\s*(am|pm|AM|PM|a\.m\.|p\.m\.)?$/i);
  if (colon) return normalizeTripTime(colon[1], colon[2], colon[3] || '');
  const compact = value.match(/^([01]\d|2[0-3])([0-5]\d)$/);
  if (compact) return normalizeTripTime(compact[1], compact[2], '');
  const hourOnly = value.match(/^([01]?\d|2[0-3])\s*(am|pm|AM|PM)$/i);
  if (hourOnly) return normalizeTripTime(hourOnly[1], '00', hourOnly[2]);
  return '';
}

function splitTimeRange(raw: string): { start: string; end: string } {
  const text = String(raw || '').trim();
  const range = text.match(/^(.+?)\s*(?:-|–|—|~|～|至|to)\s*(.+)$/i);
  if (!range) {
    const start = normalizeTripTimeLoose(text);
    return { start, end: '' };
  }
  const start = normalizeTripTimeLoose(range[1]);
  const end = normalizeTripTimeLoose(range[2]);
  return { start, end };
}

function classifyTripSpot(name: string): ItineraryDay['spots'][number]['type'] {
  if (/航班|\b(?:flight|airline)s?\b|\b[A-Z][A-Z0-9]\s?\d{2,4}\b.*(?:→|->|離港|抵達)|\b(NH|CX|JL|OZ|KE|BR|CI|TR|SQ|UA|AA|BA|AF|LH)\s?\d{2,4}\b|起飛|boarding|gate\s*\d/i.test(name)) return 'flight';
  if (/hotel|resort|酒店|住宿|\binn\b|民宿|旅館|hostel|入住|退房/i.test(name)) return 'lodging';
  if (/機場|airport|還車|租車|出發|回到|開車|搭船|船票|碼頭|地鐵|metro|\b(?:jr|ktx)\b|巴士|的士|\b(?:bus|taxi|uber|train|rail|railway|shinkansen)\b|新幹線/i.test(name)) return 'transport';
  if (/check[ -]?(?:in|out)\b/i.test(name)) return 'lodging';
  if (/午餐|晚餐|早餐|早午餐|下午茶|宵夜|cafe|coffee|restaurant|市場|麵|飯|甜點|bakery|lunch|dinner|breakfast|brunch|\beat\b|food|拉麵|壽司|烤肉|食堂|居酒屋/i.test(name)) return 'food';
  if (/mart|shopping|購物|免稅|手信|街|小店|market|\bshop\b|souvenir|outlet|\bmall\b|藥妝|唐吉訶德|donki/i.test(name)) return 'shopping';
  if (/ticket|門票|入場|admission/i.test(name)) return 'ticket';
  if (/tour|導覽|一日遊|day\s*tour/i.test(name)) return 'localtour';
  if (/park|museum|瀑布|山|海岸|沙灘|公園|水族館|自然|castle|temple|shrine|garden|peak|island|城|寺|神社|展望|viewpoint|美術館|博物館/i.test(name)) return 'sightseeing';
  return 'other';
}

interface LocalDayHeader {
  index: number;
  dayNo: number;
  date: string;
  tail: string;
}

export function collectLocalDayHeaders(text: string, year: string, tripStart = year + '-01-01'): LocalDayHeader[] {
  const headers: LocalDayHeader[] = [];
  const inferredYear = new Set<number>();
  const push = (index: number | undefined, dayNo: string, date: string, tail: string, implicitYear = false) => {
    if (index == null) return;
    if (implicitYear && date) inferredYear.add(index);
    // Normalize "10" → 10; Chinese numerals handled separately below.
    headers.push({ index, dayNo: Number(dayNo) || headers.length + 1, date, tail: String(tail || '') });
  };

  // Day 1 / D1 / 第1天 / 第一天 — with optional date on the same line.
  // Use [ \t] not \s* so a following newline cannot swallow the next day header.
  const dayWithOptionalDate = /(?:^|\n)[ \t]*#{0,6}[ \t]*(?:Day|D)[ \t]*(\d{1,2})[ \t]*(?:[｜|:\-–—.]?[ \t]*)?(?:(20\d{2})[年\/.-][ \t]*)?(\d{1,2})[ \t]*(?:月|\/|-)[ \t]*(\d{1,2})[ \t]*(?:日)?([^\n]*)/gi;
  for (const match of text.matchAll(dayWithOptionalDate)) {
    push(match.index, match[1], dateFromMonthDay(match[3], match[4], match[2] || year), match[5] || '', !match[2]);
  }
  const chineseDay = /(?:^|\n)[ \t]*#{0,6}[ \t]*(?:第[ \t]*(\d{1,2})[ \t]*(?:天|日))[ \t]*(?:[｜|:\-–—][ \t]*)?(?:(20\d{2})[年\/.-][ \t]*)?(\d{1,2})?[ \t]*(?:月|\/|-)?[ \t]*(\d{1,2})?[ \t]*(?:日)?([^\n]*)/gi;
  for (const match of text.matchAll(chineseDay)) {
    const date = match[3] && match[4]
      ? dateFromMonthDay(match[3], match[4], match[2] || year)
      : '';
    push(match.index, match[1], date, match[5] || '', !match[2]);
  }
  // English Day 1 – Jun 13, 2026
  const english = /(?:^|\n)[ \t]*#{0,6}[ \t]*(?:Day|D)[ \t]*(\d{1,2})[ \t]*[-–—:｜|]?[ \t]*([A-Za-z]{3,9})[ \t]+(\d{1,2}),?[ \t]*(20\d{2})([^\n]*)/gi;
  for (const match of text.matchAll(english)) {
    const month = ENGLISH_MONTHS[String(match[2] || '').toLowerCase()];
    if (month) push(match.index, match[1], `${match[4]}-${month}-${String(match[3]).padStart(2, '0')}`, match[5] || '');
  }
  // Undated "Day 2" is relative to the trip start or another explicitly dated day.
  for (const match of text.matchAll(/(?:^|\n)[ \t]*#{0,6}[ \t]*(?:Day|D)[ \t]*(\d{1,2})(?!\d)[ \t]*[：:\-–—｜|]?[ \t]*([^\n]*)/gi)) {
    if (!headers.some(header => header.index === match.index)) push(match.index, match[1], '', match[2] || '');
  }
  // Date-only headers (no "Day N"): 2026-07-10 / 2026年7月10日 / 7月10日 / Jul 10 2026 / 7/10/2026
  const isoDate = /(?:^|\n)[ \t]*#{0,6}[ \t]*(20\d{2})[\/-](\d{1,2})[\/-](\d{1,2})(?!\d)[ \t]*[｜|:\-–—]?[ \t]*([^\n]*)/g;
  for (const match of text.matchAll(isoDate)) {
    push(match.index, String(headers.length + 1), `${match[1]}-${String(match[2]).padStart(2, '0')}-${String(match[3]).padStart(2, '0')}`, match[4] || '');
  }
  const zhDateOnly = /(?:^|\n)[ \t]*#{0,6}[ \t]*(?:(20\d{2})[ \t]*年[ \t]*)?(\d{1,2})[ \t]*月[ \t]*(\d{1,2})[ \t]*日[ \t]*[｜|:\-–—]?[ \t]*([^\n]*)/g;
  for (const match of text.matchAll(zhDateOnly)) {
    // Skip if this line already matched a Day header earlier at same index.
    if (headers.some((h) => h.index === match.index)) continue;
    push(match.index, String(headers.length + 1), dateFromMonthDay(match[2], match[3], match[1] || year), match[4] || '', !match[1]);
  }
  const enDateOnly = /(?:^|\n)[ \t]*#{0,6}[ \t]*([A-Za-z]{3,9})[ \t]+(\d{1,2}),?[ \t]*(20\d{2})[ \t]*[｜|:\-–—]?[ \t]*([^\n]*)/g;
  for (const match of text.matchAll(enDateOnly)) {
    const month = ENGLISH_MONTHS[String(match[1] || '').toLowerCase()];
    if (!month) continue;
    if (headers.some((h) => h.index === match.index)) continue;
    push(match.index, String(headers.length + 1), `${match[3]}-${month}-${String(match[2]).padStart(2, '0')}`, match[4] || '');
  }

  // Never invent January travel for an undated paste in the new-trip wizard.
  headers.sort((a, b) => a.index - b.index);
  // Only carry a missing year across a Dec → Jan boundary. Never rewrite an explicit year.
  let previousDate = '';
  for (const header of headers) {
    if (!header.date) continue;
    if (previousDate && inferredYear.has(header.index)) {
      const rollover = previousDate.slice(5, 7) === '12' && header.date.slice(5, 7) === '01';
      header.date = String(Number(previousDate.slice(0, 4)) + Number(rollover)) + header.date.slice(4);
    }
    previousDate = header.date;
  }
  const anchor = headers.find((h) => h.date);
  const firstKnown = anchor?.date || tripStart;
  if (!firstKnown) return [];
  const [fy, fm, fd] = firstKnown.split('-').map(Number);
  const base = Date.UTC(fy || Number(year), (fm || 1) - 1, fd || 1);
  const seenIndex = new Set<string>();
  const filled = headers
    .filter((header) => {
      if (seenIndex.has(String(header.index))) return false;
      seenIndex.add(String(header.index));
      return true;
    })
    .map((header, i) => {
      if (header.date) return header;
      const dayOffset = (header.dayNo || i + 1) - (anchor?.dayNo || 1);
      const d = new Date(base + dayOffset * 86400000);
      const iso = d.toISOString().slice(0, 10);
      return { ...header, date: iso, dayNo: header.dayNo || i + 1 };
    });
  return filled;
}

function cleanLocalSpotName(value: string): string {
  return String(value || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\*\s*([^*]+?)\s*\*/g, '$1')
    .replace(/^\s*(?:地點\s*\/\s*活動|建議停留|時間|類別)\s*$/i, '')
    .replace(/\s*[—-]\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

function splitCompoundSpotName(name: string): string[] {
  const stripped = name.replace(/^(早餐|午餐|晚餐|早午餐|下午茶|宵夜|brunch|lunch|dinner|breakfast)[：:·]\s*/gi, '');
  // Also split "A → B" transit pairs into separate spots when both sides look like places.
  const arrowParts = stripped.split(/\s*(?:→|->|=>|➜)\s*/).filter(p => p.trim().length > 0);
  if (arrowParts.length >= 2 && arrowParts.every((p) => p.trim().length >= 2)) {
    return arrowParts.map((p) => p.trim());
  }
  const parts = stripped.split(/\s*[＋+、｜|]\s*|\s+\/\s+/).filter(p => p.trim().length > 0);
  return parts.length > 1 ? parts.map(p => p.trim()) : [name.trim()];
}

function localSpotFromParts(time: string, name: string, sourceText: string, category = '', timezone = '', timeEnd = ''): ItineraryDay['spots'][number][] {
  // Do not split URLs into places or turn a trailing tracking link into a map destination.
  const label = name.replace(/(?:https?:\/\/|www\.)\S+/gi, '').trim();
  if (!isTripName(label)) return [];
  // Flight routes and references are one event; e.g. CX500 HKG → NRT is not a stop at NRT.
  const names = classifyTripSpot(category + ' ' + label) === 'flight' ? [label] : splitCompoundSpotName(label);
  return names.map(n => {
    const cleanName = cleanLocalSpotName(n);
    if (!isTripName(cleanName) || /^(時間|類別|地點名稱|建議停留|約?\d+分鐘)$/i.test(cleanName)) return null;
    const classifierText = `${category} ${cleanName}`;
    const type = classifyTripSpot(classifierText);
    const bookingMatch = cleanName.match(/(?:PNR|訂位|訂座|booking|確認號|confirmation)\s*[:：]?\s*([A-Z0-9-]{3,})/i);
    const spot: ItineraryDay['spots'][number] = {
      time,
      name: cleanName.replace(/\s*(?:PNR|訂位|訂座|booking|確認號|confirmation)\s*[:：]?\s*[A-Z0-9-]{3,}\s*$/i, '').trim() || cleanName,
      type,
      timezone: timezone || 'Asia/Hong_Kong',
      note: category ? cleanLocalSpotName(category) : cleanName,
      sourceText: sourceText.replace(/(?:https?:\/\/|www\.)\S+/gi, '').trim(),
      confidence: 'medium' as const,
    };
    if (timeEnd) spot.timeEnd = timeEnd;
    if (bookingMatch) spot.bookingRef = bookingMatch[1];
    return spot;
  }).filter((s): s is NonNullable<typeof s> => s != null);
}

function computeTimeEnd(time: string, durationMinutes: number): string {
  if (!durationMinutes || !time) return '';
  const [h, m] = time.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return '';
  const totalMin = h * 60 + m + durationMinutes;
  // Keep next-day spill as 24h+ (e.g. 25:30) so callers can mark overnight flights.
  const endH = Math.floor(totalMin / 60);
  if (!Number.isFinite(endH) || endH > 47) return '';
  const endM = totalMin % 60;
  return `${String(endH).padStart(2, '0')}:${String(endM).padStart(2, '0')}`;
}

function parseDuration(raw: string, time = ''): { minutes: number; end: string; note: string } {
  const clean = String(raw || '').replace(/[—–\-]/g, '–').trim();
  if (!clean || clean === '—' || clean === '-') return { minutes: 0, end: '', note: '' };
  const range = clean.match(/(?:約)?(\d+)\s*–\s*(\d+)\s*分鐘(?:車程|步程|停留)?/);
  if (range) {
    const avg = Math.round((Number(range[1]) + Number(range[2])) / 2);
    return { minutes: avg, end: computeTimeEnd(time, avg), note: `${range[1]}–${range[2]}分鐘` };
  }
  const single = clean.match(/(\d+)\s*分鐘/);
  if (single) {
    const mins = Number(single[1]);
    return { minutes: mins, end: computeTimeEnd(time, mins), note: `${single[1]}分鐘` };
  }
  return { minutes: 0, end: '', note: clean !== '—' ? clean : '' };
}

export function extractLocalDaySpots(block: string): ItineraryDay['spots'] {
  const spots: ItineraryDay['spots'] = [];
  const seen = new Set<string>();
  const addOne = (spot: ItineraryDay['spots'][number]) => {
    const key = `${spot.time}|${spot.name}`;
    if (seen.has(key)) return;
    seen.add(key);
    spots.push(spot);
  };
  const add = (result: ItineraryDay['spots'][number][]) => {
    for (const spot of result) addOne(spot);
  };

  for (const rawLine of block.split('\n')) {
    const line = rawLine.trim();
    if (!line || /^[-|:\s]+$/.test(line)) continue;
    if (/^\|/.test(line)) {
      const cells = line.split('|').map((cell) => cell.trim()).filter(Boolean);
      if (cells.length >= 2 && !cells.some((cell) => /^:?-{3,}:?$/.test(cell))) {
        const { start, end } = splitTimeRange(cells[0]);
        if (start) {
          const hasDuration = cells.length >= 3 && /^(?:約)?\d+(?:\s*[-–—]\s*\d+)?\s*分鐘/.test(cells.at(-1)!);
          const columns = hasDuration ? cells.slice(0, -1) : cells;
          const name = columns.slice(2).join(' / ') || columns[1];
          const duration = parseDuration(hasDuration ? cells.at(-1)! : '', start);
          for (const spot of localSpotFromParts(start, name, rawLine, cells[1], '', end || duration.end)) {
            if (duration.note) spot.note = spot.note ? `${spot.note} (${duration.note})` : duration.note;
            addOne(spot);
          }
        } else if (cells.length >= 2 && cells[0] && !/^(時間|time|時段)$/i.test(cells[0])) {
          // Date-first or place-first table: treat first non-empty text cell as untimed spot.
          add(localSpotFromParts('', cells[0], rawLine, cells[1] || ''));
        }
      }
      continue;
    }

    const tabs = line.split(/\t| {3,}/).map(c => c.trim()).filter(Boolean);
    if (tabs.length >= 2 && !line.includes('｜') && !line.includes('|')) {
      const { start, end } = splitTimeRange(tabs[0]);
      if (start) {
        const name = tabs[1];
        const duration = parseDuration(tabs[2] || '', start);
        const timeEnd = end || duration.end;
        const spotList = localSpotFromParts(start, name, rawLine, '', '', timeEnd);
        for (const spot of spotList) {
          if (duration.note) spot.note = spot.note ? `${spot.note} (${duration.note})` : duration.note;
          addOne(spot);
        }
        continue;
      }
    }

    // 09:00-10:30 Place / 9:00am Place / 9時30分 Place / 0930 Place
    const ranged = line.match(/^\s*(?:[-*•]\s*)?([0-2]?\d|3[0-1])\s*[:：.．時时]\s*([0-5]?\d)?\s*(?:分)?\s*(?:-|–|—|~|～|至)\s*([0-2]?\d|3[0-1])\s*[:：.．時时]\s*([0-5]?\d)?(?!\d)\s*(?:分)?\s*(am|pm)?\s*[:：\-–—]?\s*(.+?)\s*$/i);
    if (ranged) {
      const start = normalizeTripTime(ranged[1], ranged[2] || '00', ranged[5] || '');
      const end = normalizeTripTime(ranged[3], ranged[4] || '00', ranged[5] || '');
      add(localSpotFromParts(start, ranged[6], rawLine, '', '', end));
      continue;
    }
    const plain = line.match(/^\s*(?:[-*•]\s*)?([01]?\d|2[0-3])\s*[:：.．時时]\s*([0-5]?\d)?(?!\d)\s*(?:分)?\s*(AM|PM|am|pm)?\s*[:：\-–—]?\s*(.+?)\s*$/i);
    if (plain && (plain[2] || plain[3] || /^\d{1,2}[:：.．時时]/.test(line))) {
      const time = normalizeTripTimeLoose(`${plain[1]}:${plain[2] || '00'}${plain[3] ? ` ${plain[3]}` : ''}`) || normalizeTripTime(plain[1], plain[2] || '00', plain[3] || '');
      add(localSpotFromParts(time, plain[4], rawLine));
      continue;
    }

    // Untimed bullet/place lines (keep them so confirmation modal can add times).
    const bullet = line.match(/^(?:[-*•·]\s+)(.{2,})$/);
    if (bullet && !/^(建議|注意|備註|note|warning|tips?)/i.test(bullet[1])) {
      add(localSpotFromParts('', bullet[1], rawLine));
    }
  }
  return spots;
}

function stringifyOrganizedItinerary(value: unknown, fallbackTrip?: Pick<TripProfile, 'name' | 'itinerary'>): string {
  if (typeof value === 'string') return value.replace(/\s+\n/g, '\n').trim().slice(0, 12000);
  if (Array.isArray(value) || (value && typeof value === 'object')) {
    try {
      const text = JSON.stringify(value);
      if (text && text !== '{}') return text.slice(0, 12000);
    } catch {
      // Fall through to trip-derived summary.
    }
  }
  const days = fallbackTrip?.itinerary || [];
  if (!days.length) return '';
  const lines = [`Canonical itinerary: ${fallbackTrip?.name || 'Trip'}`];
  for (const day of days.slice(0, 12)) {
    lines.push(`Day ${day.day} ${day.date} ${day.region || ''}${day.lodging?.name ? ` | Stay: ${day.lodging.name}` : ''}`.trim());
    for (const spot of (day.spots || []).slice(0, 8)) {
      lines.push(`- ${spot.time || '--:--'} ${spot.name}${spot.type ? ` (${spot.type})` : ''}`);
    }
  }
  return lines.join('\n').slice(0, 12000);
}

function organizedItineraryFromModel(value: unknown, fallbackTrip?: Pick<TripProfile, 'name' | 'itinerary'>): string {
  const record = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  return stringifyOrganizedItinerary(
    record.organizedItinerary || record.canonicalItinerary || record.canonicalTrip || record.organizedTrip || value,
    fallbackTrip,
  );
}

function sortSpotsByTime(spots: ItineraryDay['spots']): ItineraryDay['spots'] {
  const rank = (time: string) => {
    const t = String(time || '').trim();
    if (!t) return 99 * 60 + 59; // untimed last
    const [h, m] = t.split(':').map(Number);
    if (!Number.isFinite(h)) return 99 * 60 + 59;
    return h * 60 + (Number.isFinite(m) ? m : 0);
  };
  return [...spots].sort((a, b) => rank(a.time) - rank(b.time) || String(a.name).localeCompare(String(b.name)));
}

function extractLodgingName(block: string): string | undefined {
  // Require an explicit lodging cue + separator so 住吉大社 is not treated as lodging.
  const patterns = [
    /(?:住宿|Stay|Hotel|酒店|入住|check-?in)\s*[:：]\s*([^\n｜|]+)/i,
    /(?:住宿|Stay)\s*[:：]?\s*([^\n｜|]+)/i,
  ];
  for (const pattern of patterns) {
    const match = block.match(pattern);
    const name = match?.[1]?.trim();
    if (name && name.length >= 2 && !/^(無|none|n\/a|-)$/i.test(name)) {
      return name.replace(/\s*(?:check-?out|退房).*$/i, '').trim() || undefined;
    }
  }
  return undefined;
}

// The local fallback can extract an explicit list without guessing kit from a destination.
function splitPreparation(text: string) {
  const lines: string[] = [];
  const items: { label: string; note: string }[] = [];
  let list = false;
  for (const line of text.split('\n')) {
    const heading = line.match(/^\s*(?:攜帶用品|行李清單|行前準備|需(?:要)?攜帶|準備物品|必帶|pack(?:ing)?(?: list)?|bring)\s*[:：]\s*(.*)$/i);
    const bullet = list && line.match(/^\s*[-*•]\s+(.+)$/);
    if (heading || bullet) {
      list = true;
      const content = heading ? heading[1] : bullet ? bullet[1] : '';
      for (const part of content.split(/[,，、;；]/)) {
        const label = part.trim().replace(/[。；;]$/, '');
        if (!label) continue;
        const last = items.at(-1);
        if (last && /^(?:放(?:入|在|於|隨身|行李)|裝入|收在|放喺|pack in\b|keep in\b)/i.test(label)) {
          last.note = [last.note, label].filter(Boolean).join(' · ');
        } else {
          items.push({ label, note: '' });
        }
      }
    } else {
      if (line.trim()) list = false;
      lines.push(line);
    }
  }
  return { text: lines.join('\n'), items: packingSuggestions(items) };
}

export function localTripDraftFromParagraph(paragraph: string, state: AppState, warnings: string[] = []): TripDraft | null {
  const source = cleanItinerarySource(paragraph);
  const text = normalizeTripInputText(source.text);
  if (!text) return null;
  if (source.ignored) warnings = [ignoredSourceWarning(source.ignored), ...warnings];
  const year = inferTripYear(text, state);
  const current = activeTrip(state);
  const dayHeaders = collectLocalDayHeaders(text, year, current.startDate || '');
  if (!dayHeaders.length || dayHeaders.some(header => !isTripDate(header.date))) return null;
  const context = resolveTripContext(text, inferTripCurrencyFromText(text, state.tripCurrency || 'JPY'));

  const itinerary: ItineraryDay[] = [];
  const tripWidePacking = splitPreparation(text.slice(0, dayHeaders[0].index)).items;
  let prevLodging: ItineraryDay['lodging'] | undefined;
  for (let i = 0; i < dayHeaders.length; i += 1) {
    const header = dayHeaders[i];
    const next = dayHeaders[i + 1];
    // The header is parsed separately below. Don't parse it a second time as a table or time.
    const section = text.slice(header.index, next?.index || text.length).trimStart();
    const prep = splitPreparation(section.split('\n').slice(1).join('\n'));
    const block = prep.text;
    const dayNo = header.dayNo || i + 1;
    const date = header.date;
    const headerTail = String(header.tail || '').replace(/[｜|]/g, ' ').trim();
    const inlineTime = headerTail.search(/(?:^|\s)\d{1,2}[:：時][0-5]\d/);
    const label = inlineTime < 0 ? headerTail : headerTail.slice(0, inlineTime);
    const location = resolveTripContext(label, '');
    const dayContext = location.countryCode === 'GLOBAL' ? context : location;
    if (itinerary.length && itinerary.at(-1)?.country !== dayContext.countryName) prevLodging = undefined;
    const lodgingName = extractLodgingName(block) || extractLodgingName(headerTail);
    const lodging = lodgingName ? { name: lodgingName, confidence: 'medium' as const } : prevLodging;
    // Multi-night: keep previous hotel when the day block does not name a new one.
    if (lodgingName) prevLodging = lodging;
    const region = label
      .replace(/(?:住宿|住|Stay|Hotel|酒店|check-?in|入住)[:：]?\s+.*/i, '')
      .replace(/^[：:\-–—\s]+/, '')
      .trim()
      || (dayContext.weatherRegion || dayContext.countryName || `Day ${dayNo}`);
    const adviceLines: string[] = [];
    const noteLines: string[] = [];
    for (const blockLine of block.split('\n')) {
      const trimmed = blockLine.trim();
      const adviceMatch = trimmed.match(/^(?:建議|tips?|注意|備註|note)[：:]\s*(.+)/i);
      if (adviceMatch) adviceLines.push(adviceMatch[1].trim());
    }
    const spots = sortSpotsByTime(
      extractLocalDaySpots(inlineTime < 0 ? block : headerTail.slice(inlineTime) + '\n' + block)
        .map((spot) => {
          const nextSpot = { ...spot, timezone: dayContext.timezone || spot.timezone || 'Asia/Hong_Kong' };
          // Overnight spill: 24:00+ means next-day arrival.
          const [eh] = String(nextSpot.timeEnd || '').split(':').map(Number);
          if (Number.isFinite(eh) && eh >= 24) {
            nextSpot.note = nextSpot.note
              ? `${nextSpot.note}（跨日抵達）`
              : '跨日抵達';
          }
          return nextSpot;
        })
        .filter((spot) => spot.name && !/建議[:：]/.test(spot.name)),
    );
    // Infer city from region tail when possible (e.g. "東京" / "Seoul").
    const cityGuess = /([一-鿿]{2,8}|[A-Za-z][A-Za-z .'-]{2,20})/.exec(region)?.[1]?.trim();
    const sameDay = itinerary.find(day => day.date === date);
    if (sameDay) {
      const seen = new Set(sameDay.spots.map(spot => spot.time + '|' + spot.name));
      sameDay.spots = sortSpotsByTime([...sameDay.spots, ...spots.filter(spot => !seen.has(spot.time + '|' + spot.name))]);
      sameDay.packing = packingSuggestions([...(sameDay.packing || []), ...prep.items]);
      sameDay.note = [sameDay.note, ...adviceLines].filter(Boolean).join('；') || undefined;
      if (lodgingName) sameDay.lodging = lodging;
      continue;
    }
    itinerary.push({
      date,
      day: dayNo,
      region,
      city: /濟州|jeju/i.test(block) ? 'Jeju' : cityGuess || dayContext.weatherRegion || dayContext.countryName || '',
      country: dayContext.countryName || '',
      timezone: dayContext.timezone || 'Asia/Hong_Kong',
      currency: dayContext.primaryCurrency,
      highlight: region,
      packing: packingSuggestions(i === 0 ? [...tripWidePacking, ...prep.items] : prep.items),
      note: adviceLines.join('；') || noteLines.join('；') || undefined,
      lodging,
      spots,
    });
  }

  // Keep itinerary chronological even if Day numbers were out of order.
  itinerary.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
  itinerary.forEach((day, idx) => { day.day = idx + 1; });

  if (!itinerary.some(day => day.spots.length || isTripName(day.lodging?.name))) return null;
  const currency = itinerary[0].currency || context.primaryCurrency;
  const primary = resolveTripContext(itinerary[0].country, currency);

  // Trip name from explicit header lines like "行程：xxx" / "Trip: xxx" / first Day tail.
  const nameMatch = text.match(/^(?:行程|旅程|Trip|Travel)\s*[:：]\s*(.+)$/im);
  const tripName = (nameMatch?.[1]?.trim()
    || (/濟州|jeju/i.test(text) ? `濟州${year}` : `${primary.weatherRegion || primary.countryName || 'Trip'} ${year}`)).slice(0, 60);

  return normalizeTripDraft({
    trip: {
      name: tripName,
      destinationSummary: Array.from(new Set(itinerary.map(day => day.country || day.region))).join(' / '),
      startDate: itinerary[0].date,
      endDate: itinerary[itinerary.length - 1].date,
      homeCurrency: 'HKD',
      currencies: Array.from(new Set(['HKD', currency])),
      intelligence: {
        countryCode: primary.countryCode,
        countryName: primary.countryName,
        primaryCurrency: currency,
        themeKey: primary.themeKey,
        locale: primary.locale,
        timezone: primary.timezone,
        weatherRegion: primary.weatherRegion,
        confidence: 'medium',
      },
      itinerary,
    },
    extractionReport: {
      daysExtracted: itinerary.length,
      spotsExtracted: itinerary.reduce((sum, day) => sum + day.spots.length, 0),
      hotelsExtracted: itinerary.filter((day) => day.lodging?.name).length,
      restaurantsExtracted: itinerary.flatMap((day) => day.spots).filter((spot) => spot.type === 'food').length,
      transportsExtracted: itinerary.flatMap((day) => day.spots).filter((spot) => spot.type === 'transport' || spot.type === 'flight').length,
      importantDetailsExtracted: itinerary.reduce((sum, day) => sum + day.spots.length + (day.lodging?.name ? 1 : 0), 0),
      sourceQuality: 'medium',
      missingCriticalFields: ['Some exact addresses/coordinates need confirmation'],
      assumptions: [`Month/day dates interpreted as ${year}`, 'Local parser used after AI provider attempts did not produce a usable itinerary'],
      warnings,
    },
    organizedItinerary: stringifyOrganizedItinerary(null, {
      name: tripName,
      itinerary,
    }),
    summary: '已用本地 itinerary parser 抽取日程；請喺確認視窗檢查景點、酒店、餐廳同時間。',
    warnings,
    changes: ['已建立可確認嘅 day-by-day 行程草稿。'],
  }, state, text, missingPlannedDates(itinerary, current.itinerary) ? 'partial'
    : detectItineraryIntent(text, current.itinerary, state).intent);
}

function normalizeSourceQuality(value: unknown): TripExtractionReport['sourceQuality'] {
  return value === 'high' || value === 'medium' || value === 'low' ? value : 'medium';
}

function buildTripExtractionReport(raw: unknown, trip: TripProfile): TripExtractionReport {
  const report = raw && typeof raw === 'object' ? raw as Partial<TripExtractionReport> & Record<string, unknown> : {};
  const days = trip.itinerary || [];
  const spots = days.flatMap((day) => day.spots || []);
  const hotels = new Set<string>();
  const restaurants = new Set<string>();
  const transports = new Set<string>();
  const important = new Set<string>();
  const missing = new Set<string>(asStringList(report.missingCriticalFields));

  for (const day of days) {
    if (!day.date) missing.add('day.date');
    if (!day.region) missing.add(`day ${day.day || '?'} region`);
    if (!day.city) missing.add(`day ${day.day || '?'} city`);
    if (!day.country) missing.add(`day ${day.day || '?'} country`);
    if (!day.timezone) missing.add(`day ${day.day || '?'} timezone`);
    if (!day.currency) missing.add(`day ${day.day || '?'} currency`);
    if (day.highlight) important.add(day.highlight);
    if (day.lodging?.name) {
      hotels.add(day.lodging.name);
      if (!day.lodging.address && !day.lodging.mapUrl) missing.add(`${day.lodging.name} address/mapUrl`);
    }
    for (const spot of day.spots || []) {
      const name = String(spot.name || '').trim();
      if (!name) continue;
      if (spot.type === 'lodging' || /hotel|酒店|住宿|旅館/i.test(name)) hotels.add(name);
      if (spot.type === 'food' || /restaurant|cafe|餐|飯|食|咖啡|壽司|拉麵|bbq/i.test(name)) restaurants.add(name);
      if (spot.type === 'flight' || spot.type === 'transport') transports.add(name);
      if (spot.note || spot.address || spot.mapUrl || spot.bookingRef || spot.time || spot.sourceText) important.add(name);
      if (!spot.time) missing.add(`${name} time`);
      if (!spot.address && !spot.mapUrl && (!Number.isFinite(spot.lat) || !Number.isFinite(spot.lon))) {
        missing.add(`${name} location detail`);
      }
    }
  }

  if (!days.length) missing.add('itinerary days');
  if (!spots.length) missing.add('itinerary spots');

  return {
    daysExtracted: Number(report.daysExtracted ?? report.dayCount) || days.length,
    spotsExtracted: Number(report.spotsExtracted ?? report.spotCount) || spots.filter((spot) => String(spot.name || '').trim()).length,
    hotelsExtracted: Number(report.hotelsExtracted ?? report.hotelCount) || hotels.size,
    restaurantsExtracted: Number(report.restaurantsExtracted ?? report.restaurantCount) || restaurants.size,
    transportsExtracted: Number(report.transportsExtracted ?? report.transportCount) || transports.size,
    importantDetailsExtracted: Number(report.importantDetailsExtracted ?? report.detailCount) || important.size,
    sourceQuality: normalizeSourceQuality(report.sourceQuality),
    missingCriticalFields: Array.from(missing).slice(0, 20),
    assumptions: asStringList(report.assumptions),
    warnings: asStringList(report.warnings),
  };
}

function selectedModelAttempt(chosenModelId: string): ModelAttempt {
  const catalogId = resolveCatalogAiModelId(chosenModelId);
  if (!catalogId) throw new Error('所選模型已停用，請喺設定重新選擇。');
  const separator = catalogId.indexOf('/');
  return { provider: catalogId.slice(0, separator) as ModelAttempt['provider'], model: catalogId.slice(separator + 1), label: catalogId };
}

export function modelAttemptsForKind(state: AppState, kind: 'scan' | 'voice' | 'email' | 'trip'): ModelAttempt[] {
  const chosen = kind === 'scan' ? state.scanModel : kind === 'voice' ? state.voiceModel : kind === 'email' ? state.emailModel : state.tripUpdateModel;
  if (chosen && chosen !== 'auto') {
    const id = resolveCatalogAiModelId(chosen);
    const record = AI_MODELS.find(model => model.id === id);
    if (!record?.tasks.includes(kind === 'trip' ? 'trip-update' : kind)) throw new Error('所選模型唔支援呢個功能，請重新選擇。');
    return [selectedModelAttempt(chosen)];
  }
  return [selectedModelAttempt(DEFAULT_AI_MODEL_ID)];
}

async function callModelAttemptJson(
  state: AppState, attempt: ModelAttempt, prompt: TravelTask,
  kind: 'scan' | 'voice' | 'email' | 'trip', image?: { base64: string; mime: string },
) {
  return brokerAiJson(state, attempt.provider, prompt, kind, image, attempt.model);
}

export async function callPreferredJson(
  state: AppState,
  prompt: TravelTask,
  kind: 'scan' | 'voice' | 'email' | 'trip',
  image?: { base64: string; mime: string }
) {
  const attempts = modelAttemptsForKind(state, kind);
  // Without a per-attempt timeout a hung broker fetch leaves Scan/Settings busy forever
  // (the finally in callers only runs after the fetch settles). Trip path has its own
  // staged timeouts inside parseTripParagraph.
  const attemptTimeoutMs = kind === 'trip' ? 90_000 : kind === 'email' ? 60_000 : 45_000;
  let last: unknown;
  for (const attempt of attempts) {
    try {
      const result = coerceModelJson(await withTimeout(
        callModelAttemptJson(state, attempt, prompt, kind, image), attemptTimeoutMs, attempt.label,
      ));
      const rows = kind === 'scan' ? [result] : kind === 'trip' ? null : Array.isArray(result) ? result : [result];
      if (rows && (!rows.length || rows.some(row => !row || typeof row !== 'object' || !String((row as Receipt).store || '').trim()))) throw new Error('Model returned no valid receipt records');
      return result;
    } catch (error) {
      console.warn(`[AI Routing] ${attempt.label} 嘗試失敗:`, error);
      last = error;
      if (isQuotaOrRateLimitError(error)) {
        throw error instanceof Error ? error : new Error(String(error));
      }
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}


export async function testKimiConnection(state: AppState): Promise<string> {
  await brokerAiJson(state,'kimi',{task:'test'},'test',undefined,'kimi-code');
  return 'Kimi 個人模型連線正常';
}

export async function testGoogleBackupConnection(state: AppState): Promise<string> {
  const model = String(state.googleBackupModel || DEFAULT_GOOGLE_BACKUP_MODEL).replace(/^models\//,'');
  await brokerAiJson(state,'google',{task:'test'},'test',undefined,model);
  return model + ' 個人模型連線正常';
}

export async function scanReceiptImage(file: File, state: AppState, onPreview: (thumb: string) => void, isCurrentTrip: () => boolean): Promise<Receipt> {
  const { image: imageForOCR, photoThumb } = await prepareScan(file, onPreview);
  if (!isCurrentTrip()) throw new Error('旅程已切換，未有傳送相片。');
  const prompt: TravelTask = { task: 'scan', range: state.tripDateRange };
  const parsed = coerceModelJson(await callPreferredJson(state, prompt, 'scan', imageForOCR)) as Partial<Receipt> & { lineItems?: unknown };
  const lineItems = parseLineItems(parsed.lineItems);
  const currency = validCurrency(parsed.currency);
  return {
    id: `scan_${Date.now()}_${Math.random().toString(16).slice(2)}`,
    store: String(parsed.store || file.name.replace(/\.[^.]+$/, '') || '掃描收據'),
    total: coerceAmount(parsed.total),
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.date || '')) ? String(parsed.date) : '',
    time: coerceTime(parsed.time),
    address: String(parsed.address || ''),
    bookingRef: String(parsed.bookingRef || ''),
    category: validCategory(parsed.category),
    payment: validPayment(parsed.payment),
    // normalize.ts falls back to the itinerary day's currency when this is undefined.
    currency,
    originalCurrency: currency,
    itemsText: lineItems.length ? serializeLineItems(lineItems, (currency || '') + ' ') : String(parsed.itemsText || ''),
    lineItems: lineItems.length ? lineItems : undefined,
    note: String(parsed.note || ''),
    personId: state.persons?.[0]?.id || '',
    splitMode: 'shared',
    source: 'react-ocr',
    photoThumb: photoThumb || undefined,
    createdAt: Date.now(),
  };
}


export async function parseTextWithAi(text: string, state: AppState, source: string): Promise<Receipt[]> {
  const prompt: TravelTask = { task: 'receipts', source: text.slice(0, 60000), range: state.tripDateRange };
  let parsed: unknown;
  try {
    parsed = coerceModelJson(await callPreferredJson(state, prompt, source.includes('voice') ? 'voice' : 'email'));
  } catch (error) {
    throw error instanceof Error ? error : new Error(redactedError(error));
  }
  if (!parsed) throw new Error('AI returned empty response');
  const rows = Array.isArray(parsed) ? parsed.filter((r): r is NonNullable<typeof r> => r != null) : parsed ? [parsed] : [];
  if (!rows.length) throw new Error('AI 冇擷取到紀錄，請檢查原文或選擇另一款模型。');
  return rows.map((row, i) => {
    const r = row as Partial<Receipt>;
    const currency = validCurrency(r.currency);
    const lineItems = parseLineItems(r.lineItems);
    return {
      id: `${source}_${Date.now()}_${i}_${Math.random().toString(16).slice(2)}`,
      store: String(r.store || '文字匯入'),
      total: coerceAmount(r.total),
      date: /^\d{4}-\d{2}-\d{2}$/.test(String(r.date || '')) ? String(r.date) : '',
      time: String(r.time || ''),
      address: String(r.address || ''),
      bookingRef: String(r.bookingRef || ''),
      category: validCategory(r.category),
      payment: validPayment(r.payment),
      // normalize.ts falls back to the itinerary day's currency when this is undefined.
      currency,
      originalCurrency: currency,
      itemsText: lineItems.length ? serializeLineItems(lineItems, (currency || '') + ' ') : String(r.itemsText || ''),
      lineItems,
      note: String(r.note || ''),
      personId: state.persons?.[0]?.id || '',
      splitMode: 'shared',
      source,
      createdAt: Date.now(),
    };
  });
}

function normalizeTripDraft(raw: unknown, state: AppState, paragraph: string, intent: ItineraryIntent): TripDraft {
  const current = activeTrip(state);
  const value = raw && typeof raw === 'object'
    ? raw as Partial<TripDraft> & {
      trip?: Partial<TripProfile>;
      itinerary?: ItineraryDay[];
      intelligence?: Partial<TripIntelligence>;
      extractionReport?: unknown;
      canonicalItinerary?: unknown;
      canonicalTrip?: unknown;
      organizedTrip?: unknown;
    }
    : {};
  const tripValue: Partial<TripProfile> = value.trip || {};
  const itineraryProvided = Array.isArray(tripValue.itinerary)
    ? tripValue.itinerary
    : Array.isArray(value.itinerary)
      ? value.itinerary
      : null;
  // Filter before normalizeItinerary can turn an empty model placeholder into "Spot 1".
  // Apply the same field allowlist and calendar checks as the JSON importer.
  let ignored = 0;
  const candidates = (itineraryProvided || []).map(day => {
    const spots = Array.isArray(day?.spots) ? day.spots.filter(spot => isTripName(spot?.name)) : [];
    const lodging = isTripName(day?.lodging?.name) ? day.lodging : undefined;
    if (Array.isArray(day?.spots)) ignored += day.spots.length - spots.length;
    if (day?.lodging?.name && !lodging) ignored++;
    return { ...day, lodging, spots };
  });
  const result = candidates.length ? validateItinerary(candidates) : { ok: true as const, itinerary: [] };
  if (!result.ok) throw new Error(result.error);
  const itinerary = result.itinerary;
  const startDate = String(tripValue.startDate || itinerary[0]?.date || current.startDate || state.tripDateRange.start);
  const endDate = String(tripValue.endDate || itinerary.at(-1)?.date || current.endDate || state.tripDateRange.end);
  if (itinerary.length && (!isTripDate(startDate) || !isTripDate(endDate) || startDate > endDate)) {
    throw new Error('行程日期無效，請核對開始同結束日期。');
  }
  if (intent === 'full' && itinerary.some(day => day.date < startDate || day.date > endDate)) {
    throw new Error('有日程超出旅程日期範圍，請核對日期。');
  }
  const destinationSummary = String(tripValue.destinationSummary || current.destinationSummary || itinerary.map(day => day.region).slice(0, 6).join(' / ') || '未設定目的地');
  const isNewTrip = !current.id || (intent === 'full' && (startDate !== current.startDate || endDate !== current.endDate || !destinationSummary.includes(current.destinationSummary.slice(0, 6))));
  const tripId = isNewTrip ? 'trip_' + crypto.randomUUID() : current.id;
  const currencies = Array.from(new Set([
    'HKD',
    ...(Array.isArray(tripValue.currencies) ? tripValue.currencies : []),
    ...itinerary.map(day => day.currency).filter(Boolean),
    state.tripCurrency || current.currencies?.[1] || 'JPY',
  ].filter(Boolean).map(code => String(code).trim().toUpperCase()).filter(isCurrencyCode)));
  const normalizedItinerary = normalizeItinerary(itinerary, tripId, currencies.find((code) => code !== 'HKD') || state.tripCurrency || 'JPY');
  const primaryCurrency = currencies.find((code) => code !== 'HKD') || state.tripCurrency || 'JPY';
  const intelligence = normalizeTripIntelligence(
    tripValue.intelligence || value.intelligence,
    destinationSummary,
    primaryCurrency,
    normalizedItinerary[0]?.timezone || current.timezones?.[0] || 'Asia/Hong_Kong',
  );
  const budget = Number(tripValue.budget ?? (isNewTrip ? 0 : current.budget));
  const trip: TripProfile = {
    ...(isNewTrip ? {} : current),
    id: tripId,
    name: String(tripValue.name || (isNewTrip ? destinationSummary : current.name) || '新旅程').slice(0, 80),
    destinationSummary,
    startDate,
    endDate,
    budget: Number.isFinite(budget) ? Math.max(0, budget) : (isNewTrip ? 0 : current.budget),
    homeCurrency: String(tripValue.homeCurrency || current.homeCurrency || 'HKD'),
    currencies,
    timezones: Array.from(new Set(normalizedItinerary.map((day) => day.timezone || 'Asia/Hong_Kong'))),
    intelligence: { ...intelligence, source: tripValue.intelligence || value.intelligence ? 'ai' : intelligence.source },
    version: isNewTrip ? 1 : current.version + 1,
    itineraryVersion: isNewTrip ? 1 : (current.itineraryVersion ?? current.version) + 1,
    active: true,
    archived: false,
    itinerary: normalizedItinerary,
    sourceId: (!isNewTrip && current.sourceId) || `trip_${tripId}`,
    createdAt: isNewTrip ? Date.now() : current.createdAt,
    updatedAt: Date.now(),
  };
  const extractionReport = buildTripExtractionReport(value.extractionReport, trip);
  const organizedItinerary = stringifyOrganizedItinerary(
    value.organizedItinerary || value.canonicalItinerary || value.canonicalTrip || value.organizedTrip,
    trip,
  );
  return {
    trip,
    summary: String(value.summary || `已分析 ${paragraph.slice(0, 80)}`),
    warnings: [
      ...(ignored ? [ignoredSourceWarning(ignored)] : []),
      ...(Array.isArray(value.warnings) ? value.warnings.map(String) : []),
      ...extractionReport.warnings,
    ].filter(Boolean),
    changes: Array.isArray(value.changes) ? value.changes.map(String) : [
      isNewTrip ? '偵測到新日期或新目的地，建議建立新旅程。' : '偵測為現有旅程更新，會套用版本更新。',
    ],
    organizedItinerary,
    extractionReport,
  };
}

type ItineraryIntent = 'full' | 'partial';

function detectItineraryIntent(
  paragraph: string,
  currentItinerary: ItineraryDay[],
  stateForYear?: AppState,
): { intent: ItineraryIntent; pastedDates: Set<string>; existingDates: Set<string> } {
  const normalized = normalizeTripInputText(paragraph);
  const year = inferTripYear(normalized, stateForYear || ({} as AppState));
  const dayHeaders = collectLocalDayHeaders(normalized, year, stateForYear ? activeTrip(stateForYear).startDate || '' : '');
  const pastedDates = new Set(dayHeaders.map(h => h.date).filter(Boolean));
  const existingDates = new Set(
    (currentItinerary || []).map(d => d.date).filter(Boolean),
  );

  // No detectable dates in paste + existing itinerary → never treat as full replace.
  // A full replace with zero dates would wipe undated existing days.
  if (!pastedDates.size && existingDates.size) {
    return { intent: 'partial', pastedDates, existingDates };
  }
  if (!existingDates.size || !pastedDates.size) {
    return { intent: 'full', pastedDates, existingDates };
  }

  // Full replace only when the paste covers EVERY existing day. Partial coverage
  // (e.g. 4 of 5 days) must stay partial so the missing day is not wiped.
  let matched = 0;
  for (const d of existingDates) {
    if (pastedDates.has(d)) matched++;
  }
  const coverage = matched / existingDates.size;
  if (coverage >= 1) {
    return { intent: 'full', pastedDates, existingDates };
  }

  return { intent: 'partial', pastedDates, existingDates };
}

function isTripHardStop(error: unknown): boolean {
  // A broker rejection of non-travel content must not become a local schedule.
  return isQuotaOrRateLimitError(error) || (error as { status?: number } | undefined)?.status === 422;
}

function mergeDaySpots(
  preferred: ItineraryDay['spots'] | undefined,
  fallback: ItineraryDay['spots'] | undefined,
): ItineraryDay['spots'] {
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

function mergeTripDrafts(
  llmDraft: TripDraft,
  localDraft: TripDraft | null,
  intent: ItineraryIntent = 'full',
  existingItinerary: ItineraryDay[] = [],
): TripDraft {
  if (!localDraft && intent === 'full') return llmDraft;

  const llmDays = llmDraft.trip.itinerary;

  if (intent === 'partial' && existingItinerary.length) {
    const mergedDays: ItineraryDay[] = [];
    const llmDates = new Set(llmDays.map(d => d.date).filter(Boolean));

    for (const existingDay of existingItinerary) {
      if (existingDay.date && llmDates.has(existingDay.date)) {
        const llmDay = llmDays.find(d => d.date === existingDay.date);
        // Spot-level merge: keep unmatched existing spots so a partial paste never drops them.
        if (llmDay) {
          const mergedDay = {
            ...existingDay,
            region: llmDay.region || existingDay.region,
            city: llmDay.city || existingDay.city,
            country: llmDay.country || existingDay.country,
            timezone: llmDay.timezone || existingDay.timezone,
            currency: llmDay.currency || existingDay.currency,
            day: llmDay.day || existingDay.day,
            spots: mergeDaySpots(llmDay.spots, existingDay.spots),
            lodging: llmDay.lodging?.name ? llmDay.lodging : existingDay.lodging,
            packing: packingSuggestions([...(llmDay.packing || []), ...(existingDay.packing || [])]),
            note: llmDay.note || existingDay.note,
            highlight: llmDay.highlight || existingDay.highlight,
            quiz: [...(llmDay.quiz || []), ...(existingDay.quiz || [])],
          };
          mergedDays.push({ ...mergedDay, quiz: dayQuestions(mergedDay) });
        } else {
          mergedDays.push(existingDay);
        }
      } else {
        mergedDays.push(existingDay);
      }
    }

    for (const llmDay of llmDays) {
      if (llmDay.date && !existingItinerary.some(d => d.date === llmDay.date)) {
        mergedDays.push(llmDay);
      }
    }

    mergedDays.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    // Re-number after sort so Day tabs and Timeline stay aligned with chronological order.
    const itinerary = mergedDays.map((day, index) => ({ ...day, day: index + 1 }));

    return {
      ...llmDraft,
      trip: { ...llmDraft.trip, itinerary },
      warnings: [...llmDraft.warnings, ...(localDraft?.warnings || [])].filter(Boolean),
    };
  }

  if (!localDraft) return llmDraft;
  const localDays = localDraft.trip.itinerary;
  if (llmDays.length >= localDays.length) return llmDraft;

  // Date-based merge so reordered/shorter LLM output cannot attach local spots to the wrong day.
  const localByDate = new Map(localDays.map((d) => [d.date, d]));
  const mergedDays: ItineraryDay[] = llmDays.map((llmDay) => {
    const localDay = llmDay.date ? localByDate.get(llmDay.date) : undefined;
    if (!localDay) return llmDay;
    return {
      ...llmDay,
      note: llmDay.note || localDay.note,
      lodging: llmDay.lodging?.name ? llmDay.lodging : localDay.lodging,
      spots: mergeDaySpots(llmDay.spots, localDay.spots),
    };
  });
  for (const localDay of localDays) {
    if (localDay.date && !llmDays.some((d) => d.date === localDay.date)) {
      mergedDays.push(localDay);
    }
  }
  mergedDays.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
  mergedDays.forEach((day, index) => { day.day = index + 1; });

  return {
    ...llmDraft,
    trip: { ...llmDraft.trip, itinerary: mergedDays },
    warnings: [...llmDraft.warnings, ...(localDraft.warnings || [])].filter(Boolean),
  };
}

function clampPartialTripDraft(draft: TripDraft, current: TripProfile): TripDraft {
  const dates = draft.trip.itinerary.map((d) => d.date).filter(Boolean).sort();
  const startDate = [current.startDate, ...dates].filter(Boolean).sort()[0] || current.startDate;
  const endDate = [current.endDate, ...dates].filter(Boolean).sort().slice(-1)[0] || current.endDate;
  return {
    ...draft,
    trip: {
      ...draft.trip,
      id: current.id,
      sourceId: current.sourceId || `trip_${current.id}`,
      itineraryVersion: (current.itineraryVersion ?? current.version) + 1,
      name: draft.trip.name || current.name,
      startDate,
      endDate,
      version: current.version + 1,
    },
  };
}

// Onboarding creates a trip, even when its dates/destination match an existing trip.
// Isolate both AI context and local/failure fallbacks; keep model/auth preferences.
export async function parseNewTripParagraph(paragraph: string, state: AppState): Promise<TripDraft> {
  const now = Date.now();
  const id = `trip_${crypto.randomUUID()}`;
  const currency = resolveTripContext(cleanItinerarySource(paragraph.slice(0, 28_000)).text).primaryCurrency;
  const emptyTrip: TripProfile = {
    id,
    name: '',
    destinationSummary: '',
    startDate: '',
    endDate: '',
    homeCurrency: 'HKD',
    currencies: ['HKD', currency],
    timezones: [],
    budget: 0,
    version: 1,
    active: true,
    archived: false,
    itinerary: [],
    createdAt: now,
    updatedAt: now,
  };
  const draft = await parseTripParagraph(paragraph, {
    ...state,
    trips: [emptyTrip],
    activeTripId: id,
    tripName: '',
    tripDateRange: { start: '', end: '' },
    tripCurrency: currency,
    budget: 0,
    customItinerary: [],
    itineraryOverrides: {},
  });
  return {
    ...draft,
    trip: {
      ...draft.trip,
      id,
      sourceId: `trip_${id}`,
      version: 1,
      itineraryVersion: 1,
      createdAt: now,
      itinerary: normalizeItinerary(draft.trip.itinerary.map(({ id: _id, dayId: _dayId, spots, ...day }) => ({
        ...day,
        spots: spots.map(({ id: _spotId, spotId: _stableId, ...spot }) => spot),
      })), id, currency),
    },
  };
}

export async function parseTripParagraph(paragraph: string, state: AppState): Promise<TripDraft> {
  if (paragraph.length > 28_000) throw new Error('每次可分析 28,000 字。請按日期分段貼上，再逐段套用。');
  const source = cleanItinerarySource(paragraph);
  paragraph = source.text;
  if (!/[\p{L}\p{N}]/u.test(paragraph)) throw new Error('搵唔到可用行程，請貼上日期同地點或住宿。');
  const sourceWarnings = source.ignored ? [ignoredSourceWarning(source.ignored)] : [];
  const current = activeTrip(state);
  const { intent } = detectItineraryIntent(paragraph, current.itinerary || [], state);
  const currentTrip = {
    name: current.name, startDate: current.startDate, endDate: current.endDate,
    destinationSummary: current.destinationSummary,
    itinerary: intent === 'partial' ? current.itinerary?.slice(0,60).map(day => ({
      date:day.date, spots:day.spots.slice(0,40).map(spot=>({name:spot.name.slice(0,100)})),
    })) : undefined,
  };
  const organizePrompt: TravelTask = { task: 'organize', source: paragraph, trip: currentTrip, intent };
  const explicitlySelected = !!state.tripUpdateModel && state.tripUpdateModel !== 'auto';
  let fastLocalDraft: TripDraft | null = null;
  try { fastLocalDraft = localTripDraftFromParagraph(paragraph, state); }
  catch { sourceWarnings.push('未能在本機整理所有段落，請核對擷取結果。'); }
  const hasFastLocalDraft = !explicitlySelected && !!fastLocalDraft && hasUsefulTripItinerary(fastLocalDraft);
  const localDraftWithWarnings = (extraWarnings: string[]): TripDraft | null => {
    if (!hasFastLocalDraft || !fastLocalDraft) return null;
    const warnings = [...extraWarnings, ...fastLocalDraft.warnings].filter(Boolean);
    const extractionReport = fastLocalDraft.extractionReport || buildTripExtractionReport(undefined, fastLocalDraft.trip);
    return {
      ...fastLocalDraft,
      warnings,
      extractionReport: {
        ...extractionReport,
        warnings: [...(extractionReport.warnings || []), ...extraWarnings].filter(Boolean).slice(0, 20),
      },
    };
  };
  /** Partial returns must never drop existing days — always merge then clamp. */
  const finalizePartial = (draft: TripDraft): TripDraft => {
    const merged = mergeTripDrafts(draft, null, 'partial', current.itinerary || []);
    return clampPartialTripDraft(merged, current);
  };
  try {
    const warnings = [...sourceWarnings];
    const attempts = modelAttemptsForKind(state, 'trip');
    let last: unknown;
    for (const [index, attempt] of attempts.entries()) {
      try {
        const timeoutMs = explicitlySelected ? 90_000 : tripAttemptTimeoutMs(attempt, index, false);
        const isGoogleModel = ['google', 'openrouter', 'opencode'].includes(attempt.provider);
        let organizedItinerary: string;
        let extractionPrompt: TravelTask;

        if (isGoogleModel) {
          organizedItinerary = paragraph.slice(0, 28000);
          extractionPrompt = { task: 'extract', source: organizedItinerary, trip: currentTrip, intent };
        } else {
          const organizedRaw = await withTimeout(
            callModelAttemptJson(state, attempt, organizePrompt, 'trip'),
            timeoutMs,
            `Trip organize ${attempt.label}`,
          );
          organizedItinerary = organizedItineraryFromModel(coerceModelJsonSafe(organizedRaw), fastLocalDraft?.trip);
          if (!organizedItinerary || organizedItinerary.length < 20) {
            warnings.push(`${attempt.label} returned no usable organized itinerary.`);
            continue;
          }
          extractionPrompt = { task: 'extract', source: organizedItinerary, trip: currentTrip, intent };
        }
        const parsed = coerceModelJsonSafe(await withTimeout(
          callModelAttemptJson(state, attempt, extractionPrompt, 'trip'),
          timeoutMs,
          `Trip extract ${attempt.label}`,
        ));
        const parsedRecord = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? parsed as Record<string, unknown>
          : {};
        // The paste can mention every date while the model returns just one of them.
        // Never let an incomplete response erase saved days during a "full" update.
        const extracted = (parsedRecord.trip as Partial<TripProfile> | undefined)?.itinerary ?? parsedRecord.itinerary;
        const incomplete = intent === 'full' && missingPlannedDates(extracted, current.itinerary);
        const mergeIntent = incomplete ? 'partial' : intent;
        if (incomplete) warnings.push('部分日子未有新行程，已保留原有安排。');
        const draft = normalizeTripDraft({
          ...parsedRecord,
          organizedItinerary: parsedRecord.organizedItinerary || organizedItinerary,
        }, state, organizedItinerary, mergeIntent);
        if (hasUsefulTripItinerary(draft)) {
          if (fastLocalDraft) {
            const localByDate = new Map(fastLocalDraft.trip.itinerary.map(day => [day.date, day]));
            for (const day of draft.trip.itinerary) {
              const items = localByDate.get(day.date)?.packing;
              if (items?.length && !day.packing?.length) day.packing = items;
            }
          }
          const safeMerged = mergeIntent === 'partial' ? finalizePartial(draft)
            : mergeTripDrafts(draft, explicitlySelected ? null : fastLocalDraft);
          return {
            ...safeMerged,
            warnings: [...warnings, ...safeMerged.warnings].filter(Boolean),
          };
        }
        warnings.push(`${attempt.label} returned no usable itinerary spots.`);
      } catch (error) {
        last = error;
        // Quota / 429 is a hard stop — do not fall through to other models or local extraction.
        if (explicitlySelected || isTripHardStop(error)) throw error;
        warnings.push(redactedError(error));
        const routeLabel = isBrokerRouteUnavailable(error) ? 'backend unavailable' : 'attempt failed';
        console.warn(`[AI Routing] Trip update ${attempt.label} ${routeLabel}:`, redactedError(error));
      }
    }
    if (explicitlySelected) throw new Error('所選模型冇返回可用行程。');
    const localDraft = localDraftWithWarnings(warnings);
    if (localDraft && hasUsefulTripItinerary(localDraft)) {
      return intent === 'partial' || missingPlannedDates(localDraft.trip.itinerary, current.itinerary)
        ? finalizePartial(localDraft) : localDraft;
    }
    throw new Error([...new Set([...warnings, ...(last ? [redactedError(last)] : []), '未能提取可用行程，請核對日期同地點。'])].join(' | '));
  } catch (error) {
    // Preserve metering hard stops — do not paper over them with a local draft.
    if (explicitlySelected || isTripHardStop(error)) throw error;
    const safeError = redactedError(error);
    const localDraft = localDraftWithWarnings([...sourceWarnings, safeError]);
    if (localDraft && hasUsefulTripItinerary(localDraft)) {
      return intent === 'partial' || missingPlannedDates(localDraft.trip.itinerary, current.itinerary)
        ? finalizePartial(localDraft) : localDraft;
    }
    // This is a non-applicable draft, not a successful extraction of the old trip.
    // The underlying saved itinerary remains intact; callers keep the paste for editing.
    return {
      trip: { ...current, itinerary: [] },
      summary: 'AI 暫時未能完整分析，已保留現有旅程供手動修改。',
      warnings: [safeError],
      changes: ['沒有自動套用新資料。'],
    };
  }
}
