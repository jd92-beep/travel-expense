import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isReceiptConflict, matchesJob, sameCloudEntry, type ConflictEntry, type ConflictJob, type Resolution } from '../ledger-conflict';
import type { HistoryRow } from '../ledger-history';
import { moneyText } from '../ledger-money';
import { receiptEditable } from '../repayment';
import { isRepayment, merchantName } from '../settlement';
import './history-tools.css';

type Row = HistoryRow & ConflictEntry;
export type ReviewActions<R, Q> = {
  onCompare?: (row: R, signal: AbortSignal) => Promise<R>;
  onResolve: (row: R, job: Q, cloud: R, choice: Resolution) => boolean;
};
type Label = { id: string; name: string };
type Labels = { people: Label[]; categories: readonly Label[]; payments: readonly Label[]; currency: string };
type Props<R extends Row, Q extends ConflictJob> = ReviewActions<R, Q> & {
  trip: Parameters<typeof receiptEditable>[1] & { supabaseId?: string };
  currentUserId?: string; onOpen: (row: R) => void; labels: Labels; onFlushPersist?: () => void;
};

function versionLines(r: Row, labels: Labels) {
  const person = (id?: string) => labels.people.find(p => p.id === id)?.name || '待核對';
  const currency = r.currency || r.originalCurrency || labels.currency;
  const amount = (n: number) => currency + ' ' + moneyText(n, currency);
  const category = labels.categories.find(c => c.id === r.category)?.name || '其他';
  const payment = labels.payments.find(p => p.id === r.payment)?.name || r.payment || '未指定';
  return [
    ['店名', r.store],
    ['金額', amount(r.total)],
    ['原額', r.originalAmount == null || (r.originalAmount === r.total && r.originalCurrency === currency)
      ? '' : (r.originalCurrency || currency) + ' ' + moneyText(r.originalAmount, r.originalCurrency || currency)],
    ['港幣', r.hkdAmount == null ? '' : 'HKD ' + moneyText(r.hkdAmount, 'HKD')],
    ['匯率', r.exchangeRate == null ? '' : 'HKD 1 = ' + currency + ' ' + r.exchangeRate],
    ['日期', [r.date, r.time].filter(Boolean).join(' ')],
    ['類型', (isRepayment(r) ? '還款' : category) + ' · ' + payment],
    ['付款人', r.payers?.length ? r.payers.map(p => person(p.personId) + ' ' + amount(p.amount)).join('、') : person(r.personId)],
    ['受益人', r.beneficiaryId && person(r.beneficiaryId)],
    ['可見度', r.visibility === 'private' ? '只有自己' : '旅程成員'],
    ['分帳', (r.splitMode === 'private' ? '個人' : '共同') + (r.splits?.length
      ? ' · ' + r.splits.map(p => person(p.personId) + ' ' + (p.amount != null ? amount(p.amount)
        : p.pct != null ? p.pct + '%' : p.weight != null ? p.weight + ' 份' : p.adjust != null ? amount(p.adjust) : '平分')).join('、') : '')],
    ['地點', r.address], ['訂位', r.bookingRef], ['明細', r.itemsText], ['備註', r.note],
  ] as const;
}

function CompareRow<R extends Row, Q extends ConflictJob>({
  row, job, currentUserId = '', trip, onOpen, onCompare, onResolve, onFlushPersist, labels, notify,
}: Props<R, Q> & { row: R; job: Q; notify: (message: string) => void }) {
  const [remote, setRemote] = useState<R>();
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState<Resolution>();
  const [error, setError] = useState('');
  const reading = useRef<AbortController | null>(null);
  // Background hydration can clone otherwise identical rows. A value key
  // keeps the preview open through that refresh, never through a real edit.
  // This key is local to React; do not persist it or copy it into a log.
  const revision = JSON.stringify([row.id, row.updatedAt, row.sourceId, row.supabaseId, row.tripId,
    row.version, row.syncRevision, row.ownerId, row.createdByLabel, row.originalAmount, row.originalCurrency,
    row.splits, row.payers, row.splitType, row.recordKind, row.lineItems, versionLines(row, labels),
    job.id, job.updatedAt, job.status, job.attempts, job.payload?.conflictVersion]);
  const hadReview = useRef(false);
  useLayoutEffect(() => {
    setRemote(undefined); setBusy(false); setChoice(undefined);
    setError(hadReview.current ? '紀錄或權限已改變，請重新比較版本。' : '');
    hadReview.current = false;
    return () => { reading.current?.abort(); reading.current = null; };
  }, [revision, currentUserId, trip.id, trip.supabaseId, trip.sharing?.role, trip.archived]);
  const own = receiptEditable(row, trip, currentUserId);
  const available = !!(own && currentUserId && onCompare && row.supabaseId && trip.supabaseId && row.tripId === trip.id);
  const localLines = versionLines(row, labels);
  const cloudLines = remote && versionLines(remote, labels);

  async function compare() {
    if (!available || !onCompare || reading.current) return;
    const controller = new AbortController();
    reading.current = controller;
    hadReview.current = true;
    setBusy(true); setError(''); setChoice(undefined);
    try {
      const cloud = await onCompare(row, controller.signal);
      if (controller.signal.aborted) return;
      if (sameCloudEntry(row, cloud, currentUserId) && Number(cloud.version) >= Number(job.payload?.conflictVersion || 0)) {
        setRemote(cloud);
      } else setError('版本或權限已改變，請重新同步。保留咗本機版本。');
    } catch {
      if (!controller.signal.aborted) setError('未能核對雲端版本。請檢查連線、帳戶同旅程權限，再試一次。');
    } finally {
      if (reading.current === controller) {
        reading.current = null;
        controller.abort();
        setBusy(false);
      }
    }
  }

  function apply() {
    if (!remote || !choice || !available) return;
    if (!onResolve(row, job, remote, choice)) {
      setRemote(undefined); setChoice(undefined);
      setError('紀錄或權限已改變，未有寫入。請重新同步再核對。');
      return;
    }
    notify(choice === 'local' ? '已保留本機版本，等候同步。' : '已套用剛才核對嘅雲端版本。');
    if (onFlushPersist) window.setTimeout(onFlushPersist, 0);
  }

  return <article className="history-conflict-item">
    <strong>{merchantName(row.store) || '未命名'}</strong>
    <small>{row.date} · {localLines[1][1]}</small>
    {!available && <p>{own ? '請登入並同步原有旅程，再比較版本。離線時保留本機內容。' : '只限記帳人核對版本。'}</p>}
    <div className="history-conflict-actions">
      <button type="button" onClick={() => onOpen(row)}>查看衝突</button>
      {available && !remote && <button type="button" disabled={busy} onClick={compare}>{busy ? '核對中…' : '比較版本'}</button>}
    </div>
    {available && remote && cloudLines && <>
      <table aria-label="本機與雲端比較">
        <thead><tr><th scope="col">項目</th><th scope="col">本機</th><th scope="col">雲端 v{remote.version}</th></tr></thead>
        <tbody>{localLines.map(([label, local], i) => {
          const other = cloudLines[i][1];
          if (!other && !local) return null;
          return <tr key={label} data-changed={local !== other}><th scope="row">{label}</th><td>{local || '—'}</td><td>{other || '—'}</td></tr>;
        })}</tbody>
      </table>
      <p>只處理呢筆紀錄，收據相片會另外同步。</p>
      <div className="history-conflict-actions">
        {!choice ? <>
          <button type="button" onClick={() => setChoice('local')}>保留本機版本</button>
          <button type="button" onClick={() => setChoice('cloud')}>保留雲端版本</button>
          <button type="button" onClick={() => { hadReview.current = false; setRemote(undefined); }}>收起比較</button>
        </> : <>
          <p role="status">{choice === 'local' ? '下次同步會用本機內容更新雲端。' : '本機未同步嘅修改會被以上雲端版本取代。'}
            {choice === 'local' && remote.visibility === 'private' && row.visibility !== 'private' && '原本只限自己嘅內容將改為全團可見。'}</p>
          <button type="button" onClick={() => setChoice(undefined)}>取消</button>
          <button type="button" className="primary" onClick={apply}>{choice === 'local' ? '確認保留本機' : '確認套用雲端'}</button>
        </>}
      </div>
    </>}
    {error && <p role="alert">{error}</p>}
  </article>;
}

export function ConflictDesk<R extends Row, Q extends ConflictJob>(props: Props<R, Q> & { rows: R[]; queue?: Q[] }) {
  const { rows, queue } = props;
  const [limit, setLimit] = useState(5);
  const [notice, notify] = useState('');
  const conflicts = useMemo(() => {
    const jobs = new Map(queue?.filter(isReceiptConflict).map(q => [q.entityId, q]));
    return rows.flatMap(row => {
      const job = jobs.get(row.id);
      return job && matchesJob(job, row) ? [{ row, job }] : [];
    });
  }, [rows, queue]);
  return <>
    {notice && <div role="status" className="history-resolution"><span>{notice}</span>
      <button type="button" onClick={() => notify('')}>知道了</button></div>}
    {conflicts.length > 0 && <section className="history-conflict-resolver card" aria-label="Offline conflict resolver">
      <div className="history-conflict-head"><div>
        <h2>同步衝突處理</h2><p>{conflicts.length} 筆紀錄有不同版本，請先比較再揀。</p>
      </div></div>
      <div className="history-conflict-grid">
        {conflicts.slice(0, limit).map(({ row, job }) => <CompareRow key={row.id} {...props} row={row} job={job} notify={notify} />)}
      </div>
      {conflicts.length > limit && <button type="button" onClick={() => setLimit(limit + 5)}>顯示更多衝突</button>}
    </section>}
  </>;
}
