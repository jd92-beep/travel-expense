import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { STYLE_THEME_KEYS, TRIP_THEME_KEYS } from '../src/domain/trip/context';
import { activeTrip, migrateAppState, normalizeItinerary, stampReceiptForTrip, switchTrip } from '../src/domain/trip/normalize';
import { AI_MODELS, DEFAULT_STATE, MAX_SYNC_RETRY_ATTEMPTS } from '../src/lib/constants';
import { collectLocalDayHeaders, extractLocalDaySpots, resolveRelativeYmd, coerceModelJson, modelAttemptsForKind, parseNewTripParagraph } from '../src/lib/ai';
import { amountToHkd, currencyPrefix, formatCurrencyAmount, appRatePatchFromSnapshot, fetchLiveCurrencySnapshot, hkdToCurrency, SUPPORTED_CURRENCIES } from '../src/lib/currency';
import { computeSettlements, csvCell, dailyBudgetAmount, getTripPhase, canBePrivateReceipt, swapItineraryDays, getReceiptHkdAmount, getReceiptTripAmount, getItinerary, sharePercents } from '../src/lib/domain';
import { enqueueChange, restoreJournal, settleChange } from '../src/lib/changeJournal';
import { calendarInstant, calendarTime, itineraryCalendar, reconcileChecklist, routeDirections } from '../src/lib/journeyTools';
import { spotDuration, timetableLayout } from '../src/lib/plannerLayout';
import { fixedRatePatch } from '../src/lib/rateMode';
import { canonicalReceiptKey, canonicalTombstoneWins, mergeCanonicalReceiptTombstones } from '../src/lib/receiptTombstones';
import { mergePulledReceipts, mergePulledTrips } from '../src/lib/syncMerge';
import { createScopedPersistence, safeInitialState, sanitizePublicDemoState } from '../src/lib/scopedPersistence';
import { currentBrokerSession, testAiModel } from '../src/lib/credentialBroker';
import { mock } from 'node:test';
import { aiSessionScope } from '../../contracts/personal-ai';
import { getSupabaseClient, currentSupabaseAccessToken, buildAppSettings, rowToSettings, inviteLinkForToken } from '../src/lib/supabase';
import { saveReceiptRepairIntent, takeReceiptRepairIntent } from '../src/lib/repairIntent';
import { drainSharedTripOutbox, type MirrorJob } from '../src/lib/sharedTripNotionOutbox';
import { needsTranslation, splitInlineTranslation } from '../src/lib/storeTranslation';
import { estimatePhotoBytes, receiptPhotoNeedsSync } from '../src/lib/receiptHealth';
import { getEffectsTier, shouldDisableHeavyEffects } from '../src/lib/performance';
import { exportFilename, portableTripBackup } from '../src/lib/tripExport';
import { parseItemsText, serializeLineItems } from '../src/lib/receiptItems';
import { coordinateNumber } from '../src/lib/geo';
import { parseHourlyForecast } from '../src/lib/weather/providers';
import { coordsForDay, weatherReportKey } from '../src/lib/weather';
import { buildBackupImportPreview } from '../src/tabs/settings/backup';
import type { AppState, ItinerarySpot, Receipt, ReceiptLineItem, TripProfile } from '../src/lib/types';

// Each (name, seed, case) has a private PRNG stream. A later test or a changed
// iteration count cannot move another property's failing input.
const seed = process.env.PROPERTY_SEED ?? 'compact-2026-12-01';
const runs = Number(process.env.PROPERTY_RUNS ?? 100);
assert.ok(Number.isSafeInteger(runs) && runs > 0 && runs <= 10000, 'PROPERTY_RUNS must be 1..10000');
class Samples {
  constructor(private state: number) {}
  int(min: number, max: number): number {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return min + Math.floor((this.state / 2 ** 32) * (max - min + 1));
  }
  pick<T>(items: readonly T[]): T { return items[this.int(0, items.length - 1)]; }
  list<T>(length: number, make: (index: number) => T): T[] { return Array.from({ length }, (_, i) => make(i)); }
}
let passed = 0;
let properties = 0;
async function property(name: string, check: (s: Samples) => void | Promise<void>) {
  properties++;
  for (let index = 0; index < runs; index++) {
    const initial = createHash('sha256').update(JSON.stringify([name, seed, index])).digest().readUInt32LE();
    try { await check(new Samples(initial)); }
    catch (cause) { throw new Error(`${name} failed at case ${index + 1}; replay with PROPERTY_SEED=${seed} PROPERTY_RUNS=${index + 1}`, { cause }); }
    passed++;
  }
}
function pad(n: number) { return String(n).padStart(2, '0'); }
function hour(n: number) { return `${pad(Math.floor(n / 60))}:${pad(n % 60)}`; }
function date(day: number) { return `2026-10-${pad(day)}`; }
function trip(id: string, override: Partial<TripProfile> = {}): TripProfile {
  return { ...DEFAULT_STATE.trips![0], id, name: id, startDate: date(1), endDate: date(7), homeCurrency: 'HKD',
    currencies: ['JPY'], timezones: ['Asia/Tokyo'], active: true, itinerary: [], createdAt: 1, updatedAt: 1, ...override };
}
function state(...trips: TripProfile[]): AppState {
  return { ...DEFAULT_STATE, trips, tripName: trips[0].name, activeTripId: trips[0].id, tripCurrency: 'JPY',
    tripDateRange: {start: trips[0].startDate, end: trips[0].endDate}, receipts: [], rateTable: {}, rate: 20 };
}
function row(id: string, tripId: string, patch: Partial<Receipt> = {}): Receipt {
  return { id, tripId, store: id, category: 'food', payment: 'cash', date: date(1), total: 10, currency: 'JPY',
    createdAt: 1, updatedAt: 1, tripLinkSource: 'explicit', ...patch };
}
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

await property('older statistics include large items and newer explicit preferences survive repeated migration', s => {
  const version = s.pick([undefined, 1, 2, 3, 4]);
  const preference = s.pick([undefined, true, false]);
  const original = { ...state(trip('active')), budget: s.int(0, 100_000), schemaVersion: version, statsIncludeTransportLodging: preference };
  const expected = (version ?? 0) < 3 || preference !== false;
  const migrated = migrateAppState(original);
  assert.equal(migrated.statsIncludeTransportLodging, expected);
  assert.equal(migrateAppState(migrated).statsIncludeTransportLodging, expected);
});

await property('historical FX and independent fixed-rate edits', s => {
  const current = state(trip('active'));
  const code = s.pick(SUPPORTED_CURRENCIES);
  const numerator = code === 'HKD' ? 1 : s.int(1, 25000);
  const denominator = code === 'HKD' ? 1 : s.pick([10, 1000, 100000]);
  const rate = numerator / denominator;
  const cents = s.int(-100000, 100000);
  const amount = cents / 100;
  const edited = { ...current, ...fixedRatePatch(current, code, rate) };
  assert.equal(edited.rate, code === 'JPY' ? rate : current.rate);
  const receipt = row('r', 'active', { currency: code.toLowerCase(), total: amount, exchangeRate: rate, exchangeRatePinned: true });
  const roundedCents = Math.floor((2 * Math.abs(cents) * denominator + numerator) / (2 * numerator));
  const expected = roundedCents ? Math.sign(cents) * roundedCents / 100 : 0;
  assert.equal(getReceiptHkdAmount(receipt, current), expected);
  assert.equal(stampReceiptForTrip(edited, receipt).hkdAmount, expected);
  assert.equal(getReceiptTripAmount(receipt, edited, code), amount);
  assert.ok(Math.abs(hkdToCurrency(amountToHkd(amount, code, edited), code, edited) - amount) < 1e-8);
});

await property('weighted settlements conserve expenses and ignore other trips', s => {
  const current = state(trip('home'), trip('away'));
  current.persons = s.list(s.int(2, 9), i => ({ ...DEFAULT_STATE.persons[0], id: `p${i}`, name: `P${i}` }));
  const ids = current.persons.map(p => p.id);
  current.shareRatios = Object.fromEntries(ids.filter(() => s.int(0, 2) > 0).map(id => [id, s.int(0, 10)]));
  const percentages = sharePercents(ids, current.shareRatios);
  assert.equal(sum(percentages), 100);
  assert.ok(percentages.every(n => Number.isInteger(n) && n >= 0));
  const shared = s.list(s.int(1, 18), i => row(`r${i}`, 'home', { total: s.int(-2000, 10000), personId: s.pick(ids), splitMode: 'shared' }));
  current.receipts = shared;
  const balance = computeSettlements(current);
  assert.equal(balance.sharedTotal, sum(shared.map(r => r.total)));
  const remaining = new Map(balance.balances.map(p => [p.id, p.balance]));
  for (const transfer of balance.transfers) {
    assert.ok(Number.isInteger(transfer.amount) && transfer.amount > 0);
    remaining.set(transfer.from.id, remaining.get(transfer.from.id)! + transfer.amount);
    remaining.set(transfer.to.id, remaining.get(transfer.to.id)! - transfer.amount);
  }
  assert.ok([...remaining.values()].every(n => n === 0));
  current.receipts = [...shared, ...shared.map(r => ({ ...r, id: r.id + 'x', tripId: 'away', total: 1000000 }))];
  assert.deepEqual(computeSettlements(current), balance);
});

await property('explicit receipt identity survives overlapping and archived trips', s => {
  const id = s.pick(['trip_default', 'default', `trip-${s.int(1, 999)}`]);
  const target = trip(id, { archived: !!s.int(0, 1), budget: undefined });
  const current = state(trip('other', { budget: s.int(1, 10000) }), target);
  const receipt = row('r', id, { date: date(s.int(1, 27)) });
  assert.equal(stampReceiptForTrip(current, receipt).tripId, id);
  target.archived = false;
  assert.equal(switchTrip(current, id)?.budget, 0);
});

await property('journal retry classification and stale acknowledgement', s => {
  const sourceId = `source-${s.int(0, 99999)}`;
  const change = { type: 'receipt', op: 'update', entityId: 'r', payload: { sourceId, updatedAt: 1 } } as const;
  const first = enqueueChange([], change);
  const latest = enqueueChange(first, { ...change, payload: { updatedAt: s.int(2, 100000) } });
  const stale = { kind: s.pick(['syncing', 'succeeded'] as const), expectedUpdatedAt: first[0].updatedAt };
  assert.deepEqual(settleChange(latest, first[0].id, stale).queue, latest);
  const deletion = enqueueChange(latest, { type: 'delete-receipt', op: 'delete', entityId: 'r' });
  assert.equal(deletion.length, 1);
  assert.equal(deletion[0].payload?.sourceId, sourceId);
  const [error, transient] = s.pick([['Failed to fetch', true], ['503 service unavailable', true], ['40001 version conflict', false], ['42501 permission denied', false]] as const);
  const attempts = s.int(0, MAX_SYNC_RETRY_ATTEMPTS + 3);
  const restored = restoreJournal([{ ...first[0], status: 'error', error, attempts }]);
  const retry = transient && attempts < MAX_SYNC_RETRY_ATTEMPTS;
  assert.equal(restored.queue[0].status, retry ? 'queued' : 'error');
  assert.equal(restored.queue[0].attempts, attempts);
  assert.equal(restored.queue[0].error, retry ? undefined : error);
  assert.deepEqual(restoreJournal(restored.queue), restored);
});

await property('receipt tombstones are trip scoped and revision ordered', s => {
  const id = `item-${s.int(1, 999)}`;
  const removed = { tripId: 'a', sourceId: id, supabaseId: 'remote-a', syncRevision: s.int(1, 100) };
  const older = { ...removed, syncRevision: removed.syncRevision - s.int(1, removed.syncRevision) };
  const rows = s.pick([[removed, older], [older, removed]]);
  const stored = mergeCanonicalReceiptTombstones({}, [], rows);
  const ref = { tripId: 'a', sourceId: s.pick([id, 'a::' + id]), syncRevision: s.int(0, 101) };
  const wins = ref.syncRevision <= removed.syncRevision;
  assert.equal(stored[canonicalReceiptKey(ref)].syncRevision, removed.syncRevision);
  assert.equal(canonicalTombstoneWins(stored, ref), wins);
  assert.equal(canonicalTombstoneWins(stored, { ...ref, tripId: 'b', sourceId: id }), false);
  assert.equal(Boolean(mergeCanonicalReceiptTombstones(stored, [ref], [])[canonicalReceiptKey(ref)]), wins);
});

await property('cloud and mirror merge preserve links, latest content and trip identity', s => {
  const current = state(trip('a'), trip('b'));
  const sourceId = `store-${s.int(0, 9999)}`;
  const localTime = s.int(2, 20), remoteTime = s.int(1, 25);
  const local = row('local', 'a', { sourceId, supabaseId: 'cloud-a', updatedAt: localTime, store: 'local' });
  current.receipts = [local];
  const remote = row('remote', 'a', { sourceId, notionPageId: 'mirror-a', updatedAt: remoteTime, store: 'remote' });
  const foreign = row('foreign', 'b', { sourceId, updatedAt: remoteTime, store: 'foreign' });
  const merged = mergePulledReceipts(current, s.pick([[remote, foreign], [foreign, remote]]));
  assert.equal(merged.length, 2);
  const own = merged.find(r => r.tripId === 'a')!;
  assert.equal(own.id, 'local');
  assert.equal(own.supabaseId, 'cloud-a');
  assert.equal(own.notionPageId, 'mirror-a');
  assert.equal(own.store, remoteTime > localTime ? 'remote' : 'local');
  assert.equal(merged.find(r => r.tripId === 'b')?.store, 'foreign');
});

await property('partial itinerary pulls preserve absent days and authoritative clears', s => {
  const count = s.int(2, 14);
  const days = s.list(count, i => ({ date: date(i + 1), day: i + 1, region: 'HK', spots: [{name: 'stop-' + i, time: '', type: 'food' as const}] }));
  const version = s.int(2, 30);
  const local = trip('local', { endDate: date(count), itinerary: days, itineraryVersion: version, updatedAt: 100 });
  const clear = new Set(days.filter(() => s.int(0, 1)).map(d => d.date));
  const remote = { ...local, updatedAt: 10, itineraryVersion: version + 1, itinerary: days.filter(d => clear.has(d.date)).map(d => ({ ...d, spots: [] })) };
  const merged = mergePulledTrips(state(local), [remote]).trips[0];
  assert.deepEqual(merged.itinerary.map(d => d.date), days.map(d => d.date));
  for (const [i, day] of merged.itinerary.entries()) assert.deepEqual(day.spots.map(p => p.name), clear.has(day.date) ? [] : ['stop-' + i]);
});

await property('account snapshots choose newest settings independently of receipts', async s => {
  const a = trip('a'), b = trip('b');
  const settingsTime = s.int(20, 10000), lateReceiptTime = settingsTime + s.int(1, 300);
  const latest = { ...state(b, a), settingsUpdatedAt: settingsTime, autoSync: false };
  const older = { ...state(a, b), settingsUpdatedAt: settingsTime - s.int(1, 19), autoSync: true, receipts: [row('local-edit', 'a', { updatedAt: lateReceiptTime })] };
  const [one, two] = s.pick([[latest, older], [older, latest]]);
  const adapter = (snapshot: AppState) => ({ async load() { return snapshot; }, async save() {} });
  const hydrated = await createScopedPersistence(adapter(one), adapter(two)).hydrateScope('local', null);
  assert.equal(hydrated.activeTripId, b.id);
  assert.equal(hydrated.autoSync, false);
  assert.equal(hydrated.receipts.find(r => r.id === 'local-edit')?.updatedAt, lateReceiptTime);
});

await property('portable backup scopes rows and restores signed amounts without foreign identity', s => {
  const selected = trip('a'), foreign = trip('b');
  const current = state(selected, foreign);
  const own = s.list(s.int(1, 8), i => row('r' + i, 'a', { total: s.int(-100000, 100000) / 100, supabaseId: 'cloud' + i, ownerId: 'owner' }));
  current.receipts = [...own, row('foreign', 'b')];
  current.peopleByTripId = { a: [], b: [] };
  const exported = portableTripBackup(current);
  assert.deepEqual(exported.trips?.map(t => t.id), ['a']);
  assert.deepEqual(exported.receipts?.map(r => r.id), own.map(r => r.id));
  assert.deepEqual(Object.keys(exported.peopleByTripId ?? {}), ['a']);
  const changed = { ...exported, activeTripId: 'retired', receipts: exported.receipts!.map(r => ({ ...r, tripId: 'retired', tripDayId: 'old-day', tripVersion: 100 })) };
  const restored = buildBackupImportPreview('fixture.json', changed, state(foreign), foreign);
  assert.equal(restored.nextActiveTripId, 'a');
  assert.deepEqual(restored.receipts.map(r => r.total), own.map(r => r.total));
  for (const r of restored.receipts) {
    assert.equal(r.tripId, 'a');
    for (const key of ['ownerId', 'supabaseId', 'tripDayId', 'tripVersion'] as const) assert.equal(r[key], undefined);
  }
});

await property('legacy receipt items survive every supported ISO and symbol round trip', s => {
  const items = s.list(s.int(1, 6), i => ({ id: 'i' + i, desc: s.pick(['午餐', 'Cafe: azul', '💼', '🚃', 'North Gate']),
    qty: s.pick([undefined, s.int(2, 20)]), amount: s.int(0, 10000000) / 100 }));
  const visible = (list: ReceiptLineItem[]) => list.map(({desc, qty, amount}) => ({desc, qty, amount}));
  // The full currency catalog is finite, so each generated item list exercises
  // both the OCR and editor notations for every currency, including uncommon ones.
  for (const code of SUPPORTED_CURRENCIES) for (const prefix of [code + ' ', currencyPrefix(code)]) {
    const text = serializeLineItems(items, prefix);
    assert.deepEqual(visible(parseItemsText(text)), visible(items), code);
  }
});

await property('trip parser retains day dates, distinct places and local clocks', s => {
  const n = s.int(1, 10), start = s.int(1, 15), style = s.int(0, 2);
  const dates = s.list(n, i => date(start + i));
  const text = dates.map((d, i) => [`Day ${i + 1} ${d}`, `D${i + 1}: ${d}`, d][style]).join('\n');
  assert.deepEqual(collectLocalDayHeaders(text, '2026').map(d => d.date), dates);
  const hour12 = s.int(1, 12), minute = s.int(0, 59), pm = !!s.int(0, 1);
  const time = `${hour12}:${pad(minute)}${pm ? 'pm' : 'am'}`;
  const places = ['公園', '博物館'];
  const extracted = extractLocalDaySpots([...places, places[0]].map(place => time + ' ' + place).join('\n'));
  assert.deepEqual(extracted.map(p => p.name), places);
  assert.ok(extracted.every(p => p.time === hour((hour12 % 12 + (pm ? 12 : 0)) * 60 + minute)));
});

await property('selected AI routing obeys each model capability', s => {
  const kind = s.pick(['scan', 'voice', 'email', 'trip'] as const);
  const chosen = s.pick(AI_MODELS);
  assert.ok(!AI_MODELS.some(model => String(model.id) === 'volcano/auto'));
  const field = { scan: 'scanModel', voice: 'voiceModel', email: 'emailModel', trip: 'tripUpdateModel' }[kind];
  const attempts = () => modelAttemptsForKind({ ...DEFAULT_STATE, [field]: chosen.id }, kind);
  if (chosen.tasks.includes(kind === 'trip' ? 'trip-update' : kind)) assert.deepEqual(attempts().map(a => a.label), [chosen.id]);
  else assert.throws(attempts);
});

await property('forecast gaps and geographic limits survive parsing', s => {
  const day = date(s.int(1, 21));
  const temperatures = s.list(24, () => s.pick([null, 0, s.int(-25, 40)]));
  const times = temperatures.map((_, i) => day + 'T' + hour(60 * i));
  const hourly = parseHourlyForecast({ hourly: { time: times, temperature_2m: temperatures } }, day);
  assert.deepEqual(hourly.map(h => [h.time, h.temp]), times.flatMap((t, i) => temperatures[i] === null ? [] : [[t, temperatures[i]]]));
  const limit = s.pick([90, 180]);
  const number = s.int(-2 * limit, 2 * limit);
  assert.equal(coordinateNumber(s.pick([number, String(number)]), limit), Math.abs(number) <= limit ? number : undefined);
  assert.equal(coordinateNumber(s.pick([null, undefined, false, ' ', '']), limit), undefined);
  const coord = { label: 'A', countryCode: 'HK', timezone: 'Asia/Hong_Kong', lat: 22 + s.int(1, 999) / 1000, lon: 114 };
  const key = weatherReportKey(coord, day);
  for (const patch of [{ lat: coord.lat + 0.001 }, { lon: 115 }, { countryCode: 'JP' }, { timezone: 'UTC' }]) {
    assert.notEqual(weatherReportKey({ ...coord, ...patch }, day), key);
  }
});

await property('CSV money stays signed and free text round-trips quoted', s => {
  const numeric = (s.int(-999999, 999999) / 100).toFixed(2);
  assert.equal(csvCell(numeric), '"' + numeric + '"');
  const prefix = s.pick(['', ' ', '\uFEFF', '\t']);
  const formula = prefix + s.pick(['=', '-', '@', '+']) + 'SUM("' + s.int(0, 999) + '",1)';
  const decoded = csvCell(formula).slice(1, -1).replace(/""/g, '"');
  assert.equal(decoded, "'" + formula);
  const text = '行，' + s.pick(['"', '\n', '🍜', ',']).repeat(s.int(1, 50));
  assert.equal(csvCell(text).slice(1, -1).replace(/""/g, '"'), text);
});

await property('planner assigns unique lanes to all overlapping timed spots', s => {
  const spots = s.list(s.int(1, 28), i => {
    const start = s.int(7 * 60, 12 * 60);
    return { name: 'Stop ' + i, type: 'food' as const, time: s.int(0, 5) ? hour(start) : '', timeEnd: hour(start + s.int(1, 160)) };
  });
  const layout = timetableLayout(spots);
  assert.equal(layout.blocks.length + layout.untimed.length, spots.length);
  assert.equal(new Set([...layout.blocks, ...layout.untimed].map(b => b.index)).size, spots.length);
  for (let i = 0; i < layout.blocks.length; i++) {
    const left = layout.blocks[i];
    assert.ok(left.lane >= 0 && left.lane < left.lanes);
    for (const right of layout.blocks.slice(i + 1)) {
      if (right.start < left.displayEnd) assert.notEqual(left.lane, right.lane);
    }
  }
});

await property('calendar preserves overnight elapsed time, timezone aliases and UTF-8 line bounds', s => {
  const start = s.int(20 * 60, 24 * 60 - 1), duration = s.int(1, 480);
  const day = { day: 1, date: date(s.int(1, 21)), region: 'Tokyo', timezone: 'JST' };
  const spot: ItinerarySpot = { name: s.pick(['香港', '🍛', '東京,駅']).repeat(s.int(1, 100)), type: 'food',
    time: hour(start), timeEnd: hour((start + duration) % 1440) };
  assert.equal(spotDuration(spot, day), duration);
  const clock = calendarTime(day.date, spot.time)!;
  assert.equal(calendarInstant(clock, 'JST'), calendarInstant(clock, 'Asia/Tokyo'));
  const document = itineraryCalendar('備忘', [{ ...day, spots: [spot] }], new Date(0));
  assert.ok(document.split('\r\n').every(line => Buffer.byteLength(line) <= 75));
  assert.ok(document.replace(/\r\n /g, '').includes('SUMMARY:' + spot.name.replace(/,/g, '\\,')));
});

await property('budget divisor uses the itinerary or inclusive dates and respects the trip phase', s => {
  const start = s.int(2, 15), count = s.int(1, 10);
  const current = state(trip('a', { startDate: date(start), endDate: date(start + count - 1) }));
  current.budget = s.int(0, 999999);
  const days = s.list(s.int(0, 15), i => ({ day: i + 1, date: date(i + 1), spots: [], region: '' }));
  assert.equal(dailyBudgetAmount(current, days), Math.round(current.budget / (days.length || count)));
  const selected = s.int(start - 1, start + count);
  assert.equal(getTripPhase(current, date(selected)), selected < start ? 'prep' : selected >= start + count ? 'post' : 'trip');
});

await property('swapping two days twice restores all stops and leaves dates fixed', s => {
  const n = s.int(2, 17);
  const days = s.list(n, i => ({ day: i + 1, date: date(i + 1), region: 'Place ' + i,
    spots: s.list(s.int(0, 5), j => ({ name: 'Stop ' + i + '-' + j, type: 'food' as const, time: hour(s.int(1, 1439)) })) }));
  const a = s.int(0, n - 1), b = (a + s.int(1, n - 1)) % n;
  const moved = swapItineraryDays(days, days[a].date, days[b].date);
  assert.deepEqual(moved.map(d => d.date), days.map(d => d.date));
  assert.deepEqual(moved[a].spots, days[b].spots);
  const back = swapItineraryDays(moved, days[a].date, days[b].date);
  assert.deepEqual(back.map(d => [d.region, d.spots]), days.map(d => [d.region, d.spots]));
});

await property('relative purchase dates resolve across months, leap days and years', s => {
  const now = Date.UTC(s.int(2020, 2035), s.int(0, 11), s.int(1, 31));
  const [expression, shift] = s.pick([['昨日', -1], ['今日', 0], ['聽日', 1], ['後天', 2], ['大後天', 3]] as const);
  const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);
  assert.equal(resolveRelativeYmd('我' + expression + '買咖啡', ymd(now)), ymd(now + shift * 86400000));
});

await property('model JSON repair preserves quoted punctuation and Unicode', s => {
  const store = s.pick(['買一送一', 'Cafe "A"', 'tea, coffee', 'close },', '旅行 🍜']).repeat(s.int(1, 5));
  const receipt = { store, total: s.int(0, 99999) / 100 };
  const json = JSON.stringify(receipt);
  const wrapper = s.pick([json, '```json\n' + json + '\n```', json.slice(0, -1) + ',}']);
  assert.deepEqual(coerceModelJson(wrapper), receipt);
});

await property('private receipts cannot shift another traveller balance', s => {
  const personId = 'p-' + s.int(0, 1000);
  const beneficiaryId = s.pick([undefined, personId, personId + '-other']);
  const splitMode = s.pick(['shared', 'private'] as const);
  const bill = { personId, beneficiaryId, splitMode };
  assert.equal(canBePrivateReceipt(bill), splitMode === 'private' && (!beneficiaryId || personId === beneficiaryId));
});

await property('theme and selected account preferences round-trip through cloud settings', s => {
  const theme = s.pick(['auto', ...STYLE_THEME_KEYS, ...TRIP_THEME_KEYS] as const);
  const request = { ...state(trip('a')), themePreference: theme, autoSync: !!s.int(0, 1),
    settingsUpdatedAt: s.int(10, 5000000), budget: s.int(0, 500000), aiTranslationLanguage: s.pick(['en', 'yue-HK', 'ja'] as const) };
  const wire = buildAppSettings(request);
  const back = rowToSettings({ app_settings: wire } as Parameters<typeof rowToSettings>[0])!;
  for (const key of ['themePreference', 'autoSync', 'budget', 'settingsUpdatedAt', 'aiTranslationLanguage'] as const) assert.equal(back[key], request[key]);
});

await property('map routes retain order and enforce waypoint and URL limits', s => {
  const n = s.int(0, 7);
  const long = !!s.int(0, 1);
  const places = s.list(n, i => `${i} ` + '龍'.repeat(long ? s.int(210, 245) : s.int(1, 10)));
  const url = routeDirections(places.map(name => ({ name, time: '', type: 'food' })));
  if (!n || n > 5) { assert.equal(url, null); return; }
  if (!long) assert.ok(url);
  if (url) {
    assert.ok(url.length <= 2048);
    const params = new URL(url).searchParams;
    if (n === 1) assert.equal(params.get('query'), places[0]);
    else {
      assert.equal(params.get('origin'), places[0]);
      assert.equal(params.get('destination'), places[n - 1]);
      assert.deepEqual(params.get('waypoints')?.split('|') ?? [], places.slice(1, -1));
    }
  }
});

await property('checklist reload preserves completion, deletions and Unicode-equivalent suggestions', s => {
  const word = 'Equipment' + s.int(0, 99999);
  const extra = { label: word, note: '旅行用品', suggested: true };
  const first = reconcileChecklist(null, [extra]);
  const edited = first.items.filter(() => !!s.int(0, 1)).map(item => ({ ...item, done: !!s.int(0, 1) }));
  const fullwidth = Array.from(word.toUpperCase(), ch => String.fromCharCode(ch.charCodeAt(0) + 0xFEE0)).join('');
  const again = reconcileChecklist({ version: 1, items: edited, seen: first.seen }, [{ ...extra, label: ' ' + fullwidth + ' ' }, extra]);
  assert.deepEqual(again.items, edited);
});

await property('public account snapshots discard all demo trip references', s => {
  const demoId = DEFAULT_STATE.activeTripId!;
  const mine = trip('mine-' + s.int(1, 10000));
  const current = state(trip(demoId), mine);
  current.peopleByTripId = { [demoId]: [], [mine.id]: [] };
  current.shareRatiosByTripId = { [demoId]: {}, [mine.id]: {} };
  current.receipts = s.list(s.int(1, 20), i => row('r' + i, s.pick([demoId, mine.id])));
  const clean = sanitizePublicDemoState(current, 'supabase:fixture', 'traveller@example.invalid');
  assert.equal(clean.activeTripId, mine.id);
  assert.deepEqual(clean.trips!.map(t => t.id), [mine.id]);
  assert.deepEqual(clean.receipts, current.receipts.filter(r => r.tripId === mine.id));
  assert.deepEqual(Object.keys(clean.peopleByTripId!), [mine.id]);
  assert.deepEqual(Object.keys(clean.shareRatiosByTripId!), [mine.id]);
});

await property('empty account and legacy trip snapshots keep their distinct meaning', s => {
  const id = 'legacy-' + s.int(0, 100000);
  const old = { activeTripId: id, tripName: id, tripDateRange: { start: date(2), end: date(3) }, budget: s.int(1, 5000), receipts: [row('old-r', id)] };
  const legacy = migrateAppState(old);
  assert.equal(activeTrip(legacy).id, id);
  assert.equal(activeTrip(legacy).budget, old.budget);
  assert.equal(legacy.receipts[0].tripId, id);
  const noLegacyId = migrateAppState({ ...old, trips: [], activeTripId: '' });
  assert.equal(activeTrip(noLegacyId).name, old.tripName);
  assert.equal(activeTrip(noLegacyId).budget, old.budget);
  const empty = sanitizePublicDemoState({ ...DEFAULT_STATE, budget: old.budget }, 'supabase:' + id, 'traveller@example.invalid');
  for (let next = empty, i = 0; i < 3; i++, next = migrateAppState(next)) {
    assert.deepEqual(next.trips, []);
    assert.deepEqual(getItinerary(next), []);
    assert.equal(next.budget, 0);
    assert.equal(activeTrip(next).id, '');
    assert.equal(activeTrip(next).name, '尚未建立旅程');
  }
});

await property('export names remain bounded single path components for Unicode trip names', s => {
  const name = s.list(s.int(0, 80), () => s.pick(['大阪', 'Zug', 'é', '🧳', '／', '/', '\\', '.', '#', '<', ':', '?', ' '])).join('');
  const filename = exportFilename(name);
  assert.ok(filename.length >= 1 && filename.length <= 70);
  assert.ok(!/^[.-]|[<>:"/\\|?*]/.test(filename));
  assert.equal(exportFilename(name.normalize('NFKC')), filename);
});

await property('Notion outbox applies distinct claimed work once and isolates the trip backend', async s => {
  const trips = s.list(s.int(1, 4), i => trip('local-' + i, { supabaseId: 'cloud-' + i }));
  const backends = new Map(trips.map(t => [t.supabaseId!, 'db-' + t.id]));
  const byCloud = new Map(trips.map(t => [t.supabaseId!, t.id]));
  const jobs: MirrorJob[] = s.list(s.int(1, 7), i => ({ id: 'job-' + i, tripId: s.pick(trips).supabaseId!,
    receiptId: 'r' + i, operation: s.pick(['update', 'delete']), payload: {} }));
  const privateIds = new Set(jobs.filter(j => j.operation === 'update' && s.int(0, 1)).map(j => j.receiptId));
  const delivered: string[] = [], succeeded: string[] = [], failed: string[] = [];
  function accept(target: AppState, r: Receipt) {
    const job = jobs.find(j => j.receiptId === r.id)!;
    assert.equal(r.tripId, byCloud.get(job.tripId));
    assert.equal(target.activeTripId, r.tripId);
    assert.equal(target.notionDb, backends.get(job.tripId));
    delivered.push(job.id);
  }
  const result = await drainSharedTripOutbox({ state: state(...trips), tripIds: [...byCloud.keys()], workerId: 'fixture' }, {
    supabase: {
      async listBackends() { return backends; },
      async claim() { return [...jobs, ...jobs.slice(0, s.int(0, jobs.length))]; },
      async loadReceipt(j) { return row(j.receiptId, byCloud.get(j.tripId)!, { visibility: privateIds.has(j.receiptId) ? 'private' : 'trip' }); },
      async loadPhoto() { return null; },
      markPhotoMirrored() { assert.fail('fixture has no photos'); },
      async finish(id, outcome) { (outcome === 'succeeded' ? succeeded : failed).push(id); },
    },
    notion: { async upsert(t, r) { accept(t, r); }, async archive(t, r) { accept(t, r); } },
  });
  const visible = jobs.filter(j => !privateIds.has(j.receiptId)).map(j => j.id);
  assert.deepEqual(delivered, visible);
  assert.deepEqual(succeeded, visible);
  assert.equal(failed.length, privateIds.size);
  assert.deepEqual(result, { processed: visible.length, failed: privateIds.size });
});

await property('ISO currency minor units and the full live-rate snapshot survive formatting and storage', s => {
  const amount = s.int(-999999, 999999) / 100;
  const rates = Object.fromEntries(SUPPORTED_CURRENCIES.map(code => [code, code === 'HKD' ? 1 : s.int(1, 99999) / 1000]));
  const patch = appRatePatchFromSnapshot({ base: 'HKD', rates, source: 'fixture', fetchedAt: 100 });
  for (const code of SUPPORTED_CURRENCIES) {
    const numeric = new Intl.NumberFormat('en-US', { style: 'currency', currency: code, currencyDisplay: 'code' })
      .formatToParts(amount).filter(p => p.type !== 'currency' && p.type !== 'literal').map(p => p.value).join('');
    assert.equal(formatCurrencyAmount(amount, code.toLowerCase()), currencyPrefix(code).trimEnd() + ' ' + numeric);
    assert.equal(patch.rateTable?.[code].perHkd, rates[code]);
  }
});

await property('trip migration preserves each itinerary currency and its active date range', s => {
  const trips = s.list(s.int(2, 7), i => {
    const code = s.pick(['JPY', 'CAD', 'EUR', 'TWD']);
    return trip('trip-' + i, { currencies: [code], startDate: date(i + 1), endDate: date(i + 1), active: false,
      itinerary: [{ day: 1, date: date(i + 1), region: 'City', spots: [] }] });
  });
  const active = s.pick(trips);
  const migrated = migrateAppState({ trips, activeTripId: active.id });
  assert.equal(migrated.activeTripId, active.id);
  assert.equal(migrated.tripName, active.name);
  assert.deepEqual(migrated.tripDateRange, { start: active.startDate, end: active.endDate });
  for (const t of migrated.trips!) assert.equal(t.itinerary[0].currency, trips.find(candidate => candidate.id === t.id)!.currencies[0]);
});

await property('known airport coordinates heal distant legacy data and respect destination country', s => {
  const points = [
    ['中部國際機場', 'Japan', 'JP', 34.8584, 136.8124],
    ['濟州機場', 'South Korea', 'KR', 33.5113, 126.4930],
  ] as const;
  const index = s.int(0, 1), [name, country, code, lat, lon] = points[index];
  const other = points[1 - index];
  const near = !!s.int(0, 1), perturbation = s.int(1, 20) / 1000;
  const oldLat = (near ? lat : other[3]) + perturbation, oldLon = near ? lon : other[4];
  const day = { day: 1, date: date(1), region: '', country, spots: [{ name, time: '10:00', type: 'flight' as const, lat: oldLat, lon: oldLon }] };
  const normalized = normalizeItinerary([day], 'travel')[0];
  assert.equal(normalized.spots[0].lat, near ? oldLat : lat);
  assert.equal(normalized.spots[0].lon, lon);
  assert.ok(coordsForDay(normalized).every(coord => coord.countryCode === code));
  const without = normalizeItinerary([{ ...day, spots: [{...day.spots[0], name: other[0], lat: undefined, lon: undefined}] }], 'travel')[0];
  assert.equal(without.spots[0].lat, undefined);
});

await property('photo queue distinguishes local bytes, signed URLs and existing upload links', s => {
  const bytes = Buffer.alloc(s.int(1, 4096), s.int(0, 255));
  const thumb = 'data:image/png;base64,' + bytes.toString('base64');
  assert.equal(estimatePhotoBytes(thumb), bytes.length);
  const r = row('photo', 'a', { photoThumb: thumb, syncStatus: 'queued' });
  assert.equal(receiptPhotoNeedsSync(r), true);
  const link = s.pick([{ supabasePhotoPath: 'fixture/photo' }, { _photoSyncedToSupabase: true },
    { notionFileUploadId: 'fixture-file' }, { _photoSyncedToNotion: true }]);
  assert.equal(receiptPhotoNeedsSync({ ...r, ...link }), false);
  assert.equal(receiptPhotoNeedsSync({ ...r, photoThumb: undefined, photoUrl: 'https://fixture.invalid/photo' }), false);
});

await property('already translated shop names retain their original spelling', s => {
  const original = s.pick(['café', 'お土産', '식당', 'ร้านอาหาร']).repeat(s.int(1, 5));
  const translation = '手信店' + s.int(0, 1000);
  const [open, close] = s.pick([['(', ')'], ['（', '）']]);
  assert.deepEqual(splitInlineTranslation(original + ' ' + open + translation + close), { original, translated: translation });
  assert.equal(needsTranslation('中文店名'), false);
});

const savedStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const savedWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const savedFetch = globalThis.fetch;
const originalWarn = console.warn;
const values = new Map<string, string>();
try {
  await property('invites and auth share the deployed Compact root across entry paths', s => {
    const base = s.pick(['/travel-expense/compact/', '/preview/compact/', '/compact/', '/travel-expense/', '/']);
    const route = s.pick(['', 'index.html', 'settings', 'scan', 'compaction']);
    const origin = `https://fixture-${s.int(1, 200)}.example`;
    const token = s.pick(['fixture A', 'fixture&variable', 'fixture/#', '測試']);
    const location = new URL(origin + base + route + '?from=test#settings');
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { location } });
    const link = new URL(inviteLinkForToken(token));
    assert.equal(link.origin + link.pathname + link.search, origin + base);
    assert.equal(new URLSearchParams(link.hash.split('?')[1]).get('token'), token);
  });

  await property('receipt repair opens the last selected receipt only once', s => {
    const stored = new Map<string, string>();
    const sessionStorage = { getItem: (key: string) => stored.get(key), setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key) };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { sessionStorage } });
    const ids = s.list(s.int(1, 12), () => `receipt-${s.int(1, 500)}`);
    ids.forEach(saveReceiptRepairIntent);
    saveReceiptRepairIntent('');
    assert.equal(takeReceiptRepairIntent(), ids.at(-1));
    assert.equal(takeReceiptRepairIntent(), '');
  });

  await property('motion preference and constrained devices disable costly effects', s => {
    const reduced = !!s.int(0, 1), compact = !!s.int(0, 1), mobile = !!s.int(0, 1);
    const hardware = { deviceMemory: s.pick([2, 4, 8]), hardwareConcurrency: s.pick([2, 4, 8]),
      connection: { saveData: !!s.int(0, 1), effectiveType: s.pick(['2g', '3g', '4g']) },
      userAgent: mobile ? 'iPhone' : 'Desktop' };
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: hardware });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: {
      matchMedia: (query: string) => ({ matches: query.includes('reduced-motion') ? reduced : compact }),
    } });
    const constrained = reduced || hardware.deviceMemory <= 2 || hardware.hardwareConcurrency <= 2
      || hardware.connection.saveData || hardware.connection.effectiveType === '2g';
    const tier = constrained ? 'lite' : compact || mobile ? 'balanced' : 'full';
    assert.equal(getEffectsTier(), tier);
    assert.equal(shouldDisableHeavyEffects(), tier !== 'full');
  });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __disable_supabase_configured: true } });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => values.set(k, v),
    removeItem: (k: string) => values.delete(k),
  } });
  globalThis.fetch = async () => { throw new Error('Unexpected network request in offline fixture'); };
  await property('public first paint ignores stored trip snapshots before hydration', s => {
    const id = 'first-paint-' + s.int(0, 100000), scope = 'supabase:' + id;
    const supplied = state(trip(id, { budget: s.int(1, 5000) }));
    supplied.receipts = [row(id, id)];
    values.set('boss-japan-tracker:state:' + scope, JSON.stringify(supplied));
    const initial = safeInitialState(scope, 'traveller@example.invalid');
    assert.deepEqual(initial.trips, []);
    assert.deepEqual(initial.receipts, []);
    assert.equal(initial.budget, 0);
    values.clear();
  });
  await property('session token and expiry come from one source', async s => {
    const now = Date.now(), future = now + s.int(100000, 2000000), past = now - s.int(1, 60000);
    const cached = { credentialSession: 'fixture-cached', credentialSessionExpiresAt: s.pick([past, future]) };
    const active = { credentialSession: 'fixture-active', credentialSessionExpiresAt: s.pick([past, future]) };
    values.set('boss-japan-tracker:credential-session:v1', JSON.stringify(cached));
    const expected = active.credentialSessionExpiresAt > now ? active : cached.credentialSessionExpiresAt > now ? cached : null;
    assert.deepEqual(currentBrokerSession(active), expected);
    const delta = s.pick([-60000, 15000, 120000]) + s.int(-2000, 2000);
    values.set('travel-expense:supabase-auth:v1', JSON.stringify({ access_token: 'fixture-access', expires_at: Math.floor((now + delta) / 1000) }));
    assert.equal(await currentSupabaseAccessToken(), delta > 30000 ? 'fixture-access' : '');
    values.clear();
  });

  console.warn = (...args) => {
    if (String(args[0]).startsWith('[AI Routing] Trip update') && /session 未連線|請先用同一個 Google 帳戶登入/.test(String(args[1]))) return;
    originalWarn(...args);
  };
  await property('welcome guide creates an isolated trip from local input', async s => {
    const current = state(trip('old', { budget: s.int(1000, 99999), supabaseId: 'fixture-cloud-row', notionPageId: 'fixture-mirror' }));
    current.budget = current.trips![0].budget!;
    const first = s.int(1, 20), n = s.int(1, 5);
    const days = s.list(n, i => date(first + i));
    const paragraph = ['行程：東京秋天', ...days.map(d => d + '\n09:00 公園')].join('\n');
    const created = await parseNewTripParagraph(paragraph, current);
    assert.notEqual(created.trip.id, current.activeTripId);
    assert.equal(created.trip.budget || 0, 0);
    assert.equal(created.trip.supabaseId, undefined);
    assert.equal(created.trip.notionPageId, undefined);
    assert.deepEqual(created.trip.itinerary.map(d => d.date), days);
    assert.ok(created.trip.itinerary.every(d => d.spots.some(p => p.name.includes('公園'))));
  });

  // The SDK supplies the session. Use a synthetic project and keep every HTTP request in-process.
  if (import.meta.env.VITE_SUPABASE_URL !== 'https://compact-fixture.supabase.co') throw new Error('Model properties require the isolated Supabase fixture.');
  window.__disable_supabase_configured = false;
  const auth = getSupabaseClient()!.auth;
  const claims = { iss: 'https://compact-fixture.supabase.co/auth/v1', sub:'fixture-user', session_id:'fixture-session',
    exp:Date.now()/1000+3600, amr:[{method:'oauth'}] };
  const session = { access_token: 'fixture.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fixture',
    user: { id: 'fixture-user', identities: [{ provider: 'google' }] } };
  const grant = { version: 1, iv: 'AAAAAAAAAAAAAAAA', ciphertext: 'c3ludGhldGlj' };
  const prefix = aiSessionScope(session)!.prefix;
  mock.method(auth, 'getSession', async () => ({ data: { session }, error: null }));
  values.set(prefix + 'session', JSON.stringify({ id: claims.session_id, grant }));
  await property('a model health probe sends only the selected model and propagates quota failures', async s => {
    const model = s.pick(AI_MODELS), quota = !!s.int(0, 1);
    const current = { ...DEFAULT_STATE };
    values.set(prefix + model.providerId, JSON.stringify(grant));
    let calls = 0;
    globalThis.fetch = async (url, init) => {
      calls++;
      const body = JSON.parse(String(init?.body));
      assert.ok(String(url).endsWith('/' + model.providerId + '/json'));
      assert.equal(body.kind, 'test');
      assert.deepEqual(body.input, {task:'test'});
      assert.equal(body.prompt, undefined);
      assert.deepEqual(body.envelope, grant);
      assert.equal(body.model, model.id.slice(model.id.indexOf('/') + 1));
      return quota ? Response.json({ error: 'fixture quota' }, { status: 429 }) : Response.json({ ok: true, data: { ok: true } });
    };
    if (quota) await assert.rejects(testAiModel(current, model.id), /429/);
    else assert.equal(await testAiModel(current, model.id), model.name);
    const unavailable = s.pick(['volcano/auto', `volcano/fixture-${s.int(0, 9999)}`]);
    await assert.rejects(testAiModel(current, unavailable), /allowlist/);
    assert.equal(calls, 1);
  });

  mock.restoreAll();
  window.__disable_supabase_configured = true;

  await property('concurrent FX quotes share one request and retry cleanly after failure', async s => {
    let count = 0;
    const failFirst = !!s.int(0, 1);
    globalThis.fetch = async () => {
      count++;
      if (failFirst && count === 1) throw new Error('fixture offline');
      return Response.json({ result: 'success', base_code: 'HKD', rates: { HKD: 1, JPY: 20 } });
    };
    const calls = s.list(s.int(2, 20), () => fetchLiveCurrencySnapshot());
    const results = await Promise.allSettled(calls);
    assert.equal(count, 1);
    assert.ok(results.every(r => r.status === (failFirst ? 'rejected' : 'fulfilled')));
    assert.equal((await fetchLiveCurrencySnapshot()).rates.JPY, 20);
    assert.equal(count, 2);
  });
} finally {
  console.warn = originalWarn;
  globalThis.fetch = savedFetch;
  for (const [key, saved] of [['window', savedWindow], ['localStorage', savedStorage], ['navigator', savedNavigator]] as const) {
    if (saved) Object.defineProperty(globalThis, key, saved);
    else Reflect.deleteProperty(globalThis, key);
  }
}

console.log(`PASS ${properties} Compact historical properties, ${passed} generated cases, seed ${seed}.`);
