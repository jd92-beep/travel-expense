import { useState, type ReactNode } from 'react';
import { settlementText, type LedgerSettlement } from '../settlement';
import { moneyText } from '../ledger-money';
import type { PaymentRecord } from '../repayment';
import { RepaymentForm } from './RepaymentForm';
import '../settlement.css';

type Member = { id: string; name: string };

// The same payment action and display in both clients. Keep writes in the
// existing trip-aware receipt journal; this component has no network client.
export function SettlementPlan<P extends Member>({ settlement, tripId, today, toHkd, avatar, emptyState, onRecord }: {
  settlement: LedgerSettlement<P>; tripId: string; today: string; toHkd: (amount: number) => number;
  avatar: (p: P) => ReactNode; emptyState: ReactNode; onRecord?: (row: PaymentRecord) => boolean;
}) {
  const [selected, setSelected] = useState('');
  const showProblems = settlement.problems.length > 0;
  const resolvedTripCurrency = settlement.currency;
  const plan = settlementText(settlement);
  const [copyResult, setCopyResult] = useState<{ text: string; copied: boolean }>();
  async function copyPlan() {
    if (!plan) return;
    try {
      await navigator.clipboard.writeText(plan);
      setCopyResult({ text: plan, copied: true });
    } catch {
      setCopyResult({ text: plan, copied: false });
    }
  }
  const exact = (n: number) => (settlement.currency === 'JPY' ? '¥' : settlement.currency + ' ') + moneyText(n, settlement.currency);
  const transferTotal = settlement.transfers.reduce((sum, row) => sum + row.amount, 0);
  const advanceTotal = settlement.crossPrivate.reduce((sum, row) => sum + row.amount, 0);
  return (
    <>
      {showProblems ? (
        <div role="status" className="settlement-check">
          <strong>有 {settlement.problems.length} 項資料待核對，暫不建議轉帳。</strong>
          <ul>{settlement.problems.slice(0, 6).map((issue, i) => (
            <li key={issue.id || i}>{[issue.date, issue.store, issue.message].filter(Boolean).join(' · ')}</li>
          ))}</ul>
          <small>請到「紀錄」核對相關金額及付款人，或到「設定」檢查旅伴資料。</small>
        </div>
      ) : settlement.transfers.length ? (
        <section className="settlement-action-plan" aria-label="Settlement action plan">
          {settlement.transfers.map((t, i) => {
            const key = JSON.stringify([tripId, settlement.currency, t.from.id, t.to.id, t.amount, settlement.paymentCount]);
            return (
            <article className="settlement-action-card transfer transfer-modern stats-transfer" key={key}>
              <small>{i === 0 ? '下一步 · 待結算' : '第 ' + (i + 1) + ' 筆'}</small>
              <div className="flex items-center justify-center gap-1.5 min-w-0">
                <span className="stats-transfer-person">{avatar(t.from)} <span>{t.from.name}</span></span>
                {' '}<b className="shrink-0">→</b>{' '}
                <span className="stats-transfer-person">{avatar(t.to)} <span>{t.to.name}</span></span>
              </div>
              <div className="settlement-amount">
                <strong>{exact(t.amount)}</strong>
                {resolvedTripCurrency !== 'HKD' && <small>≈ HK$ {moneyText(toHkd(t.amount), 'HKD')}</small>}
              </div>
              {onRecord && (selected === key ? (
                <RepaymentForm tripId={tripId} transfer={t} currency={settlement.currency} today={today}
                  onCancel={() => setSelected('')}
                  onRecord={row => {
                    if (!onRecord(row)) return false;
                    setSelected('');
                    setCopyResult(undefined);
                    return true;
                  }} />
              ) : (
                <button type="button" className="secondary repayment-start"
                  aria-label={'記錄已還款：' + t.from.name + ' → ' + t.to.name}
                  onClick={() => setSelected(key)}>記錄已還款</button>
              ))}
            </article>
            );
          })}
          {(settlement.transfers.length > 1 || settlement.crossPrivate.length > 0) && (
            <div className="settlement-action-card settlement-subtotal">
              <span>待結算 · {settlement.transfers.length} 筆</span><b>{exact(transferTotal)}</b>
            </div>
          )}
          {settlement.crossPrivate.length > 0 && (
            <div className="settlement-action-card settlement-subtotal">
              <span>已計入私人代付 · {settlement.crossPrivate.length} 筆</span><b>{exact(advanceTotal)}</b>
            </div>
          )}
        </section>
      ) : emptyState}
      {!showProblems && (
        <div className="settlement-details">
          {settlement.paymentCount > 0 && <p>已扣除 {settlement.paymentCount} 筆還款，還款不計入開支。</p>}
          {plan && <>
            <button type="button" className="secondary" onClick={() => void copyPlan()}>複製分帳建議</button>
            <div role="status">{copyResult?.text === plan && (copyResult.copied
              ? '已複製旅伴名字及金額，未發送給任何人。'
              : <label>請長按複製 <textarea readOnly value={plan} onFocus={e => e.currentTarget.select()} /></label>)}</div>
          </>}
          <details>
            <summary>每人收支明細 · {settlement.currency}</summary>
            {settlement.balances.map(b => (
              <div className="settlement-balance" key={b.id}>
                <b>{b.name}</b>
                <strong>{!b.balance ? '已平衡' : (b.balance > 0 ? '應收 ' : '應付 ') + exact(Math.abs(b.balance))}</strong>
                <small>共同開支已付 {exact(b.paidShared)} · 應分攤 {exact(b.shouldPayShared)}
                  {!!b.repaidNet && ' · ' + (b.repaidNet > 0 ? '已還 ' : '已收回 ') + exact(Math.abs(b.repaidNet))}
                </small>
              </div>
            ))}
            <small>結餘包括代付及已記錄的還款。互相抵銷後的收款人未必是原付款人。只提供記帳建議，不會轉帳。</small>
          </details>
        </div>
      )}
    </>
  );
}
