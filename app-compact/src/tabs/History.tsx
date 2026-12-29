import { ConflictDesk, type ReviewActions } from '../../../contracts/ui/ConflictDesk';
import { majorUnits } from '../../../contracts/ledger-money';
import { historySubtotal } from '../../../contracts/ledger-history';
import { PendingReview, useHistoryDesk } from '../../../contracts/ui/HistoryTools';
import { receiptEditable } from '../../../contracts/repayment';
import { isReceiptConflict } from '../../../contracts/ledger-conflict';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { CalendarDays, Camera, ChevronRight, Search, SlidersHorizontal } from 'lucide-react';
import { Reveal, Toast } from '../components/ui';
import { activeTrip, scopedReceiptsForTrip } from '../domain/trip/normalize';
import { CATEGORIES, PAYMENTS } from '../lib/constants';
import { takeReceiptRepairIntent } from '../lib/repairIntent';
import type { AppState, CategoryId, Receipt, SyncQueueItem } from '../lib/types';
import { ReceiptPhotoModal, usePhotoSelection, ReceiptThumbnail } from '../components/ReceiptPhotoModal';
import { VisualIcon } from '../components/VisualIcon';
import { categoryById, displayStore, getPersons, isPendingReceipt, safePhotoUrl, getResolvedTripCurrency } from '../lib/domain';
import { isRepayment } from '../../../contracts/settlement';
import { currencyPrefix, formatReceiptAmount } from '../lib/currency';
import { isReceiptPhotoExpected, receiptHasLargePhoto, receiptPhotoNeedsSync } from '../lib/receiptHealth';

type ReceiptHealthMarker = {
  key: string;
  label: string;
  tone: 'warning' | 'danger' | 'info' | 'ok' | 'neutral';
};

function historyDateLabel(date: string): string {
  if (!date) return '未設定日期';
  const parsed = new Date(`${date}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return date;
  const weekday = ['日', '一', '二', '三', '四', '五', '六'][parsed.getDay()];
  return `${parsed.getFullYear()}年${parsed.getMonth() + 1}月${parsed.getDate()}日（${weekday}）`;
}

function receiptHealthMarkers(
  receipt: Receipt,
  failed: Parameters<typeof isReceiptConflict>[0] | undefined,
  sourceIdCounts: Map<string, number>,
  photoSrc?: string,
): ReceiptHealthMarker[] {
  const markers: ReceiptHealthMarker[] = [];
  if (isPendingReceipt(receipt)) markers.push({ key: 'pending', label: '待確認', tone: 'warning' });
  if (receipt.sourceId && (sourceIdCounts.get(receipt.sourceId) || 0) > 1) markers.push({ key: 'duplicate', label: '可能重複', tone: 'danger' });
  if (isReceiptPhotoExpected(receipt) && !photoSrc) markers.push({ key: 'photo-missing', label: '缺相片', tone: 'warning' });
  if (receiptHasLargePhoto(receipt)) markers.push({ key: 'photo-large', label: '相片過大', tone: 'warning' });
  if (receiptPhotoNeedsSync(receipt)) markers.push({ key: 'photo-unsynced', label: '相片未同步', tone: 'info' });
  if (receipt.ledgerSyncStatus === 'notion_failed') markers.push({ key: 'notion-failed', label: 'Notion 同步失敗', tone: 'warning' });
  if (receipt.ledgerSyncStatus === 'conflict' || (failed && isReceiptConflict(failed))) markers.push({ key: 'sync-conflict', label: '同步衝突', tone: 'danger' });
  else if (failed || receipt.syncStatus === 'failed' || receipt.syncStatus === 'error') markers.push({ key: 'sync-failed', label: '同步失敗', tone: 'warning' });
  if ((receipt.supabaseId || receipt.notionPageId) && !receipt.sourceId) markers.push({ key: 'cloud-only', label: '只在雲端', tone: 'info' });
  if (!receipt.supabaseId && !receipt.notionPageId) markers.push({ key: 'local-only', label: '只在本機', tone: 'neutral' });
  return markers;
}

export function History({
  currentUserId,
  state,
  onCompare,
  onResolve,
  onOpen,
  onFlushPersist,
}: ReviewActions<Receipt, SyncQueueItem> & {
  state: AppState;
  onOpen: (receipt: Receipt) => void;
  currentUserId?: string;
  onFlushPersist?: () => void;
}) {
  const [status, setStatus] = useState('');

  const trip = useMemo(() => activeTrip(state), [state]);
  const resolvedTripCurrency = getResolvedTripCurrency(state, trip);
  const tripReceipts = useMemo(() => scopedReceiptsForTrip(state, trip), [state, trip]);
  const sourceIdCounts = useMemo(() => tripReceipts.reduce<Map<string, number>>((acc, receipt) => {
    if (receipt.sourceId) acc.set(receipt.sourceId, (acc.get(receipt.sourceId) || 0) + 1);
    return acc;
  }, new Map()), [tripReceipts]);
  const people = useMemo(() => getPersons(state), [state]);
  const desk = useHistoryDesk(tripReceipts, state, resolvedTripCurrency, people, CATEGORIES, PAYMENTS, trip);
  const { groups, query, setQuery, category, setCategory, firstPending } = desk;
  const { viewPhoto, setViewPhoto } = usePhotoSelection(tripReceipts);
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
    ...CATEGORIES,
  ];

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
          <span>類別</span>
          {category !== 'all' && <b>1</b>}
          <select aria-label="篩選類別" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="all">全部類別</option>
            {CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      </div>
      <div className="history-chip-rail" aria-label="類別篩選">
        {desk.toggle}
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
      {desk.details}
      <ConflictDesk rows={tripReceipts} queue={state.syncQueue} trip={trip} currentUserId={currentUserId}
        onCompare={onCompare} onResolve={onResolve} onOpen={onOpen} onFlushPersist={onFlushPersist}
        labels={{ people, categories: CATEGORIES, payments: PAYMENTS, currency: resolvedTripCurrency }} />
      {firstPending && <PendingReview receipt={firstPending} count={desk.pending} currency={resolvedTripCurrency}
        editable={receiptEditable(firstPending, trip, currentUserId)} onOpen={onOpen} />}
      {!groups.length && !desk.invalidRange && (
        <div className="empty card" role="status">
          {tripReceipts.length ? '沒有符合搜尋或篩選條件的紀錄。' : '未有紀錄'}
        </div>
      )}
      {groups.map(({ day: date, rows, size, totals }, groupIdx) => {
        const subtotal = historySubtotal(totals, resolvedTripCurrency);
        return (
        <Reveal key={date} className="history-date-reveal" delay={Math.min(0.16, groupIdx * 0.018)}>
        <details className="card history-expandable-group" open>
          <summary className="section-head history-expandable-summary">
            <div className="history-date-title">
              <CalendarDays size={18} aria-hidden="true" />
              <h2>{desk.flat ? desk.orderLabel : historyDateLabel(date)}</h2>
              <span className="pill">{size} 筆</span>
            </div>
            <span className="history-date-total">{subtotal}</span>
          </summary>
          <div className="history-record-stack">
            {rows.map(({ row: r, currency, home, day }) => {
              const cat = categoryById(r.category);
              const person = people.find((p) => p.id === r.personId) || (!r.personId ? people[0] : undefined);
              const repayment = isRepayment(r);
              const payerText = r.payers?.length
                ? r.payers.map(p => people.find(member => member.id === p.personId)?.name || '待核對').join('、')
                : person?.name || '待核對';
              const detail = repayment
                ? ['還款', payerText + ' → ' + (people.find(p => p.id === r.beneficiaryId)?.name || '待核對')]
                : [cat.name, r.region || r.regionSnapshot, payerText];
              const photoSrc = r.supabasePhotoPath || safePhotoUrl(r.photoUrl, r.photoThumb);
              const healthMarkers = receiptHealthMarkers(r, desk.failed.get(r.id), sourceIdCounts, photoSrc);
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
                    <small className="history-entry-meta">
                      {desk.flat && <span className="history-row-date">{day || '未設定日期'}</span>}
                      {detail.filter(Boolean).map((label, i) =>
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
                        aria-haspopup="dialog"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setViewPhoto(r);
                        }}
                        aria-label={`查看 ${displayStore(r)} 收據相片`}
                      >
                        <ReceiptThumbnail receipt={r} />
                      </button>
                    ) : (
                      <Camera size={24} />
                    )}
                  </span>
                  <span className="amount history-ledger-amount">
                    <strong>{currencyPrefix(currency)}{formatReceiptAmount(r.total)}</strong>
                    <small>{home == null ? '港幣待換算' : 'HKD $' + formatReceiptAmount(majorUnits(home, 'HKD'))}</small>
                  </span>
                  <ChevronRight className="history-row-chevron" size={21} aria-hidden="true" />
                </div>
              );
            })}
            {size > rows.length && <p className="history-page-hint">已顯示 {rows.length} / {size} 筆，小計包括未展開的紀錄。</p>}
            <div className="history-day-subtotal">
              <span>{desk.flat || desk.active ? '符合條件小計' : date ? '當日小計' : '未設定日期小計'}</span>
              <strong>{subtotal}</strong>
            </div>
          </div>
        </details>
        </Reveal>
        );
      })}
      {desk.more}
      </div>
      {viewPhoto && <ReceiptPhotoModal receipt={viewPhoto} onClose={() => setViewPhoto(null)} />}
    </section>
  );
}
