// Load each real client adapter with an isolated Vite cache and no .env. Replace
// fetch before importing the adapters: only the in-memory responders below run.
import assert from 'node:assert/strict';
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
    const { upsertSupabaseReceipt } = await load('lib/supabase');
    const { pushReceipt, pullAll } = await load('lib/notion');
    const { brokerUrl } = await load('lib/credentialBroker');
    const trip = { ...createTripProfile({ name: 'Fixture', now: 1 }), supabaseId: uuid(2) };
    tripId = trip.id;
    const state = {
      ...DEFAULT_STATE, activeTripId: tripId, trips: [trip], notionDb, personalNotionConnected: true,
      persons: [{ id: 'a', name: 'Ada', emoji: 'A' }, { id: 'b', name: 'Bai', emoji: 'B' }],
      credentialSession: 'local-fixture', credentialSessionExpiresAt: Date.now() + 300_000,
    };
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
    console.log(client + ': receipt RPC and personal mirror adapters passed; no live connections');
  } finally {
    await server?.close();
    globalThis.fetch = originalFetch;
    await rm(cacheDir, { recursive: true, force: true });
  }
}
