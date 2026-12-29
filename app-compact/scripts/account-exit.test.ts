import assert from 'node:assert/strict';
import {
  accountFootprint, deleteConfirmedAccount, ExitIssue, exitMessage, matchesEmail,
} from '../../contracts/account-exit';
import {
  clearDeviceCopies, clearTrust, exitKey, removeDeviceEntry, snapshotBlocked,
  resetKey, resetStatus, startDeviceReset, watchDeviceScope,
} from '../../contracts/device-clearance';

const user = { id: 'owner', email: 'a@example.invalid' };
const other = { id: 'peer', email: user.email };
for (const invalid of [undefined, null, '', ' ', 'A', 'x@@example', 'x x@example']) {
  assert.equal(matchesEmail(invalid, invalid || ''), false);
}
assert.equal(matchesEmail(user.email, ' A@EXAMPLE.invalid '), true);
assert.equal(matchesEmail(user.email, 'a@example.invalid.b'), false);
assert.deepEqual(accountFootprint({
  trips: [{ id: 'a' }, { id: 'b', supabaseId: 'rb' }],
  receipts: [{ id: 'a' }, { id: 'b', supabaseId: 're', syncStatus: 'synced' },
    { id: 'c', supabaseId: 'rc', ledgerSyncStatus: 'conflict' }],
  syncQueue: [
    { type: 'trip', entityId: 'a', status: 'queued' },
    { type: 'receipt', entityId: 'a', status: 'failed' },
    { type: 'receipt', entityId: 'b', status: 'synced' },
    { type: 'delete-receipt', entityId: 'c', status: 'failed' },
    { type: 'settings', entityId: 'a', status: 'queued' },
  ],
}), { trips: 2, expenses: 3, unconfirmed: 4 });

for (const mode of ['blank', 'stale', 'replaced', 'session', 'changed', 'wrong-email', 'offline', '401', '409', '500',
  'absent', '202', 'lost', 'ok', 'empty']) {
  let active = mode !== 'stale';
  let deletes = 0;
  const action = deleteConfirmedAccount(user, mode === 'blank' ? '' : user.email, {
    active: () => active,
    verify: async () => {
      if (mode === 'offline') throw new Error('private-test');
      if (mode === 'replaced') active = false;
      return { data: { user: mode === 'changed' ? other : user }, error: null };
    },
    session: async () => {
      if (mode === 'session') active = false;
      return { data: { session: { user: mode === 'wrong-email' ? { ...user, email: 'b@example.invalid' } : user } }, error: null };
    },
    remove: async signal => {
      assert.equal(signal.aborted, false);
      deletes++;
      if (mode === 'lost') throw new Error('private-test');
      return { status: mode === 'ok' ? 200 : mode === 'empty' ? 204 : Number(mode), error: null };
    },
  });
  if (['ok', 'empty'].includes(mode)) {
    await action;
    assert.equal(deletes, 1);
    continue;
  }
  const reason = ['401', '409'].includes(mode) ? 'failed'
    : ['202', '500', 'lost', 'absent'].includes(mode) ? 'unknown' : 'identity';
  await assert.rejects(action, issue => issue instanceof ExitIssue && issue.reason === reason
    && !exitMessage(issue).includes('private-test'));
  assert.equal(deletes, reason === 'identity' ? 0 : 1);
}
const visited: number[] = [];
await assert.rejects(clearDeviceCopies([
  () => { visited.push(1); throw new Error('restricted'); },
  async () => { await Promise.resolve(); visited.push(3); },
  () => visited.push(2),
]), /incomplete/);
assert.deepEqual(visited, [1, 2, 3]);
assert.equal(await clearTrust([() => Promise.reject(new Error('private-test'))]), false);
assert.equal(await clearTrust([async () => {}]), true);

const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
try {
  const retained = new Map([[exitKey('owner'), 'clear']]);
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => retained.get(key) ?? null, removeItem: () => {},
    setItem: (key: string, value: string) => retained.set(key, value),
  } });
  assert.throws(() => removeDeviceEntry(exitKey('owner')), /incomplete/);
  assert.doesNotThrow(() => removeDeviceEntry(exitKey('owner'), false));
  assert.equal(snapshotBlocked('supabase:owner'), true);
  assert.equal(snapshotBlocked('supabase:peer'), false);
  assert.equal(snapshotBlocked('local'), false);
  retained.set(exitKey('owner'), 'logout');
  assert.equal(snapshotBlocked('supabase:owner'), true);
  retained.set(exitKey('owner'), 'untrusted');
  assert.equal(snapshotBlocked('supabase:owner'), false);

  // A suspended peer might miss both storage events. The old document must
  // not write or start another reset after a new ledger takes its place.
  const scope = 'supabase:owner';
  watchDeviceScope(scope);
  retained.set(resetKey(scope), 'cleared:elsewhere');
  assert.equal(snapshotBlocked(scope), true);
  assert.equal(snapshotBlocked('supabase:peer'), false);
  assert.throws(() => startDeviceReset(scope), /Stale/);
  retained.delete(resetKey(scope));
  assert.equal(snapshotBlocked(scope), true);

  watchDeviceScope('local');
  const first = startDeviceReset('local');
  let late = () => true;
  await assert.rejects(first(async current => {
    assert.equal(current(), true);
    assert.equal(snapshotBlocked('local'), true);
    late = current;
    throw new Error('fixture');
  }), /fixture/);
  assert.equal(late(), false);
  assert.equal(resetStatus('local'), 'interrupted');
  const second = startDeviceReset('local');
  await second(async current => {
    assert.equal(current(), true);
    assert.equal(late(), false);
  });
  assert.equal(snapshotBlocked('local'), true);
  assert.match(retained.get(resetKey('local')) || '', /^cleared:/);
} finally {
  if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
  else Reflect.deleteProperty(globalThis, 'localStorage');
}
console.log('Exit confirmation, identity handoff, refusal, unknown results, clearance and scoped writes passed.');
