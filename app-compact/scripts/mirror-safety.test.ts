import assert from 'node:assert/strict';
import { authorizeMirror, bindMirrorOwner } from '../../contracts/mirror-owner';
import { extractNotionDatabaseId, notebookId, notebookSuffix, withNotebookConnection } from '../../contracts/mirror-connection';
import { mergeLedgerReceipts } from '../../contracts/ledger-merge';
import { DEFAULT_STATE, DEFAULT_NOTION_DB } from '../src/lib/constants';
import { createTripProfile } from '../src/domain/trip/normalize';

const id = '1a23456789abcdef0123456789abcde0';
const uuid = '1a234567-89ab-cdef-0123-456789abcde0';
for (const input of [id, id.toUpperCase(), '  ' + uuid + ' ', 'https://www.notion.so/workspace/Cafe-' + id,
  'https://trip.notion.site/Notebook-' + uuid + '/?v=' + '3'.repeat(32), 'www.notion.so/' + id,
  'notion.so/team/' + id + '#block', 'https://notion.so/香港-' + id]) {
  assert.equal(extractNotionDatabaseId(input), id);
  assert.equal(notebookId(input, DEFAULT_NOTION_DB), id);
  assert.equal(notebookSuffix(input), '···· cde0');
}
for (const input of ['', 'this-' + id, 'ftp://www.notion.so/' + id, 'http://notion.so/' + id,
  'https://other.example/' + id, 'https://notion.so.other.example/' + id, 'https://evilnotion.site/' + id,
  'https://x@notion.so/' + id, 'https://notion.so:8000/' + id, 'https://www.notion.so/?v=' + id,
  'https://www.notion.so/only-view#' + id, 'https://notion.so/' + id + 'a', id + '?v=123',
  'https://notion.so/' + id + '/unrelated', '---' + id, 'a' + id, '0'.repeat(31)]) {
  assert.equal(extractNotionDatabaseId(input), null);
}
assert.equal(notebookId('https://www.notion.so/' + uuid, id.toUpperCase()), '');
const trip = { ...createTripProfile({ name: 'Trip', now: 1 }), notionDb: 'legacy', notionPageId: 'old' };
const state = { ...DEFAULT_STATE, trips: [trip], activeTripId: trip.id, personalNotionConnected: false };
const linked = withNotebookConnection(state, id);
assert.equal(linked.notionDb, id);
assert.equal(linked.trips[0].notionDb, undefined);
assert.equal(linked.trips[0].notionPageId, undefined);
assert.equal(linked.trips[0].updatedAt, trip.updatedAt);
assert.equal(linked.personalNotionConnected, true);
assert.equal(linked.syncQueue?.filter(job => job.type === 'settings').length, 1);
assert.equal(withNotebookConnection(linked, id), linked, 'passive verification must not enqueue another write');
const unlinked = withNotebookConnection(linked, '');
assert.equal(unlinked.personalNotionConnected, false);
assert.equal(unlinked.notionDb, '');
assert.equal(unlinked.receipts, state.receipts);
assert.equal(state.trips[0].notionPageId, 'old');

let live = true;
const ledger = bindMirrorOwner({ ordinary: 1 }, 'owner-id', () => live);
assert.equal(JSON.stringify(ledger), '{"ordinary":1}');
assert.deepEqual(structuredClone(ledger), { ordinary: 1 });
let legacyReads = 0;
const legacy = () => { legacyReads++; return 'test-device'; };
const get = async (expected: string) => {
  assert.equal(expected, 'owner-id');
  return 'test-cloud';
};
await assert.rejects(authorizeMirror({ ...ledger }, async () => '', legacy));
await assert.rejects(authorizeMirror({}, get, legacy, true));
const auth = await authorizeMirror({ ...ledger }, get, legacy, true);
assert.equal(auth.legacy, '');
assert.equal(auth.cloud, 'test-cloud');
await auth.verify();
live = false;
await assert.rejects(auth.verify());
await assert.rejects(authorizeMirror(ledger, get, legacy));
live = true;
await assert.rejects(authorizeMirror(ledger, async () => { live = false; return 'old'; }, legacy));
assert.equal(legacyReads, 0);
let device = 'session-1';
const local = await authorizeMirror({}, async () => { throw Error('must not read cloud'); }, () => device);
device = 'session-2';
await assert.rejects(local.verify());

const draft = { id: 'a', tripId: 'first', sourceId: 'tea', notionPageId: 'cached', supabaseId: 'canonical', store: 'first', updatedAt: 10 };
const second = { ...draft, id: 'b', tripId: 'second', notionPageId: 'real', supabaseId: 'canonical-2', store: 'second' };
const remote = { ...second, id: 'tea', notionPageId: 'cached', supabaseId: undefined, store: 'edited', updatedAt: 12 };
for (const rows of [[draft, second], [second, draft]]) {
  const merged = mergeLedgerReceipts<typeof draft | typeof remote>({ receipts: rows }, [remote], row => row, () => false);
  assert.equal(merged.length, 2);
  assert.deepEqual(merged.find(row => row.id === 'a'), draft);
  assert.equal(merged.find(row => row.id === 'b')?.store, 'edited');
  assert.equal(merged.find(row => row.id === 'b')?.supabaseId, 'canonical-2');
}
for (const record of [remote, { ...remote, id: 'a' }, { ...remote, id: 'a', tripId: 'first', sourceId: 'other' }]) {
  const merged = mergeLedgerReceipts<typeof draft | typeof remote>({ receipts: [draft] }, [record], row => row, () => false);
  assert.equal(merged.length, 2);
  assert.deepEqual(merged.find(row => row.id === 'a'), draft);
}
console.log('Mirror identity, parsing, account lifetime and journal safety passed');
