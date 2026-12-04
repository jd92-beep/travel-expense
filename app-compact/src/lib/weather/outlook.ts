import { useEffect, useState } from 'react';
import type { ItineraryDay } from '../types';
import { weatherRequest } from './http';
import { coordsForDay } from './locations';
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
export async function fetchTripOutlook(days: ItineraryDay[], now = Date.now()): Promise<Record<string, WeatherDay>> {
  const groups = new Map<string, string[]>();
  for (const day of days) {
    const coord = coordsForDay(day).find((item) => !item.missing);
    if (!coord || NATIVE_HOURLY.has(coord.countryCode || '')) continue;
    const ahead = daysAhead(day.date, weatherLocalTime(now, weatherTimezone(coord.timezone || day.timezone)).slice(0, 10));
    if (ahead < 0 || ahead >= FORECAST_DAYS) continue;
    const url = modelForecastUrl(coord);
    groups.set(url, [...(groups.get(url) || []), day.date]);
  }
  const outlook: Record<string, WeatherDay> = {};
  await Promise.allSettled([...groups].map(async ([url, dates]) => {
    const data = await weatherRequest<HourlyPayload>(url);
    for (const date of dates) {
      const day = parseDailyForecast(data, date, SOURCE);
      if (day && !outlook[date]) outlook[date] = day;
    }
  }));
  return outlook;
}

/** Waits for `ready` so the selected day's forecast goes out first and the outlook reuses it. */
export function useTripOutlook(days: ItineraryDay[], ready: boolean): Record<string, WeatherDay> {
  const key = JSON.stringify(days.map((day) => [day.date, day.city, day.region, day.country, day.timezone, (day.spots || []).map((spot) => [spot.name, spot.lat, spot.lon])]));
  const [outlook, setOutlook] = useState<{ key: string; days: Record<string, WeatherDay> }>({ key: '', days: {} });
  useEffect(() => {
    if (!ready) return;
    let active = true;
    void fetchTripOutlook(days).then((result) => { if (active) setOutlook({ key, days: result }); });
    return () => { active = false; };
    // Identity is the itinerary's places and dates, not the array instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ready]);
  return outlook.key === key ? outlook.days : {};
}
