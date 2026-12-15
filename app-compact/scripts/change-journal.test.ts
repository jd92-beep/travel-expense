import assert from 'node:assert/strict';
import {
  enqueueChange,
  restoreJournal,
  settleChange,
} from '../src/lib/changeJournal.ts';
import type { SyncQueueItem } from '../src/lib/types.ts';

const receipt = (entityId: string, payload = {}) => ({
  type: 'receipt' as const,
  entityId,
  op: 'update' as const,
  payload,
});

let queue = enqueueChange([], receipt('r1', {
  supabaseId: 's1',
  notionPageId: 'n1',
  updatedAt: 10,
}));
const syncing = queue[0];
queue = settleChange(queue, syncing.id, { kind: 'syncing' }).queue;
queue = enqueueChange(queue, receipt('r1', { updatedAt: 20 }));
queue = settleChange(queue, syncing.id, {
  kind: 'succeeded',
  expectedUpdatedAt: syncing.updatedAt,
}).queue;
assert.equal(queue.length, 1);
assert.equal(queue[0].payload?.supabaseId, 's1');
assert.equal(queue[0].payload?.notionPageId, 'n1');
assert.equal(queue[0].payload?.updatedAt, 20);
assert.equal(queue[0].status, 'queued');

let retryQueue = enqueueChange([], receipt('retry'));
const retryId = retryQueue[0].id;
retryQueue = settleChange(retryQueue, retryId, {
  kind: 'retryable-error',
  error: 'Supabase network is unavailable. Please try again.',
}).queue;
assert.equal(retryQueue[0].attempts, 1);
assert.equal(retryQueue[0].status, 'queued');

retryQueue = settleChange(retryQueue, retryId, {
  kind: 'retryable-error',
  error: 'Supabase network is unavailable. Please try again.',
}).queue;
retryQueue = settleChange(retryQueue, retryId, {
  kind: 'retryable-error',
  error: 'Supabase network is unavailable. Please try again.',
}).queue;
assert.equal(retryQueue[0].attempts, 3);
assert.equal(retryQueue[0].status, 'error');
const restoredNetworkUnavailable = restoreJournal(retryQueue);
// Exhausted failures stay visible across reloads — no silent resurrection.
assert.equal(restoredNetworkUnavailable.queue[0].status, 'error');
assert.equal(restoredNetworkUnavailable.queue[0].attempts, 3);
assert.equal(restoredNetworkUnavailable.queue[0].error, 'Supabase network is unavailable. Please try again.');
assert.equal(restoredNetworkUnavailable.status, 'error');
assert.equal(restoredNetworkUnavailable.failedCount, 1);

let transientRestoreQueue = enqueueChange([], receipt('transient-restore'));
for (let attempt = 1; attempt <= 3; attempt += 1) {
  transientRestoreQueue = settleChange(transientRestoreQueue, transientRestoreQueue[0].id, {
    kind: 'retryable-error',
    error: 'Failed to fetch',
  }).queue;
}
assert.equal(transientRestoreQueue[0].status, 'error');
const restoredTransient = restoreJournal(transientRestoreQueue);
// Exhausted transient items are not reset to MAX-1 with a wiped error on reload.
assert.equal(restoredTransient.queue[0].status, 'error');
assert.equal(restoredTransient.queue[0].attempts, 3);
assert.equal(restoredTransient.queue[0].error, 'Failed to fetch');
assert.equal(restoredTransient.status, 'error');
assert.equal(restoredTransient.failedCount, 1);

let photoRetryQueue = enqueueChange([], receipt('photo-retry'));
for (let attempt = 1; attempt <= 3; attempt += 1) {
  const photoItem = photoRetryQueue[0];
  photoRetryQueue = settleChange(photoRetryQueue, photoItem.id, {
    kind: 'retryable-error',
    error: 'photo upload failed',
    expectedUpdatedAt: photoItem.updatedAt,
  }).queue;
  assert.equal(photoRetryQueue[0].attempts, attempt);
}
assert.equal(photoRetryQueue[0].status, 'error');
photoRetryQueue = settleChange(photoRetryQueue, photoRetryQueue[0].id, { kind: 'manual-retry' }).queue;
assert.equal(photoRetryQueue[0].attempts, 0);
assert.equal(photoRetryQueue[0].error, undefined);

let conflictQueue = enqueueChange([], receipt('conflict'));
conflictQueue = settleChange(conflictQueue, conflictQueue[0].id, {
  kind: 'terminal-error',
  error: '40001 version conflict',
}).queue;
assert.equal(conflictQueue[0].status, 'error');
assert.equal(restoreJournal(conflictQueue).queue[0].status, 'error');

let accessDeniedQueue = enqueueChange([], receipt('access-denied'));
accessDeniedQueue = settleChange(accessDeniedQueue, accessDeniedQueue[0].id, {
  kind: 'terminal-error',
  error: '42501 row-level security permission denied',
}).queue;
assert.equal(accessDeniedQueue[0].status, 'error');
assert.equal(restoreJournal(accessDeniedQueue).queue[0].status, 'error');
assert.equal(restoreJournal([{ ...accessDeniedQueue[0], error: '503 service unavailable' }]).queue[0].status, 'queued');
assert.equal(restoreJournal([{ ...accessDeniedQueue[0], status: 'syncing', attempts: 3 }]).queue[0].status, 'error');
assert.equal(restoreJournal([{ ...accessDeniedQueue[0], status: 'queued', error: '40001 version conflict' }]).queue[0].status, 'error');

let terminal = enqueueChange([], receipt('terminal', { updatedAt: 10 }));
terminal = settleChange(terminal, terminal[0].id, {
  kind: 'terminal-error',
  error: '40001 version conflict',
}).queue;
assert.equal(restoreJournal(terminal).queue[0].status, 'error');
const terminalAttempts = terminal[0].attempts;
const terminalError = terminal[0].error;
// Same-or-older payload keeps terminal conflict evidence visible.
terminal[0].payload = { ...terminal[0].payload, conflictVersion: 8 };
for (const error of ['40001', '版本衝突：雲端已有另一版本', 'Version conflict']) {
  const failed = [{ ...terminal[0], error }];
  assert.deepEqual(settleChange(failed, failed[0].id, { kind: 'manual-retry' }).queue, failed);
}
const older = enqueueChange(terminal, receipt('terminal', { updatedAt: 5 }));
assert.equal(older[0].payload?.conflictVersion, 8);
assert.equal(older[0].payload?.updatedAt, 10);
const terminalKept = enqueueChange(terminal, receipt('terminal', { updatedAt: 10 }));
assert.equal(terminalKept[0].attempts, terminalAttempts);
assert.equal(terminalKept[0].error, terminalError);
assert.equal(terminalKept[0].status, 'error');
// A strictly newer local edit supersedes the terminal failure and re-queues.
terminal = enqueueChange(terminal, receipt('terminal', { updatedAt: 30 }));
assert.equal(terminal[0].attempts, 0);
assert.equal(terminal[0].status, 'queued');
assert.equal(terminal[0].error, undefined);
assert.equal(terminal[0].payload?.updatedAt, 30);
terminal = settleChange(terminal, terminal[0].id, { kind: 'manual-retry' }).queue;
assert.equal(terminal[0].attempts, 0);
assert.equal(terminal[0].status, 'queued');
assert.equal(terminal[0].error, undefined);

let deletion = enqueueChange([], {
  type: 'delete-receipt',
  entityId: 'r2',
  op: 'delete',
  payload: { sourceId: 'mail-2', tombstoneKey: 'trip-1:mail-2' },
});
deletion = enqueueChange(deletion, {
  type: 'delete-receipt',
  entityId: 'r2',
  op: 'delete',
  payload: { updatedAt: 30 },
});
assert.equal(deletion[0].payload?.tombstoneKey, 'trip-1:mail-2');

let bounded: SyncQueueItem[] = [];
for (let index = 0; index < 501; index += 1) {
  bounded = enqueueChange(bounded, receipt(`r${index}`));
}
assert.equal(bounded.length, 501);
assert.equal(bounded[0].entityId, 'r0');
assert.equal(restoreJournal(bounded).pendingCount, 501);

// Both pending changes and terminal failures remain durable beyond 500 entries.
let capped: SyncQueueItem[] = [];
for (let index = 0; index < 499; index += 1) {
  capped = enqueueChange(capped, receipt(`live${index}`));
}
capped = enqueueChange(capped, receipt('doomed', { updatedAt: 5 }));
capped = settleChange(capped, capped.find((item) => item.entityId === 'doomed')!.id, {
  kind: 'terminal-error',
  error: '40001 version conflict',
}).queue;
assert.equal(capped.find((item) => item.entityId === 'doomed')?.status, 'error');
// More active work must not evict old edits or permanent failures.
for (let index = 0; index < 20; index += 1) {
  capped = enqueueChange(capped, receipt(`overflow${index}`));
}
assert.equal(capped.length, 520);
assert.ok(capped.some((item) => item.entityId === 'doomed' && item.status === 'error'),
  'terminal failure remains visible');
assert.ok(capped.some((item) => item.entityId === 'live0'), 'oldest pending work is retained');

const pendingDelete = enqueueChange(enqueueChange([], receipt('delete-inflight', { supabaseId: 'cloud-delete', sourceId: 'source-delete' })), {
  type: 'delete-receipt', entityId: 'delete-inflight', op: 'delete', payload: { updatedAt: 45 },
});
assert.equal(pendingDelete.length, 1);
assert.equal(pendingDelete[0].type, 'delete-receipt');
assert.equal(pendingDelete[0].payload?.supabaseId, 'cloud-delete');
assert.equal(pendingDelete[0].payload?.sourceId, 'source-delete');

// 'syncing' settle carrying a stale expectedUpdatedAt must not stick the superseded item.
let stuckSyncing = enqueueChange([], receipt('stuck', { updatedAt: 10 }));
const stuckSnapshot = stuckSyncing[0];
stuckSyncing = settleChange(stuckSyncing, stuckSnapshot.id, {
  kind: 'syncing',
  expectedUpdatedAt: stuckSnapshot.updatedAt,
}).queue;
assert.equal(stuckSyncing[0].status, 'syncing');
// Mid-flight local edit supersedes (same id, bumped updatedAt).
stuckSyncing = enqueueChange(stuckSyncing, receipt('stuck', { updatedAt: 20 }));
assert.equal(stuckSyncing[0].status, 'queued');
// The in-flight push's now-stale settles (both syncing and succeeded) must be no-ops.
stuckSyncing = settleChange(stuckSyncing, stuckSnapshot.id, {
  kind: 'syncing',
  expectedUpdatedAt: stuckSnapshot.updatedAt,
}).queue;
stuckSyncing = settleChange(stuckSyncing, stuckSnapshot.id, {
  kind: 'succeeded',
  expectedUpdatedAt: stuckSnapshot.updatedAt,
}).queue;
assert.equal(stuckSyncing.length, 1);
assert.equal(stuckSyncing[0].status, 'queued', 'superseded item is not left stuck in syncing');
assert.equal(stuckSyncing[0].payload?.updatedAt, 20);

// A settled 'syncing' with CURRENT expectedUpdatedAt still applies.
const currentSync = enqueueChange([], receipt('current-sync', { updatedAt: 30 }));
const currentSyncItem = currentSync[0];
const applied = settleChange(currentSync, currentSyncItem.id, {
  kind: 'syncing',
  expectedUpdatedAt: currentSyncItem.updatedAt,
}).queue;
assert.equal(applied[0].status, 'syncing');

console.log('change journal tests passed');
