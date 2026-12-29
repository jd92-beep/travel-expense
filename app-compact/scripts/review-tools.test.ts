import assert from 'node:assert/strict';
import { benchmarkLedger, exerciseJournal } from '../../contracts/ledger-lab';
import { MAX_SYNC_RETRY_ATTEMPTS } from '../../contracts/ledger-recovery';
import { queueReport, syncIssueText, syncMode } from '../../contracts/sync-display';

const oldFetch = globalThis.fetch;
try {
  globalThis.fetch = () => { throw new Error('Unexpected request'); };
  for (let i = 0; i < 3; i++) {
    const result = benchmarkLedger();
    assert.equal(result.count, 1_000);
    assert.equal(result.rows, 60);
    assert.equal(exerciseJournal().attempts, MAX_SYNC_RETRY_ATTEMPTS);
  }
} finally {
  globalThis.fetch = oldFetch;
}
const prior = { status: 'synced', pendingCount: 0, failedCount: 0, lastSyncedAt: 1 } as const;
for (const cloud of ['Supabase', 'Notion'] as const) {
  assert.equal(syncMode(prior, cloud, true), 'synced');
  assert.equal(syncMode({ ...prior, lastSyncedAt: Number.POSITIVE_INFINITY }, cloud, true), 'idle');
  assert.equal(syncMode({ ...prior, lastSyncedAt: 0 }, cloud, true), 'idle');
  assert.equal(syncMode({ ...prior, pendingCount: 1 }, cloud, true), 'queued');
  assert.equal(syncMode({ ...prior, status: 'queued' }, cloud, true), 'queued');
  assert.equal(syncMode({ ...prior, failedCount: 1 }, cloud, true), 'error');
  assert.equal(syncMode(prior, cloud, false), 'offline');
  assert.equal(syncMode(undefined, cloud, true), 'idle');
}
assert.equal(syncMode(prior, 'device', true), 'local');
assert.equal(syncMode({ ...prior, pendingCount: 2 }, 'device', true), 'local');
assert.equal(syncMode({ ...prior, failedCount: 2 }, 'device', true), 'error');
const sensitive = 'synthetic-private-identifier';
const job = { id: sensitive, type: 'receipt', entityId: sensitive, status: 'failed',
  op: 'create', attempts: 3, createdAt: 1, updatedAt: 2,
  error: '40001 conflict ' + sensitive, payload: { updatedAt: 12 },
} as const;
const report = queueReport([job, { ...job, status: 'queued' }, { ...job, status: 'synced' }], 'Notion');
assert.equal(report.jobs.receipt, 2);
assert.equal(report.issues.conflict, 1);
assert.equal(report.pending, 1);
assert.equal(report.failed, 1);
assert(!JSON.stringify(report).includes(sensitive));
for (const reason of ['權限', '40001', 'offline', 'permission denied', '負數退款', 'other']) {
  assert(!syncIssueText(reason + ' ' + sensitive).includes(sensitive));
}
console.log('Isolated diagnostic sample, retry limits and sync indicators passed');
