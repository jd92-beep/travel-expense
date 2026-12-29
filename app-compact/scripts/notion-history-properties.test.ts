import assert from 'node:assert/strict';
import { BOSS_EMAILS, DEFAULT_STATE, isBoss } from '../src/lib/constants';
import { createTripProfile } from '../src/domain/trip/normalize';
import { brokerUrl, redactedError } from '../src/lib/credentialBroker';
import { archiveReceipt, pushReceipt, pushSettingsMeta, pushBackupSnapshot, pullAll } from '../src/lib/notion';
import { canUseNotionMirror, extractNotionDatabaseId } from '../src/lib/notionAccess';
import { drainSharedTripOutbox } from '../src/lib/sharedTripNotionOutbox';
import type { Receipt } from '../src/lib/types';

const trip = createTripProfile({ name: 'Fixture', now: 1 });
const state = { ...DEFAULT_STATE, activeTripId: trip.id, trips: [trip], notionDb: '1'.repeat(32),
  personalNotionConnected: true, credentialSession: 'local-fixture', credentialSessionExpiresAt: Date.now() + 300_000 };
const originalFetch = globalThis.fetch;
const props = { Store: { type: 'title' }, SourceID: { type: 'rich_text' }, TripID: { type: 'rich_text' }, 'Object Type': { type: 'select' }, Note: { type: 'rich_text' }, 'Photo URL': { type: 'url' } };
const pages = new Map<string, string>();
const requests: { path: string; method: string; body?: unknown }[] = [];
const oldBlocks = new Map<string, string>();
let latest = '';
function documentPage() {
  return { id: pages.get(latest), parent: { database_id: state.notionDb }, properties: {
    SourceID: { rich_text: [{ plain_text: latest }] }, TripID: { rich_text: [{ plain_text: trip.id }] },
    'Object Type': { select: { name: 'settings' } },
  } };
}
const snapshot = { activeTripId: trip.id, trips: [trip], receipts: [] };
let refuseCodeWrite = false;
let refusePageLookup = false;
let blockId = '';
let receiptTrips: (string | undefined)[] = [];
const allowedEndpoint = brokerUrl(state) + '/notion/request';
globalThis.fetch = async (input, init) => {
  assert.equal(String(input), allowedEndpoint);
  const { path, method, body, databaseId } = JSON.parse(String(init?.body));
  requests.push({ path, method, body });
  assert.equal(databaseId, state.notionDb);
  const reply = (data: object) => Response.json({ ok: true, data });
  if (path === '/databases/' + state.notionDb) return reply({ properties: props });
  if (path.endsWith('/query')) {
    if (!body.filter || body.filter.property === 'TripID') {
      assert.deepEqual(body.filter, { property: 'TripID', rich_text: { equals: trip.id } });
      const rich = (t: string) => ({ type: 'rich_text', rich_text: [{ plain_text: t }] });
      return reply({ results: receiptTrips.map((id, i) => ({ id: 'page' + i, properties: {
        Store: { type: 'title', title: [{ plain_text: 'Cafe' }] }, SourceID: rich('r' + i), ...(id ? { TripID: rich(id) } : {}),
      } })), has_more: false });
    }
    if (refusePageLookup) return Response.json({ ok: false, error: 'Fixture temporary failure' }, { status: 503 });
    const [source, scoped] = body.filter.and;
    assert.deepEqual(scoped, { property: 'TripID', rich_text: { equals: trip.id } });
    if (source.rich_text.equals === 'source') return reply({ results: [{
      id: 'verified-receipt', parent: { database_id: state.notionDb }, properties: {
        SourceID: { rich_text: [{ plain_text: 'source' }] }, TripID: { rich_text: [{ plain_text: trip.id }] },
        'Object Type': { select: { name: 'receipt' } },
      },
    }], has_more: false });
    latest = source.rich_text.equals;
    assert.equal(latest.endsWith(':' + trip.id), true);
    return reply({ results: pages.has(latest) ? [documentPage()] : [], has_more: false });
  }
  blockId = 'code-' + latest;
  if (path === '/pages') {
    assert.equal(body.properties.SourceID.rich_text[0].text.content, latest);
    assert.equal(body.properties.TripID.rich_text[0].text.content, trip.id);
    pages.set(latest, 'doc-' + pages.size);
    oldBlocks.set(blockId, body.children[0].code.rich_text.map((p: any) => p.text.content).join(''));
    return reply(documentPage());
  }
  if (path === '/pages/verified-receipt') return reply({ id: 'verified-receipt' });
  if (path === '/pages/' + pages.get(latest)) return reply(documentPage());
  if (method === 'GET') return reply({ results: oldBlocks.has(blockId)
    ? [{ id: 'block-' + pages.get(latest), type: 'code', code: { rich_text: [{ plain_text: oldBlocks.get(blockId) }] } }] : [] });
  assert.notEqual(method, 'DELETE');
  if (method === 'PATCH' && path.startsWith('/blocks/')) {
    if (refuseCodeWrite) return Response.json({ ok: false, error: 'Fixture temporary failure' }, { status: 503 });
    const code = body.code || body.children[0].code;
    if (code.rich_text.length > 100) return Response.json({ ok: false, error: 'Fixture rich text limit exceeded' }, { status: 400 });
    assert.ok(code.rich_text.every((r: any) => r.text.content.length <= 2_000));
    oldBlocks.set(blockId, code.rich_text.map((r: any) => r.text.content).join(''));
    return reply({});
  }
  throw new Error('Unrecognized fixture request ' + method + ' ' + path);
};

try {
  for (const len of [1, 1_800, 2_000, 2_001, 12_337, 72_000]) {
    const note = '旅'.repeat(len);
    const id = 'r' + len;
    const portable = { ...snapshot, receipts: [{ id, tripId: trip.id, store: 'Example', total: len, note, photoThumb: 'fixture' } as Receipt] };
    const saved = await pushBackupSnapshot(state, portable);
    const archived = JSON.parse(oldBlocks.get(blockId)!);
    assert.equal(saved.photosOmitted, 1);
    assert.equal(archived.payload.receipts[0].note, note);
    assert.equal(archived.payload.receipts[0].photoThumb, undefined);
    const longState = { ...state, trips: [{ ...trip, name: note }] };
    await pushSettingsMeta(longState);
    assert.equal(JSON.parse(oldBlocks.get(blockId)!).trips[0].name, note);
    assert.equal(pages.size, 2);
  }

  // A failed replacement leaves the previous backup available for a retry.
  const oldBackup = oldBlocks.get('code-__meta_backup__:' + trip.id);
  refuseCodeWrite = true;
  await assert.rejects(() => pushBackupSnapshot(state, snapshot), /503|temporary failure/);
  assert.equal(oldBlocks.get('code-__meta_backup__:' + trip.id), oldBackup, 'A failed update must keep the last complete backup');
  refuseCodeWrite = false;

  refusePageLookup = true;
  await assert.rejects(() => pushBackupSnapshot(state, snapshot), /503|temporary failure/);
  assert.equal(oldBlocks.get('code-__meta_backup__:' + trip.id), oldBackup);
  const signedPhoto = 'https://fixture.invalid/storage/v1/object/sign/receipt-photos/photo.jpg?token=synthetic';
  const receipt: Receipt = { id: 'receipt', sourceId: 'source', tripId: trip.id, store: 'Cafe', total: 12,
    date: trip.startDate, category: 'food', payment: 'cash', photoUrl: signedPhoto };
  requests.length = 0;
  await assert.rejects(() => pushReceipt(state, receipt), /503|temporary failure/);
  await assert.rejects(() => archiveReceipt(state, receipt), /503|temporary failure/);
  assert.equal(requests.filter(r => r.path === '/pages').length, 0, 'A failed lookup cannot authorize a duplicate page');
  refusePageLookup = false;
  requests.length = 0;
  const existing = await pushReceipt(state, { ...receipt, notionPageId: pages.get(latest) });
  assert.equal(existing.notionPageId, 'verified-receipt');
  assert.equal(existing.photoUrl, signedPhoto, 'The preview remains available on this device');
  assert.equal(requests.filter(r => r.method === 'PATCH' && r.path.startsWith('/pages/')).length, 1);
  assert.ok(!requests.some(r => r.path.startsWith('/blocks/')));
  assert.ok(!JSON.stringify(requests).includes('token=synthetic'), 'Notion must never receive a signed Supabase URL');
  const longName = '旅'.repeat(148_000);
  await pushSettingsMeta({ ...state, trips: [{ ...trip, name: longName }] });
  assert.equal(JSON.parse(oldBlocks.get('code-__meta_settings__:' + trip.id)!).trips[0].name.length, longName.length);
  await assert.rejects(() => pushSettingsMeta({ ...state, trips: [{ ...trip, name: '旅'.repeat(190_000) }] }), /limit exceeded/);
  assert.equal(JSON.parse(oldBlocks.get('code-__meta_settings__:' + trip.id)!).trips[0].name, longName);
  for (const foreign of [undefined, '', 'default', 'trip_default', 'dummy', 'another-trip']) {
    receiptTrips = [foreign, trip.id, foreign];
    const other = { ...trip, id: 'another-trip', active: false };
    const pulled = await pullAll({ ...state, trips: [trip, other] });
    assert.deepEqual(pulled.map(r => [r.sourceId, r.tripId]), [['r1', trip.id]]);
  }

  for (const size of [1, 19, 20, 21, 41, 99, 101]) {
    const jobs = Array.from({ length: size }, (_, i) => ({ id: 'j' + i, receiptId: 'r' + i, tripId: trip.id, operation: 'update' as const, payload: {} }));
    const marked = new Set<string>();
    const saved = new Map<string, string | undefined>();
    let offset = 0;
    const result = await drainSharedTripOutbox({ state, tripIds: [trip.id], workerId: 'fixture' }, {
      supabase: {
        listBackends: async () => new Map([[trip.id, state.notionDb]]),
        claim: async (_, __, limit) => { const batch = jobs.slice(offset, offset + limit); offset += batch.length; return batch; },
        loadReceipt: async job => ({ id: job.receiptId, tripId: trip.id, photoThumb: Number(job.receiptId.slice(1)) % 2 ? 'local' : undefined } as Receipt),
        loadPhoto: async id => 'storage-' + id,
        markPhotoMirrored: id => { marked.add(id); },
        finish: async () => {},
      },
      notion: { archive: async () => {}, upsert: async (_, r) => { saved.set(r.id, r.photoThumb); } },
    });
    assert.equal(result.failed, 0);
    assert.equal(result.processed, Math.min(size, 100));
    for (const { receiptId } of jobs.slice(0, result.processed)) {
      assert.equal(saved.get(receiptId), Number(receiptId.slice(1)) % 2 ? 'local' : 'storage-' + receiptId);
      assert.ok(marked.has(receiptId));
    }
  }

  for (const token of ['A7b', 'Token-19', 'Generated9', 'abc123456789']) {
    const text = redactedError('Provider failed?key=' + token + '&page=1 while using Bearer ' + token);
    assert.ok(!text.includes(token));
    const id = token.length.toString(16).padStart(32, 'f');
    const uuid = id.replace(/^(.{8})(.{4})(.{4})(.{4})(.+)$/, '$1-$2-$3-$4-$5');
    for (const form of [id.toUpperCase(), uuid, 'https://www.notion.so/Test-' + id + '?v=1']) assert.equal(extractNotionDatabaseId(form), id);
  }
  for (const owner of BOSS_EMAILS) {
    for (let offset = 0; offset < 6; offset++) {
      const alternate = [...owner].map((c, i) => i % (offset + 1) === 0 ? c.toUpperCase() : c).join('');
      assert.equal(isBoss(alternate), true);
      assert.equal(isBoss(alternate + '.invalid'), false);
      const disconnected = { ...state, personalNotionConnected: false, notionDb: '', credentialSession: '' };
      assert.equal(canUseNotionMirror(disconnected, true, alternate), true);
      assert.equal(canUseNotionMirror(disconnected, true, alternate + '.invalid'), false);
    }
  }
  console.log('Notion backup/settings, retry, outbox, database ID, redaction and account properties passed');
} finally {
  globalThis.fetch = originalFetch;
}
