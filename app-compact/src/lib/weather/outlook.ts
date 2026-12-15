import { useEffect, useState } from 'react';
import type { ItineraryDay } from '../types';
import { weatherBatch, weatherRequest } from './http';
import { resolveCoordsForDay } from './locations';
import { modelForecastUrl, NATIVE_HOURLY, parseDailyForecast, type HourlyPayload } from './providers';
import { weatherLocalTime, weatherTimezone, type WeatherDay, type WeatherSource } from './types';

export const FORECAST_DAYS = 16;
const SOURCE: WeatherSource = { name: 'Open-Meteo', url: 'https://open-meteo.com/', official: false };

/** Whole days from `today` to `date` (both YYYY-MM-DD); negative is in the past. */
export function daysAhead(date: string, today: string): number {
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

/** The destination date on which `date` first falls inside the 16-day forecast window. */
export function forecastOpensOn(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - (FORECAST_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);
}

/** Daily high/low/rain for every itinerary day inside the forecast window: one request per place.
 * The general model covers all 16 days with rain %, and is the URL the day forecast uses for its
 * fallback and rain fill, so they share a cached response. */
export async function fetchTripOutlook(days: ItineraryDay[], now = Date.now(), active = () => true): Promise<Record<string, WeatherDay>> {
  const groups = new Map<string, string[]>();
  // In the date-line boundary case the destination can be a day either side of UTC.
  const utcToday = new Date(now).toISOString().slice(0, 10);
  const { limited } = await weatherBatch(days, async (day) => {
    const utcAhead = daysAhead(day.date, utcToday);
    if (!(utcAhead >= -1 && utcAhead <= FORECAST_DAYS)) return;
    const coord = (await resolveCoordsForDay(day, 1)).find((item) => !item.missing);
    if (!coord || NATIVE_HOURLY.has(coord.countryCode || '')) return;
    const ahead = daysAhead(day.date, weatherLocalTime(now, weatherTimezone(coord.timezone || day.timezone)).slice(0, 10));
    if (ahead < 0 || ahead >= FORECAST_DAYS) return;
    const url = modelForecastUrl(coord);
    groups.set(url, [...(groups.get(url) || []), day.date]);
  }, active);
  if (limited || !active()) return {};
  const outlook: Record<string, WeatherDay> = {};
  await weatherBatch([...groups], async ([url, dates]) => {
    const data = await weatherRequest<HourlyPayload>(url);
    for (const date of dates) {
      const day = parseDailyForecast(data, date, SOURCE);
      if (day && !outlook[date]) outlook[date] = day;
    }
  }, active);
  return outlook;
}

/** Waits for `ready` so the selected day's forecast goes out first and the outlook reuses it. */
export function useTripOutlook(days: ItineraryDay[], ready: boolean): Record<string, WeatherDay> {
  const key = JSON.stringify(days.map((day) => [day.date, day.city, day.region, day.country, day.timezone, (day.spots || []).map((spot) => [spot.name, spot.address, spot.note, spot.timezone, spot.lat, spot.lon])]));
  const [outlook, setOutlook] = useState<{ key: string; days: Record<string, WeatherDay> }>({ key: '', days: {} });
  useEffect(() => {
    if (!ready) return;
    let active = true;
    void fetchTripOutlook(days, Date.now(), () => active).then((result) => { if (active) setOutlook({ key, days: result }); });
    return () => { active = false; };
    // Identity is the itinerary's places and dates, not the array instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ready]);
  return outlook.key === key ? outlook.days : {};
}
