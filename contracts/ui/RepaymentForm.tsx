import './entry.css';
import { useEffect, useRef, useState } from 'react';
import { moneyText } from '../ledger-money';
import { newRepayment, repaymentCheck, validPaymentDate, type PaymentRecord } from '../repayment';

type Member = { id: string; name: string };
type Transfer = { from: Member; to: Member; amount: number };

export function RepaymentForm({ tripId, transfer, today, currency, onRecord, onCancel }: {
  tripId: string; transfer: Transfer; today: string; currency: string;
  onRecord: (record: PaymentRecord) => boolean; onCancel: () => void;
}) {
  const [input, setInput] = useState(String(transfer.amount));
  const [date, setDate] = useState(today);
  const [note, setNote] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const saved = useRef(false);
  const [rejected, setRejected] = useState(false);
  const check = repaymentCheck(input, currency, transfer.amount);
  const show = (n: number) => currency + ' ' + moneyText(n, currency);
  useEffect(() => {
    form.current?.focus({ preventScroll: true });
    form.current?.scrollIntoView({ block: 'center', behavior: 'instant' });
  }, []);
  return (
    <form ref={form} tabIndex={-1} className="repayment-form" aria-label="記錄已還款"
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); onCancel(); } }}
      onSubmit={event => {
        event.preventDefault();
        if (!validPaymentDate(date) || !check.amount || saved.current) return;
        saved.current = true;
        if (!onRecord(newRepayment(tripId, transfer, check.amount, currency, date, note))) {
          saved.current = false;
          setRejected(true);
        }
      }}>
      <strong>{transfer.from.name} → {transfer.to.name}</strong>
      <p>只記錄已完成嘅還款，全團可見。唔會轉帳，亦唔會計入開支。</p>
      <label>已還金額 · {currency}
        <input inputMode="decimal" autoComplete="off" aria-label="已還金額" value={input} onChange={e => setInput(e.target.value)}
          aria-invalid={!!check.error} aria-describedby="repayment-check" />
      </label>
      <p role="status" id="repayment-check">
        {check.error || (check.remaining ? '記錄後此筆尚欠 ' + show(check.remaining) : '記錄後此筆已還清')}
      </p>
      <label>還款日期<input type="date" value={date} required onChange={e => setDate(e.target.value)} /></label>
      <label>備註（選填）<input maxLength={500} value={note} onChange={e => setNote(e.target.value)} /></label>
      {rejected && <p role="alert">旅程或紀錄已變更，未有儲存。請核對最新餘額。</p>}
      <div className="repayment-actions">
        <button type="button" className="secondary" onClick={onCancel}>取消</button>
        <button type="submit" className="primary" disabled={!!check.error || !validPaymentDate(date)}>確認已還款</button>
      </div>
    </form>
  );
}
