// Load each real client adapter with an isolated Vite cache and no .env. Replace
// fetch before importing the adapters: only the in-memory responders below run.
import assert from 'node:assert/strict';
import { photoWriteScenarios } from './photo-write-smoke.mjs';
import { mirrorIdentityScenarios } from './mirror-identity-smoke.mjs';
import { mirrorDocumentScenarios } from './mirror-document-smoke.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const origin = 'https://compact-fixture.supabase.co';
const uuid = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const user = { id: uuid(1) };
const session = { user, access_token: 'fixture-session' };
const notionDb = '1'.repeat(32);
const originalFetch = globalThis.fetch;
const allocation = 'Travel Expense · Allocation';
const base = { id: 'r1', sourceId: 'r1', date: '2026-12-29', store: 'Meal', category: 'other', payment: '', currency: 'USD', personId: 'a', version: 1 };
const lines = [
  { ...base, total: 10.01, splitType: 'percent', splitMode: 'shared', splits: [{ personId: 'a', pct: 70 }, { personId: 'b', pct: 30 }],
    payers: [{ personId: 'a', amount: 6.01 }, { personId: 'b', amount: 4 }] },
  { ...base, total: 1.31, store: 'Bai → Ada', personId: 'b', beneficiaryId: 'a', recordKind: 'settlement', isSettlement: true, splitMode: 'private' },
  { ...base, total: 30.42, beneficiaryId: 'b', splitMode: 'private' },
  { ...base, total: 1.12, splitMode: 'shared' }, // clear a prior custom allocation
];
const clients = process.argv.length > 2 ? process.argv.slice(2) : ['app-compact', 'app-react'];
for (const client of clients) {
  assert.ok(['app-compact', 'app-react'].includes(client));
  const root = join(repo, client);
  const require = createRequire(join(root, 'package.json'));
  const { createServer } = await import(pathToFileURL(require.resolve('vite')).href);
  const cacheDir = await mkdtemp(join(tmpdir(), 'receipt-adapter-fixture-'));
  let server;
  try {
    const props = Object.fromEntries(Object.entries({
      Store: 'title', SourceID: 'rich_text', TripID: 'rich_text', 'Object Type': 'select', Amount: 'number', Currency: 'select',
      '類別': 'select', '支付': 'select', Person: 'rich_text', Beneficiary: 'rich_text', Split: 'select', Date: 'date', [allocation]: 'rich_text',
    }).map(([k, type]) => [k, { type }]));
    let page, tripId, broker, calls = 0, writes = 0, profileCalls = 0;
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      calls++;
      if (url.origin === origin) {
        if (url.pathname.endsWith('/profiles')) {
          profileCalls++;
          if (request.method !== 'GET') {
            assert.equal(request.method, 'POST');
            assert.equal(url.searchParams.get('on_conflict'), 'id');
            assert.match(request.headers.get('Prefer'), /resolution=ignore-duplicates/);
          }
          return Response.json([{ ...user, display_name: 'Custom', home_currency: 'EUR', locale: 'en' }]);
        }
        assert.equal(url.pathname, '/rest/v1/rpc/upsert_shared_trip_receipt');
        const body = await request.json();
        assert.equal(body.p_trip_id, uuid(2));
        assert.equal(body.p_source_id, base.sourceId);
        assert.equal(body.p_receipt.visibility, 'trip');
        writes++;
        return Response.json({ ...body.p_receipt, id: uuid(3), trip_id: body.p_trip_id, owner_id: user.id });
      }
      assert.equal(url.href, broker + '/notion/request');
      const { path, method, body, databaseId } = await request.json();
      assert.equal(databaseId, notionDb);
      const reply = data => Response.json({ ok: true, data });
      if (path === '/databases/' + notionDb) return reply({ properties: props });
      if (path === '/pages/fixture' && method === 'PATCH') {
        const properties = Object.fromEntries(Object.entries(body.properties).map(([key, value]) =>
          [key, { type: Object.keys(value)[0], ...value }]));
        assert.ok(properties[allocation]);
        assert.ok(!properties['Trip JSON']);
        page = { id: 'fixture', properties };
        return reply({ id: 'fixture' });
      }
      assert.equal(path, '/databases/' + notionDb + '/query');
      if (body.filter.and) {
        const [source, trip] = body.filter.and;
        assert.equal(source.rich_text.equals, base.sourceId);
        assert.equal(trip.rich_text.equals, tripId);
        return reply({ results: [{ id: 'fixture', parent: { database_id: notionDb }, properties: {
          SourceID: { rich_text: [{ plain_text: base.sourceId }] }, TripID: { rich_text: [{ plain_text: tripId }] },
          'Object Type': { select: { name: 'receipt' } },
        } }], has_more: false });
      }
      assert.deepEqual(body.filter, { property: 'TripID', rich_text: { equals: tripId } });
      return reply({ results: [page], has_more: false });
    };
    process.env.COMPACT_SMOKE_SAFE_MODE = process.env.REACT_SMOKE_SAFE_MODE = '1';
    Object.assign(process.env, { VITE_SUPABASE_URL: origin, VITE_SUPABASE_PUBLISHABLE_KEY: 'synthetic-photo-lookup-fixture-key' });
    server = await createServer({ root, envDir: false, cacheDir, appType: 'custom', logLevel: 'error',
      optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false, watch: null } });
    const load = name => server.ssrLoadModule('/src/' + name + '.ts');
    const { DEFAULT_STATE } = await load('lib/constants');
    const { createTripProfile } = await load('domain/trip/normalize');
    const { buildAppSettings, rowToSettings, upsertSupabaseReceipt } = await load('lib/supabase');
    const { pushReceipt, pullAll } = await load('lib/notion');
    const { brokerUrl } = await load('lib/credentialBroker');
    const trip = { ...createTripProfile({ name: 'Fixture', now: 1 }), supabaseId: uuid(2) };
    tripId = trip.id;
    const state = {
      ...DEFAULT_STATE, activeTripId: tripId, trips: [trip], notionDb, personalNotionConnected: true,
      persons: [{ id: 'a', name: 'Ada', emoji: 'A' }, { id: 'b', name: 'Bai', emoji: 'B' }],
      credentialSession: 'local-fixture', credentialSessionExpiresAt: Date.now() + 300_000,
    };
    // No unrelated settings save may silently drop the selected quote or
    // send device-only cash-lot history to the account profile.
    const rateTable = { USD: { currency: 'USD', perHkd: 0.123456789, source: 'manual', fetchedAt: 42 } };
    const profile = buildAppSettings({ ...state, rate: 19, rateMode: 'fixed', rateTable, tripCurrency: 'USD',
      exchangeLotsByTripId: { [tripId]: { USD: { rate: 0.1 } } },
    });
    assert.equal(profile.exchangeLotsByTripId, undefined);
    const restored = rowToSettings({ app_settings: JSON.parse(JSON.stringify(profile)) });
    assert.equal(restored.rate, 19);
    assert.equal(restored.rateMode, 'fixed');
    assert.deepEqual(restored.rateTable, rateTable);
    for (const malformed of [[], { USD: { perHkd: '12' } }, { USD: rateTable.USD, HKD: { perHkd: 2 } }]) {
      const invalid = rowToSettings({ app_settings: { ...profile, rateTable: malformed } });
      assert.equal(invalid.rateMode, undefined);
      assert.equal(invalid.rateTable, undefined);
      assert.equal(invalid.rate, undefined);
    }
    broker = brokerUrl(state);
    for (const input of lines) {
      const row = { ...input, tripId };
      const before = calls;
      const hidden = { ...row, visibility: 'private' };
      await pushReceipt(state, hidden);
      await assert.rejects(upsertSupabaseReceipt(session, state, hidden), /23514/);
      assert.equal(calls, before, 'Hidden records cannot leave the device through these paths');
      const saved = await upsertSupabaseReceipt(session, state, row);
      await pushReceipt(state, { ...row, notionPageId: 'fixture' });
      const mirrored = await pullAll(state);
      assert.equal(mirrored.length, 1);
      for (const result of [saved, mirrored[0]]) {
        for (const key of ['tripId','sourceId','total','currency','personId','beneficiaryId','splitMode','splitType','splits','payers']) {
          assert.deepEqual(result[key], row[key], client + ': ' + key);
        }
        assert.equal(result.recordKind || 'expense', row.recordKind || 'expense');
        assert.equal(!!result.isSettlement, !!row.isSettlement);
      }
      if (input === lines[0]) {
        page.properties[allocation].rich_text[0].text.content = '{"v":1}';
        await assert.rejects(pullAll(state), /分帳/);
      }
    }
    assert.equal(writes, lines.length);
    assert.equal(profileCalls, 1);
    const { mergePulledData, filterSupersededTripQueue } = await load('lib/syncMerge');
    const trip2 = { ...trip, id: 'other', name: 'Other', active: false, currencies: ['KRW'], budget: 35000 };
    const subsequent = { ...trip, archived: true, updatedAt: 40, itineraryVersion: 2, version: 2 };
    const before = { ...state, receipts: [{ ...base, tripId }], trips: [trip, trip2], peopleByTripId: { other: [{ id: 'only' }] } };
    const switched = mergePulledData(before, [], [subsequent]);
    assert.equal(switched.activeTripId, 'other');
    assert.equal(switched.persons[0].id, 'only');
    assert.equal(switched.budget, 35000);
    assert.equal(switched.tripCurrency, 'KRW');
    assert.equal(switched.receipts[0].tripId, tripId);
    const syncQueue = [{ type: 'trip', entityId: tripId, status: 'queued', payload: { archiveFrom: false } }];
    const local = { ...trip, archived: true, version: 2, itineraryVersion: 1 };
    const competing = { ...trip, archived: false, version: 3, itineraryVersion: 2, updatedAt: 30, sharing: { role: 'viewer' } };
    const retained = mergePulledData({ ...switched, trips: [local, trip2], syncQueue }, [], [competing]);
    assert.equal(retained.trips[0].archived, true);
    assert.equal(retained.trips[0].sharing.role, 'viewer');
    assert.equal(retained.trips[0].itineraryVersion, 1);
    assert.deepEqual(filterSupersededTripQueue(syncQueue, [local], [competing]), syncQueue);

    const { upsertSupabaseTrip } = await load('lib/supabase');
    let role = 'admin', race = false, compare = false, patches = 0;
    const remote = { id: trip.supabaseId, owner_id: uuid(8), version: 1, name: trip.name, archived: false,
      itinerary_version: 1, itinerary: trip.itinerary, start_date: trip.startDate, end_date: trip.endDate };
    globalThis.fetch = async (input, init) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      assert.equal(url.origin, origin);
      if (url.pathname.endsWith('/trip_members')) {
        assert.equal(req.method, 'GET');
        assert.equal(url.searchParams.get('user_id'), 'eq.' + user.id);
        assert.equal(url.searchParams.get('trip_id'), 'eq.' + trip.supabaseId);
        return Response.json([{ role, status: 'active' }]);
      }
      assert.equal(url.pathname, '/rest/v1/trips');
      assert.equal(url.searchParams.get('id'), 'eq.' + trip.supabaseId);
      if (req.method === 'GET') return Response.json([remote]);
      assert.equal(req.method, 'PATCH');
      patches++;
      assert.equal(url.searchParams.get('version'), 'eq.1');
      assert.equal(url.searchParams.get('archived'), 'eq.false');
      const patch = await req.json();
      assert.equal(patch.archived, true);
      assert(!('itinerary' in patch));
      compare = true;
      if (race) return Response.json({ code: 'PGRST116', message: 'no matching row' }, { status: 406 });
      return Response.json({ ...remote, ...patch });
    };
    const admin = { ...local, sharing: { role: 'admin', members: [], invites: [], backends: [] } };
    await assert.rejects(upsertSupabaseTrip(session, state, admin), /40001/);
    role = 'editor';
    await assert.rejects(upsertSupabaseTrip(session, { ...state, syncQueue }, admin), /權限/);
    assert.equal(patches, 0);
    role = 'admin';
    race = true;
    await assert.rejects(upsertSupabaseTrip(session, { ...state, syncQueue }, admin), /40001/);
    assert.equal(patches, 1, 'CAS failure must not trigger the legacy/rehome fallback');
    race = false;
    const archived = await upsertSupabaseTrip(session, { ...state, syncQueue }, admin);
    assert.equal(archived.archived, true);
    assert.equal(patches, 2);
    assert.ok(compare);
    // Exercise the real scoped client and Storage SDK, not an injected
    // browser stub. Only the authenticated lookup and signing requests
    // receive account headers. The image response must not receive them.
    const { readReceiptPhoto } = await load('lib/supabase');
    const path = user.id + '/' + uuid(3) + '-receipt.jpg';
    const photo = { ...base, ownerId: user.id, supabaseId: uuid(3), supabasePhotoPath: path };
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6ZKAAAAAASUVORK5CYII=', 'base64');
    let checked = 0;
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      assert.equal(url.origin, origin);
      checked++;
      if (url.pathname.endsWith('/receipt_photos')) {
        assert.equal(request.headers.get('authorization'), ['Bearer', session.access_token].join(' '));
        assert.equal(url.searchParams.get('receipt_id'), 'eq.' + photo.supabaseId);
        return Response.json([{ receipt_id: photo.supabaseId, owner_id: user.id, storage_bucket: 'receipt-photos', storage_path: path }]);
      }
      assert.equal(url.pathname, '/storage/v1/object/sign/receipt-photos/' + path);
      if (request.method === 'POST') {
        assert.equal(request.headers.get('authorization'), ['Bearer', session.access_token].join(' '));
        assert.equal((await request.json()).expiresIn, 60);
        return Response.json({ signedURL: '/object/sign/receipt-photos/' + path + '?token=short-fixture' });
      }
      assert.equal(request.method, 'GET');
      assert.equal(request.headers.get('authorization'), null);
      assert.equal(request.credentials, 'omit');
      assert.equal(request.cache, 'no-store');
      assert.equal(request.referrerPolicy, 'no-referrer');
      assert.equal(request.redirect, 'error');
      return new Response(png);
    };
    assert.deepEqual(Buffer.from(await readReceiptPhoto(session, photo, new AbortController().signal)), png);
    assert.equal(checked, 3);
    // Hydrate the real adapters in both clients. A pull is a metadata join,
    // not a request to lease every photo in every trip.
    const { pullSupabaseData } = await load('lib/supabase');
    let leases = 0, batches = 0;
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      assert.equal(url.origin, origin);
      if (url.pathname.includes('storage/') || url.pathname.endsWith('/receipt_photos')) leases++;
      const table = url.pathname.split('/').at(-1);
      if (table === 'profiles') return Response.json([{ id: user.id, display_name: 'Fixture', home_currency: 'HKD' }]);
      if (table === 'trips') return Response.json([{ id: trip.supabaseId, owner_id: user.id, name: 'Fixture',
        start_date: '2026-10-22', end_date: '2026-10-23', legacy_source_id: trip.id }]);
      if (table === 'receipts') {
        batches++;
        assert.match(url.searchParams.get('select'), /receipt_photos\(/);
        return Response.json([{ id: photo.supabaseId, owner_id: user.id, trip_id: trip.supabaseId,
          source_id: 'fixture-source', record_date: '2026-10-22', amount: 55, version: 4,
          updated_at: '2026-10-22T09:00:00Z',
          receipt_photos: [{ receipt_id: photo.supabaseId, owner_id: user.id, storage_bucket: 'receipt-photos', storage_path: path }] }]);
      }
      return Response.json([]);
    };
    const cloud = await pullSupabaseData(session, state);
    assert.deepEqual([leases, batches, cloud.receipts.length], [0, 1, 1]);
    const pulled = cloud.receipts[0];
    assert.deepEqual([pulled.supabasePhotoPath, pulled._photoSyncedToSupabase, pulled.photoUrl], [path, true, undefined]);
    for (const delta of [-1, 0, 1]) {
      const snapshot = { ...pulled, id: 'snapshot', sourceId: 'fixture-source', updatedAt: pulled.updatedAt + delta,
        photoThumb: 'old-bytes', photoUrl: 'old-lease', supabasePhotoPath: path + '-old', notionPageId: 'mirror' };
      const merge = edits => mergePulledData({ ...state, trips: cloud.trips, receipts: [{ ...snapshot, ...edits }] }, [pulled]).receipts[0];
      const replaced = merge({});
      assert.deepEqual([replaced.id, replaced.photoThumb, replaced.photoUrl, replaced.supabasePhotoPath, replaced.notionPageId],
        ['snapshot', undefined, undefined, path, 'mirror']);
      assert.equal(merge({ version: 5 }).supabasePhotoPath, path + '-old');
      for (const photoThumb of ['unsent', undefined]) {
        const pending = merge({ photoThumb, photoUrl: undefined, supabasePhotoPath: undefined, _photoSyncedToSupabase: false });
        assert.deepEqual([pending.photoThumb, pending.photoUrl, pending.supabasePhotoPath, pending._photoSyncedToSupabase],
          [photoThumb, undefined, undefined, false]);
      }
    }
    await photoWriteScenarios(await load('lib/supabase'), session, photo, origin, png);
    await mirrorIdentityScenarios(await load('lib/notion'), state, broker);
    await mirrorDocumentScenarios(await load('lib/notion'), state, broker);
    console.log(client + ': archive CAS, receipt RPC, attachment CAS, verified mirror targets, scoped documents and personal mirror adapters passed; no live connections');
  } finally {
    await server?.close();
    globalThis.fetch = originalFetch;
    await rm(cacheDir, { recursive: true, force: true });
  }
}
