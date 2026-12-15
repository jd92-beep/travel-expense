import { forecastTime, weatherLocalTime, weatherTimezone, type WeatherBulletin, type WeatherCoord } from './types';

// NOAA fractional-year approximation at local noon (east-positive longitude).
// https://gml.noaa.gov/grad/solcalc/solareqns.PDF
// This is an estimate without terrain, not an observation or a provider's bulletin.
export function estimateDaylight(coord: Pick<WeatherCoord, 'lat' | 'lon'>, date: string, zone: string): WeatherBulletin['daylight'] {
  const { lat, lon } = coord;
  const midnight = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== date ||
    !Number.isFinite(lat) || Math.abs(lat) > 66 || !Number.isFinite(lon) || Math.abs(lon) > 180 ||
    !zone || weatherTimezone(zone) === 'UTC') return;
  const year = new Date(midnight).getUTCFullYear();
  const first = Date.UTC(year, 0, 1);
  const g = 2 * Math.PI * (midnight - first) / (Date.UTC(year + 1, 0, 1) - first);
  const { cos, sin, tan, acos } = Math;
  const rad = Math.PI / 180;
  const equation = 229.18 * (0.000075 + 0.001868 * cos(g) - 0.032077 * sin(g)
    - 0.014615 * cos(2 * g) - 0.040849 * sin(2 * g));
  const declination = 0.006918 - 0.399912 * cos(g) + 0.070257 * sin(g)
    - 0.006758 * cos(2 * g) + 0.000907 * sin(2 * g) - 0.002697 * cos(3 * g) + 0.00148 * sin(3 * g);
  const angle = acos(cos(90.833 * rad) / (cos(lat * rad) * cos(declination))
    - tan(lat * rad) * tan(declination)) / rad;
  if (!Number.isFinite(angle)) return;
  const noon = 720 - 4 * lon - equation;
  const local = (minutes: number) => weatherLocalTime(midnight + Math.round(minutes) * 60_000, zone);
  const sunrise = local(noon - 4 * angle), sunset = local(noon + 4 * angle);
  if (forecastTime(sunrise, date) && forecastTime(sunset, date) && sunrise < sunset) return { sunrise, sunset, estimated: true };
}
