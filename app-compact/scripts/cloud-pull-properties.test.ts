import assert from 'node:assert/strict';
import type { Session } from '@supabase/supabase-js';
import { DEFAULT_STATE } from '../src/lib/constants';

const origin = 'https://compact-fixture.supabase.co';
const ids = (i: number) => '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
const trip = { id: ids(9000), owner_id: ids(9001), name: 'Synthetic', start_date: '2026-10-22', end_date: '2026-10-23' };
const user = { id: trip.owner_id, display_name: 'Fixture', avatar_url: 'fixture', home_currency: 'HKD', locale: 'en' };
const session = { access_token: 'synthetic-session', user } as unknown as Session;
let count = 0;
let photoIds: string[] = [];
let missingPhotoTable = false;
let unscopedTrip: string | null | undefined;
const memberId = ids(9002);
const memberName = () => '旅伴 ' + count;

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  assert.equal(url.origin, origin);
  if (request.url.length >= 8_192) return new Response('Request URI too long', { status: 414 });
  const table = url.pathname.split('/').pop();
  if (table === 'trip_member_display_names') {
    assert.deepEqual(await request.json(), { p_trip_ids: [trip.id] });
    return Response.json([{ user_id: memberId, display_name: memberName() }]);
  }
  if (table === 'receipt-photos' && request.method === 'POST') {
    const { paths, expiresIn } = await request.json() as { paths: string[]; expiresIn: number };
    assert.equal(expiresIn, 900);
    assert.equal(request.headers.get('authorization'), 'Bearer ' + session.access_token);
    return Response.json(paths.map(path => ({ path, signedURL: '/object/sign/' + path })));
  }
  assert.equal(request.method, 'GET');
  switch (table) {
    case 'trips': return Response.json([trip]);
    case 'profiles': return Response.json([user]);
    case 'receipts': {
      const offset = Number(url.searchParams.get('offset')) || 0;
      const limit = Number(url.searchParams.get('limit')) || 1_000;
      const rows = Array.from({ length: Math.max(0, Math.min(limit, count - offset)) }, (_, i) => ({
        id: ids(i + offset), trip_id: i === 0 && unscopedTrip !== undefined ? unscopedTrip : trip.id,
        owner_id: (i + offset) % 2 ? memberId : user.id, record_date: trip.start_date, amount: 1,
      }));
      return Response.json(rows);
    }
    case 'receipt_photos': {
      if (missingPhotoTable) return Response.json({ code: '42P01', message: 'Missing legacy table' }, { status: 404 });
      const requested = (url.searchParams.get('receipt_id') || '').slice(4, -1).split(',');
      photoIds.push(...requested);
      return Response.json(requested.map(id => ({ receipt_id: id, storage_path: id + '.jpg' })));
    }
    case 'trip_members': return Response.json([{ trip_id: trip.id, user_id: memberId, role: 'editor', status: 'active' }]);
    case 'trip_invites':
    case 'trip_backend_links':
    case 'trip_accounting_people': return Response.json([]);
    default: throw new Error('Unexpected fixture request to ' + table);
  }
};

try {
  const { pullSupabaseData, isSupabaseConfigured } = await import('../src/lib/supabase');
  assert.ok(isSupabaseConfigured(), 'Supply the synthetic Supabase URL and publishable key for this fixture');
  const counts = [0, 1, 99, 100, 101, 199, 200, 201, 253, 999, 1_000, 1_001, 1_003];
  for (count of counts) {
    photoIds = [];
    const result = await pullSupabaseData(session, DEFAULT_STATE);
    const expected = Array.from({ length: count }, (_, i) => ids(i));
    assert.deepEqual(photoIds, expected, 'Each active receipt is requested exactly once');
    assert.deepEqual(result.receipts.map(r => r.supabaseId), expected);
    for (const [index, r] of result.receipts.entries()) {
      assert.equal(r.tripId, result.trips[0].id);
      assert.equal(r.createdByLabel, index % 2 ? memberName() : 'You');
      assert.equal(r.supabasePhotoPath, r.supabaseId + '.jpg');
      assert.ok(r.photoUrl?.endsWith(r.supabasePhotoPath));
    }
  }
  count = 2;
  missingPhotoTable = true;
  const legacy = await pullSupabaseData(session, DEFAULT_STATE);
  assert.equal(legacy.receipts.length, 2);
  assert.equal(legacy.photoMetadataAvailable, false, 'An unsupported metadata table cannot prove that uploaded photos disappeared');
  missingPhotoTable = false;
  for (unscopedTrip of [null, '', 'default', 'dummy', ids(7999)]) {
    const result = await pullSupabaseData(session, DEFAULT_STATE);
    assert.deepEqual(result.receipts.map(r => r.supabaseId), [ids(1)], 'Only rows bound to a known trip enter local state');
  }
  console.log('Cloud pull photo and creator attribution passed for ' + counts.length + ' ledger sizes and five unknown trip IDs');
} finally {
  globalThis.fetch = originalFetch;
}
