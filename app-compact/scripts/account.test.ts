import assert from 'node:assert/strict';
import { loginError, observeSession, type SessionListener } from '../../contracts/auth-session';
import { inviteFromHash, invitedTrip, rejectedInvite, restoredInvite } from '../../contracts/trip-invitation';
import { switchTrip } from '../../contracts/trip-selection';

async function race(events: [string, string | null][], late: string | null | Error, disposeEarly = false) {
  let resolve!: (value: { data: { session: string | null } }) => void;
  let reject!: (e: Error) => void;
  let listener!: SessionListener<string>;
  let unsubscribed = 0;
  const pending = new Promise<{ data: { session: string | null } }>((ok, fail) => { resolve = ok; reject = fail; });
  const published: Array<[string | null, string]> = [];
  const dispose = observeSession<string>(() => pending, cb => {
    listener = cb;
    return () => { unsubscribed++; };
  }, (next, problem) => published.push([next, problem]));
  await Promise.resolve();
  if (disposeEarly) dispose();
  for (const event of events) listener(...event);
  if (late instanceof Error) reject(late);
  else resolve({ data: { session: late } });
  await new Promise(ok => setTimeout(ok, 0));
  if (!disposeEarly) dispose();
  listener('SIGNED_IN', 'detached');
  assert.equal(unsubscribed, 1);
  return published;
}

const secretMarker = 'synthetic-callback-should-never-appear';
for (const late of ['old', null, new Error(secretMarker)]) {
  assert.deepEqual(await race([['SIGNED_OUT', null], ['INITIAL_SESSION', 'old']], late), [[null, '']]);
  assert.deepEqual(await race([['SIGNED_IN', 'B'], ['TOKEN_REFRESHED', 'C'], ['INITIAL_SESSION', 'old']], late), [['B', ''], ['C', '']]);
  assert.deepEqual(await race([['SIGNED_IN', 'B']], late, true), []);
  assert.deepEqual(await race([['INITIAL_SESSION', 'B']], late), [['B', '']]);
}
assert.match((await race([], new Error(secretMarker)))[0][1], /網絡/);
assert.deepEqual(await race([], 'success'), [['success', '']]);
assert.equal(loginError(new Error(secretMarker)).includes(secretMarker), false);
assert.match(loginError({ code: 'invalid_credentials' }), /密碼/);
assert.match(loginError({ status: 429 }), /頻密/);

const value = 'ab'.repeat(32);
const now = 500;
const hash = '#accept-invite?token=' + value;
const invite = inviteFromHash(hash, now)!;
assert.equal(invite.token, value);
assert.equal(inviteFromHash('#access_token=irrelevant', now), null);
assert.equal(inviteFromHash('#accept-invite-extra?token=' + value, now), null);
for (const link of ['#accept-invite', hash + 'x', hash + '&token=' + value, '#accept-invite?token=%FF']) {
  assert.equal(inviteFromHash(link, now)?.token, '');
}
assert.deepEqual(restoredInvite(null, value, now), invite);
assert.deepEqual(restoredInvite(JSON.stringify(invite), null, now + 1), invite);
assert.equal(restoredInvite(JSON.stringify(invite), null, invite.expires), null);
assert.equal(restoredInvite('malformed', null, now), null);
assert.equal(restoredInvite(JSON.stringify({ ...invite, expires: Number.MAX_VALUE }), null, now), null);
assert.equal(rejectedInvite({ code: 'P0002' }).terminal, true);
assert.equal(rejectedInvite({ message: 'Invite is not pending' }).terminal, true);
assert.equal(rejectedInvite({ code: '42501' }).terminal, false);
assert.equal(rejectedInvite({ message: secretMarker }).text.includes(secretMarker), false);

const trips = ['cloud', 'mapped'].map((id, index) => ({
  id, supabaseId: index ? 'cloud' : 'other', startDate: '', endDate: '', name: id, active: !index,
  itinerary: index ? [] : ['old'], currencies: index ? ['HKD'] : ['JPY'], budget: index ? undefined : 3000,
}));
assert.equal(invitedTrip(trips, 'cloud')?.id, 'mapped');
assert.equal(invitedTrip([trips[0]], 'cloud'), undefined);
assert.equal(invitedTrip([{ ...trips[1], archived: true }], 'cloud'), undefined);
assert.equal(invitedTrip([trips[1], trips[1]], 'cloud'), undefined);
const person = { id: 'a', name: 'Friend A', emoji: '', color: '' };
const b = { ...person, id: 'b', name: 'Friend B' };
const state = { trips, persons: [person], activeTripId: 'cloud', peopleByTripId: { mapped: [b] }, shareRatios: { a: 2 } };
assert.equal(switchTrip(state, 'unknown'), null);
const next = switchTrip(state, 'mapped')!;
assert.equal(next.tripCurrency, 'HKD');
assert.equal(next.budget, 0);
assert.deepEqual(next.persons, [b]);
assert.deepEqual(next.customItinerary, []);
assert.deepEqual(switchTrip(next, 'cloud')?.shareRatios, { a: 2 });
assert.equal(state.trips[0].active, true);
console.log('Account startup ordering, login redaction, invitation hand-off and trip selection passed');
