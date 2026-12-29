import assert from 'node:assert/strict';
import { createServer } from 'vite';
import type { SnapshotAdapter } from '../src/lib/scopedPersistence.ts';
import { DEFAULT_STATE } from '../src/lib/constants.ts';

const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
});
const persistenceModule: typeof import('../src/lib/scopedPersistence.ts') =
  await server.ssrLoadModule('/src/lib/scopedPersistence.ts');
const { createScopedPersistence } = persistenceModule;

const { stripSensitiveState } = await server.ssrLoadModule('/src/lib/sanitizeState.ts');
const signed = 'https://photo-fixture.supabase.co/storage/v1/object/sign/receipt-photos/synthetic.png?token=synthetic-capability';
const photoState = { ...DEFAULT_STATE, receipts: [
  { id: 'signed', store: 'Synthetic', photoUrl: signed, supabasePhotoPath: 'owner/synthetic.png', photoThumb: 'data:image/png;base64,synthetic' },
  { id: 'local', store: 'Synthetic local', photoUrl: 'data:image/png;base64,synthetic' },
] };
const safePhotos = stripSensitiveState(photoState);
assert.equal(safePhotos.receipts[0].photoUrl, undefined);
assert.equal(safePhotos.receipts[0].supabasePhotoPath, 'owner/synthetic.png');
assert.equal(safePhotos.receipts[0].photoThumb, photoState.receipts[0].photoThumb);
assert.equal(safePhotos.receipts[1].photoUrl, photoState.receipts[1].photoUrl);
assert.equal(photoState.receipts[0].photoUrl, signed); // In-memory preview remains usable.

function memoryAdapter(initial: unknown = null, failure: 'read' | 'write' | null = null) {
  let value = initial;
  const adapter: SnapshotAdapter = {
    async load() {
      if (failure === 'read') throw new Error('read failed');
      return value;
    },
    async save(_scope, next) {
      if (failure === 'write') throw new Error('write failed');
      value = structuredClone(next);
    },
  };
  return { adapter, read: () => value };
}

const indexedOnly = memoryAdapter({
  ...DEFAULT_STATE,
  settingsUpdatedAt: 20,
  trips: [{ ...DEFAULT_STATE.trips[0], id: 'cloud-trip' }],
  activeTripId: 'cloud-trip',
});
let persistence = createScopedPersistence(memoryAdapter().adapter, indexedOnly.adapter);
let state = await persistence.hydrateScope('supabase:user-1', 'member@example.com');
assert.equal(state.activeTripId, 'cloud-trip');
assert.equal(state.trips.some((trip) => trip.id === DEFAULT_STATE.activeTripId), false);

// Demo-key scrub: per-trip maps and date range keyed by the demo trip must not leak to
// non-boss supabase users even when the demo trip itself is filtered out.
const demoMaps = memoryAdapter({
  ...DEFAULT_STATE,
  peopleByTripId: {
    [DEFAULT_STATE.activeTripId]: [{ id: 'p_demo', name: 'Demo Person', emoji: '👤', color: '#000' }],
    'cloud-trip': [{ id: 'p_real', name: 'Real Person', emoji: '👤', color: '#111' }],
  },
  shareRatiosByTripId: {
    [DEFAULT_STATE.activeTripId]: { p_demo: 50 },
    'cloud-trip': { p_real: 100 },
  },
  trips: [{ ...DEFAULT_STATE.trips[0], id: 'cloud-trip', name: 'Cloud Trip', active: true }],
  activeTripId: 'cloud-trip',
});
persistence = createScopedPersistence(demoMaps.adapter, memoryAdapter().adapter);
state = await persistence.hydrateScope('supabase:user-1', 'member@example.com');
assert.equal(DEFAULT_STATE.activeTripId in (state.peopleByTripId || {}), false);
assert.equal(DEFAULT_STATE.activeTripId in (state.shareRatiosByTripId || {}), false);
assert.equal(state.peopleByTripId?.['cloud-trip']?.[0]?.id, 'p_real');

const demoOnlyMaps = memoryAdapter({
  ...DEFAULT_STATE,
  peopleByTripId: { [DEFAULT_STATE.activeTripId]: [{ id: 'p_demo', name: 'Demo Person', emoji: '👤', color: '#000' }] },
  shareRatiosByTripId: { [DEFAULT_STATE.activeTripId]: { p_demo: 50 } },
  trips: [DEFAULT_STATE.trips[0]],
  activeTripId: DEFAULT_STATE.activeTripId,
  tripDateRange: { start: '2026-04-20', end: '2026-04-25' },
  tripName: '名古屋 2026',
  customItinerary: DEFAULT_STATE.trips[0].itinerary,
});
persistence = createScopedPersistence(demoOnlyMaps.adapter, memoryAdapter().adapter);
state = await persistence.hydrateScope('supabase:user-1', 'member@example.com');
assert.equal(state.trips.length, 0);
assert.equal(state.tripName, '');
assert.deepEqual(state.tripDateRange, { start: '', end: '' });
assert.equal(state.customItinerary, null);
assert.equal(DEFAULT_STATE.activeTripId in (state.peopleByTripId || {}), false);

const localNewer = memoryAdapter({
  ...DEFAULT_STATE,
  settingsUpdatedAt: 30,
  receipts: [{ id: 'r1', store: 'local', total: 2, date: '2026-01-01', category: 'other', payment: 'cash', updatedAt: 30 }],
});
const indexedOlder = memoryAdapter({
  ...DEFAULT_STATE,
  settingsUpdatedAt: 10,
  receipts: [{ id: 'r1', store: 'indexed', total: 1, date: '2026-01-01', category: 'other', payment: 'cash', updatedAt: 10 }],
});
persistence = createScopedPersistence(localNewer.adapter, indexedOlder.adapter);
state = await persistence.hydrateScope('local', 'vc06456@gmail.com');
assert.equal(state.receipts[0].store, 'local');

const indexedGlobalNewer = memoryAdapter({
  ...DEFAULT_STATE,
  settingsUpdatedAt: 40,
  receipts: [
    { id: 'r1', store: 'indexed-old-receipt', total: 1, date: '2026-01-01', category: 'other', payment: 'cash', updatedAt: 10 },
    { id: 'r2', store: 'indexed-new', total: 3, date: '2026-01-02', category: 'other', payment: 'cash', updatedAt: 40 },
  ],
});
persistence = createScopedPersistence(localNewer.adapter, indexedGlobalNewer.adapter);
state = await persistence.hydrateScope('local', 'vc06456@gmail.com');
assert.equal(state.receipts.find((receipt) => receipt.id === 'r1')?.store, 'local');
assert.equal(state.receipts.find((receipt) => receipt.id === 'r2')?.store, 'indexed-new');

const scopedLocal = memoryAdapter({
  ...DEFAULT_STATE,
  trips: [{ ...DEFAULT_STATE.trips[0], id: 'scope-b-trip' }],
  activeTripId: 'scope-b-trip',
  receipts: [],
});
const scopedIndexed = memoryAdapter({
  receipts: [{
    id: 'indexed-private-b',
    store: 'Indexed Private B',
    total: 1200,
    date: '2026-05-04',
    category: 'food',
    payment: 'cash',
    tripId: 'scope-b-trip',
    createdAt: 40,
  }],
});
persistence = createScopedPersistence(scopedLocal.adapter, scopedIndexed.adapter);
state = await persistence.hydrateScope('supabase:user-b', 'user-b@example.com');
assert.equal(state.activeTripId, 'scope-b-trip');
assert.equal(state.receipts[0]?.id, 'indexed-private-b');

const poisoned = memoryAdapter({ ...DEFAULT_STATE, kimiKey: 'must-not-survive' });
persistence = createScopedPersistence(poisoned.adapter, memoryAdapter(null, 'read').adapter);
state = await persistence.hydrateScope('local', 'vc06456@gmail.com');
assert.equal('kimiKey' in state, false);

const poisonedScopedLocal = memoryAdapter({
  ...DEFAULT_STATE,
  credentialSession: 'local-snapshot-session',
  credentialSessionExpiresAt: 99_999,
  credentialBrokerUrl: 'https://poisoned.example/broker',
  trips: [{
    ...DEFAULT_STATE.trips[0],
    id: 'poisoned-trip',
    sharing: {
      role: 'owner',
      isShared: true,
      memberCount: 1,
      pendingInviteCount: 1,
      invites: [{ id: 'local-invite', email: 'local@example.com', role: 'editor', token: 'local-invite-token' }],
    },
  }],
});
const poisonedScopedIndexed = memoryAdapter({
  ...DEFAULT_STATE,
  settingsUpdatedAt: 10,
  credentialSession: 'indexed-snapshot-session',
  credentialSessionExpiresAt: 88_888,
  trips: [{
    ...DEFAULT_STATE.trips[0],
    id: 'poisoned-trip',
    sharing: {
      role: 'owner',
      isShared: true,
      memberCount: 1,
      pendingInviteCount: 1,
      invites: [{ id: 'indexed-invite', email: 'indexed@example.com', role: 'editor', token: 'indexed-invite-token' }],
    },
  }],
});
persistence = createScopedPersistence(poisonedScopedLocal.adapter, poisonedScopedIndexed.adapter);
state = await persistence.hydrateScope('supabase:user-1', 'member@example.com');
assert.equal(state.credentialSession, '');
assert.equal(state.credentialSessionExpiresAt, 0);
assert.notEqual(state.credentialBrokerUrl, 'https://poisoned.example/broker');
assert.equal('token' in (state.trips[0]?.sharing?.invites?.[0] || {}), false);

const oldLiveReceipt = {
  id: 'receipt-live',
  sourceId: 'receipt-source',
  tripId: 'tombstone-trip',
  store: 'Old live receipt',
  total: 2,
  date: '2026-01-01',
  category: 'other',
  payment: 'cash',
  updatedAt: 10,
  syncRevision: 1,
};
const newerTombstone = {
  supabaseId: 'receipt-live',
  sourceId: 'receipt-source',
  tripId: 'tombstone-trip',
  version: 1,
  syncRevision: 1,
  deletedAt: 20,
  pending: true,
};
persistence = createScopedPersistence(
  memoryAdapter({ ...DEFAULT_STATE, receipts: [oldLiveReceipt] }).adapter,
  memoryAdapter({ ...DEFAULT_STATE, receiptTombstones: { 'tombstone-trip::receipt-source': newerTombstone } }).adapter,
);
state = await persistence.hydrateScope('local', 'vc06456@gmail.com');
assert.equal(state.receipts.some((receipt) => receipt.id === oldLiveReceipt.id), false);
assert.deepEqual(state.receiptTombstones, { 'tombstone-trip::receipt-source': newerTombstone });

const oldTombstone = { ...newerTombstone, deletedAt: 10, pending: false };
const newerLiveReceipt = { ...oldLiveReceipt, updatedAt: 20, syncRevision: 2, store: 'New live receipt' };
persistence = createScopedPersistence(
  memoryAdapter({ ...DEFAULT_STATE, receiptTombstones: { 'tombstone-trip::receipt-source': oldTombstone } }).adapter,
  memoryAdapter({ ...DEFAULT_STATE, receipts: [newerLiveReceipt] }).adapter,
);
state = await persistence.hydrateScope('local', 'vc06456@gmail.com');
assert.equal(state.receipts.find((receipt) => receipt.id === newerLiveReceipt.id)?.store, 'New live receipt');
assert.equal(state.receiptTombstones?.['tombstone-trip::receipt-source'], undefined);

const terminalSnapshot = {
  ...DEFAULT_STATE,
  syncQueue: [{
    id: 'sync-conflict',
    type: 'receipt',
    entityId: 'conflict',
    op: 'update',
    status: 'error',
    attempts: 3,
    error: '40001 version conflict',
    createdAt: 1,
    updatedAt: 2,
  }],
};
persistence = createScopedPersistence(
  memoryAdapter(terminalSnapshot).adapter,
  memoryAdapter(terminalSnapshot).adapter,
);
state = await persistence.hydrateScope('local', 'vc06456@gmail.com');
assert.equal(state.syncQueue[0].status, 'error');
assert.equal(state.syncQueue[0].attempts, 3);
assert.equal(state.syncQueue[0].error, '40001 version conflict');

const malformedPrimary = memoryAdapter('not-an-app-state');
persistence = createScopedPersistence(malformedPrimary.adapter, indexedOnly.adapter);
state = await persistence.hydrateScope('supabase:user-1', 'member@example.com');
assert.equal(state.activeTripId, 'cloud-trip');

const healthy = memoryAdapter();
persistence = createScopedPersistence(memoryAdapter(null, 'write').adapter, healthy.adapter);
const degraded = await persistence.persistScope('local', 'vc06456@gmail.com', DEFAULT_STATE);
assert.deepEqual(degraded, {
  localStorage: 'failed',
  indexedDb: 'succeeded',
  status: 'degraded',
  error: 'localStorage write failed',
});
assert.ok(healthy.read());

// persistScope must scrub demo state like hydrate — a public supabase user's snapshot
// never carries the demo trip, roster, or itinerary.
const persistScrub = memoryAdapter();
const persistScrubIndexed = memoryAdapter();
persistence = createScopedPersistence(persistScrub.adapter, persistScrubIndexed.adapter);
await persistence.persistScope('supabase:user-1', 'member@example.com', {
  ...DEFAULT_STATE,
  peopleByTripId: {
    [DEFAULT_STATE.activeTripId]: [{ id: 'p_demo', name: 'Demo Person', emoji: '👤', color: '#000' }],
    'cloud-trip': [{ id: 'p_real', name: 'Real Person', emoji: '👤', color: '#111' }],
  },
  shareRatiosByTripId: {
    [DEFAULT_STATE.activeTripId]: { p_demo: 50 },
    'cloud-trip': { p_real: 100 },
  },
  trips: [
    { ...DEFAULT_STATE.trips[0] },
    { ...DEFAULT_STATE.trips[0], id: 'cloud-trip', name: 'Cloud Trip', active: true },
  ],
  activeTripId: 'cloud-trip',
});
const scrubbedLocal = persistScrub.read() as typeof DEFAULT_STATE;
const scrubbedIndexed = persistScrubIndexed.read() as typeof DEFAULT_STATE;
for (const snapshot of [scrubbedLocal, scrubbedIndexed]) {
  assert.equal(snapshot.trips.some((trip) => trip.id === DEFAULT_STATE.activeTripId), false);
  assert.equal(DEFAULT_STATE.activeTripId in (snapshot.peopleByTripId || {}), false);
  assert.equal(DEFAULT_STATE.activeTripId in (snapshot.shareRatiosByTripId || {}), false);
  assert.ok((snapshot.receipts || []).every((receipt) => receipt.tripId !== DEFAULT_STATE.activeTripId));
}

// A partial snapshot with the HIGHER settingsUpdatedAt but missing displayCurrency must
// not blank the value the other side holds (undefined-injection via settingsPatch).
// Real localStorage/IDB snapshots omit the key (JSON.stringify drops undefined).
const partialSettingsSnapshot = {
  ...DEFAULT_STATE,
  settingsUpdatedAt: 30,
  receipts: [],
} as Record<string, unknown>;
delete partialSettingsSnapshot.displayCurrency;
const fullSettingsSnapshot = {
  ...DEFAULT_STATE,
  settingsUpdatedAt: 10,
  displayCurrency: 'JPY',
  receipts: [],
};
const partialSettings = memoryAdapter(partialSettingsSnapshot);
const fullSettings = memoryAdapter(fullSettingsSnapshot);
persistence = createScopedPersistence(fullSettings.adapter, partialSettings.adapter);
state = await persistence.hydrateScope('local', 'vc06456@gmail.com');
assert.equal(state.displayCurrency, 'JPY', 'missing settings field must not blank the other side');

// The same guard applies in the other direction (local partial, indexed full).
persistence = createScopedPersistence(partialSettings.adapter, fullSettings.adapter);
state = await persistence.hydrateScope('local', 'vc06456@gmail.com');
assert.equal(state.displayCurrency, 'JPY');

const failed = await createScopedPersistence(
  memoryAdapter(null, 'write').adapter,
  memoryAdapter(null, 'write').adapter,
).persistScope('local', 'vc06456@gmail.com', DEFAULT_STATE);
assert.deepEqual(failed, {
  localStorage: 'failed',
  indexedDb: 'failed',
  status: 'failed',
  error: 'localStorage write failed; IndexedDB write failed',
});

// A newer receipt elsewhere must not let an older trip overwrite its newer copy.
const tripId = 'fresh-trip';
persistence = createScopedPersistence(
  memoryAdapter({ ...DEFAULT_STATE, trips: [{ ...DEFAULT_STATE.trips[0], id: tripId, name: 'new trip', updatedAt: 60 }], settingsUpdatedAt: 10 }).adapter,
  memoryAdapter({ ...DEFAULT_STATE, trips: [{ ...DEFAULT_STATE.trips[0], id: tripId, name: 'old trip', updatedAt: 20 }], settingsUpdatedAt: 100 }).adapter,
);
state = await persistence.hydrateScope('local', 'vc06456@gmail.com');
assert.equal(state.trips.find(t => t.id === tripId)?.name, 'new trip');
assert.equal(state.settingsUpdatedAt, 100);
persistence = createScopedPersistence(
  memoryAdapter({ ...DEFAULT_STATE, deletedTripIds: [tripId] }).adapter,
  memoryAdapter({ ...DEFAULT_STATE, trips: [{ ...DEFAULT_STATE.trips[0], id: tripId }], receipts: [{ ...oldLiveReceipt, tripId }] }).adapter,
);
state = await persistence.hydrateScope('local', 'vc06456@gmail.com');
assert.equal(state.trips.some(t => t.id === tripId), false);
assert.equal(state.receipts.some(r => r.tripId === tripId), false);

// A read failure is not evidence that this is a new installation. Never
// allow the startup snapshot to overwrite an unreadable store.
const noAccess = memoryAdapter({ ...DEFAULT_STATE, budget: 723 }, 'read');
await assert.rejects(createScopedPersistence(noAccess.adapter, memoryAdapter(null, 'read').adapter)
  .hydrateScope('local', null), /unreadable/);
await assert.rejects(createScopedPersistence(noAccess.adapter, memoryAdapter().adapter)
  .hydrateScope('local', null), /unreadable/);
const malformed = memoryAdapter({ receipts: [null], trips: 'not an array' });
const usable = memoryAdapter({ ...DEFAULT_STATE, budget: 100 });
persistence = createScopedPersistence(malformed.adapter, usable.adapter);
let barrier = {};
state = await persistence.hydrateScope('local', null, value => { barrier = value; });
assert.equal(state.budget, 100);
assert.deepEqual(barrier, { localStorage: true, indexedDb: false });
assert.equal((await persistence.persistScope('local', null, { ...state, budget: 444 }, { barrier })).status, 'degraded');
assert.deepEqual(malformed.read(), { receipts: [null], trips: 'not an array' });
assert.equal((usable.read() as typeof DEFAULT_STATE).budget, 444);

// An older mirror can have a different local id for the same SourceID.
// Retain the pending edit, cloud identity, and the distinct same-source row
// in the other trip. Equal local ids across trips are not a match either.
const tripA = { ...DEFAULT_STATE.trips[0], id: 'alpha', active: true };
const tripB = { ...tripA, id: 'beta', active: false };
const base = { ...DEFAULT_STATE, trips: [tripA, tripB], activeTripId: tripA.id };
const edit = { ...oldLiveReceipt, id: 'draft', tripId: 'alpha', sourceId: 'alpha::shared-source', updatedAt: 100, store: 'edited' };
const replica = { ...edit, id: 'server', sourceId: 'shared-source', updatedAt: 30, supabaseId: 'cloud-id', store: 'older' };
const other = { ...replica, id: 'draft', tripId: 'beta', supabaseId: 'other-cloud', store: 'separate' };
const unsent = { ...base, receipts: [edit], syncQueue: [{ ...terminalSnapshot.syncQueue[0], entityId: 'draft' }] };
const stale = { ...base, receipts: [replica, other] };
for (const [a, b] of [[unsent, stale], [stale, unsent]]) {
  state = await createScopedPersistence(memoryAdapter(a).adapter, memoryAdapter(b).adapter).hydrateScope('local', null);
  assert.equal(state.receipts.length, 2);
  assert.equal(new Set(state.receipts.map(r => r.id)).size, 2);
  const pending = state.receipts.find(r => r.tripId === 'alpha')!;
  assert.equal(pending.id, state.syncQueue[0].entityId);
  assert.equal(pending.store, 'edited');
  assert.equal(pending.supabaseId, 'cloud-id');
  assert.equal(state.receipts.find(r => r.tripId === 'beta')?.store, 'separate');
  assert.equal(state.syncQueue[0].status, 'error');
}

// A partial write after a purge or a resolved conflict must not bring the
// removed data back from the old mirror, even if that row's clock is ahead.
const before = { ...unsent, __compactWrite: { writer: 'phone', sequence: 1, parents: [] } };
for (const cursor of [{ writer: 'phone', sequence: 2, parents: [] }, { writer: 'next', sequence: 1, parents: ['phone:1'] }]) {
  const after = { ...base, trips: [tripB], activeTripId: 'beta', receipts: [], syncQueue: [], __compactWrite: cursor };
  for (const [a, b] of [[before, after], [after, before]]) {
    state = await createScopedPersistence(memoryAdapter(a).adapter, memoryAdapter(b).adapter).hydrateScope('local', null);
    assert.deepEqual(state.receipts, []);
    assert.deepEqual(state.syncQueue, []);
    assert.deepEqual(state.trips.map(t => t.id), ['beta']);
    assert.ok(!('__compactWrite' in state));
  }
}

// Ledger-level clocks are not receipt acknowledgements. Two disjoint mirrors
// may have different local ids for the same edit; keep terminal work bound
// to the correct surviving row, including a reused id from a second trip.
const newerTripClock = { ...base, syncQueue: [], settingsUpdatedAt: 91_000,
  receipts: [replica, { ...other, updatedAt: 60_000 }] };
for (const [a, b] of [[unsent, newerTripClock], [newerTripClock, unsent]]) {
  state = await createScopedPersistence(memoryAdapter(a).adapter, memoryAdapter(b).adapter).hydrateScope('local', null);
  const changed = state.receipts.find(row => row.tripId === 'alpha')!;
  assert.equal(changed.store, 'edited');
  assert.equal(changed.supabaseId, 'cloud-id');
  assert.equal(state.syncQueue.length, 1);
  assert.equal(state.syncQueue[0].entityId, changed.id);
  assert.equal(state.syncQueue[0].error, '40001 version conflict');
  assert.equal(state.syncQueue[0].attempts, 3);
  assert.notEqual(changed.id, state.receipts.find(row => row.tripId === 'beta')?.id);
}

// A different explicit SourceID must remain a different receipt even if
// two old clients happened to generate the very same local row id.
const reused = { ...edit, sourceId: 'distinct', updatedAt: 230, store: 'distinct' };
state = await createScopedPersistence(memoryAdapter({ ...base, receipts: [reused], settingsUpdatedAt: 90_000 }).adapter,
  memoryAdapter(unsent).adapter).hydrateScope('local', null);
assert.equal(state.receipts.length, 2);
assert.equal(new Set(state.receipts.map(r => r.id)).size, 2);
assert.equal(state.receipts.find(row => row.store === 'edited')?.id, state.syncQueue[0].entityId);

// Don't requeue an already superseded payload just because the other
// mirror still holds it.
const newerRow = { ...newerTripClock, receipts: [{ ...replica, updatedAt: 400, syncStatus: 'synced' }] };
state = await createScopedPersistence(memoryAdapter(unsent).adapter, memoryAdapter(newerRow).adapter)
  .hydrateScope('local', null);
assert.equal(state.syncQueue.length, 0);
assert.equal(state.receipts[0].store, 'older');

// Legacy clients have no writer cursor. An explicit leave still wins over
// a high timestamp, in either storage direction.
const left = { ...base, tripAccessRevision: 2, trips: [tripB], activeTripId: 'beta', receipts: [], syncQueue: [] };
for (const [a, b] of [[left, newerTripClock], [newerTripClock, left]]) {
  state = await createScopedPersistence(memoryAdapter(a).adapter, memoryAdapter(b).adapter).hydrateScope('local', null);
  assert.deepEqual(state.trips.map(t => t.id), ['beta']);
  assert.equal(state.tripAccessRevision, 2);
  assert.deepEqual(state.receipts, []);
}
for (const invalid of [{ trips: [[]] }, { receiptTombstones: { bad: null } }, { deletedTripIds: 'bad' }]) {
  await assert.rejects(createScopedPersistence(memoryAdapter(invalid).adapter, memoryAdapter().adapter)
    .hydrateScope('local', null), /unreadable/);
}

// A failed read with no journal entries is actionable for an account. A
// detached device ledger must not present retry for a destination it lost.
for (const status of ['error', 'offline']) {
  const failedPull = { receipts: [], syncQueue: [], globalSyncStatus: status, syncError: 'pull refused' };
  for (const scope of ['local', 'supabase:fixture']) {
    const recovered = await createScopedPersistence(memoryAdapter(failedPull).adapter, memoryAdapter().adapter)
      .hydrateScope(scope, null);
    assert.deepEqual([recovered.globalSyncStatus, recovered.syncError],
      scope === 'local' ? ['idle', ''] : [status, 'pull refused']);
  }
}

console.log('scoped persistence tests passed');
await server.close();
