import { useMemo, useRef, useState, type ReactNode } from 'react';
import { indexCaptures, offlineLines, reviewBatch, type Capture, type ReviewRow } from '../receipt-batch';
import { TripFlow } from './TripFlow';
import './receipt-batch.css';

type Props<R extends Capture> = {
  rows: ReviewRow<R>[]; stored: R[];
  trip: { id: string; name: string };
  currencies: readonly string[];
  change: (fn: (rows: ReviewRow<R>[]) => ReviewRow<R>[]) => void;
  save: (rows: R[]) => boolean;
  people: readonly { id: string; name: string }[];
  payments?: readonly { id: string; name: string }[];
  categories: readonly { id: string; name: string }[];
  calculator?: (currency: string, input: string, apply: (amount: string) => void) => ReactNode;
  status: string; notice: (text: string) => void;
  title?: string; covered?: boolean;
};

export function ReviewBatch<R extends Capture>({ rows, stored, trip, currencies, change, save, people, categories, payments, calculator, status, notice, title, covered }: Props<R>) {
  const [later, setLater] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [revision, setRevision] = useState(0);
  const sending = useRef(false);
  const index = useMemo(() => indexCaptures(stored, trip.id), [stored, trip.id]);
  const summary = useMemo(() => reviewBatch(rows, index, trip.id, currencies, people), [rows, index, trip.id, currencies, people]);
  const { entries, selected, complete, keep, amounts, review } = summary;
  const photos = rows.every(r => r.source?.startsWith('react-ocr'));
  const quick = photos || rows.every(r => r.source === 'quick-lines');
  function update(id: string, patch: Partial<ReviewRow<Capture>>) {
    const edited = ['store', 'currency', 'input', 'bookingRef', 'date'].some(key => key in patch);
    change(prev => prev.map(item => item.id === id
      ? { ...item, ...patch, ...(edited && { acceptDuplicate: undefined }) } : item));
  }
  function submit() {
    if (sending.current || !complete.length) return;
    sending.current = true;
    try {
      if (!save(complete)) {
        notice('未有儲存。旅程或紀錄已經變更，請再核對。');
        return;
      }
      const done = new Set(entries.filter(e => e.included && e.ready).map(e => e.row));
      change(prev => prev.filter(row => !done.has(row)));
      setRevision(n => n + 1);
      notice(keep.length ? '已儲存 ' + complete.length + ' 筆；保留 ' + keep.length + ' 筆未儲存紀錄。'
        : quick ? '已記低 ' + complete.length + ' 筆開支。'
        : '已儲存 ' + complete.length + ' 筆 ' + (rows[0]?.source === 'react-voice' ? '語音' : 'email') + ' 待確認紀錄。');
    } finally { sending.current = false; }
  }
  if (covered) return null;
  if (later) return <button type="button" className="rb-resume secondary" onClick={() => setLater(false)}>
    繼續核對 · {rows.length} 筆未儲存
  </button>;
  if (discard) return <TripFlow key="discard" className="receipt-batch" title="放棄未儲存紀錄？" eyebrow={trip.name}
    onDismiss={() => setDiscard(false)} actions={<>
      <button type="button" onClick={() => setDiscard(false)}>繼續核對</button>
      <button type="button" className="rb-discard" onClick={() => { notice('已放棄 ' + rows.length + ' 筆未儲存紀錄。'); change(() => []); }}>放棄 {rows.length} 筆</button>
    </>}>
    <p>未儲存嘅金額、相片同修改都會移除。已經入帳嘅紀錄唔受影響。</p>
  </TripFlow>;

  return <TripFlow className="receipt-batch" title={title || (photos ? '核對收據相片' : '批次確認')} eyebrow={trip.name}
    closeLabel="返回記帳，保留草稿" stepKey={revision} onDismiss={() => setLater(true)} actions={<>
      <button type="button" onClick={() => setDiscard(true)}>取消</button>
      <button type="button" className="tf-primary" disabled={!complete.length} onClick={submit}>
        {complete.length === entries.length ? '全部儲存' : '儲存已選'} ({complete.length})
      </button>
    </>}>
    <div className="rb-overview" aria-label="Batch recovery summary" role="region">
      <div className="rb-summary" aria-live="polite">
        <span>{selected} 已選</span><span>{entries.length - review} 完成</span><span>{review} 需補資料</span>
      </div>
      {amounts.length > 0 && <div className="rb-totals">{amounts.map(amount => <strong key={amount}>{amount}</strong>)}</div>}
      <p>{photos ? '核對後按儲存先入帳，沿用旅程分帳比例。' : quick ? '直接入帳，沿用旅程分帳比例。' : '待確認嘅紀錄唔計入開支。'}成員可見。
        暫存至切換旅程或關閉程式。</p>
      <div className="rb-controls">
        <button type="button" onClick={() => change(prev => prev.map((row, i) => ({ ...row, selected: !!entries[i]?.ready })))}>只選完成</button>
        <button type="button" onClick={() => change(prev => prev.map(row => ({ ...row, selected: true })))}>全選</button>
        {review ? <button type="button" onClick={e => {
          const first = e.currentTarget.closest('dialog')?.querySelector<HTMLElement>('.rb-needs-check');
          first?.focus({ preventScroll: true });
          first?.scrollIntoView({ block: 'start' });
        }}>跳到缺漏</button> : <button type="button" onClick={() => setLater(true)}>稍後核對</button>}
      </div>
      {status && <p role="status">{status}</p>}
    </div>
    {entries.map(({ row, input, error, duplicate, match, included, ready }, index) => (
      <article className={'batch-item rb-row' + (ready ? '' : ' rb-needs-check')} tabIndex={-1} key={row.id} aria-label={'第 ' + (index + 1) + ' 筆'}>
        <div className="rb-row-head">
          <label><input type="checkbox" checked={included} onChange={e => update(row.id, { selected: e.target.checked })} />
            保存 · {index + 1} / {rows.length}</label>
          <span>{!ready ? '要核對' : included ? '已選' : '未選'}</span>
        </div>
        {row.issue && <p>{row.issue}</p>}
        {row.photoThumb && <details><summary>查看相片</summary><img loading="lazy" alt="收據相片" src={'data:image/jpeg;base64,' + row.photoThumb} /></details>}
        <label>店名<input value={row.store} onChange={e => update(row.id, { store: e.target.value })} /></label>
        <div className="rb-amount">
          <label>幣種<select value={row.currency || ''} onChange={e => update(row.id, { currency: e.target.value })}>
            {!row.currency && <option disabled value="">請選擇</option>}
            {row.currency && !currencies.includes(row.currency) && <option value={row.currency || ''} disabled>{row.currency}</option>}
            {currencies.map(code => <option key={code}>{code}</option>)}
          </select></label>
          <label>金額<input type="text" inputMode="decimal" value={input}
            onChange={e => update(row.id, { input: e.target.value })} /></label>
          {calculator?.(row.currency || '', input, v => update(row.id, { input: v }))}
        </div>
        <label>日期<input type="date" value={row.date} onChange={e => update(row.id, { date: e.target.value })} /></label>
        {photos && <div className="rb-options">
          <label>時間<input type="time" value={row.time || ''} onChange={e => update(row.id, { time: e.target.value })} /></label>
          <label>付款方式<select value={row.payment || ''} onChange={e => update(row.id, { payment: e.target.value })}>
            <option value="">未指定</option>
            {payments?.filter(p => p.id).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select></label>
        </div>}
        <div className="rb-options">
          <label>類別<select value={row.category || 'other'} onChange={e => update(row.id, { category: e.target.value })}>
            {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select></label>
          {people.length > 0 && <label>付款人<select value={row.personId || ''} onChange={e => update(row.id, { personId: e.target.value })}>
            {!people.some(p => p.id === row.personId) && <option value={row.personId || ''} disabled>請選擇</option>}
            {people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select></label>}
        </div>
        {error && <p role="status" className="rb-error">{error}</p>}
        {duplicate && <label className="rb-warning">
          <input type="checkbox" checked={row.acceptDuplicate === match}
            onChange={e => update(row.id, { acceptDuplicate: e.target.checked ? match : '' })} />
          呢筆可能重複。確認係另一筆開支
        </label>}
        <details open={!!row.bookingRef || !!row.note || !!row.address || !!row.itemsText}>
          <summary>訂單編號同備註</summary>
          <label>訂單編號<input value={row.bookingRef || ''} onChange={e => update(row.id, { bookingRef: e.target.value })} /></label>
          {row.address && <p>地址：{row.address}</p>}
          {row.itemsText && <p>明細：{row.itemsText}</p>}
          <label>備註<textarea rows={2} value={row.note || ''} onChange={e => update(row.id, { note: e.target.value })} /></label>
        </details>
      </article>
    ))}
  </TripFlow>;
}

type QuickProps = {
  day: string;
  primary: (date: string) => string;
  personId: string;
  tripId: string;
  onReview: (lines: ReturnType<typeof offlineLines>) => void;
  disabled: boolean;
};

export function QuickLines({ day, primary, personId, tripId, onReview, disabled }: QuickProps) {
  const panel = useRef<HTMLDetailsElement>(null);
  const [text, setText] = useState('');
  const [problem, setProblem] = useState('');
  function review() {
    try {
      onReview(offlineLines(text, day, primary, personId, tripId));
      setText('');
      setProblem('');
      if (panel.current) panel.current.open = false;
    } catch (e) {
      setProblem(e instanceof Error ? e.message : '請檢查輸入格式。');
    }
  }
  return <details className="rb-quick" ref={panel}>
    <summary><strong>逐行記帳</strong><span>離線 · 唔用 AI</span></summary>
    <p>每行一筆：項目、金額、幣種。預設 {day} · {primary(day)}，可以喺行首加日期。</p>
    <textarea rows={3} spellCheck={false} aria-label="逐行輸入開支" value={text}
      onChange={e => { setText(e.target.value); setProblem(''); }}
      placeholder={'咖啡 38\n車票 12.50 USD\n' + day + ' 晚餐 1800 JPY'} />
    {problem && <p role="alert">{problem}</p>}
    <button type="button" disabled={disabled || !text.trim()} onClick={review}>核對開支</button>
  </details>;
}
