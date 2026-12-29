import { defaultFilters, indexHistory, pageSize, selectHistory, type HistoryRow } from './ledger-history';
import { summarizeExpenses } from './ledger-budget';
import { enqueueChange, restoreJournal, settleChange } from './ledger-journal';
import { MAX_SYNC_RETRY_ATTEMPTS } from './ledger-recovery';

// No live ledger, fetch, identity or storage inputs. Exercise production
// selectors and journal transitions against reproducible in-memory data.
export function benchmarkLedger() {
  const rates = { rate: 20, tripCurrency: 'HKD' };
  const receipts = Array.from({ length: 1_000 }, (_, index): HistoryRow => ({
    id: 'sample-' + index, store: index % 2 ? '車站' : '咖啡店', total: (index + 1) / 100,
    date: '2026-01-' + String(1 + index % 10).padStart(2, '0'), category: index % 2 ? 'transport' : 'food',
    currency: 'HKD', payment: 'cash', personId: 'sample',
  }));
  const start = performance.now();
  const history = indexHistory(receipts, rates, 'HKD', [], [], []);
  const overview = summarizeExpenses(receipts, rates, 'HKD');
  const all = selectHistory(history, '', 'all', defaultFilters);
  const rows = all.groups.reduce((count, group) => count + group.rows.length, 0);
  // Sum of 1..1,000 cents is 500,500; even-valued fares sum to 250,500.
  if (all.totals.value !== 500_500 || overview.total !== 5_005 || overview.count !== all.size || rows !== pageSize) {
    throw new Error('總額或分頁不符');
  }
  for (let i = 0; i < 20; i++) {
    const fares = i % 2 === 0;
    const subset = selectHistory(history, fares ? '車站' : '咖啡', 'all', {
      ...defaultFilters, order: i % 3 ? 'amount' : 'recent',
    });
    if (subset.size !== 500 || subset.totals.value !== (fares ? 250_500 : 250_000)) {
      throw new Error('篩選結果不符');
    }
  }
  return { elapsed: Math.round(performance.now() - start), count: all.size, rows };
}

export function exerciseJournal() {
  const draft = { entityId: 'sample', type: 'receipt', op: 'update' } as const;
  const original = enqueueChange([], { ...draft, payload: { updatedAt: 1 } });
  const { id, updatedAt } = original[0];
  const edited = enqueueChange(original, { ...draft, payload: { updatedAt: 2 } });
  const late = settleChange(edited, id, { kind: 'succeeded', expectedUpdatedAt: updatedAt });
  if (late.pendingCount !== 1 || late.queue[0].payload?.updatedAt !== 2) throw new Error('延遲回應覆蓋了更新');

  let retry = late;
  for (let n = 0; n < MAX_SYNC_RETRY_ATTEMPTS; n++) {
    retry = settleChange(retry.queue, id, { kind: 'retryable-error', error: '500 server error' });
    if (n + 1 < MAX_SYNC_RETRY_ATTEMPTS && retry.pendingCount !== 1) throw new Error('重試過早停止');
  }
  const conflict = settleChange(original, id, { kind: 'terminal-error', error: '40001 version conflict' });
  if (restoreJournal(retry.queue).failedCount !== 1 ||
      settleChange(conflict.queue, id, { kind: 'manual-retry' }).failedCount !== 1) {
    throw new Error('重試未有停止');
  }
  return { attempts: MAX_SYNC_RETRY_ATTEMPTS };
}
