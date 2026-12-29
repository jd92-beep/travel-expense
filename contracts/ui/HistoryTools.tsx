import { merchantName } from '../settlement';
import { useMemo, useState } from 'react';
import {
  defaultFilters, historySubtotal, indexHistory, pageSize, selectHistory,
  type HistoryFilter, type HistoryRow,
} from '../ledger-history';
import { matchesJob, type ConflictJob } from '../ledger-conflict';
import { moneyText } from '../ledger-money';
import './history-tools.css';

type Params<R extends HistoryRow> = Parameters<typeof indexHistory<R>>;

const orders = { date: '由新至舊', ascending: '由舊至新', recent: '最近加入', amount: '港幣高至低' };
const kinds = { expenses: '已入帳開支', pending: '待確認', refunds: '退款', repaid: '還款', private: '私人紀錄', photo: '附有相片', failed: '同步異常' };

export function useHistoryDesk<R extends HistoryRow>(
  receipts: R[], rates: Params<R>[1] & { syncQueue?: ConflictJob[] }, currency: string, people: Params<R>[3],
  categories: Params<R>[4], payments: Params<R>[5], calendar: Params<R>[7],
) {
  const [query, setText] = useState('');
  const [category, setType] = useState('all');
  const [filters, setFilters] = useState(defaultFilters);
  const [limit, setLimit] = useState(pageSize);
  const [expanded, setExpanded] = useState(false);
  const failed = useMemo(() => {
    const rows = new Map(receipts.map(r => [r.id, r]));
    const jobs = new Map<string, ConflictJob>();
    for (const q of rates.syncQueue || []) {
      if (q.type !== 'receipt' || (q.status !== 'failed' && q.status !== 'error')) continue;
      const row = rows.get(q.entityId);
      if (row && matchesJob(q, row)) jobs.set(row.id, q);
    }
    return jobs;
  }, [receipts, rates.syncQueue]);
  const index = useMemo(() => indexHistory(receipts, rates, currency, people, categories, payments, failed, calendar),
    [receipts, rates, currency, people, categories, payments, failed, calendar]);
  const result = useMemo(() => selectHistory(index, query, category, filters, limit), [index, query, category, filters, limit]);
  const setQuery = (q: string) => { setText(q); setLimit(pageSize); };
  const setCategory = (c: string) => { setType(c); setLimit(pageSize); };
  const change = (patch: Partial<HistoryFilter>) => { setFilters(f => ({ ...f, ...patch })); setLimit(pageSize); };
  const clear = () => { setQuery(''); setCategory('all'); setFilters(defaultFilters); setExpanded(false); };
  const count = (Object.keys(filters) as (keyof HistoryFilter)[]).filter(k => filters[k] !== defaultFilters[k]).length;
  const active = !!(count || query.trim() || category !== 'all');
  const orderLabel = orders[filters.order];
  const toggle = <button type="button" className={'history-chip history-chip-control' + (expanded || count ? ' active' : '')}
    aria-label="詳細篩選及排序" aria-expanded={expanded} aria-controls="ledger-history-filters" onClick={() => setExpanded(!expanded)}>
    <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" width="16" height="16">
      <path d="M2 5h8m4 0h4M2 15h3m4 0h9" /><circle cx="12" cy="5" r="2" /><circle cx="7" cy="15" r="2" />
    </svg>篩選{count ? ' ' + count : ''}
  </button>;
  const details = <>
    <div id="ledger-history-filters" hidden={!expanded}>
      {expanded && <div className="history-tool-fields">
        <label>排序<select value={filters.order} onChange={e => change({ order: e.target.value as HistoryFilter['order'] })}>
          {Object.entries(orders).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select></label>
        <label>紀錄類型<select value={filters.kind} onChange={e => change({ kind: e.target.value as HistoryFilter['kind'] })}>
          <option value="">全部紀錄</option>
          {Object.entries(kinds).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select></label>
        <label>付款人<select value={filters.payer} onChange={e => change({ payer: e.target.value })}>
          <option value="">所有人</option>
          {people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select></label>
        <label>付款方式<select value={filters.payment} onChange={e => change({ payment: e.target.value })}>
          <option value="">所有方式</option>
          {index.payments.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select></label>
        <label>開始日期<input type="date" value={filters.from} aria-invalid={result.invalidRange} onChange={e => change({ from: e.target.value })} /></label>
        <label>結束日期<input type="date" value={filters.to} aria-invalid={result.invalidRange} onChange={e => change({ to: e.target.value })} /></label>
        <label>記帳貨幣<select value={filters.currency} onChange={e => change({ currency: e.target.value })}>
          <option value="">全部貨幣</option>
          {index.currencies.map(c => <option key={c}>{c}</option>)}
        </select></label>
        <button type="button" className="secondary" onClick={() => setExpanded(false)}>收起篩選</button>
        {result.invalidRange && <p role="alert">結束日期唔可以早過開始日期。</p>}
      </div>}
    </div>
    {(active || result.size > pageSize) && <div className="history-results-bar">
      <div role="status" aria-live="polite">
        <span>{result.size} 筆紀錄{result.size > limit ? ' · 顯示首 ' + limit + ' 筆' : ''}
          {filters.kind && ' · ' + kinds[filters.kind]}{filters.order !== 'date' && ' · ' + orderLabel}</span>
        {result.size > 0 && <strong>{result.totals.count ? result.totals.count + ' 筆開支 · ' : ''}{historySubtotal(result.totals, currency)}</strong>}
      </div>
      {active && <button type="button" className="secondary" aria-label="清除搜尋及篩選" onClick={clear}>清除</button>}
    </div>}
  </>;
  const more = result.size > limit && <button type="button" className="secondary history-more" onClick={() => setLimit(n => n + pageSize)}>
    再顯示 {Math.min(pageSize, result.size - limit)} 筆（尚餘 {result.size - limit} 筆）
  </button>;
  return { ...result, failed, category, setCategory, query, setQuery, details, toggle, active, more, orderLabel };
}

export function PendingReview<R extends HistoryRow>({ receipt, count, currency, editable, onOpen }: {
  receipt: R; count: number; currency: string; editable: boolean; onOpen: (r: R) => void;
}) {
  const code = receipt.currency || receipt.originalCurrency || currency;
  return <section className="history-pending-banner card" aria-label="Email 待確認">
    <svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.6">
      <rect x="2" y="4" width="20" height="16" rx="3" /><path d="m3 6 9 6 9-6" />
    </svg>
    <div>
      <h2>Email 待確認</h2>
      <strong>{count} 筆待確認 · 未入帳</strong>
      <p>{merchantName(receipt.store) || '未命名'} · {code} {moneyText(receipt.total, code)}</p>
    </div>
    <button type="button" className="history-confirm-button" onClick={() => onOpen(receipt)}>
      {editable ? '查看並確認' : '查看明細'}
    </button>
  </section>;
}
