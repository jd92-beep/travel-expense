import { ArrowLeftRight, ChevronDown, Layers, Plus, Trash2 } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';
import { exchangeSummary, MAX_LOTS, savedLots } from '../lib/exchangeLots';
import type { AppState, ExchangeLot } from '../lib/types';
import '../styles/exchange-lots.css';

const blankLot = (foreign = false): ExchangeLot => ({ amount: '', rate: '', foreign });
const amountFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const rateFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 10 });
const money = (value: number) => value === 0 ? '< 0.01' : amountFormat.format(value);
export const exchangeRateText = (value: number) => rateFormat.format(value).replace(/,/g, '');

type Props = {
  state: AppState;
  enabled?: boolean;
  code: string;
  onApply: (rate: number, lots: ExchangeLot[]) => void;
  onToggle: () => void;
  children: ReactNode;
};

// Mount per trip and currency. A draft is private to this sheet until the explicit apply.
export function ExchangeLots({ state, code, enabled = true, onApply, onToggle, children }: Props) {
  const id = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const saved = savedLots(state, code);
  const [lots, setLots] = useState(() => saved ?? [blankLot()]);
  if (!enabled || code === 'HKD') return <>{children}</>;
  const result = exchangeSummary(lots);
  const patch = (index: number, change: Partial<ExchangeLot>) =>
    setLots(rows => rows.map((row, i) => i === index ? { ...row, ...change } : row));
  return (
    <>
      {!open && children}
      <div className="exchange-lots">
        <button className="lot-toggle" type="button" ref={toggle} aria-controls={id} aria-expanded={open}
          aria-label="多筆兌換" onClick={() => { onToggle(); setOpen(!open); }}>
          <Layers size={18} aria-hidden="true" />多筆兌換
          <span>{saved?.length ? `${saved.length} 筆 · ` : ''}加權平均</span>
          <ChevronDown size={17} aria-hidden="true" />
        </button>
        {open && <div className="lot-panel" id={id} onKeyDown={e => {
          // Do not let the soft keyboard confirm an unrelated single-rate form.
          if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
            e.preventDefault();
            e.target.blur();
          }
        }}>
          {lots.map((lot, index) => {
            const n = index + 1;
            const unit = lot.foreign ? code : 'HKD';
            const converted = result?.converted[index] ?? exchangeSummary([lot])?.converted[0];
            const invalid = !!lot.amount && !!lot.rate && converted == null;
            return (
              <div key={index} className="lot-row" role="group" aria-label={`兌換 ${n}`}>
                <button type="button" className="lot-unit" aria-label={`第 ${n} 筆金額單位 ${unit}，切換貨幣`}
                  onClick={() => patch(index, { foreign: !lot.foreign })}>
                  {unit}<ArrowLeftRight size={15} aria-hidden="true" />
                </button>
                <label htmlFor={`${id}-rate-${n}`}>1 HKD 兌 {code}</label>
                {lots.length > 1 && <button type="button" className="lot-delete" aria-label={`移除第 ${n} 筆`}
                  onClick={() => setLots(rows => rows.filter((_, i) => i !== index))}>
                  <Trash2 size={17} aria-hidden="true" />
                </button>}
                <input type="text" inputMode="decimal" placeholder="金額" value={lot.amount}
                  aria-label={`第 ${n} 筆金額（${unit}）`} aria-invalid={invalid || undefined}
                  onChange={e => patch(index, { amount: e.target.value })} />
                <input type="text" inputMode="decimal" id={`${id}-rate-${n}`} placeholder="匯率" value={lot.rate}
                  aria-label={`第 ${n} 筆匯率（1 HKD 兌 ${code}）`} aria-invalid={invalid || undefined}
                  onChange={e => patch(index, { rate: e.target.value })} />
                <small className={invalid ? 'lot-error' : ''}>{invalid ? '請檢查金額（最多兩位小數）及匯率。'
                  : `≈ ${lot.foreign ? 'HKD' : code} ${converted == null ? '—' : money(converted)}`}</small>
              </div>
            );
          })}
          <button type="button" className="lot-add" disabled={lots.length >= MAX_LOTS}
            onClick={() => setLots(rows => [...rows, blankLot(rows[rows.length - 1].foreign)])}>
            <Plus size={17} aria-hidden="true" />新增一筆
          </button>
          <div className="lot-total" aria-live="polite">
            <span>合計 · {lots.length} 筆</span>
            <b>HKD {result ? money(result.hkd) : '—'} ≈ {code} {result ? money(result.foreign) : '—'}</b>
            <span>加權平均匯率</span>
            <strong>1 HKD = {result ? rateFormat.format(result.rate) : '—'} {code}</strong>
            <span>1 {code} ≈ {result ? rateFormat.format(result.inverse) : '—'} HKD</span>
          </div>
          <button type="button" className="primary" disabled={!result} onClick={() => {
            if (!result) return;
            onApply(result.rate, lots);
            setOpen(false);
            toggle.current?.focus({ preventScroll: true });
          }}>套用平均匯率</button>
        </div>}
      </div>
    </>
  );
}
