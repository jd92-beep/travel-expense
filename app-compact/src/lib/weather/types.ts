import { normalizeZone } from '../../domain/trip/context';

export interface WeatherCoord {
  label: string;
  lat: number;
  lon: number;
  timezone?: string;
  countryCode?: string;
  missing?: boolean;
  origin?: 'spot-coordinate' | 'known-region' | 'city-geocode' | 'device-location' | 'missing';
  accuracyMeters?: number;
  query?: string;
  spotNames?: string[];
}

export interface WeatherReading {
  temp?: number;
  feelsLike?: number;
  code?: number;
  rain?: number;
  precipMm?: number;
  humidity?: number;
  windSpeed?: number;
  windDirection?: number;
  windGust?: number;
  cloudCover?: number;
  uvIndex?: number;
}

export interface WeatherSource {
  name: string;
  url: string;
  official: boolean;
  issuedAt?: string;
}

export interface WeatherHour extends WeatherReading {
  /** Wall-clock time at the destination. Never the device's timezone. */
  time: string;
  /** Native feeds include the instant, so repeated hours at a DST change are distinct. */
  startsAt?: number;
}

export function liveWeatherHour(hours: WeatherHour[], local: string, now: number): WeatherHour | undefined {
  return hours.find(hour => hour.time.slice(0, 13) === local.slice(0, 13)
    && (hour.startsAt == null || (now >= hour.startsAt && now - hour.startsAt < 3_600_000)));
}

export interface WeatherObservation extends WeatherReading {
  observedAt: string;
  station: string;
  source: WeatherSource;
}

export interface WeatherDay {
  date: string;
  min?: number;
  max?: number;
  code?: number;
  /** Highest hourly precipitation probability of the day, in %. */
  rain?: number;
  text?: string;
  wind?: string;
  /** HKO's categorical probability of significant rain, not hourly rain %. */
  significantRain?: string;
  source: WeatherSource;
}

export interface WeatherBulletin {
  /** Keep usable readings after a 429, but don't start supplementary queries. */
  rateLimited?: boolean;
  observation?: WeatherObservation;
  daily?: WeatherDay;
  /** Open-Meteo local wall times, never attributed to an official daily bulletin. */
  daylight?: { sunrise: string; sunset: string; estimated?: boolean };
  hourly: WeatherHour[];
  hourlySource?: WeatherSource;
  timezone?: string;
  notices: string[];
}

export interface WeatherReport extends WeatherBulletin {
  coord: WeatherCoord;
  date: string;
  timezone: string;
  fetchedAt: number;
  cached: boolean;
  stale: boolean;
}

/** Missing/null/empty readings are unknown, never zero. */
export function weatherNumber(value: unknown, min = -Infinity, max = Infinity): number | undefined {
  if ((typeof value !== 'number' && typeof value !== 'string') || value === '' || (typeof value === 'string' && !value.trim())) return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : undefined;
}

const zoneFormatters = new Map<string, Intl.DateTimeFormat>();
export function weatherTimezone(zone?: string): string {
  const candidate = normalizeZone(zone) || 'UTC';
  if (zoneFormatters.has(candidate)) return candidate;
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: candidate, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    if (zoneFormatters.size >= 64) zoneFormatters.delete(zoneFormatters.keys().next().value!);
    zoneFormatters.set(candidate, formatter);
    return candidate;
  } catch { return weatherTimezone('UTC'); }
}

export function weatherLocalTime(at: string | number, timezone: string): string {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return '';
  const parts = zoneFormatters.get(weatherTimezone(timezone))!.formatToParts(date);
  const p = (type: string) => parts.find((part) => part.type === type)?.value || '';
  return `${p('year')}-${p('month')}-${p('day')}T${p('hour')}:${p('minute')}`;
}

export function forecastTime(time: unknown, date: string): time is string {
  return typeof time === 'string' && time.startsWith(date + 'T') && /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d$/.test(time);
}

export function isWeatherNight(time: string, daylight?: WeatherBulletin['daylight']): boolean | undefined {
  if (!daylight) return undefined;
  return time < daylight.sunrise || time >= daylight.sunset;
}

export function weatherLabel(code?: number): string {
  if (code == null) return '未有天氣狀況';
  if (code === 0) return '天晴';
  if (code === 1) return '大致天晴';
  if (code === 2) return '局部多雲';
  if (code === 3) return '多雲';
  if ([45, 48].includes(code)) return '有霧';
  if (code >= 51 && code <= 57) return '毛毛雨';
  if (code >= 61 && code <= 67) return '有雨';
  if (code >= 80 && code <= 82) return '驟雨';
  if (code >= 71 && code <= 86) return '降雪';
  if (code >= 95 && code <= 99) return '雷雨';
  return '未有天氣狀況';
}

export function weatherCodeFromText(text: unknown): number | undefined {
  if (typeof text !== 'string' || !text.trim()) return undefined;
  if (/thunder|雷/i.test(text)) return 95;
  if (/snow|sleet|雪/i.test(text)) return 71;
  if (/shower|rain|drizzle|雨/i.test(text)) return 61;
  if (/fog|mist|haze|霧|雾/i.test(text)) return 45;
  if (/partly|mix of|few clouds|晴れ.*くもり/i.test(text)) return 2;
  if (/cloud|overcast|雲|云|くもり/i.test(text)) return 3;
  if (/sun|clear|fair|晴/i.test(text)) return 0;
  return undefined;
}
