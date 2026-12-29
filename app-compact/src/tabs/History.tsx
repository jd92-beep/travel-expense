import { receiptEditable } from '../../../contracts/repayment';
import { isVersionConflictError } from '../lib/changeJournal';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { AlertTriangle, CalendarDays, Camera, ChevronRight, Mail, Search, SlidersHorizontal } from 'lucide-react';
import { Reveal, Toast } from '../components/ui';
import { activeTrip, scopedReceiptsForTrip } from '../domain/trip/normalize';
import { CATEGORIES } from '../lib/constants';
import { takeReceiptRepairIntent } from '../lib/repairIntent';
import type { AppState, CategoryId, Receipt, SyncQueueItem } from '../lib/types';
import { ReceiptPhotoModal } from '../components/ReceiptPhotoModal';
import { VisualIcon } from '../components/VisualIcon';
import { categoryById, displayStore, getPersons, isPendingReceipt, safePhotoUrl, getReceiptHkdAmount, getReceiptTripAmount, getResolvedTripCurrency } from '../lib/domain';
import { isExpenseReceipt, isRepayment } from '../../../contracts/settlement';
import { currencyPrefix, formatReceiptAmount } from '../lib/currency';
import { isReceiptPhotoExpected, receiptHasLargePhoto, receiptPhotoNeedsSync } from '../lib/receiptHealth';

type ReceiptHealthMarker = {
  key: string;
  label: string;
  tone: 'warning' | 'danger' | 'info' | 'ok' | 'neutral';
};

type ReceiptConflictItem = {
  receipt: Receipt;
  queueItem?: SyncQueueItem;
  status: string;
  detail: string;
};

function historyDateLabel(date: string): string {
  if (date === 'no-date') return '未設定日期';
  const parsed = new Date(`${date}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return date;
  const weekday = ['日', '一', '二', '三', '四', '五', '六'][parsed.getDay()];
  return `${parsed.getFullYear()}年${parsed.getMonth() + 1}月${parsed.getDate()}日（${weekday}）`;
}

function isFailedQueueItem(item: SyncQueueItem): boolean {
  return item.status === 'error' || item.status === 'failed';
}

function queueItemMatchesReceipt(item: SyncQueueItem, receipt: Receipt): boolean {
  if (item.payload?.tripId && receipt.tripId && item.payload.tripId !== receipt.tripId) return false;
  return item.entityId === receipt.id
    || (!!receipt.sourceId && item.payload?.sourceId === receipt.sourceId)
    || (!!receipt.supabaseId && item.payload?.supabaseId === receipt.supabaseId)
    || (!!receipt.notionPageId && item.payload?.notionPageId === receipt.notionPageId);
}

/** Identity-keyed index of failed queue items — built once per render, not per row. */
type FailedQueueIndex = Map<string, SyncQueueItem>;

function buildFailedQueueIndex(syncQueue: SyncQueueItem[] | undefined): FailedQueueIndex {
  const index: FailedQueueIndex = new Map();
  for (const item of syncQueue || []) {
    if (!isFailedQueueItem(item)) continue;
    if (item.entityId) index.set(item.entityId, item);
    const sourceId = item.payload?.sourceId;
    if (sourceId) index.set(`src:${item.payload?.tripId || ''}:${sourceId}`, item);
    const supabaseId = item.payload?.supabaseId;
    if (supabaseId) index.set(`sb:${supabaseId}`, item);
    const notionPageId = item.payload?.notionPageId;
    if (notionPageId) index.set(`np:${notionPageId}`, item);
  }
  return index;
}

function lookupFailedQueueItem(index: FailedQueueIndex, receipt: Receipt): SyncQueueItem | undefined {
  return index.get(receipt.id)
    || (receipt.sourceId ? index.get(`src:${receipt.tripId || ''}:${receipt.sourceId}`) : undefined)
    || (receipt.supabaseId ? index.get(`sb:${receipt.supabaseId}`) : undefined)
    || (receipt.notionPageId ? index.get(`np:${receipt.notionPageId}`) : undefined);
}

function receiptHasSyncConflict(receipt: Receipt, failedIndex: FailedQueueIndex): boolean {
  if (receipt.syncStatus === 'error' || receipt.syncStatus === 'failed') return true;
  return !!lookupFailedQueueItem(failedIndex, receipt);
}

function findReceiptConflictQueueItem(receipt: Receipt, failedIndex: FailedQueueIndex): SyncQueueItem | undefined {
  const item = lookupFailedQueueItem(failedIndex, receipt);
  return item && item.type === 'receipt' ? item : undefined;
}

function buildSafeReceiptPayload(receipt: Receipt, updatedAt: number): SyncQueueItem['payload'] {
  return {
    tripId: receipt.tripId,
    sourceId: receipt.sourceId,
    supabaseId: receipt.supabaseId,
    notionPageId: receipt.notionPageId,
    updatedAt,
  };
}

// A TRUE conflict = the cloud and local copies genuinely diverged (optimistic-lock
// version mismatch), which needs the user to choose. A plain push failure (network,
// schema, auth) is transient and just needs a retry — it must NOT show the "safe choice"
// resolver, which previously fired on every transient error (the spurious "1 conflict").
function receiptHasTrueConflict(receipt: Receipt, failedIndex: FailedQueueIndex): boolean {
  if (receipt.ledgerSyncStatus === 'conflict') return true;
  const queueItem = findReceiptConflictQueueItem(receipt, failedIndex);
  return !!queueItem && isVersionConflictError(queueItem.error);
}

function buildReceiptConflictItems(receipts: Receipt[], failedIndex: FailedQueueIndex): ReceiptConflictItem[] {
  return receipts
    .filter((receipt) => receiptHasTrueConflict(receipt, failedIndex))
    .map((receipt) => {
      const queueItem = findReceiptConflictQueueItem(receipt, failedIndex);
      return {
        receipt,
        queueItem,
        status: String(queueItem?.status || receipt.ledgerSyncStatus || 'conflict'),
        detail: '雲端同本機版本唔一致，請揀保留邊邊。',
      };
    });
}

function receiptHealthMarkers(
  receipt: Receipt,
  failedIndex: FailedQueueIndex,
  sourceIdCounts: Record<string, number>,
  photoSrc?: string,
): ReceiptHealthMarker[] {
  const markers: ReceiptHealthMarker[] = [];
  if (isPendingReceipt(receipt)) markers.push({ key: 'pending', label: '待確認', tone: 'warning' });
  if (receipt.sourceId && sourceIdCounts[receipt.sourceId] > 1) markers.push({ key: 'duplicate', label: '可能重複', tone: 'danger' });
  if (isReceiptPhotoExpected(receipt) && !photoSrc) markers.push({ key: 'photo-missing', label: '缺相片', tone: 'warning' });
  if (receiptHasLargePhoto(receipt)) markers.push({ key: 'photo-large', label: '相片過大', tone: 'warning' });
  if (receiptPhotoNeedsSync(receipt)) markers.push({ key: 'photo-unsynced', label: '相片未同步', tone: 'info' });
  if (receipt.ledgerSyncStatus === 'notion_failed') markers.push({ key: 'notion-failed', label: 'Notion 同步失敗', tone: 'warning' });
  if (receiptHasTrueConflict(receipt, failedIndex)) markers.push({ key: 'sync-conflict', label: '同步衝突', tone: 'danger' });
  else if (receiptHasSyncConflict(receipt, failedIndex)) markers.push({ key: 'sync-failed', label: '同步失敗', tone: 'warning' });
  if ((receipt.supabaseId || receipt.notionPageId) && !receipt.sourceId) markers.push({ key: 'cloud-only', label: '只在雲端', tone: 'info' });
  if (!receipt.supabaseId && !receipt.notionPageId) markers.push({ key: 'local-only', label: '只在本機', tone: 'neutral' });
  return markers;
}

export function History({
  currentUserId,
  state,
  setState,
  onOpen,
  onConfirmPending,
  onFlushPersist,
}: {
  state: AppState;
  setState?: React.Dispatch<React.SetStateAction<AppState>>;
  onOpen: (receipt: Receipt) => void;
  currentUserId?: string;
  onConfirmPending: (receipt: Receipt) => void;
  onFlushPersist?: () => void;
}) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<'all' | CategoryId>('all');
  const [status, setStatus] = useState('');
  const [viewPhoto, setViewPhoto] = useState<Receipt | null>(null);

  const trip = activeTrip(state);
  const resolvedTripCurrency = getResolvedTripCurrency(state, trip);
  const tripReceipts = useMemo(() => scopedReceiptsForTrip(state, trip), [state, trip]);
  const sourceIdCounts = useMemo(() => tripReceipts.reduce<Record<string, number>>((acc, receipt) => {
    if (receipt.sourceId) acc[receipt.sourceId] = (acc[receipt.sourceId] || 0) + 1;
    return acc;
  }, {}), [tripReceipts]);
  const receipts = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tripReceipts
      .filter((r) => category === 'all' || r.category === category)
      .filter((r) => !q || [displayStore(r), r.store, categoryById(r.category).name, r.category, r.note, r.itemsText,
        ...(r.lineItems || []).map(item => item.desc), r.region, r.regionSnapshot, r.date, r.bookingRef, r.address,
        r.currency, r.total, formatReceiptAmount(r.total), r.originalAmount, formatReceiptAmount(getReceiptHkdAmount(r, state)),
      ].some(value => {
        const text = String(value ?? '').toLowerCase();
        return text.includes(q) || (text.includes(',') && text.replace(/,/g, '').includes(q));
      }))
      .sort((a, b) => {
        const dateA = a.date || '0000-00-00';
        const dateB = b.date || '0000-00-00';
        const dateDiff = dateB.localeCompare(dateA);
        if (dateDiff !== 0) return dateDiff;

        const timeA = a.time || '00:00';
        const timeB = b.time || '00:00';
        return timeB.localeCompare(timeA);
      });
  }, [tripReceipts, query, category, state]);
  const groups = receipts.reduce<Record<string, Receipt[]>>((acc, r) => {
    (acc[r.date || 'no-date'] ||= []).push(r);
    return acc;
  }, {});
  const pending = useMemo(() => tripReceipts.filter((r) => r.store?.startsWith('⏳ ')), [tripReceipts]);
  const people = getPersons(state);
  const failedQueueIndex = useMemo(
    () => buildFailedQueueIndex(state.syncQueue),
    [state.syncQueue],
  );
  const conflictItems = useMemo(
    () => buildReceiptConflictItems(tripReceipts, failedQueueIndex),
    [tripReceipts, failedQueueIndex],
  );
  useEffect(() => {
    const repairReceiptId = takeReceiptRepairIntent();
    if (!repairReceiptId) return;
    const receipt = tripReceipts.find((item) => item.id === repairReceiptId);
    if (receipt) {
      setStatus(`已開啟需要修正嘅紀錄：${displayStore(receipt)}`);
      onOpen(receipt);
      return;
    }
    setStatus('找不到需要修正嘅紀錄，請檢查目前旅程。');
  }, [tripReceipts, onOpen]);
  const categoryChips = [
    { id: 'all' as const, name: '全部', color: '#cf2626' },
    ...CATEGORIES.filter((item) => ['flight', 'lodging', 'food', 'transport', 'shopping', 'ticket', 'other'].includes(item.id)),
  ];



  function handleKeepLocal(conflict: ReceiptConflictItem) {
    if (!setState) return;
    const now = Date.now();
    setState((prev) => {
      const currentReceipt = prev.receipts.find((receipt) => receipt.id === conflict.receipt.id) || conflict.receipt;
      const updatedReceipt: Receipt = {
        ...currentReceipt,
        // Only this explicit resolution authorizes applying our draft over the
        // version seen on pull. The RPC still rejects any subsequent cloud edit.
        version: conflict.queueItem?.payload?.conflictVersion ?? currentReceipt.version,
        syncStatus: 'queued',
        // Clear the ledger-level conflict flag too — receiptHasTrueConflict() keys off it,
        // so leaving it set made the resolver card reappear forever after a resolution.
        ledgerSyncStatus: 'queued',
        updatedAt: now,
      };
      let matched = false;
      const mappedQueue = (prev.syncQueue || []).map((item) => {
        const matches = item.id === conflict.queueItem?.id || queueItemMatchesReceipt(item, currentReceipt);
        if (!matches || item.type !== 'receipt') return item;
        matched = true;
        return {
          ...item,
          error: undefined,
          status: 'queued' as const,
          attempts: 0,
          updatedAt: now,
          payload: buildSafeReceiptPayload(updatedReceipt, now),
        };
      });
      if (!matched) {
        mappedQueue.push({
          id: `receipt-conflict-${updatedReceipt.id}-${now}`,
          type: 'receipt',
          entityId: updatedReceipt.id,
          op: updatedReceipt.supabaseId || updatedReceipt.notionPageId ? 'update' : 'create',
          status: 'queued',
          attempts: 0,
          createdAt: now,
          updatedAt: now,
          payload: buildSafeReceiptPayload(updatedReceipt, now),
        });
      }
      const nextQueue = mappedQueue.filter((item) => !(
        item.type === 'receipt'
        && isFailedQueueItem(item)
        && queueItemMatchesReceipt(item, updatedReceipt)
      ));
      const stillHasFailedQueue = nextQueue.some(isFailedQueueItem);
      return {
        ...prev,
        receipts: prev.receipts.map((receipt) => receipt.id === updatedReceipt.id ? updatedReceipt : receipt),
        syncQueue: nextQueue,
        globalSyncStatus: stillHasFailedQueue ? prev.globalSyncStatus : 'queued',
        syncError: stillHasFailedQueue ? prev.syncError : '',
      };
    });
    setStatus('已保留本機版本，稍後會重新同步。');
    if (onFlushPersist) window.setTimeout(() => onFlushPersist(), 0);
  }

  function handleKeepCloud(conflict: ReceiptConflictItem) {
    if (!setState) return;
    setState((prev) => {
      const currentReceipt = prev.receipts.find((receipt) => receipt.id === conflict.receipt.id) || conflict.receipt;
      const cloudStatus = currentReceipt.supabaseId || currentReceipt.notionPageId ? 'synced' : 'local';
      const nextQueue = (prev.syncQueue || []).filter((item) => (
        item.id !== conflict.queueItem?.id && !queueItemMatchesReceipt(item, currentReceipt)
      ));
      const stillHasFailedQueue = nextQueue.some(isFailedQueueItem);
      return {
        ...prev,
        receipts: prev.receipts.map((receipt) => receipt.id === currentReceipt.id ? {
          ...receipt,
          syncStatus: cloudStatus,
          ledgerSyncStatus: cloudStatus === 'synced' ? 'synced' : undefined,
          // An offline edit (or skewed device clock) can be newer than the cloud
          // row. Let the next pull win regardless of that local timestamp.
          updatedAt: cloudStatus === 'synced' ? 1 : receipt.updatedAt,
        } : receipt),
        syncQueue: nextQueue,
        globalSyncStatus: stillHasFailedQueue ? prev.globalSyncStatus : (nextQueue.length ? 'queued' : 'idle'),
        syncError: stillHasFailedQueue ? prev.syncError : '',
      };
    });
    setStatus('已信任雲端版本，停止重試本機衝突。');
    if (onFlushPersist) window.setTimeout(() => onFlushPersist(), 0);
  }

  return (
    <section className="japanese-washi-bg w-full min-h-screen px-4 pb-28 pt-6 relative overflow-y-auto history-screen">
      <div className="japanese-sun-decor" />
      <div className="japanese-sakura-decor" />
      <div className="stack w-full relative z-10">

      {status && <Toast tone={/失敗|未連線/i.test(status) ? 'warning' : 'success'}>{status}</Toast>}
      <div className="history-filter-deck history-filters">
        <label className="search-field">
          <Search size={16} />
          <input type="search" aria-label="搜尋紀錄" placeholder="搜尋店家、金額" title="搜尋店家、類別或金額" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <label className="history-filter-button">
          <SlidersHorizontal size={19} aria-hidden="true" />
          <span>篩選</span>
          {category !== 'all' && <b>1</b>}
          <select aria-label="篩選類別" value={category} onChange={(e) => setCategory(e.target.value as 'all' | CategoryId)}>
            <option value="all">全部類別</option>
            {CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      </div>
      <div className="history-chip-rail" aria-label="類別篩選">
        <button
          type="button"
          className="history-chip history-chip-control"
          onClick={() => setCategory('all')}
          aria-pressed={category === 'all'}
        >
          <SlidersHorizontal size={17} aria-hidden="true" />
          類別
        </button>
        {categoryChips.map((chip) => (
          <button
            key={chip.id}
            type="button"
            className={`history-chip ${category === chip.id ? 'active' : ''}`}
            style={{ '--chip-color': chip.color } as CSSProperties}
            onClick={() => setCategory(chip.id)}
            aria-pressed={category === chip.id}
          >
            {chip.name}
          </button>
        ))}
      </div>
      {conflictItems.length > 0 && (
        <section className="history-conflict-resolver card" aria-label="Offline conflict resolver">
          <div className="history-conflict-head">
            <AlertTriangle size={18} aria-hidden="true" />
            <div>
              <h2>同步衝突處理</h2>
              <p>{conflictItems.length} 筆收據雲端同本機唔一致，請揀保留邊邊</p>
            </div>
          </div>
          <div className="history-conflict-grid">
            {conflictItems.map((conflict) => {
              const cat = categoryById(conflict.receipt.category);
              return (
                <article key={conflict.receipt.id} className="history-conflict-item">
                  <span>
                    <strong>{displayStore(conflict.receipt)}</strong>
                    <b>{conflict.status}</b>
                  </span>
                  <small>{[cat.name, conflict.receipt.date, conflict.receipt.time].filter(Boolean).join(' · ')}</small>
                  <small>{conflict.detail}</small>
                  <div className="history-conflict-actions">
                    <button type="button" onClick={() => onOpen(conflict.receipt)}>查看衝突</button>
                    <button type="button" onClick={() => handleKeepLocal(conflict)}>保留本機版本</button>
                    <button type="button" onClick={() => handleKeepCloud(conflict)}>保留雲端版本</button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}
      {pending.length > 0 && (
        <section className="history-pending-banner card" aria-label="Email 待確認">
          <Mail size={30} aria-hidden="true" />
          <div>
            <h2>Email 待確認</h2>
            <strong>待確認：{pending.length} 筆郵件收據</strong>
            <p>已匯入，等待確認以完成記帳</p>
          </div>
          <button className="history-confirm-button" type="button" disabled={!receiptEditable(pending[0], trip, currentUserId)} onClick={() => onConfirmPending(pending[0])}>
            查看並確認
          </button>
        </section>
      )}
      {Object.keys(groups).length === 0 && (
        <div className="empty card" role="status">
          {tripReceipts.length ? <><p>沒有符合搜尋或篩選條件的紀錄。</p><button type="button" className="secondary" onClick={() => { setQuery(''); setCategory('all'); }}>清除搜尋及篩選</button></> : '未有紀錄'}
        </div>
      )}
      {Object.entries(groups).sort((a, b) => b[0].localeCompare(a[0])).map(([date, items], groupIdx) => {
        const expenses = items.filter(isExpenseReceipt);
        const tripTotal = expenses.reduce((sum, item) => sum + getReceiptTripAmount(item, state, resolvedTripCurrency), 0);
        const hkdTotal = expenses.reduce((sum, item) => sum + getReceiptHkdAmount(item, state), 0);
        const prefix = resolvedTripCurrency === 'JPY' ? '¥' : resolvedTripCurrency + ' ';
        const subtotal = `${prefix}${formatReceiptAmount(tripTotal)} · HKD $${formatReceiptAmount(hkdTotal)}`;
        return (
        <Reveal key={date} className="history-date-reveal" delay={Math.min(0.16, groupIdx * 0.018)}>
        <details className="card history-expandable-group" open>
          <summary className="section-head history-expandable-summary">
            <div className="history-date-title">
              <CalendarDays size={18} aria-hidden="true" />
              <h2>{historyDateLabel(date)}</h2>
              <span className="pill">{items.length} 筆</span>
            </div>
            <span className="history-date-total">{subtotal}</span>
          </summary>
          <div className="history-record-stack">
            {items.map((r) => {
              const cat = categoryById(r.category);
              const person = people.find((p) => p.id === r.personId) || (!r.personId ? people[0] : undefined);
              const repayment = isRepayment(r);
              const payerText = r.payers?.length
                ? r.payers.map(p => people.find(member => member.id === p.personId)?.name || '待核對').join('、')
                : person?.name || '待核對';
              const detail = repayment
                ? ['還款', payerText + ' → ' + (people.find(p => p.id === r.beneficiaryId)?.name || '待核對')]
                : [cat.name, r.region || r.regionSnapshot, payerText];
              const photoSrc = safePhotoUrl(r.photoUrl, r.photoThumb);
              const healthMarkers = receiptHealthMarkers(r, failedQueueIndex, sourceIdCounts, photoSrc);
              return (
                <div
                  key={r.id}
                  className="receipt-row history-ledger-row"
                  onClick={() => onOpen(r)}
                >
                  <VisualIcon id={repayment ? 'other' : r.category as CategoryId} size="md" className="history-ledger-icon washi-nippon-stamp" />
                  <span className="receipt-main history-ledger-main">
                    <strong>
                      {isRepayment(r) && <span className="history-pending-mini">還款 · 不計開支</span>}
                      {isPendingReceipt(r) && <span className="history-pending-mini">待確認</span>}
                      {r.visibility === 'private' && <span className="history-private-mini" title="只有自己見到" aria-label="私人紀錄，只有自己見到">🔒</span>}
                      {r.createdByLabel && r.createdByLabel !== 'You' && (
                        <span className="history-owner-mini" title={`由 ${r.createdByLabel} 記錄`} aria-label={`由 ${r.createdByLabel} 記錄`}>👤 {r.createdByLabel}</span>
                      )}
                      <button type="button" className="history-open-receipt" aria-label={`開啟紀錄：${displayStore(r)}`}>{displayStore(r)}</button>
                    </strong>
                    <small className="history-entry-meta">{detail.filter(Boolean).map((label, i) =>
                      <span key={i}>{label}</span>)}</small>
                    {healthMarkers.length > 0 && (
                      <span className="history-health-markers" aria-label={`Receipt health markers for ${displayStore(r)}`}>
                        {healthMarkers.map((marker) => (
                          <i key={marker.key} className={`history-health-marker tone-${marker.tone}`}>{marker.label}</i>
                        ))}
                      </span>
                    )}
                  </span>
                  <span className="history-photo-slot" aria-hidden={!photoSrc}>
                    {photoSrc ? (
                      <button
                        type="button"
                        className="history-photo-thumb"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setViewPhoto(r);
                        }}
                        aria-label={`查看 ${displayStore(r)} 收據相片`}
                      >
                        <img src={photoSrc} alt="" />
                      </button>
                    ) : (
                      <Camera size={24} />
                    )}
                  </span>
                  <span className="amount history-ledger-amount">
                    <strong>{currencyPrefix(r.currency || r.originalCurrency || 'JPY')}{formatReceiptAmount(r.total)}</strong>
                    <small>HKD ${formatReceiptAmount(getReceiptHkdAmount(r, state))}</small>
                  </span>
                  <ChevronRight className="history-row-chevron" size={21} aria-hidden="true" />
                </div>
              );
            })}
            <div className="history-day-subtotal">
              <span>當日小計</span>
              <strong>{subtotal}</strong>
            </div>
          </div>
        </details>
        </Reveal>
        );
      })}
      </div>
      {viewPhoto && <ReceiptPhotoModal receipt={viewPhoto} onClose={() => setViewPhoto(null)} />}
    </section>
  );
}

// ReceiptPhotoModal removed - imported from shared components instead
