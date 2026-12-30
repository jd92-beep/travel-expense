import assert from 'node:assert/strict';
import type { Session } from '@supabase/supabase-js';
import { createTripProfile } from '../src/domain/trip/normalize';
import { DEFAULT_STATE, MAX_SYNC_RETRY_ATTEMPTS } from '../src/lib/constants';
import { pushSupabaseSettings, pushTripParty, upsertSupabaseReceipt, upsertSupabaseTrip, syncReceiptPhoto } from '../src/lib/supabase';
import { normalizeState } from '../src/lib/storage';
import { mergePulledData } from '../src/lib/syncMerge';
import type { Receipt } from '../src/lib/types';

const origin = 'https://compact-fixture.supabase.co';
const uuid = (i: number) => '10000000-0000-4000-8000-' + String(i).padStart(12, '0');
const profile = { display_name: 'Test', avatar_url: 'fixture', home_currency: 'HKD', locale: 'en' };
type Recorded = { resource: string; method: string; body?: any; url: URL; prefer?: string };
const originalFetch = globalThis.fetch;
let seq = 0;
let cases = 0;

try {
  for (const role of ['owner', 'admin', 'editor', 'viewer'] as const) {
    for (const size of [1, 2, 6, 12]) {
      const userId = uuid(++seq);
      const session = { access_token: 'fixture-session', user: { id: userId } } as Session;
      const trip = createTripProfile({ name: 'Journey ' + seq, now: seq });
      trip.supabaseId = uuid(seq + 1_000);
      trip.sharing = { role, memberCount: size, pendingInviteCount: 0, isShared: true };
      const persons = Array.from({ length: size }, (_, i) => ({ id: 'p' + i, name: 'Person ' + i, emoji: '', color: '' }));
      const ratios = Object.fromEntries(persons.map((p, i) => [p.id, i / 2]));
      const state = { ...DEFAULT_STATE, activeTripId: trip.id, trips: [trip], persons, shareRatios: ratios };
      const requests: Recorded[] = [];
      let binding: { id: string; storage_path: string; updated_at: string } | undefined;
      globalThis.fetch = async (input, init) => {
        const req = new Request(input, init);
        const url = new URL(req.url);
        assert.equal(url.origin, origin);
        const resource = url.pathname.split('/').pop()!;
        const body = req.method !== 'GET' && req.headers.get('content-type')?.includes('application/json') ? await req.json() : undefined;
        requests.push({ method: req.method, resource, body, url, prefer: req.headers.get('prefer') || '' });
        if (resource === 'profiles' && req.method === 'GET') return Response.json([{ id: userId, ...profile }]);
        if (resource === 'upsert_shared_trip_receipt') {
          return Response.json({ ...body.p_receipt, id: uuid(seq + 9_000), trip_id: body.p_trip_id, owner_id: userId });
        }
        if (url.pathname.includes('/object/sign/')) throw new Error('No eager lease');
        if (url.pathname.includes('/object/')) return Response.json({ Key: url.pathname.slice('/storage/v1/object/'.length) });
        if (resource === 'receipt_photos') {
          if (req.method === 'GET') return Response.json(binding ? [binding] : []);
          if (req.method === 'PATCH') {
            assert.equal(url.searchParams.get('storage_path'), 'eq.' + binding?.storage_path);
            assert.equal(url.searchParams.get('updated_at'), 'eq.' + binding?.updated_at);
          } else assert.ok(req.method === 'POST' && !binding);
          binding = { ...body, id: uuid(70_000), updated_at: new Date().toISOString() };
          return Response.json([binding]);
        }
        if (['profiles','trip_accounting_people'].includes(resource)) return new Response(null, { status: 204 });
        throw new Error('Unexpected request ' + req.method + ' ' + resource);
      };

      // Multiple callers syncing after sign-in share one profile lookup for the same user.
      await Promise.all(Array.from({ length: size }, () => pushSupabaseSettings(session, state)));
      assert.equal(requests.filter(r => r.resource === 'profiles' && r.method === 'GET').length, 1);
      const partyWrites = requests.filter(r => r.resource === 'trip_accounting_people');
      const canWriteParty = role === 'owner' || role === 'admin';
      assert.equal(partyWrites.length, canWriteParty ? size : 0);
      assert.ok(partyWrites.every(write => write.method === 'POST'), 'A settings refresh must not archive other people');
      for (const write of partyWrites) {
        assert.deepEqual(write.body.map((p: any) => [p.trip_id,p.person_id,p.share_ratio]), persons.map(p => [trip.supabaseId,p.id,ratios[p.id]]));
      }
      const change = { type: 'settings', op: 'upsert', id: 'party', entityId: 'party:' + trip.id,
        status: 'queued', attempts: 0, createdAt: 1, updatedAt: 1 } as const;
      const switched = { ...state, activeTripId: 'elsewhere', persons: [{...persons[0], name: 'Unrelated'}],
        peopleByTripId: { [trip.id]: persons }, shareRatiosByTripId: { [trip.id]: ratios } };
      const delivery = () => pushTripParty(session, switched, { ...change, payload: { tripId: trip.id,
        party: { changed: ['p0'], removed: ['retired', 'p0'] } } });
      const start = requests.length;
      if (canWriteParty) {
        await delivery();
        const sent = requests.slice(start);
        if (size > 1) {
          const seeded = sent.shift()!;
          assert.match(seeded.prefer!, /resolution=ignore-duplicates/);
          assert.deepEqual(seeded.body.map((p: any) => p.person_id), persons.slice(1).map(p => p.id));
        }
        assert.equal(sent.length, 2);
        assert.match(sent[0].prefer!, /resolution=merge-duplicates/);
        assert.equal(sent[0].body.length, 1);
        assert.equal(sent[0].body[0].name, persons[0].name);
        assert.equal(sent[0].body[0].trip_id, trip.supabaseId);
        assert.equal(sent[1].method, 'PATCH');
        assert.equal(sent[1].url.searchParams.get('trip_id'), 'eq.' + trip.supabaseId);
        assert.equal(sent[1].url.searchParams.get('person_id'), 'eq.retired');
        assert.equal(sent[1].body.archived, true);
      } else {
        await assert.rejects(delivery, /存取權/);
        assert.equal(requests.length, start);
      }
      assert.ok(requests.filter(r => r.method === 'PATCH' && r.resource === 'profiles').every(r => r.body.app_settings.activeTripId === trip.id));
      cases += 2;

      // Writes of a linked receipt go straight to the receipt RPC. Regenerating a
      // request for one edit reuses its mutation key, while two different edits do not.
      if (role !== 'viewer') {
        const receipt: Receipt = { id: 'local-' + seq, sourceId: 'source-' + seq, tripId: trip.id,
          store: 'Store', date: trip.startDate, category: 'food', payment: 'cash', total: size, version: 3 };
        const variants = [receipt, { ...receipt }, { ...receipt, payment: '' as const, note: 'changed' }];
        for (const r of variants) {
          const saved = await upsertSupabaseReceipt(session, state, r);
          assert.equal(saved.id, receipt.id);
          assert.equal(saved.tripId, trip.id);
          assert.equal(saved.supabaseId, uuid(seq + 9_000));
        }
        assert.equal(requests.filter(r => r.resource === 'trips').length, 0);
        const writes = requests.filter(r => r.resource === 'upsert_shared_trip_receipt').map(r => r.body);
        assert.equal(writes[0].p_idempotency_key, writes[1].p_idempotency_key);
        assert.notEqual(writes[1].p_idempotency_key, writes[2].p_idempotency_key);
        assert.equal(writes[2].p_trip_id, trip.supabaseId);
        assert.equal(writes[2].p_receipt.payment_method, null);
        assert.equal(writes[2].p_receipt.note, 'changed');
        await assert.rejects(() => upsertSupabaseReceipt(session, state, { ...receipt, total: -1 }), /負數退款/);
        assert.equal(requests.filter(r => r.resource === 'upsert_shared_trip_receipt').length, 3,
          'A refund cannot be sent to an RPC that silently clamps it to zero');
        if (size > 1) {
          const expense: Receipt = { ...receipt, total: 10.01, currency: 'USD', personId: 'p0', splitMode: 'shared',
            splitType: 'percent', splits: [{ personId: 'p0', pct: 70 }, { personId: 'p1', pct: 30 }],
            payers: [{ personId: 'p0', amount: 6.01 }, { personId: 'p1', amount: 4 }] };
          const repayment: Receipt = { ...receipt, total: 1.19, currency: 'USD', splitMode: 'private',
            recordKind: 'settlement', isSettlement: true, personId: 'p1', beneficiaryId: 'p0' };
          const before = requests.length;
          for (const entry of [expense, repayment]) {
            await assert.rejects(() => upsertSupabaseReceipt(session, state, { ...entry, visibility: 'private' }), /23514/);
          }
          assert.equal(requests.length, before);
          for (const entry of [expense, repayment]) {
            const result = await upsertSupabaseReceipt(session, state, entry);
            assert.equal(result.recordKind, entry.recordKind || 'expense');
            assert.equal(result.personId, entry.personId);
            assert.equal(result.beneficiaryId, entry.beneficiaryId);
            assert.equal(result.splitMode, entry.splitMode);
            assert.equal(result.splitType, entry.splitType);
            assert.deepEqual(result.splits, entry.splits);
            assert.deepEqual(result.payers, entry.payers);
            assert.equal(result.total, entry.total);
            cases++;
          }
        }
        cases++;
      }
      if (role === 'owner') {
        const id = uuid(seq + 9_000);
        const upload = (photoThumb: string, expected: string | null = null) => syncReceiptPhoto(session, {
          id, ownerId: userId, supabaseId: id, tripId: trip.id, store: 'Test', date: trip.startDate,
          total: 1, category: 'food', payment: 'cash', photoThumb, _photoChange: { kind: 'replace', expected },
        }, () => true);
        const first = await upload('/9j/2Q==');
        assert.equal(first.error, undefined);
        const path = first.receipt.supabasePhotoPath!;
        assert.ok(path.startsWith(userId + '/' + id + '-'));
        const retry = await upload('/9j/2Q==');
        assert.equal(retry.receipt.supabasePhotoPath, path);
        const other = await upload('/9j/AQ==', path);
        assert.equal(other.error, undefined);
        assert.notEqual(other.receipt.supabasePhotoPath, path, 'replacing bytes must never overwrite the previous object');
        const stale = await upload('/9j/Ag==', uuid(99_999) + '/elsewhere.jpg');
        assert.equal(stale.receipt._photoChange?.conflict?.current, other.receipt.supabasePhotoPath);
        const files = requests.filter(r => r.resource === 'receipt_photos' && r.body);
        assert.deepEqual(files.map(f => f.method), ['POST', 'PATCH']);
        assert.deepEqual(files.map(f => f.body.file_size), [4, 4]);
        assert.equal(requests.filter(r => r.url.pathname.includes('/object/')).length, 2);
        assert.match((await upload('x'.repeat(8_000_001))).error || '', /太大/);
        assert.match((await upload('data:image/jpeg;base64,')).error || '', /空白/);
        assert.match((await upload('AA==')).error || '', /未能讀取/);
        cases++;
      }
    }
  }

  for (const legacy of [false, true]) for (const background of [false, true]) {
    for (const days of [1, 2, 6, 11]) {
      const userId = uuid(++seq);
      const session = { access_token: 'synthetic-session', user: { id: userId } } as Session;
      const local = createTripProfile({ name: 'Fixture', now: seq, startDate: '2026-04-01', endDate: '2026-04-' + String(days).padStart(2, '0') });
      const writes: Recorded[] = [];
      globalThis.fetch = async (input, init) => {
        const req = new Request(input, init);
        const url = new URL(req.url);
        assert.equal(url.origin, origin);
        const resource = url.pathname.split('/').pop()!;
        if (req.method === 'GET') return Response.json(resource === 'profiles' ? [{ id: userId, ...profile }] : []);
        const body = await req.json();
        writes.push({ method: req.method, resource, body, url });
        if (legacy && resource === 'trips' && 'trip_intelligence' in body) {
          return Response.json({ code: 'PGRST204', message: "Could not find the 'country_code' column" }, { status: 400 });
        }
        return new Response(null, { status: 204 });
      };
      const primary = ['USD', 'HKD', 'KRW', 'EUR'][[1, 2, 6, 11].indexOf(days)];
      local.currencies = Array.from(new Set(['HKD', primary]));
      local.budget = 123;
      const selected = { ...local, id: 'unrelated-trip' };
      const customItinerary = [{ ...selected.itinerary[0], note: 'Other trip only', spots: [{ name: 'Other trip only' }] }];
      const result = background
        ? await upsertSupabaseTrip(session, { ...DEFAULT_STATE, trips: [selected, local], activeTripId: selected.id, customItinerary }, { ...local, itinerary: [] })
        : await upsertSupabaseTrip(session, { ...DEFAULT_STATE, trips: [local], activeTripId: local.id }, local);
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.equal(result.id, local.id);
      assert.equal(result.itinerary.length, days);
      const tripWrites = writes.filter(r => r.resource === 'trips');
      assert.equal(tripWrites.length, legacy ? 2 : 1);
      assert.ok(!JSON.stringify(tripWrites).includes('Other trip only'), 'Missing days must not import another trip’s stops or notes');
      assert.ok(tripWrites.every(r => r.body.budget_currency === primary && r.body.trip_currency === primary && r.body.budget_amount === 123));
      assert.ok(tripWrites.every(r => r.method === 'POST' && r.body.id === result.supabaseId && r.body.owner_id === userId));
      assert.ok(writes.some(r => r.resource === 'trip_members' && r.body.role === 'owner' && r.body.user_id === userId && r.body.trip_id === result.supabaseId));
      cases++;
    }
  }
  for (const hadPreviousCopy of [false, true]) {
    for (const source of ['device_trip', '旅程', 'imported-2019']) {
      const userId = uuid(++seq);
      const session = { access_token: 'synthetic-session', user: { id: userId } } as Session;
      const trip = { ...createTripProfile({ name: 'Saved trip', now: seq }), supabaseId: uuid(seq + 4_000),
        id: source, notionPageId: 'old-page' };
      const previousId = uuid(seq + 5_000);
      const state = { ...DEFAULT_STATE, trips: [trip], activeTripId: trip.id };
      let denied = 0;
      let lookup = 0;
      let unavailable = true;
      const copied: any[] = [];
      let stored: any;
      globalThis.fetch = async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        assert.equal(url.origin, origin);
        const resource = url.pathname.split('/').pop();
        if (resource === 'profiles' && request.method === 'GET') return Response.json([{ id: userId, ...profile }]);
        if (resource === 'trip_members') return new Response(null, { status: 204 });
        assert.equal(resource, 'trips');
        if (request.method === 'GET') {
          if (url.searchParams.has('legacy_source_id')) {
            assert.equal(url.searchParams.get('owner_id'), 'eq.' + userId);
            assert.equal(url.searchParams.get('legacy_source_id'), 'eq.' + source + '__u_' + userId.slice(0, 8));
            lookup++;
            if (unavailable) return Response.json({ code: 'fixture_read_error', message: 'saved copy lookup unavailable' }, { status: 400 });
            return Response.json(hadPreviousCopy ? [{ id: previousId }] : []);
          }
          return Response.json(stored && url.searchParams.get('id') === 'eq.' + stored.id ? [stored] : []);
        }
        if (request.method === 'PATCH') {
          assert.equal(url.searchParams.get('id'), 'eq.' + stored.id);
          stored = { ...stored, ...await request.json() };
          copied.push(stored);
          return Response.json(stored);
        }
        assert.equal(request.method, 'POST');
        const body = await request.json();
        if (body.id === trip.supabaseId) {
          denied++;
          return Response.json({ code: '42501', message: 'permission denied' }, { status: 403 });
        }
        stored = { ...body, itinerary_version: 1 };
        copied.push(stored);
        return Response.json(stored);
      };
      await assert.rejects(() => upsertSupabaseTrip(session, state, trip), (err: any) => /lookup unavailable/.test(err.message));
      assert.equal(copied.length, 0, 'A failed lookup cannot establish that a new copy is needed');
      unavailable = false;
      const first = await upsertSupabaseTrip(session, state, trip);
      const next = await upsertSupabaseTrip(session, state, trip);
      const relinked = await upsertSupabaseTrip(session, state, { ...first, notionPageId: 'new-page' });
      const staleRetry = await upsertSupabaseTrip(session, state, trip);
      await new Promise(resolve => setTimeout(resolve, 0)); // Finish the asynchronous membership write inside this fixture.
      assert.notEqual(first.supabaseId, trip.supabaseId);
      assert.equal(next.supabaseId, first.supabaseId);
      assert.equal(first.notionPageId, undefined, 'A copy in another account cannot inherit the previous mirror page');
      if (hadPreviousCopy) assert.equal(first.supabaseId, previousId);
      assert.equal(denied, 2);
      assert.equal(lookup, 2);
      assert.equal(copied[0].notion_page_id, null);
      assert.equal(copied[0].owner_id, userId);
      assert.equal(copied[0].legacy_source_id, source + '__u_' + userId.slice(0, 8));
      assert.equal(copied[1].legacy_source_id, copied[0].legacy_source_id);
      assert.equal(copied[1].notion_page_id, null);
      assert.equal(relinked.notionPageId, 'new-page');
      assert.equal(staleRetry.notionPageId, 'new-page');
      assert.ok(copied.every(row => row.legacy_source_id === copied[0].legacy_source_id));
      cases++;
    }
  }

  const firstTrip = createTripProfile({ name: 'Locally selected', now: ++seq });
  const secondTrip = createTripProfile({ name: 'Other', now: ++seq });
  const draft: Receipt = { id: 'same-id', sourceId: 'same-id', tripId: firstTrip.id, store: 'Draft', total: 25,
    date: firstTrip.startDate, category: 'food', payment: 'cash', updatedAt: 10, photoThumb: 'new', _photoSyncedToSupabase: false };
  const cloud = { ...draft, id: 'cloud', store: 'Changed elsewhere', total: 50, updatedAt: 20,
    supabaseId: uuid(123), photoUrl: 'old-picture', _photoSyncedToSupabase: true, supabasePhotoPath: 'old-path' };
  const mirror = { ...draft, tripId: secondTrip.id, notionPageId: 'second-page', store: 'Different trip', updatedAt: 30 };
  for (const status of ['queued', 'error', 'failed'] as const) {
    const initial = { ...DEFAULT_STATE, trips: [firstTrip, secondTrip], activeTripId: firstTrip.id, receipts: [draft],
      syncQueue: [{ id: 'edit', type: 'receipt' as const, op: 'update' as const, entityId: draft.id, createdAt: 10,
        updatedAt: 10, attempts: 1, status, error: status === 'queued' ? 'Network error' : '40001 version conflict' }] };
    const merged = mergePulledData(mergePulledData(initial, [cloud, mirror]), [cloud, mirror]);
    assert.equal(merged.receipts.length, 2, 'A mirror SourceID reused in another trip must not collide');
    const local = merged.receipts.find(r => r.id === draft.id)!;
    assert.deepEqual([local.store, local.total, local.supabaseId, local.photoUrl, local.supabasePhotoPath],
      ['Draft', 25, cloud.supabaseId, undefined, undefined]);
    assert.equal(merged.receipts.find(r => r.tripId === secondTrip.id)?.store, 'Different trip');
    cases++;
  }
  for (const elapsed of [0, 1, 60_000, 86_400_000]) {
    for (const total of [-9.99, 0.01, 8000]) {
      const now = Date.now();
      const receipt: Receipt = { id: 'r1', tripId: firstTrip.id, sourceId: 's1', store: 'Local', total, category: 'food', payment: 'cash',
        date: firstTrip.startDate, updatedAt: now, syncStatus: 'queued', photoUrl: 'old' };
      const other = { ...receipt, id: 'remote', store: 'Stale', total: 998, updatedAt: now - elapsed,
        photoUrl: 'rotated-' + elapsed, supabaseId: uuid(seq + 7000) };
      const result = mergePulledData({ ...DEFAULT_STATE, trips: [firstTrip, secondTrip], activeTripId: firstTrip.id, receipts: [receipt] },
        [other], [{ ...secondTrip, active: true, updatedAt: now + 3 }]);
      assert.equal(result.activeTripId, firstTrip.id);
      assert.equal(result.receipts.length, 1);
      assert.deepEqual([result.receipts[0].store, result.receipts[0].total, result.receipts[0].syncStatus], ['Local', total, 'queued']);
      assert.equal(result.receipts[0].photoUrl, other.photoUrl);
      assert.equal(result.receipts[0].supabaseId, other.supabaseId);
      cases++;
    }
  }
  for (const status of ['error', 'offline', 'pulling', 'pushing', 'queued', 'idle']) {
    const restored = normalizeState({ ...DEFAULT_STATE, globalSyncStatus: status, syncError: 'Pull failed', syncQueue: [] });
    const actionable = status === 'error' || status === 'offline';
    assert.deepEqual([restored.globalSyncStatus, restored.syncError], actionable ? [status, 'Pull failed'] : ['idle', '']);
    cases++;
  }
  for (const error of ['503 service unavailable', 'connection timed out', '40001 version conflict', 'permission denied']) {
    for (const status of ['error', 'failed', 'syncing']) {
      for (let attempts = 0; attempts <= MAX_SYNC_RETRY_ATTEMPTS + 1; attempts++) {
        const item = { id: 'q', type: 'receipt', entityId: 'r', op: 'update', status, attempts, error, updatedAt: 1, createdAt: 1 };
        const restored = normalizeState({ ...DEFAULT_STATE, globalSyncStatus: 'error', syncError: 'Stale message', syncQueue: [item] });
        const terminal = error.startsWith('40001') || attempts >= MAX_SYNC_RETRY_ATTEMPTS;
        const requeued = !terminal && (status === 'syncing' || error === '503 service unavailable' || error === 'connection timed out');
        assert.equal(restored.syncQueue[0].status, requeued ? 'queued' : terminal ? 'error' : status);
        assert.equal(restored.globalSyncStatus, requeued ? 'queued' : 'error');
        assert.equal(restored.syncError, requeued ? '' : error);
        assert.equal(restored.syncQueue[0].attempts, attempts);
        cases++;
      }
    }
  }
  console.log(cases + ' generated cloud write, merge and persisted queue cases passed');
} finally {
  globalThis.fetch = originalFetch;
}
