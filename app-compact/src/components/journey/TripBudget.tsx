import { useId, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { ArrowUpRight, Check, Info, Pencil, Plus, X } from 'lucide-react';
import { budgetCurrencies, budgetDisplayCurrency, budgetEntry, budgetRateKey, budgetSnapshot, summarizeExpenses } from '../../../../contracts/ledger-budget';
import { activeTrip } from '../../domain/trip/normalize';
import { enqueueChange } from '../../lib/changeJournal';
import { formatCurrencyAmount } from '../../lib/currency';
import { getResolvedTripCurrency, receiptTimeZone } from '../../lib/domain';
import { useTripDay } from '../../../../contracts/ui/useTripDay';
import type { AppState, ItineraryDay, Receipt } from '../../lib/types';

type Controls = {
  state: AppState;
  setState?: Dispatch<SetStateAction<AppState>>;
  updateState: (patch: Partial<AppState>) => void;
};

export function useTripBudget(state: AppState, receipts: Receipt[], itinerary: ItineraryDay[]) {
  const trip = activeTrip(state);
  const primary = getResolvedTripCurrency(state, trip);
  const today = useTripDay(receiptTimeZone(state, itinerary));
  return useMemo(() => {
    const codes = budgetCurrencies(primary, trip.currencies || [], receipts, state);
    const currency = budgetDisplayCurrency(state.displayCurrency, primary, codes);
    const summary = summarizeExpenses(receipts, state, currency);
    const budget = budgetSnapshot(summary, state, primary, { ...trip, itinerary }, today);
    return { trip, summary, budget, codes, currency, primary, today };
  }, [trip, receipts, state, primary, itinerary, today]);
}

type Model = ReturnType<typeof useTripBudget>;
type EditorProps = Pick<Controls, 'state' | 'setState'> & { model: Model };
type CurrencyProps = Pick<Controls, 'updateState'> & { model: Model; className?: string };

export function BudgetCurrency({ model, updateState, className = '' }: CurrencyProps) {
  if (model.codes.length === 1) return <span className="pocket-single">{model.currency}</span>;
  return <div role="group" aria-label="預算顯示貨幣" className={'pocket-currency ' + className}>
    {model.codes.map(code => <button key={code} type="button"
      aria-pressed={code === model.currency} className={code === model.currency ? 'is-active' : ''}
      onClick={() => updateState({ displayCurrency: code })}>{code}</button>)}
  </div>;
}

function budgetIdentity(state: AppState, currency: string) {
  const trip = activeTrip(state);
  return JSON.stringify([trip.id, trip.budget, state.budget, trip.sharing?.role, state.displayCurrency,
    budgetRateKey(state, getResolvedTripCurrency(state, trip), currency)]);
}

// Use the latest trip so saving an amount cannot clobber a concurrent rename,
// itinerary or new membership. No writes for an unchanged rounded display value.
export function applyBudget(prev: AppState, expected: string, currency: string, budget: number, updatedAt: number) {
  const trip = activeTrip(prev);
  if (!trip.id || trip.archived || trip.sharing?.role === 'viewer' || budget === prev.budget ||
      budgetIdentity(prev, currency) !== expected) return prev;
  const trips = prev.trips?.length ? prev.trips : [trip];
  return {
    ...prev, budget,
    trips: trips.map(t => t.id === trip.id ? { ...t, budget, version: (t.version || 0) + 1, updatedAt } : t),
    syncQueue: enqueueChange(prev.syncQueue, {
      type: 'trip', entityId: trip.id, op: 'update',
      payload: { tripId: trip.id, sourceId: trip.sourceId || 'trip_' + trip.id, updatedAt },
    }),
  };
}

export function BudgetEditor(props: EditorProps) {
  const { state, setState, model: { currency, trip } } = props;
  if (!setState || !trip.id || trip.archived || trip.sharing?.role === 'viewer') return null;
  const identity = budgetIdentity(state, currency);
  return <Edit key={identity} {...props} identity={identity} />;
}

function Edit({ model, state, setState, identity }: EditorProps & { identity: string }) {
  const { budget, primary, currency } = model;
  const [text, setText] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const hint = useId();
  function close() {
    setText(null);
    requestAnimationFrame(() => opener.current?.focus({ preventScroll: true }));
  }
  if (text === null) return <button className="pocket-action" type="button" ref={opener}
    aria-label={budget.original ? '編輯預算' : '設定預算'}
    onClick={() => setText(budget.budget ? String(budget.budget) : '')}>
    <Pencil size={16} aria-hidden="true" /><span>{budget.original ? '編輯' : '設定'}<span className="pocket-label-extra">預算</span></span>
  </button>;
  const { error, value } = budgetEntry(text, state, primary, currency, budget.original);
  return <form className="pocket-form" aria-label="編輯旅程預算" onKeyDown={event => {
    if (event.key === 'Escape') { event.stopPropagation(); close(); }
  }} onSubmit={event => {
    event.preventDefault();
    if (value == null || !setState) return;
    const now = Date.now();
    if (value !== budget.original) setState(prev => applyBudget(prev, identity, currency, value, now));
    close();
  }}>
    <label>總預算 · {currency}
      <input autoFocus inputMode="decimal" type="text" autoComplete="off" maxLength={24}
        aria-label="預算金額" aria-describedby={hint} aria-invalid={!!error}
        value={text} onChange={event => setText(event.target.value)} onFocus={event => event.currentTarget.select()} />
    </label>
    <button type="submit" className="pocket-submit" disabled={value == null} aria-label="儲存預算"><Check size={20} /></button>
    <button type="button" onClick={close} aria-label="取消編輯預算"><X size={20} /></button>
    <small id={hint} role="status" data-invalid={!!error}>
      {error || (value === 0 ? '儲存 0 會移除預算，不會刪除開支。' : currency !== primary
        ? '將儲存為 ' + formatCurrencyAmount(value!, primary) : '輸入 0 可移除預算。')}
    </small>
  </form>;
}

export function BudgetHelp({ model }: { model: Model }) {
  const { budget: b, primary, currency } = model;
  return <details className="pocket-help">
    <summary aria-label="怎樣計算預算？"><Info size={18} aria-hidden="true" /><span>怎樣計算？</span></summary>
    {b.enabled && b.phase === 'during' && <p>今日開始時的結餘平均分給餘下 {b.daysLeft} 日（包括今日），再扣除今日淨支出。今日額度為 {formatCurrencyAmount(b.allowance, currency)}。</p>}
    {b.enabled && b.phase === 'before' && <p>先扣除出發前已記錄的花費，再平均分給旅程的 {b.count} 日。</p>}
    {b.enabled && b.phase === 'after' && <p>旅程已結束，顯示全程結餘。平均每日支出按旅程的 {b.count} 日計算。</p>}
    {b.approximate && b.original > 0 && <p>預算以 {formatCurrencyAmount(b.original, primary)} 儲存，按目前匯率換算。已記帳的港幣金額沿用當時匯率。</p>}
    <p>全程支出包括交通、機票和住宿，已扣除退款。不計待確認收據及同行還款。</p>
  </details>;
}

export function TripPocket({ model, state, setState, updateState, onManual, onStats }: Controls & {
  model: Model; onManual: () => void; onStats: () => void;
}) {
  const { budget: b, currency, trip } = model;
  const cash = (value: number) => formatCurrencyAmount(value, currency);
  const isDaily = b.phase === 'during' || b.phase === 'before';
  const label = b.unavailable ? '暫未能計算預算' : !b.enabled ? '累計支出' : b.over ? '已超出總預算'
    : b.dayOver ? '今日已超出額度' : b.phase === 'during' ? '今日可用' : b.phase === 'before' ? '出發後每日可用' : '旅程結餘';
  const focus = !b.enabled ? b.spent : b.over ? -b.balance : b.dayOver || (isDaily ? b.available : b.balance);
  const amount = b.unpriced ? '—' : cash(focus);
  const wide = [b.budget, b.spent, b.balance].some(n => cash(n).length > 12) || b.percentage.length > 7;
  return <section className="trip-pocket" aria-label="預算總覽">
    <div className="pocket-lead" data-large={amount.length > 13}>
      <div className="pocket-focus">
        <span>{label}{isDaily && b.enabled && !b.over && <small> · {b.phase === 'during' ? '餘 ' : ''}{b.daysLeft} 日</small>}</span>
        <strong className={b.over || b.dayOver ? 'is-deficit' : ''}>{amount}</strong>
      </div>
      {trip.sharing?.role !== 'viewer' && !trip.archived && <button type="button" className="pocket-add" onClick={onManual}><Plus size={19} aria-hidden="true" />記一筆</button>}
    </div>
    {b.unavailable ? <p role="status">{b.unpriced ? '有 ' + b.unpriced + ' 筆無法換算，請檢查匯率。' : '請切換到 ' + model.primary + ' 查看預算。'}</p> : b.enabled ? <>
      <div className="pocket-track" role="meter" aria-label="已用預算" aria-valuenow={b.progress} aria-valuemin={0} aria-valuemax={100} aria-valuetext={b.percentage}>
        <div className={b.over ? 'is-deficit' : ''} style={{ width: b.progress + '%' }} />
      </div>
      <dl className="pocket-totals" data-wide={wide}>
        <div className="is-total"><dt>總預算</dt><dd>{cash(b.budget)}</dd></div>
        <div className="is-used"><dt>{b.spent < 0 ? '淨退款' : '已用 ' + b.percentage}</dt><dd>{cash(b.spent)}</dd></div>
        <div className="is-left"><dt>餘額</dt><dd className={b.over ? 'is-deficit' : ''}>{cash(b.balance)}</dd></div>
      </dl>
    </> : <p>{trip.sharing?.role === 'viewer' ? '這趟旅程未設定預算。' : '設定全程預算，就能查看每天可用的金額。'}</p>}
    <div className="pocket-tools">
      <BudgetCurrency model={model} updateState={updateState} />
      <BudgetEditor model={model} state={state} setState={setState} />
      <button type="button" className="pocket-action" onClick={onStats} aria-label="查看開支統計">統計<ArrowUpRight size={16} aria-hidden="true" /></button>
      <BudgetHelp model={model} />
    </div>
  </section>;
}
