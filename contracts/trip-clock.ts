// Trip civil time, never the browser's host zone. Interpret existing
// abbreviations as destination labels; keep explicit UTC/GMT fixed year-round.
export const homeZone = 'Asia/Hong_Kong';
const aliases = new Map(Object.entries({
  UTC: 'UTC', GMT: 'UTC', HKT: homeZone, JST: 'Asia/Tokyo', KST: 'Asia/Seoul', CST: 'Asia/Shanghai',
  SGT: 'Asia/Singapore', ICT: 'Asia/Bangkok', WIB: 'Asia/Jakarta', MYT: 'Asia/Kuala_Lumpur',
  PHT: 'Asia/Manila', IST: 'Asia/Kolkata', BST: 'Europe/London', CET: 'Europe/Paris', CEST: 'Europe/Paris',
  AEST: 'Australia/Sydney', AEDT: 'Australia/Sydney', NZST: 'Pacific/Auckland', NZDT: 'Pacific/Auckland',
  NZT: 'Pacific/Auckland', EST: 'America/New_York', EDT: 'America/New_York',
  PST: 'America/Los_Angeles', PDT: 'America/Los_Angeles', 'CST-US': 'America/Chicago', CDT: 'America/Chicago',
  MST: 'America/Denver', MDT: 'America/Denver', AKST: 'America/Anchorage', AKDT: 'America/Anchorage',
  HST: 'Pacific/Honolulu',
}));

export function normalizeZone(value?: unknown): string {
  const zone = typeof value === 'string' ? value.trim() : '';
  return aliases.get(zone.toUpperCase()) || zone;
}

// Bounded cache also remembers unsupported imported labels. Never give
// Intl an undefined timeZone: that makes two devices disagree.
const formatters = new Map<string, Intl.DateTimeFormat | null>();
function formatterFor(zone: string) {
  if (!zone || zone.length > 96) return null;
  if (formatters.has(zone)) return formatters.get(zone) ?? null;
  let formatter: Intl.DateTimeFormat | null = null;
  try {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone, calendar: 'gregory', numberingSystem: 'latn',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
  } catch { /* A different device may not know a newly introduced zone. */ }
  if (formatters.size >= 64) formatters.delete(formatters.keys().next().value!);
  formatters.set(zone, formatter);
  return formatter;
}

export function travelZone(...candidates: unknown[]) {
  for (const candidate of candidates) {
    const zone = normalizeZone(candidate);
    if (formatterFor(zone)) return zone;
  }
  return homeZone;
}

export function zoneClock(zone: string, instant: number) {
  if (!Number.isFinite(instant) || Math.abs(instant) > 8.64e15) return null;
  const formatter = formatterFor(normalizeZone(zone));
  if (!formatter) return null;
  const fields: Record<string, string> = {};
  for (const part of formatter.formatToParts(instant)) {
    if (part.type !== 'literal') fields[part.type] = part.value;
  }
  const { year, month, day, hour, minute, second } = fields;
  const minutes = (Number(hour) % 24) * 60 + Number(minute);
  const seconds = minutes * 60 + Number(second);
  return { date: year.padStart(4, '0') + '-' + month + '-' + day, minutes, seconds,
    wallMs: Date.UTC(+year, +month - 1, +day, 0, 0, seconds) };
}

export function todayYmd(zone = homeZone, instant = Date.now()) {
  return zoneClock(travelZone(zone), instant)?.date || '';
}

type Day = { date?: string; timezone?: string };
export type TripCalendar = { timezones?: readonly string[]; itinerary?: readonly Day[] };

// Keep the explicit trip clock as the accounting reference (including the
// days before departure). An invalid label cannot hide a usable destination.
export function tripZone(trip: TripCalendar, days = trip.itinerary) {
  return travelZone(trip.timezones?.[0], days?.[0]?.timezone);
}

// Use the actual offsets around a transition. For ambiguous printed times
// use the first valid occurrence. Never silently roll a non-existent time
// forward when converting a calendar appointment.
export function nearbyOffsets(zone: string, wallMs: number) {
  const offsets = new Set<number>();
  for (const hours of [-36, 0, 36]) {
    const sample = wallMs + hours * 3_600_000;
    const local = zoneClock(zone, sample);
    if (local) offsets.add(local.wallMs - sample);
  }
  return [...offsets].sort((a, b) => b - a);
}

export function firstInstant(zone: string, wallMs: number, offsets = nearbyOffsets(zone, wallMs)) {
  return offsets.map(offset => wallMs - offset).find(instant => zoneClock(zone, instant)?.wallMs === wallMs);
}
