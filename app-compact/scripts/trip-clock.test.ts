import assert from 'node:assert/strict';
import { firstInstant, normalizeZone, todayYmd, travelZone, zoneClock } from '../../contracts/trip-clock';
import { receiptDateFromText, resolveRelativeYmd } from '../../contracts/receipt-date';
import { defaultFilters, indexHistory, selectHistory } from '../../contracts/ledger-history';
import { todayForReceipts } from '../src/lib/domain';
import { DEFAULT_STATE } from '../src/lib/constants';

const capture = Date.parse('2026-12-29T21:24:30Z');
for (const [alias, zone] of [
  [' est ', 'America/New_York'], ['PDT', 'America/Los_Angeles'], ['GMT', 'UTC'],
  ['CST-US', 'America/Chicago'], ['cst', 'Asia/Shanghai'], ['NZST', 'Pacific/Auckland'],
  ['JST', 'Asia/Tokyo'], ['KST', 'Asia/Seoul'], ['SGT', 'Asia/Singapore'],
  ['WIB', 'Asia/Jakarta'], ['hkt', 'Asia/Hong_Kong'], ['IST', 'Asia/Kolkata'],
]) assert.equal(normalizeZone(alias), zone);
assert.equal(normalizeZone('__proto__'), '__proto__');
assert.equal(travelZone('unknown/broken', 'JST'), 'Asia/Tokyo');
assert.equal(travelZone(null, '__proto__', {}), 'Asia/Hong_Kong');
assert.equal(zoneClock('invalid', capture), null);
assert.equal(zoneClock('UTC', Infinity), null);
assert.equal(zoneClock('UTC', Number.MAX_SAFE_INTEGER), null);
assert.equal(todayYmd('America/New_York', capture), '2026-12-29');
assert.equal(todayYmd('Asia/Hong_Kong', capture), '2026-12-30');
assert.equal(todayYmd('Pacific/Kiritimati', Date.parse('2027-12-31T10:00:00Z')), '2028-01-01');
assert.equal(zoneClock('Asia/Kathmandu', Date.parse('2028-02-28T18:15:00Z'))?.minutes, 0);
assert.equal(zoneClock('UTC', Date.parse('2028-02-28T00:00:01Z'))?.seconds, 1);
assert.equal(zoneClock('GMT', Date.parse('2027-06-10T22:17:00Z'))?.minutes, 22 * 60 + 17);
assert.equal(firstInstant('EST', Date.UTC(2026, 2, 8, 2, 30)), undefined);
assert.equal(firstInstant('EST', Date.UTC(2026, 10, 1, 1, 30)), Date.parse('2026-11-01T05:30:00Z'));
assert.equal(firstInstant('Asia/Kathmandu', Date.UTC(2026, 0, 1)), Date.parse('2025-12-31T18:15:00Z'));

const first = '2026-12-29', range = { start: first, end: '2027-01-02' };
for (const [source, day] of [
  ['聽日搭車', '2026-12-30'], ['昨日午餐', '2026-12-28'], ['今日早餐', first],
  ['收到 ２０２８年２月２９日 預訂', '2028-02-29'], ['今日收到 2026/02/29 訂單', ''],
  ['1月2日機票', '2027-01-02'], ['31/12 午餐', '2026-12-31'], ['1/15 hotel', ''],
  ['早餐 HKD 600', ''], ['12/31', '2026-12-31'], ['今日收到 2027-01-01 車票', '2027-01-01'],
  ['1/2 午餐', '2027-01-02'],
]) assert.equal(receiptDateFromText(source, first, range), day, source);
assert.equal(receiptDateFromText('1/15 hotel', first), '2026-01-15');
assert.equal(receiptDateFromText('1/2', first, { start: '2027-01-01', end: '2027-02-10' }), '');
assert.equal(resolveRelativeYmd('聽日', '2028-02-28'), '2028-02-29');
assert.equal(resolveRelativeYmd('聽日', 'not-a-date'), '');

const oldNow = Date.now;
try {
  Date.now = () => capture;
  const trip = { ...DEFAULT_STATE.trips[0], id: 'clock', timezones: ['EDT'] };
  assert.equal(todayForReceipts({ ...DEFAULT_STATE, activeTripId: trip.id, trips: [trip] }), first);
} finally {
  Date.now = oldNow;
}

const order = (rows: Array<{ id: string; createdAt?: number; time?: string }>, date = first) => {
  const indexed = indexHistory(rows.map(r => ({ ...r, total: 1, store: r.id, currency: 'HKD', date })), { rate: 20 },
    'HKD', [], [], [], undefined, { timezones: ['JST'], itinerary: [{ date, timezone: 'America/New_York' }] });
  const selected = selectHistory(indexed, '', 'all', defaultFilters);
  return selected.groups[0].rows.map(entry => entry.row.id);
};
assert.deepEqual(order([
  { id: 'am', createdAt: Date.parse('2026-12-29T15:33:22Z') },
  { id: 'noon', createdAt: Date.parse('2026-12-29T22:00:00Z'), time: '12:30' },
  { id: 'pm', createdAt: capture }, { id: 'unknown', createdAt: Date.parse('2026-12-31T00:00:00Z') },
]), ['pm', 'noon', 'am', 'unknown']);
assert.deepEqual(order([
  { id: 'first', createdAt: Date.parse('2026-11-01T05:50:00Z') },
  { id: 'second', createdAt: Date.parse('2026-11-01T06:05:00Z') },
  { id: 'printed', time: '1:30' },
], '2026-11-01'), ['second', 'first', 'printed']);
console.log('Trip clocks: device-independent date, history, daylight saving, local text and leap-year checks passed');
