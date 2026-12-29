import assert from 'node:assert/strict';
import { afterLeavingTrip, afterObsoletePull, tripAccessRevision } from '../../contracts/ledger-access';
import { canCopyInvite, changeMembership, pendingOnTrip, removeInvitation, sharingError, storeInvitation } from '../../contracts/trip-sharing';
import { mergeAccountingSnapshots, partyForTrip, pendingPartyWrite, withPartyEdit } from '../../contracts/ledger-people';
import { mergeInviteDrafts, type Sharing } from '../../contracts/guide-delivery';
import { stripSensitiveState } from '../../contracts/ledger-snapshot';
import { invitationResult } from '../../contracts/trip-invitation';
import { prepareSharing } from '../../contracts/trip-members';

const now = Date.now();
const invitation = { role: 'viewer', displayName: 'Jo', email: 'jo@example.invalid', createAccountingPerson: true } as const;
const reply = { role: 'viewer', invite_id: 'remote', email_normalized: invitation.email,
  expires_at: new Date(now + 86_400_000).toISOString(), token: '6a'.repeat(32) };
const saved = invitationResult([reply], invitation, now);
assert.ok(canCopyInvite(saved, now));
assert.ok(!canCopyInvite(saved, Date.parse(reply.expires_at)));
assert.ok(!canCopyInvite({ ...saved, token: undefined }, now));
for (const bad of [
  { email_normalized: 'another@example.invalid' }, { token: 'short' }, { role: 'editor' },
  { role: undefined }, { expires_at: new Date(now).toISOString() }, { expires_at: 'invalid' }, { invite_id: 'local_pending' },
]) assert.throws(() => invitationResult({ ...reply, ...bad }, invitation, now));
assert.ok(!sharingError({ message: reply.token }).includes(reply.token));
assert.match(sharingError({ code: '42501', message: reply.token }), /權限/);

const person = (name: string) => ({ id: name, name, emoji: 'A', color: '#235814' });
const a = person('Ann'), b = person('Bo'), c = person('Colin'), d = person('Di');
const member = { role: 'editor', userId: 'other', status: 'active' } as const;
const owner = { role: 'owner', userId: 'actor', status: 'active' } as const;
const sharing: Sharing = {
  role: 'owner', memberCount: 2, members: [member, owner], isShared: true, pendingInviteCount: 0, invites: [],
};
const original = {
  id: 'a', name: 'Trip A', supabaseId: 'cloud-a', sharing, createdAt: 1, updatedAt: 44, active: false,
  startDate: '2028-01-01', endDate: '2028-01-03', currencies: ['HKD', 'EUR'], homeCurrency: 'HKD',
};
const other = { ...original, id: 'b', name: 'Trip B', supabaseId: 'cloud-b', active: true, budget: 170 };
const state = {
  activeTripId: other.id, trips: [original, other], persons: [b], shareRatios: { Bo: 55 }, autoSync: false,
  peopleByTripId: { a: [a], b: [b] }, shareRatiosByTripId: { a: { Ann: 2 }, b: { Bo: 55 } },
  exchangeLotsByTripId: { a: [{ amount: 5 }], b: [{ amount: 6 }] },
  receipts: [{ id: 'r-a', store: 'A', tripId: 'a' }, { id: 'r-b', store: 'B', tripId: 'b', supabaseId: 'r' }],
  syncQueue: [] as Array<{ type: string; entityId: string; updatedAt: number; createdAt: number; status: string;
    payload?: { tripId?: string; party?: { changed: string[]; removed: string[] } } }>,
};
const apply = (current: typeof state) => storeInvitation(current, original, invitation, saved, 'Jo', now);
const result = apply(state);
assert.equal(result.activeTripId, other.id);
assert.equal(result.trips[0].updatedAt, 44);
assert.equal(result.trips[1], other);
assert.equal(result.trips[0].sharing.invites?.[0].token, reply.token);
assert.equal(result.trips[1].sharing.invites?.length, 0);
assert.deepEqual(result.persons, [b]);
assert.deepEqual(result.shareRatiosByTripId, { a: { Ann: 2, Jo: 2 }, b: { Bo: 55 } });
assert.equal(result.syncQueue.length, 1);
assert.deepEqual(result.syncQueue[0].payload?.party?.changed, ['Jo']);
assert.deepEqual(pendingPartyWrite(result, result.syncQueue[0]).persons.map(p => p.name), ['Jo']);
assert.equal(pendingOnTrip(result, 'a'), 2);
assert.equal(pendingOnTrip(result, 'b'), 0);
assert.ok(!JSON.stringify(stripSensitiveState(result)).includes(reply.token));
assert.deepEqual(apply(result).peopleByTripId, result.peopleByTripId);
assert.equal(apply(result).syncQueue[0], result.syncQueue[0]);
for (const substitution of [{ supabaseId: 'moved' }, { archived: true }, { sharing: { ...sharing, role: 'viewer' as const } }]) {
  const latest = { ...state, trips: [{ ...original, ...substitution }, other] };
  assert.equal(apply(latest), latest);
  assert.throws(() => pendingPartyWrite(latest, result.syncQueue[0]));
}
const removed = removeInvitation(result, original, saved, now);
assert.equal(removed.trips[0].sharing.invites?.length, 0);
assert.equal(removed.peopleByTripId, result.peopleByTripId);
const replaced = { ...saved, token: '4d'.repeat(32), expiresAt: new Date(now + 172_800_000).toISOString() };
const renew = (s: typeof state) => storeInvitation(s, original, invitation, replaced, 'Jo2', now, saved);
assert.equal(renew(removed), removed);
const rotated = renew(result);
assert.equal(rotated.trips[0].sharing.invites?.length, 1);
assert.equal(rotated.trips[0].sharing.invites?.[0].token, replaced.token);
assert.equal(removeInvitation(rotated, original, saved, now).trips[0].sharing.invites?.[0].token, replaced.token);
assert.equal(mergeInviteDrafts(result.trips[0], stripSensitiveState(rotated).trips[0]).sharing.invites?.[0].token, undefined);
assert.equal(mergeInviteDrafts(result.trips[0], stripSensitiveState(result).trips[0]).sharing.invites?.[0].token, reply.token);
for (const target of [owner, member]) {
  assert.equal(changeMembership(state, original, target.userId, target, null), state);
}
assert.equal(changeMembership(result, original, 'other', owner, null), result);
const demoted = changeMembership(result, original, 'actor', member, 'viewer');
assert.equal(demoted.trips[0].sharing.members?.[0].role, 'viewer');
assert.equal(demoted.trips[0].sharing.memberCount, 2);
assert.equal(changeMembership(demoted, original, 'actor', member, null), demoted);
const fewer = changeMembership(result, original, 'actor', member, null);
assert.equal(fewer.trips[0].sharing.memberCount, 1);
assert.equal(fewer.peopleByTripId, result.peopleByTripId);
assert.equal(fewer.trips[1], other);

const edited = withPartyEdit(result, 'a', { persons: [c], shareRatios: { Colin: 5 } }, now, true);
assert.equal(edited.syncQueue.length, 1);
assert.ok(edited.syncQueue[0].updatedAt > result.syncQueue[0].updatedAt);
assert.deepEqual(pendingPartyWrite(edited, edited.syncQueue[0]).removed, ['Ann', 'Jo']);
const restored = withPartyEdit(edited, 'a', { persons: [a,c], shareRatios: { Ann: 1, Colin: 7 } }, now, true);
assert.deepEqual(pendingPartyWrite(restored, restored.syncQueue[0]).removed, ['Jo']);
const fetched = { peopleByTripId: { a: [person('Jo'), d, a] }, shareRatiosByTripId: { a: { Jo: 1, Di: 3, Ann: 9 } } };
const merged = mergeAccountingSnapshots(restored, restored, fetched, true, true);
assert.deepEqual(partyForTrip(merged, 'a'), { persons: [d,a,c], shareRatios: { Di: 3, Ann: 1, Colin: 7 } });
assert.equal(merged.persons, state.persons);
const viewer = { ...original, sharing: { ...sharing, role: 'viewer' as const } };
const lost = { ...restored, trips: [viewer, other] };
assert.equal(mergeAccountingSnapshots(lost, restored, fetched, true, true).peopleByTripId.a, fetched.peopleByTripId.a);
assert.equal(afterLeavingTrip(state, original, []), state);
const left = afterLeavingTrip(lost, viewer, []);
assert.deepEqual(left.trips.map(t => t.id), ['b']);
assert.deepEqual(left.receipts, [state.receipts[1]]);
assert.deepEqual(left.peopleByTripId, { b: [b] });
assert.deepEqual(left.exchangeLotsByTripId, { b: state.exchangeLotsByTripId.b });
assert.equal(left.syncQueue.length, 0);
const prior = { ...lost, activeTripId: 'a', persons: [a] };
const switched = afterLeavingTrip(prior, viewer, []);
assert.equal(switched.activeTripId, other.id);
assert.deepEqual(switched.persons, [b]);
assert.equal(tripAccessRevision(switched), 1);
const fetching = { ...prior, globalSyncStatus: 'pulling' };
const discarded = afterObsoletePull({ ...switched, globalSyncStatus: 'pulling' }, fetching);
assert.equal(discarded?.globalSyncStatus, 'idle');
assert.equal(discarded?.trips.some(t => t.id === viewer.id), false);
assert.equal(afterObsoletePull(switched, switched), undefined);
assert.equal(afterLeavingTrip(lost, { ...viewer, supabaseId: 'reused' }, []), lost);

for (const role of ['unknown', 'owner', 'viewer', 'editor','admin']) {
  const { names, sharingForTrip } = await prepareSharing('actor',
    [{ trip_id: 'a', user_id: 'actor', role, status: 'active' }, { trip_id: 'a', user_id: 'guest', role: 'viewer', status: 'active' },
      { trip_id: 'z', user_id: 'old', role: 'admin', status: 'removed' }],
    [{ id: 'i', trip_id: 'a', email_normalized: invitation.email, role: '', status: 'pending', expires_at: reply.expires_at, created_at: '' }], [],
    async ids => {
      assert.deepEqual(ids, ['a']);
      return { data: [{ user_id: 'guest', display_name: 'Guest' }, { user_id: 'old', display_name: 'Removed' }] };
    });
  assert.deepEqual([...names.values()], ['Guest']);
  const summary = sharingForTrip({ id: 'a', owner_id: 'real-owner' });
  const granted = role === 'admin';
  assert.equal(summary.role, granted || role === 'editor' ? role : 'viewer');
  assert.equal(summary.members.length, granted ? 3 : 2);
  assert.equal(summary.invites?.[0].role, granted ? 'viewer' : undefined);
  assert.equal(sharingForTrip({ id: 'z', owner_id: 'real-owner' }).role, 'viewer');
}
console.log('Trip sharing: membership, revocation, expiry, role downgrade, switches, rotations, in-flight party edits passed');
