// @ts-expect-error TS5097: also consumed by Node's strip-types test runner.
import { pocketPacking } from './pocketPacking.ts';
// @ts-expect-error TS5097: also consumed by Node's strip-types test runner.
import { GEO_DICTIONARY } from './geo.ts';
import type { ItineraryDay, ItinerarySpot, PackingSuggestion } from './types';

export const AI_CHECKLIST_GROUP = 'AI 推薦額外用品';
export type ChecklistGroup = '行前準備' | '隨身物品' | '行李' | '行程用品' | typeof AI_CHECKLIST_GROUP | keyof typeof pocketPacking;
export type ChecklistItem = { id: string; label: string; group: ChecklistGroup; note: string; done: boolean };
export const CHECKLIST_GROUPS: ChecklistGroup[] = [...Object.keys(pocketPacking) as (keyof typeof pocketPacking)[], '行程用品', '行前準備', '隨身物品', '行李', AI_CHECKLIST_GROUP];
export const CHECKLIST_LIMIT = 300;

export function defaultChecklist(): ChecklistItem[] {
  return pocketChecklist();
}

export function pocketChecklist(): ChecklistItem[] {
  return (Object.keys(pocketPacking) as (keyof typeof pocketPacking)[]).flatMap((group, g) =>
    pocketPacking[group].map(([label, note], i) => ({ id: `pocket-${g}-${i}`, label, note, group, done: false })));
}

const checklistLabel = (label: string) => label.normalize('NFKC').toLowerCase().replace(/\s+/g, '');

export function aiChecklistItems(packing: PackingSuggestion[]): ChecklistItem[] {
  const known = new Set(defaultChecklist().map(item => checklistLabel(item.label)));
  return packing.flatMap(({ label, note }) => {
    const key = checklistLabel(label);
    if (!key || known.has(key)) return [];
    known.add(key);
    return [{
      id: `gear-${Array.from(label).reduce((hash, ch) => (Math.imul(hash, 31) + ch.codePointAt(0)!) >>> 0, 0).toString(36)}`,
      label, note: (note || '').slice(0, 500), group: AI_CHECKLIST_GROUP, done: false,
    }];
  });
}

// A saved list is the traveller's copy. Remember which templates have been seen
// so switching themes, re-importing a trip or reloading never resurrects a deletion.
export function reconcileChecklist(saved: unknown, packing: PackingSuggestion[] = []) {
  const items = saved ? parseChecklist(saved).map<ChecklistItem>(item => item.id.startsWith('gear-') && item.group === '行程用品'
    ? { ...item, group: AI_CHECKLIST_GROUP } : item) : [];
  const known = new Set(items.map(item => item.id));
  const rawSeen = saved && typeof saved === 'object' && 'seen' in saved ? saved.seen : [];
  const seen = new Set<string>(Array.isArray(rawSeen) ? rawSeen.filter((id): id is string => typeof id === 'string') : []);
  const additions = [...defaultChecklist(), ...aiChecklistItems(packing)];
  let omitted = 0;
  for (const item of additions) {
    const seenLabel = item.group === AI_CHECKLIST_GROUP ? `ai-label:${checklistLabel(item.label)}` : item.id;
    if (seen.has(item.id) || seen.has(seenLabel)) { seen.add(seenLabel); continue; }
    const match = items.findIndex(row => checklistLabel(row.label) === checklistLabel(item.label)
      && (row.group === item.group || item.group === AI_CHECKLIST_GROUP));
    if (!known.has(item.id) && match === -1) {
      if (items.length >= CHECKLIST_LIMIT) { omitted++; continue; }
      items.push(item);
      known.add(item.id);
    }
    seen.add(item.id);
    seen.add(seenLabel);
  }
  return { items, seen: [...seen], omitted };
}

export function checklistStorageKey(scope: string, tripId: string) {
  return `travel-ledger:checklist:v1:${encodeURIComponent(scope)}:${encodeURIComponent(tripId)}`;
}

export function parseChecklist(input: unknown): ChecklistItem[] {
  if (!input || typeof input !== 'object' || !('version' in input) || input.version !== 1 || !('items' in input) || !Array.isArray(input.items)) throw new Error('清單格式不正確，請選擇由本 app 匯出的 JSON。');
  if (input.items.length > CHECKLIST_LIMIT) throw new Error(`清單最多 ${CHECKLIST_LIMIT} 項。`);
  const ids = new Set<string>();
  return input.items.map((item: unknown, index: number) => {
    if (!item || typeof item !== 'object') throw new Error('清單內有無效項目。');
    const row = item as Record<string, unknown>;
    if (typeof row.label !== 'string' || !row.label.trim() || row.label.length > 160
      || typeof row.done !== 'boolean' || !CHECKLIST_GROUPS.includes(row.group as ChecklistGroup)
      || (row.note !== undefined && (typeof row.note !== 'string' || row.note.length > 500))) throw new Error('清單項目的名稱、分類或備註不正確。');
    const candidate = typeof row.id === 'string' && /^[\w-]{1,80}$/.test(row.id) ? row.id : `import-${index}`;
    let id = candidate;
    let suffix = 0;
    while (ids.has(id)) id = `import-${index}-${++suffix}`;
    ids.add(id);
    return { id, label: row.label.trim(), group: row.group as ChecklistGroup, note: (row.note as string || '').trim(), done: row.done };
  });
}

export function mergeChecklist(current: ChecklistItem[], imported: ChecklistItem[]): ChecklistItem[] {
  const labels = new Set(current.map(item => `${item.group}:${item.label.trim().toLocaleLowerCase()}`));
  const next = [...current];
  for (const item of imported) {
    const key = `${item.group}:${item.label.trim().toLocaleLowerCase()}`;
    if (labels.has(key)) continue;
    labels.add(key);
    next.push({ ...item, id: crypto.randomUUID() });
  }
  if (next.length > CHECKLIST_LIMIT) throw new Error(`合併後超過 ${CHECKLIST_LIMIT} 項，請先整理清單。`);
  return next;
}

export function downloadJourneyFile(content: string, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename.replace(/[\\/:*?"<>|\u0000-\u001F]/g, '-').slice(0, 120);
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const escapeCalendar = (value: string) => value.replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n').replace(/;/g, '\\;').replace(/,/g, '\\,');
function foldCalendar(line: string) {
  const parts: string[] = [];
  let part = '';
  let bytes = 0;
  const encoder = new TextEncoder();
  for (const char of line) {
    const length = encoder.encode(char).length;
    if (bytes + length > 75) { parts.push(part); part = ' '; bytes = 1; }
    part += char;
    bytes += length;
  }
  return [...parts, part].join('\r\n');
}

export function calendarTime(date: string, time?: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return null;
  if (!time) return date.replace(/-/g, '');
  const match = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!match || Number(match[1]) > 47 || Number(match[2]) > 59) return null;
  parsed.setUTCHours(Number(match[1]), Number(match[2]));
  return parsed.toISOString().replace(/[-:]/g, '').slice(0, 15);
}

// Finite itinerary events use UTC when a zone is known. This avoids depending on
// an importing calendar's TZID database or emitting incomplete VTIMEZONE blocks.
const calendarFormatters = new Map<string, Intl.DateTimeFormat>();

// Imported itineraries often label clocks with abbreviations ("HKT", "JST"), which Intl rejects.
const ZONE_ALIASES: Record<string, string> = {
  HKT: 'Asia/Hong_Kong', JST: 'Asia/Tokyo', KST: 'Asia/Seoul', SGT: 'Asia/Singapore', ICT: 'Asia/Bangkok',
  NZST: 'Pacific/Auckland', NZDT: 'Pacific/Auckland', NZT: 'Pacific/Auckland', AEST: 'Australia/Sydney', AEDT: 'Australia/Sydney',
  UTC: 'UTC', GMT: 'UTC',
};
export const normalizeZone = (zone?: string) => (zone && ZONE_ALIASES[zone.trim().toUpperCase()]) || zone || '';

export function calendarInstant(local: string, rawZone: string): string {
  const timezone = normalizeZone(rawZone);
  if (!timezone) return local;
  let formatter = calendarFormatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    calendarFormatters.set(timezone, formatter);
  }
  const wallTime = (instant: number) => {
    const parts = formatter!.formatToParts(instant);
    const get = (type: string) => Number(parts.find(part => part.type === type)?.value);
    return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  };
  const desired = Date.UTC(Number(local.slice(0, 4)), Number(local.slice(4, 6)) - 1, Number(local.slice(6, 8)), Number(local.slice(9, 11)), Number(local.slice(11, 13)), Number(local.slice(13, 15)));
  // Both offsets around a daylight-saving boundary are considered. If the local
  // clock repeats, RFC 5545 selects its first occurrence; nonexistent times fail.
  const offsets = new Set([-36, 0, 36].map(hours => {
    const sample = desired + hours * 3_600_000;
    return wallTime(sample) - sample;
  }));
  const matches = [...offsets].map(offset => desired - offset).filter(instant => wallTime(instant) === desired).sort((a, b) => a - b);
  if (!matches.length) throw new Error(`時間 ${local.slice(9, 11)}:${local.slice(11, 13)} 在 ${timezone} 不存在，請檢查夏令時間轉換日的行程。`);
  return new Date(matches[0]).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
}

export function spotEndInstant(day: Pick<ItineraryDay, 'date' | 'timezone'>, spot: ItinerarySpot) {
  if (!spot.time || !spot.timeEnd) return null;
  const zone = spot.timezone || day.timezone || '';
  const endZone = spot.endTimezone || zone;
  let end = calendarTime(spot.endDate || day.date, spot.timeEnd);
  if (!end) return null;
  // Local clock readings in two zones cannot establish the arrival date.
  if (!spot.endDate && zone !== endZone) return null;
  const start = calendarTime(day.date, spot.time);
  if (!spot.endDate && start && end < start) {
    const midnight = new Date(day.date + 'T00:00:00Z');
    midnight.setUTCDate(midnight.getUTCDate() + 1);
    end = calendarTime(midnight.toISOString().slice(0, 10), spot.timeEnd)!;
  }
  return calendarInstant(end, endZone);
}

export function optionalPlan(spot: ItinerarySpot): boolean {
  return /有時間先|有時間再|時間許可|if time (?:permits|allows)|if there(?:'s| is) time/i.test(spot.name + ' ' + (spot.note || ''));
}
// Imported agenda items may call a reminder a sight, even with a guessed address.
export function itineraryReminder(spot: Pick<ItinerarySpot,'name'|'note'>): boolean {
  const title=spot.name.normalize('NFKC').trim().replace(/^\p{Extended_Pictographic}\s*/u,'');
  return /^(?:【\s*|\[\s*)?(?:提醒|備忘|溫馨提示|記得|不要忘記|唔好唔記得|提提自己)/u.test(title) ||
    /^(?:\[\s*)?(?:reminder\b|remember to\b|don['’]t forget\b|to[ -]?do(?:\b|:))/iu.test(title) ||
    /(?:只係提醒|只作提醒|僅作提醒|純提醒|唔係景點|不算景點|非景點|reminder[ -]only|not a waypoint)/iu.test(spot.note || '') ||
    /^(?:去食嘢|食嘢|搵嘢食|去食飯|食飯|吃飯|用餐|去吃飯|休息一下)[。.!！]?$/u.test(title);
}

function railService(spot: ItinerarySpot): boolean {
  return spot.type === 'transport' && !spot.address && !/機場|駅|車站|巴士站|airport|station/i.test(spot.name)
    && /電鐵|電鉄|列車|鐵路|快綫|express|railway|南海電車|shinkansen/i.test(spot.name);
}
export function itineraryCalendar(name: string, days: ItineraryDay[], now = new Date()): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Travel Ledger//Journey//ZH-HANT', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${escapeCalendar(name)}`];
  // Local deterministic identifiers exclude cloud IDs, booking references and account identity.
  const hash = [...name].reduce((value, char) => (Math.imul(value, 31) + char.charCodeAt(0)) | 0, 0) >>> 0;
  const stamp = now.toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  for (const day of days) for (const [index, spot] of day.spots.entries()) {
    if (optionalPlan(spot) || (!spot.time && !/全日|全天|all.day/i.test(spot.name + ' ' + (spot.note || '')))) continue;
    const start = calendarTime(day.date, spot.time);
    if (!start || !spot.name.trim()) continue;
    const timezone = spot.timezone || day.timezone || '';
    const timed = Boolean(spot.time);
    const suffix = timed ? '' : ';VALUE=DATE';
    const zonedStart = timed ? calendarInstant(start, timezone) : start;
    lines.push('BEGIN:VEVENT', `UID:journey-${hash}-${day.date}-${index}@travel-ledger.local`, `DTSTAMP:${stamp}`, `DTSTART${suffix}:${zonedStart}`, `SUMMARY:${escapeCalendar(spot.name)}`);
    const end = timed ? spotEndInstant(day, spot) : null;
    if (end && end > zonedStart) lines.push(`DTEND${suffix}:${end}`);
    if (spot.address) lines.push(`LOCATION:${escapeCalendar(spot.address)}`);
    if (spot.note) lines.push(`DESCRIPTION:${escapeCalendar(spot.note)}`);
    lines.push('END:VEVENT');
  }
  if (!lines.includes('BEGIN:VEVENT')) throw new Error('未有可匯出的有效行程。請先加入日期及地點。');
  lines.push('END:VCALENDAR');
  return lines.map(foldCalendar).join('\r\n') + '\r\n';
}

type DayPlace = Pick<ItineraryDay, 'city' | 'region' | 'country' | 'timezone'>;
function mapLocality(day?: DayPlace) {
  return [day?.city, day?.region, day?.country].map(value => value?.trim())
    .find(value => value && !/^Day\s*\d+$|[\p{C}\p{Zl}\p{Zp}@]|https?:\/\//iu.test(value)) || '';
}

type MapPlace = Pick<ItinerarySpot, 'name' | 'address' | 'timezone' | 'lat' | 'lon'>;
// The normalizer also fills approximate landmarks for local weather. Do not
// turn one of those dictionary guesses into a precise navigation destination.
const approximatePoints = new Set(GEO_DICTIONARY.map(({geo}) => geo.lat + ',' + geo.lon));
function precisePoint({lat, lon}: MapPlace) {
  if (typeof lat !== 'number' || !Number.isFinite(lat) || Math.abs(lat) > 90 ||
    typeof lon !== 'number' || !Number.isFinite(lon) || Math.abs(lon) > 180) return '';
  const pair = lat + ',' + lon;
  return approximatePoints.has(pair) ? '' : pair;
}
const safePlace = (value: string) => !/[\p{C}\p{Zl}\p{Zp}@]|https?:\/\/|www\.|mailto:|(?:\bPNR\b|訂位編號|確認號|booking ref)\s*[:：]?\s*[\w-]+/iu.test(value);

/** Honor addresses and supplied pins before doing a fuzzy, city-scoped search. */
export function itineraryMapQuery(spot: MapPlace, day?: DayPlace): string {
  const address = spot.address?.trim();
  if (address && safePlace(address)) return address;
  const pin = precisePoint(spot);
  if (pin) return pin;
  const place = spot.name.trim();
  if (!place || !safePlace(place)) return '';
  if (spot.timezone && day?.timezone && normalizeZone(spot.timezone) !== normalizeZone(day.timezone)) return place;
  const locality = mapLocality(day);
  return locality && locality.length <= 120 && safePlace(locality) && !place.toLowerCase().includes(locality.toLowerCase()) ? place + ', ' + locality : place;
}

const hasLocation = (spot: ItinerarySpot) => !!(spot.address?.trim() && safePlace(spot.address.trim()) || precisePoint(spot));

export function isMapStop(spot: ItinerarySpot): boolean {
  const label = spot.name.trim();
  if (!label || itineraryReminder(spot)) return false;
  if (hasLocation(spot)) return true;
  return safePlace(label) && !routeFlight(spot) && !railService(spot) &&
    !/^(?:自由活動|休息|待定|午餐|早餐|晚餐|交通|返回酒店|自由行|free time|break|lunch|dinner|breakfast|tbd|n\/a)$/iu.test(label);
}

function routeStop(spot: ItinerarySpot) {
  // Keep flights as barriers even when their labels cannot be sent to Maps.
  return !optionalPlan(spot) && (routeFlight(spot) || isMapStop(spot));
}

function routeFlight(spot: ItinerarySpot): boolean {
  return spot.type === 'flight' || spot.type === 'transport' &&
    (/航班|flight|起飛|降落/i.test(spot.name) || /\b[A-Z][A-Z0-9]\s?\d{2,4}\b.*(?:→|離港|抵達)/.test(spot.name));
}

export function routeDirections(spots: ItinerarySpot[], day?: DayPlace, mode = ''): string | null {
  const stops = spots.filter(routeStop);
  // An explicitly named airport can start/end a ground route, never bridge a flight.
  if (stops.some((spot, index) => routeFlight(spot) &&
    (!hasLocation(spot) || (index > 0 && index < stops.length - 1)))) return null;
  const places = stops.map(spot => itineraryMapQuery(spot, day).replace(/\|/g, ' '))
    .filter((place, index, all) => !index || place !== all[index - 1]);
  if (!places.length) return null;
  if (places.length === 1) {
    const url = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(places[0])}`;
    return url.length <= 2048 ? url : null;
  }
  const params = new URLSearchParams({ api: '1', origin: places[0], destination: places[places.length - 1] });
  if (['driving','transit','walking'].includes(mode)) params.set('travelmode', mode);
  // Three waypoints is the mobile-web Maps limit; longer days keep per-stop map links.
  if (places.length > 5) return null;
  if (places.length > 2) params.set('waypoints', places.slice(1, -1).join('|'));
  const url = `https://www.google.com/maps/dir/?${params}`;
  return url.length <= 2048 ? url : null;
}

/** A named rail service between two stops is the means of travel, not a waypoint. */
export function itineraryLeg(spots: ItinerarySpot[], index: number, mode = 'transit', day?: DayPlace) {
  const before = spots.slice(0,index).reverse().find(routeStop);
  const current = spots[index];
  const after = spots.slice(index + 1).find(routeStop);
  if (!current || itineraryReminder(current) || (!railService(current) && !isMapStop(current))) return null;
  const origin = before || (!railService(current) ? current : undefined);
  const destination = before && !railService(current) ? current : after;
  if (!origin || !destination || origin === destination) return null;
  if ([origin, destination].some(spot => routeFlight(spot) && !hasLocation(spot))) return null;
  const places = [origin,destination].map(s=>itineraryMapQuery(s,day));
  if (!places[0] || !places[1] || places[0] === places[1]) return null;
  const params = new URLSearchParams({api:'1',origin:places[0],destination:places[1]});
  if (['driving','transit','walking'].includes(mode)) params.set('travelmode',mode);
  const href = 'https://www.google.com/maps/dir/?' + params;
  return href.length <= 2048 ? { origin:origin.name, destination:destination.name, href } : null;
}


type TimelineRouteSpot = ItinerarySpot & { receiptId?: string; _spotIdx?: number };
export type ItineraryRouteLeg = {origin: string; destination: string; originName: string; destinationName: string; departureTime?: string; plannedLabel?: string; tooEarly: boolean};
export function itineraryRouteLegs(day: ItineraryDay, spots: TimelineRouteSpot[], now: number): Map<number, ItineraryRouteLeg> {
  const legs = new Map<number, ItineraryRouteLeg>();
  let previous: {spot: TimelineRouteSpot; query: string} | undefined;
  const locality = mapLocality(day);
  for (let index=0;index<spots.length;index++) {
    const spot=spots[index];
    const label=spot.name.trim();
    if (routeFlight(spot)) {previous=undefined;continue;}
    if (spot.receiptId || !routeStop(spot) ||
      (!hasLocation(spot) && spot.type==='transport' && !/機場|駅|車站|巴士站|airport|station/i.test(label))) continue;
    // Don't pass a bare chain/name without address or city, internal notes, or URL.
    if (!hasLocation(spot) && (!locality || spot.timezone && day.timezone && normalizeZone(spot.timezone)!==normalizeZone(day.timezone))) {previous=undefined;continue;}
    const query = itineraryMapQuery(spot, day);
    if (query.length<2 || query.length>200 || /[\p{C}\p{Zl}\p{Zp}@]|https?:\/\//iu.test(query)) {previous=undefined;continue;}
    if (previous && previous.query.toLowerCase()!==query.toLowerCase() &&
        itineraryRouteLink(previous.query,query,'driving').length<=2048) {
      const departSpot=previous.spot;
      let departureTime: string | undefined, plannedLabel: string | undefined, tooEarly=false;
      if (departSpot.endTimezone || departSpot.timezone || day.timezone) {
        try {
          const end=spotEndInstant(day,departSpot);
          const match=end?.match(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/);
          if (match) {
            const instant=Date.parse(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`);
            tooEarly=instant>now+364*86400_000;
            if (!tooEarly && instant>now+60_000) {
              departureTime=new Date(instant).toISOString();
              plannedLabel=`按行程 ${departSpot.timeEnd} 出發（當地時間）`;
            }
          }
        } catch {/* nonexistent local clock: label the current-time estimate instead */}
      }
      legs.set(index,{origin:previous.query,destination:query,originName:departSpot.name,destinationName:spot.name,departureTime,plannedLabel,tooEarly});
    }
    previous={spot,query};
  }
  return legs;
}

export function itineraryRouteLink(origin: string, destination: string, mode: 'driving' | 'transit') {
  return 'https://www.google.com/maps/dir/?'+new URLSearchParams({api:'1',origin,destination,travelmode:mode});
}
