import assert from 'node:assert/strict';
import type { AppState, Receipt, SyncQueueItem } from '../../contracts/ledger-types';
import { changePhoto, hasCloudPhoto, needsPhotoWrite, reconcilePhotoRemovals, resolvePhotoChange } from '../../contracts/photo-change';
import { applyReceiptAcknowledgement, pushReceiptChange, retryJournal } from '../../contracts/receipt-push';
import { enqueueChange, settleChange, restoreJournal } from '../../contracts/ledger-journal';

const synced: Receipt = {
  id: 'receipt', tripId: 'trip', sourceId: 'source', ownerId: 'me', supabaseId: 'record',
  total: 26.81, store: 'Ferry', date: '2026-02-28', category: 'other', payment: 'cash',
  updatedAt: 400, version: 5, photoThumb: 'old', supabasePhotoPath: 'me/a', photoUrl: 'obsolete',
  _photoSyncedToSupabase: true, _photoBodyBlockAdded: true, _photoSyncedToNotion: true,
  notionPageId: 'page', notionFileUploadId: 'file',
};
const next = changePhoto(synced, 'new');
const unlink = changePhoto(next);
const legacy = { ...synced, supabasePhotoPath: undefined };
const cloud = { ...synced, version: 6, syncRevision: 42, updatedAt: 810, notionPageId: undefined };
const remote = { ...cloud, photoThumb: undefined, photoUrl: undefined, supabasePhotoPath: undefined };
const ack = { ...cloud, photoThumb: 'new', supabasePhotoPath: 'me/b', _photoChange: undefined };
const key = () => 'trip::source';
const job = (row: Receipt, queue?: SyncQueueItem[]) => enqueueChange(queue, {
  entityId: row.id, op: 'update', type: 'receipt',
  payload: { tripId: row.tripId, updatedAt: row.updatedAt, version: row.version, supabaseId: row.supabaseId, sourceId: row.sourceId },
})[0];
const originalJob = job(next);
const state = (row: Receipt, task = originalJob) => ({ receipts: [row], syncQueue: [task] }) as AppState;

assert.equal(hasCloudPhoto(legacy), true);
assert.equal(changePhoto(legacy)._photoChange?.kind, 'unlink');
assert.equal(changePhoto(legacy)._photoChange?.expected, null);
assert.equal(needsPhotoWrite(changePhoto({ ...synced, supabaseId: undefined, supabasePhotoPath: undefined })), false);
for (const row of [next, unlink, changePhoto(unlink, 'newer')]) {
  assert.equal(row._photoChange?.expected, 'me/a');
  assert.equal(row.supabasePhotoPath, undefined);
  assert.ok(!row.photoUrl && !row._photoBodyBlockAdded && !row._photoSyncedToNotion && !row.notionFileUploadId);
  assert.equal(row.notionPageId, 'page');
  assert.ok(needsPhotoWrite(row));
  for (const current of [null, 'me/new']) {
    const conflict = { ...row, _photoChange: { ...row._photoChange!, conflict: { current } }, _photoSyncAttempts: 2 };
    assert.deepEqual(changePhoto(conflict, 'newer')._photoChange?.conflict, { current });
    const mine = resolvePhotoChange(conflict, 'mine');
    assert.equal(mine._photoChange?.expected, current);
    assert.equal(mine.photoThumb, row.photoThumb);
    assert.equal(mine._photoSyncAttempts, 0);
    const theirs = resolvePhotoChange(conflict, 'cloud');
    assert.equal(theirs.supabasePhotoPath, current || undefined);
    assert.ok(!needsPhotoWrite(theirs) && !theirs.photoThumb && !theirs.photoUrl);
  }
}
const [cleared] = reconcilePhotoRemovals([synced], [remote]);
assert.ok(!cleared.photoThumb && !cleared.photoUrl && !cleared.supabasePhotoPath && !needsPhotoWrite(cleared));
assert.equal(reconcilePhotoRemovals([cleared], [remote])[0], cleared);
for (const rows of [[], [remote, remote], [cloud], ...[
  { deletedAt: 42 }, { version: 4 }, { version: undefined }, { ownerId: '' }, { ownerId: 'other' },
  { tripId: 'elsewhere' }, { tripId: undefined }, { supabaseId: 'another' },
].map(patch => [{ ...remote, ...patch }])]) {
  assert.equal(reconcilePhotoRemovals([synced], rows)[0], synced);
}
for (const row of [next, unlink, legacy, { ...synced, _photoSyncedToSupabase: false },
  { ...synced, ownerId: undefined }, { ...synced, deletedAt: 17 }]) {
  assert.equal(reconcilePhotoRemovals([row], [remote])[0], row);
}

// All combinations of outgoing and incoming attachment intent, with a
// superseding local edit even when the wall clock did not advance.
let pairs = 0;
for (const original of [next, unlink]) {
  const sent = job(original);
  const result = original === next ? ack : remote;
  for (const changed of [original, changePhoto(original, 'third'), changePhoto(original)]) {
    for (const updatedAt of [399, 400, 401, 999]) {
      const candidate = { ...changed, store: 'Later edit', updatedAt };
      const latest = job(candidate, [sent]);
      const after = applyReceiptAcknowledgement(state(candidate, latest), sent, original, result, true, key);
      const row = after.receipts[0];
      assert.equal(row.store, 'Later edit');
      assert.equal(row.version, 6);
      assert.equal(row.syncRevision, 42);
      assert.equal(row.syncStatus, 'queued');
      if (candidate.photoThumb === original.photoThumb && candidate._photoChange?.kind === original._photoChange?.kind) {
        assert.equal(row._photoChange, undefined);
        assert.equal(row.supabasePhotoPath, result.supabasePhotoPath);
      } else {
        assert.equal(row.photoThumb, candidate.photoThumb);
        assert.equal(row._photoChange?.kind, candidate._photoChange?.kind);
        assert.equal(row._photoChange?.expected, result.supabasePhotoPath || null);
      }
      assert.equal(after.syncQueue![0].payload?.cloudSaved, undefined);
      assert.equal(settleChange(after.syncQueue!, sent.id, { kind: 'succeeded', expectedUpdatedAt: sent.updatedAt }).queue[0], latest);
      pairs++;
    }
  }
}
const raced = { ...next, _photoChange: { kind: 'unlink' as const, expected: 'me/different' }, updatedAt: 401 };
assert.equal(applyReceiptAcknowledgement(state(raced), originalJob, next, ack, true, key).receipts[0]._photoChange, raced._photoChange);
const deletion = enqueueChange([originalJob], { type: 'delete-receipt', entityId: next.id, op: 'delete', payload: { tripId: next.tripId } });
const removed = applyReceiptAcknowledgement({
  ...state(next), receipts: [], syncQueue: deletion,
  receiptTombstones: { [key()]: { pending: true, tripId: 'trip', sourceId: 'source', supabaseId: 'record', deletedAt: 123, version: 5, syncRevision: 2 } },
}, originalJob, next, ack, true, key);
assert.equal(removed.receipts.length, 0);
assert.equal(removed.syncQueue?.[0].payload?.version, 6);
assert.equal(removed.receiptTombstones?.[key()].syncRevision, 42);

// Stop after each stage, including interrupted sessions and durable partial
// acknowledgement. A mirror must not see a stale photo after an upload error.
for (const interrupt of ['start', 'receipt', 'photo', 'mirror', 'none']) {
  let running = interrupt !== 'start';
  const stages: string[] = [];
  const stage = (name: string) => { stages.push(name); if (name === interrupt) running = false; };
  await pushReceiptChange(originalJob, next, {
    active: () => running, save: async row => { stage('receipt'); return { ...row, version: 6 }; },
    photo: async () => { stage('photo'); return { receipt: ack }; },
    mirror: async row => { stage('mirror'); return row; }, acknowledge: () => stage('ack'),
  });
  assert.deepEqual(stages, ['receipt', 'photo', 'mirror', 'ack'].slice(0, ['start', 'receipt', 'photo', 'mirror', 'none'].indexOf(interrupt)));
}
for (const fail of ['conflict', 'foreign', 'trip']) {
  const calls: string[] = [];
  await assert.rejects(pushReceiptChange(originalJob, next, {
    active: () => true, save: async row => {
      if (fail === 'conflict') throw new Error('40001');
      return fail === 'trip' ? { ...row, tripId: 'another' } : { ...row, supabaseId: 'foreign' };
    },
    photo: async () => { calls.push('photo'); return { receipt: ack }; },
    acknowledge: () => calls.push('ack'),
  }));
  assert.deepEqual(calls, []);
}
for (const flag of ['id', 'archive', 'neither']) {
  const row = { ...next, visibility: 'private' as const, notionPageId: flag === 'id' ? 'page' : undefined };
  const task = { ...job(row), payload: { ...job(row).payload, archiveMirror: flag === 'archive' } };
  const calls: string[] = [];
  await pushReceiptChange(task, row, {
    active: () => true, save: async receipt => receipt,
    photo: async receipt => ({ receipt, error: 'image failed' }),
    mirror: async receipt => { calls.push('push'); return receipt; },
    archiveMirror: async () => { calls.push('archive'); },
    acknowledge: receipt => { assert.equal(receipt.notionPageId, undefined); calls.push('ack'); },
  });
  assert.deepEqual(calls, flag === 'neither' ? ['ack'] : ['archive', 'ack']);
}
let snapshot = state(next);
let saves = 0, photos = 0, mirrors = 0;
for (let attempt = 1; attempt <= 4; attempt++) {
  const task = snapshot.syncQueue![0];
  const draft = snapshot.receipts[0];
  const outcome = await pushReceiptChange(task, draft, {
    active: () => true,
    save: async row => { saves++; return { ...row, updatedAt: 810, version: 6, notionPageId: undefined }; },
    photo: async row => {
      photos++;
      assert.equal(row.notionPageId, 'page');
      return attempt === 4 ? { receipt: ack } : { receipt: { ...row, _photoSyncAttempts: attempt }, error: 'timeout', retryable: true };
    },
    mirror: async row => { mirrors++; return row; },
    acknowledge: row => { snapshot = applyReceiptAcknowledgement(snapshot, task, draft, row, true, key); },
  });
  snapshot.syncQueue = restoreJournal(settleChange(snapshot.syncQueue!, task.id, outcome || { kind: 'succeeded' }).queue).queue;
  if (attempt < 4) {
    assert.equal(snapshot.syncQueue[0].payload?.cloudSaved, true);
    assert.equal(snapshot.syncQueue[0].status, attempt < 3 ? 'queued' : 'error');
    assert.equal(mirrors, 0);
  }
  if (attempt === 3) {
    const locked = { ...snapshot.receipts[0], _photoChange: { ...next._photoChange!, conflict: { current: null } } };
    assert.equal(retryJournal({ ...snapshot, receipts: [locked] }).syncQueue![0].status, 'error');
    assert.equal(retryJournal(state(next, { ...task, status: 'error', error: '40001' })).syncQueue![0].status, 'error');
    snapshot = retryJournal(snapshot);
    assert.equal(snapshot.syncQueue![0].attempts, 0);
    assert.equal(snapshot.receipts[0]._photoSyncAttempts, 0);
  }
}
assert.equal(snapshot.syncQueue?.length, 0);
assert.deepEqual([saves, photos, mirrors], [1, 4, 1]);
console.log('photo journal passed:', pairs, 'edit races, deletes, interruption, legacy repair, CAS conflicts and durable retries');
