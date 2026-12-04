import assert from 'node:assert/strict';
import { weatherTips } from '../src/lib/weather/tips';
import { daysAhead, forecastOpensOn } from '../src/lib/weather/outlook';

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
console.log('weather tips ok');
