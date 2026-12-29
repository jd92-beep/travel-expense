import { useRef, useState } from 'react';
import { receiptHkd } from '../ledger-currency';
import { moneyText } from '../ledger-money';
import { repaymentCheck, validPaymentDate } from '../repayment';
import type { SettlementLine } from '../settlement';
import { useModalAccessibility } from './useModalAccessibility';
import { useModalOpenClass } from './useModalOpenClass';
import './entry.css';

type Patch = {
  store: string; personId: string; beneficiaryId: string; date: string; total: number; note: string;
  splitMode: 'private'; recordKind: 'settlement'; isSettlement: true;
  splitType: undefined; splits: undefined; payers: undefined;
  originalAmount?: number; originalCurrency?: string; hkdAmount?: number;
};

export function PaymentEditor({ receipt, people, currency, rate, readOnly, onSave, onCancel, onDelete }: {
  receipt: SettlementLine & { note?: string }; people: { id: string; name: string }[];
  currency: string; rate: number; readOnly: boolean;
  onSave: (changes: Patch) => void; onCancel: () => void; onDelete?: () => void;
}) {
  const [paidBy, setPaidBy] = useState(receipt.personId || '');
  const [paidTo, setPaidTo] = useState(receipt.beneficiaryId || '');
  const [amount, setAmount] = useState(String(receipt.total));
  const [date, setDate] = useState(receipt.date);
  const [note, setNote] = useState(receipt.note || '');
  const [deleting, setDeleting] = useState(false);
  const from = people.find(p => p.id === paidBy);
  const to = people.find(p => p.id === paidTo);
  const check = repaymentCheck(amount, currency);
  const locked = readOnly || receipt.visibility === 'private';
  const error = !from || !to ? '請選擇付款及收款旅伴。' : from.id === to.id ? '付款人和收款人不可相同。'
    : !validPaymentDate(date) ? '請選擇還款日期。' : check.error;
  const close = () => deleting ? setDeleting(false) : onCancel();
  const modal = useModalAccessibility(true, close);
  const submitted = useRef(false);
  useModalOpenClass(true);
  const options = people.map(p => <option key={p.id} value={p.id}>{p.name}</option>);
  return (
    <div ref={modal} className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="payment-editor-title"
      onClick={e => { if (e.target === e.currentTarget) close(); }}>
      <form className="modal sheet payment-edit sticky-ledger-sheet" onSubmit={event => {
        event.preventDefault();
        if (error || locked || deleting || !from || !to || !check.amount || submitted.current) return;
        submitted.current = true;
        const total = check.amount;
        onSave({
          date, total, note: note.trim(), personId: from.id, beneficiaryId: to.id,
          store: from.name + ' → ' + to.name, recordKind: 'settlement', isSettlement: true, splitMode: 'private',
          splitType: undefined, splits: undefined, payers: undefined,
          ...(total === receipt.total ? {} : {
            originalCurrency: currency, originalAmount: total,
            hkdAmount: currency === 'HKD' ? total : receiptHkd(total, rate),
          }),
        });
      }}>
        <div className="modal-head">
          <h2 id="payment-editor-title">{locked ? '還款紀錄' : '編輯還款'}</h2>
          <button type="button" className="icon-btn" aria-label="關閉還款視窗" onClick={close}>×</button>
        </div>
        <div className="receipt-editor-fields payment-edit-fields">
          <strong>{currency} {moneyText(check.amount ?? receipt.total, currency)}</strong>
          <p>只用作分帳，不會轉帳或計入開支。{locked && '這筆紀錄只供檢視。'}</p>
          {deleting ? <p role="alert">刪除後會重新計算旅伴結餘。確認刪除這筆還款？</p> : (
            <fieldset disabled={locked}>
              <label>付款人
                <select value={paidBy} onChange={e => setPaidBy(e.target.value)}>
                  {!from && <option value={paidBy}>請選擇</option>}{options}
                </select>
              </label>
              <label>收款人
                <select value={paidTo} onChange={e => setPaidTo(e.target.value)}>
                  {!to && <option value={paidTo}>請選擇</option>}{options}
                </select>
              </label>
              <label>已還金額<input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} /></label>
              <label>還款日期<input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
              <label>備註<input value={note} maxLength={500} onChange={e => setNote(e.target.value)} /></label>
              {error && <p role="alert">{error}</p>}
            </fieldset>
          )}
        </div>
        <div className="modal-actions receipt-editor-actions">
          {!locked && !deleting && onDelete &&
            <button type="button" className="danger" onClick={() => setDeleting(true)}>刪除</button>}
          <div className="receipt-final-actions">
            {!locked && (deleting
              ? <button type="button" className="danger" onClick={onDelete}>確認刪除還款</button>
              : <button type="submit" className="primary" disabled={!!error}>儲存還款</button>)}
            <button type="button" className="secondary" onClick={close}>{locked ? '關閉' : '取消'}</button>
          </div>
        </div>
      </form>
    </div>
  );
}
