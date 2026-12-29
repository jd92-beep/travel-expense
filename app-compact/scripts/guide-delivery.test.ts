import assert from 'node:assert/strict';
import { createTripProfile, normalizeItinerary } from '../src/domain/trip/normalize';
import { buildParty, createGuideProfile, editPercent, insertGuide, percentList, prepareGuide, resizeParty } from '../../contracts/trip-guide';
import { acknowledgeInvite, deliverGuide, guideFailure, guideParty, mergeInviteDrafts, mergePushedTrip } from '../../contracts/guide-delivery';
import { currencyOfTrip } from '../../contracts/trip-currency';
import { restorePendingChanges } from '../../contracts/ledger-recovery';
import { stripSensitiveState } from '../../contracts/ledger-snapshot';
import type { TripProfile } from '../src/lib/types';

const dates = { startDate: '2028-02-28', endDate: '2028-03-01' };
const suggestion: TripProfile = {
  ...createTripProfile({ ...dates, name: 'Seoul', currency: 'KRW' }),
  supabaseId: 'untrusted', notionPageId: 'old', version: 44, archived: true,
  sharing: { role: 'viewer', memberCount: 3, pendingInviteCount: 2, isShared: true },
  itinerary: [{ date: dates.startDate, region: 'Seoul', id: 'old-day', day: 1,
    lodging: { name: 'Stay' }, packing: [{ label: 'Umbrella' }],
    spots: [{ id: 'old-stop', name: 'Show', time: '19:00', type: 'ticket', mapUrl: 'file:///discard' }] }],
};
const fresh = createGuideProfile<TripProfile>({
  ...dates, name: 'New name', currency: 'HKD', budget: 5.55, homeCity: 'HK', destinationSummary: 'Seoul',
  weatherPreference: 'rain', tripStyle: 'food', suggested: suggestion,
}, createTripProfile, normalizeItinerary);
assert.notEqual(fresh.id, suggestion.id);
assert.equal(fresh.version, 1);
assert.equal(fresh.name, 'New name');
assert.equal(currencyOfTrip(fresh), 'HKD');
assert.equal(fresh.intelligence?.weatherPreference, 'rain');
assert.equal(fresh.itinerary[0].packing?.[0].label, 'Umbrella');
assert.equal(fresh.itinerary[0].lodging?.name, 'Stay');
assert.equal(fresh.itinerary[0].spots[0].name, 'Show');
assert.ok(fresh.itinerary[0].spots[0].id?.startsWith(fresh.id));
assert.doesNotMatch(JSON.stringify(fresh), /old-stop|old-day|file:|untrusted|viewer|notionPageId/);

let people = resizeParty([], 3);
people = editPercent(editPercent(people, 0, '50'), 1, '30');
assert.deepEqual(percentList(people), [50, 30, 20]);
assert.deepEqual(percentList(editPercent(people, 1, '70')), [50, 50, 0]);
for (let i = 1; i <= 8; i++) {
  const changed = resizeParty(people, i);
  assert.equal(percentList(changed).reduce((s, p) => s + p, 0), 100);
}
const prepared = prepareGuide({ trip: fresh, ...buildParty(people), sharingInvites: [
  { email: 'bo@example.invalid', role: 'editor', displayName: 'Bo', createAccountingPerson: true },
  { email: 'b@example.invalid', role: 'viewer', displayName: 'bo', createAccountingPerson: true },
] });
assert.equal(prepared.persons.length, 4);
assert.doesNotMatch(prepared.persons[3].id, /bo|example|invalid/);
const prior = createTripProfile({ ...dates, name: 'Older', currency: 'USD' });
const oldParty = { persons: [{ ...prepared.persons[0], name: 'Prior' }], shareRatios: { p_boss: 4 } };
const failure = { type: 'receipt', entityId: 'prior', status: 'error', error: '40001', attempts: 3 };
const result = insertGuide({ ...oldParty, activeTripId: prior.id, trips: [prior], syncQueue: [failure] }, prepared)!;
assert.equal(result.trips.length, 2);
assert.equal(result.trips[0].active, false);
assert.equal(result.peopleByTripId[prior.id][0].name, 'Prior');
assert.equal(result.syncQueue[0], failure);
assert.equal(result.syncQueue.length, 2);
assert.equal(result.globalSyncStatus, undefined);

const remote = { ...prepared.trip, supabaseId: 'new-cloud' };
const current = { ...result, activeTripId: prior.id, ...oldParty };
assert.deepEqual(guideParty(current, remote)?.persons, prepared.persons);
assert.equal(guideParty(current, { ...remote, sharing: suggestion.sharing }), undefined);
const revised = { ...prepared.trip, active: false, name: 'Later', updatedAt: fresh.updatedAt + 2 };
const merged = mergePushedTrip(revised, {}, remote);
assert.equal(merged.supabaseId, remote.supabaseId);
assert.equal(merged.active, false);
assert.equal(merged.name, 'Later');
assert.equal(mergePushedTrip({ ...prepared.trip, active: false }, {}, remote).active, false);
const draft = remote.sharing!.invites![0];
const server = { ...draft, id: 'server-row', expiresAt: '2099-01-01T00:00:00Z', token: 'ephemeral-' + draft.id };
const accepted = acknowledgeInvite(remote, remote.supabaseId, draft, server);
const pulled = { ...remote, sharing: { ...remote.sharing!, invites: [{ ...server, token: undefined }] } };
const retained = mergeInviteDrafts(accepted, pulled);
assert.equal(retained.sharing!.invites!.length, 2);
assert.equal(retained.sharing?.invites?.[0].token, server.token);
assert.ok(!JSON.stringify(stripSensitiveState({ trips: [retained] })).includes(server.token));
for (const changed of [
  { ...pulled, supabaseId: 'different' },
  { ...pulled, sharing: { ...pulled.sharing, role: 'viewer' as const } },
  { ...pulled, sharing: { ...pulled.sharing, invites: [{ ...server, token: undefined, expiresAt: '2055-12-01' }] } },
  { ...pulled, sharing: { ...pulled.sharing, invites: [] } },
]) assert.ok(!JSON.stringify(mergeInviteDrafts(accepted, changed)).includes(server.token));

let calls = 0;
let active = true;
const steps: string[] = [];
const ops = {
  state: () => active ? result : undefined,
  seed: async () => { steps.push('seed'); },
  create: async () => { calls++; active = false; return server; },
  update: () => steps.push('late-write'),
  notice: () => steps.push('late-notice'),
};
await deliverGuide(remote, false, ops);
assert.equal(calls, 0);
await deliverGuide(remote, true, ops);
assert.equal(calls, 1);
assert.deepEqual(steps, ['seed', 'seed']);
for (const [error, expected] of [
  [{ code: '42501', message: 'row fixture' }, 'error'],
  [{ code: '40001', message: 'row fixture' }, 'error'],
  [new Error('Failed to fetch'), 'queued'],
  [new Error('Unknown row fixture'), 'error'],
] as const) {
  const failure = guideFailure(error);
  assert.doesNotMatch(failure, /fixture/);
  assert.equal(restorePendingChanges([{ error: failure, status: 'error', attempts: 1 }], 3)[0].status, expected);
}
console.log('Guide: fresh ledger, sanitized itinerary, scoped parties, invitations, retries and late replies passed.');
