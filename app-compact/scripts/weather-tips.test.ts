import assert from 'node:assert/strict';
import { estimateDaylight } from '../src/lib/weather/daylight';
import { weatherBatch, WeatherRateLimit } from '../src/lib/weather/http';
import { weatherTips } from '../src/lib/weather/tips';
import { daysAhead, forecastOpensOn } from '../src/lib/weather/outlook';
import { coordsForDay, weatherLocationKey } from '../src/lib/weather/locations';
import { isWeatherNight } from '../src/lib/weather/types';
import { normalizeItinerary } from '../src/domain/trip/normalize';

const sf = {lat: 37.7749, lon: -122.4194};
const sun = estimateDaylight(sf,'2026-10-02','America/Los_Angeles');
assert.equal(sun?.estimated, true);
assert.match(sun!.sunrise, /T07:0\d$/);
assert.match(sun!.sunset, /T18:[45]\d$/);
assert.match(estimateDaylight(sf,'2026-03-08','America/Los_Angeles')!.sunrise, /T07:/);
assert.match(estimateDaylight(sf,'2026-03-07','America/Los_Angeles')!.sunrise, /T06:/);
assert.equal(estimateDaylight({lat: 74,lon: -110},'2026-12-01','America/Edmonton'),undefined);
assert.equal(estimateDaylight(sf,'2026-02-30','America/Los_Angeles'),undefined);
let requests = 0;
const stopped = await weatherBatch(Array.from({ length: 16 }), async () => { requests++; throw new WeatherRateLimit(); });
assert.equal(stopped.limited,true);
assert.equal(requests,3);

const src = { name: 'Open-Meteo', url: 'https://open-meteo.com/', official: false };
const ids = (report: Parameters<typeof weatherTips>[0]) => weatherTips(report, 9).map((tip) => tip.id);

// Missing readings are unknown, never zero: no data means no advice.
assert.deepEqual(ids({ hourly: [] }), []);
assert.deepEqual(ids({ hourly: [{ time: '2026-12-03T09:00', temp: 18, rain: 10, uvIndex: 3 }] }), []);
// Cold winter day with a wide range and likely rain.
assert.deepEqual(ids({ hourly: [{ time: '2026-12-03T06:00', temp: 2, feelsLike: -1, rain: 70 }, { time: '2026-12-03T14:00', temp: 13, rain: 20 }], daily: { date: '2026-12-03', min: 2, max: 13, source: src } }), ['rain', 'cold', 'swing']);
// Snow code wins first place; daily rain % counts even without hourly rain.
assert.deepEqual(ids({ hourly: [{ time: '2026-12-05T10:00', temp: -2, code: 73 }], daily: { date: '2026-12-05', rain: 40, source: src } }), ['snow', 'rain', 'cold']);
// Summer: heat, gusts, UV; the limit keeps the most urgent.
const summer = { hourly: [{ time: '2027-07-01T13:00', temp: 34, windGust: 45, uvIndex: 9 }], daily: { date: '2027-07-01', min: 27, max: 34, source: src } };
assert.deepEqual(ids(summer), ['heat', 'wind', 'uv']);
assert.equal(weatherTips(summer, 2).length, 2);
assert.match(weatherTips(summer)[0].text, /34°/);

assert.equal(daysAhead('2026-12-03', '2026-12-03'), 0);
assert.equal(daysAhead('2026-12-02', '2026-12-03'), -1);
assert.equal(daysAhead('2027-01-01', '2026-12-31'), 1);
// Day 16 (15 days ahead) is the last forecast day, so a date opens 15 days before it.
assert.equal(forecastOpensOn('2026-12-20'), '2026-12-05');
assert.equal(daysAhead('2026-12-20', forecastOpensOn('2026-12-20')), 15);
const daylight = { sunrise: '2026-12-20T08:15', sunset: '2026-12-20T16:21' };
assert.equal(isWeatherNight('2026-12-20T08:00', daylight), true);
assert.equal(isWeatherNight(daylight.sunrise, daylight), false);
assert.equal(isWeatherNight(daylight.sunset, daylight), true);
const crossing = coordsForDay({ day: 1, date: '2026-12-20', region: '東京都', country: 'JP', timezone: 'JST', spots: [
  { time: '08:00', type: 'flight', name: 'HK', lat: 22.30, lon: 114.17, timezone: 'HKT' },
  { time: '09:00', type: 'other', name: '提醒：記得訂大阪酒店', lat: 34.69, lon: 135.50 },
] });
assert.deepEqual(crossing.map(item => [item.label, item.countryCode, item.timezone]),
  [['東京', 'JP', 'Asia/Tokyo'], ['香港', 'HK', 'Asia/Hong_Kong']], 'local city leads; no false 京都 or reminder waypoint');
assert.notEqual(weatherLocationKey(crossing[0]), weatherLocationKey({ ...crossing[0], origin: 'device-location' }));
const [ny, paris] = normalizeItinerary([
  { day: 1, date: '2026-12-20', region: 'New York', timezone: 'America/New_York', spots: [
    { time: '09:00', type: 'sightseeing', name: 'Central Park', lat: 40.78, lon: -73.97 },
  ] },
  { day: 2, date: '2026-12-21', region: 'Paris', timezone: 'Europe/Paris', spots: [
    { time: '09:00', type: 'sightseeing', name: 'Disneyland Paris' },
  ] },
], 'fixture');
assert.deepEqual([ny.spots[0].lat, ny.spots[0].lon, coordsForDay(ny)[0].countryCode], [40.78, -73.97, 'US']);
assert.equal(coordsForDay(paris)[0].missing, true, 'a city lookup is needed instead of a Hong Kong place with a matching name');
console.log('weather tips ok');
