import { ArrowUpDown, Calculator, Delete, X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { calculatorResult, pressCalculatorKey } from '../lib/calculator';
import { formatReceiptAmount, receiptForeign, receiptHkd } from '../lib/currency';
import { useModalOpenClass } from '../lib/useModalOpenClass';
import { useCalculatorExchange, type CalculatorExchange } from './useCalculatorExchange';

const keys = [
  'C', '⌫', '%', '÷',
  '7', '8', '9', '×',
  '4', '5', '6', '−',
  '1', '2', '3', '+',
  '±', '0', '.', '=',
];
const keyMap: Record<string, string> = {
  '*': '×', x: '×', '/': '÷', '-': '−', Backspace: '⌫', Delete: 'C', Enter: '=',
};
export function calculatorShortcut(key: string) {
  return keys.includes(key) ? key : keyMap[key];
}

export function CalculatorKeys({ press, confirm = false }: { press: (key: string) => void; confirm?: boolean }) {
  return (
    <div className="calc-keys" role="group" aria-label="計數機按鍵">
      {keys.map(key => {
        const apply = confirm && key === '=';
        const kind = apply ? 'is-eq is-confirm' : key === '=' ? 'is-eq' : '÷×−+'.includes(key) ? 'is-op' : 'C⌫%±'.includes(key) ? 'is-fn' : '';
        return (
          <button key={key} type="button" className={`calc-key ${kind}`} onClick={() => press(key)}
            aria-label={apply ? '確認填入' : key === '⌫' ? '刪除一位' : key === 'C' ? '清除' : undefined}>
            {apply ? '→' : key === '⌫' ? <Delete size={19} aria-hidden="true" /> : key}
          </button>
        );
      })}
    </div>
  );
}

type AmountTarget = {
  label: string;
  currency: string;
  initial?: string;
  kind?: 'amount' | 'rate' | 'conversion';
  exchange?: CalculatorExchange;
  onApply: (value: string) => void;
};

export function CalculatorButton({ disabled, ...target }: AmountTarget & { disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const title = `${target.label}計數機`;
  return (
    <>
      <button type="button" className="amount-calc-trigger" aria-label={title} title={title} aria-haspopup="dialog"
        disabled={disabled} onClick={() => setOpen(true)}>
        <Calculator size={21} aria-hidden="true" />
      </button>
      {open && !disabled && <AmountCalculator {...target} onClose={() => setOpen(false)}
        onApply={value => { setOpen(false); target.onApply(value); }} />}
    </>
  );
}

function initialExpression(value: string) {
  const raw = value.trim();
  return /^[+-]?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)$/.test(raw)
    ? raw.replace(/,/g, '').replace(/^\+/, '').replace('-', '−') : '';
}

export function AmountCalculator({ label, currency, initial = '', kind = 'amount', exchange, onApply, onClose }: AmountTarget & { onClose: () => void }) {
  const [expression, setExpression] = useState(() => initialExpression(initial));
  const [confirmed, setConfirmed] = useState(false);
  const quote = useCalculatorExchange(currency, exchange, () => setConfirmed(false));
  const alternate = currency === 'HKD' ? quote?.code : 'HKD';
  // Switching the display is lossless: only editing in the other currency
  // starts a new expression there. E.g. 33.33 JPY → 1.67 HKD → 33.33 JPY.
  const [swapped, setSwapped] = useState(false);
  const [editingOther, setEditingOther] = useState(false);
  const viewingConversion = swapped !== editingOther;
  const [fresh, setFresh] = useState(true);
  const [showError, setShowError] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const line = useRef<HTMLOutputElement>(null);
  const title = useId();
  const hint = useId();
  useModalOpenClass(true);
  useLayoutEffect(() => {
    const sheet = dialog.current!;
    sheet.showModal();
    sheet.focus({ preventScroll: true });
    return () => sheet.close();
  }, []);
  useLayoutEffect(() => {
    if (line.current) line.current.scrollLeft = line.current.scrollWidth;
  }, [expression, swapped, confirmed]);

  const raw = calculatorResult(expression);
  const number = Number(raw);
  // Round calculated expenses only once. Never replace a typed decimal or an exchange rate with cents.
  const cents = kind === 'amount' && /[+−×÷%]/.test(expression);
  const amount = raw && cents ? calculatorResult(expression, 2) : raw;
  const partial = expression.replace(/[+−×÷]−?$/, '');
  const preview = amount ?? (showError ? null : calculatorResult(partial, cents && /[+−×÷%]/.test(partial) ? 2 : 10));
  const fromHKD = editingOther ? alternate === 'HKD' : currency === 'HKD';
  const converted = quote?.rate && preview != null
    ? (fromHKD ? receiptForeign : receiptHkd)(Number(preview), quote.rate) : NaN;
  const other = Number.isFinite(converted) ? String(converted) : null;
  const main = viewingConversion ? other : preview;
  const small = viewingConversion ? preview : other;
  const value = editingOther ? other : amount;
  const displayCode = swapped ? alternate : currency;
  const secondaryCode = swapped ? currency : alternate;
  const formula = viewingConversion ? '' : expression;
  // Show a literal once, including the decimal point and trailing zeros while typing.
  const literal = !confirmed && /^\d+\.?\d*$/.test(formula) && main != null;
  const display = literal ? formula : main == null ? (expression ? '—' : '0') : main.replace('-', '−');
  const calculation = confirmed ? '合計' : literal ? '' : formula.replace(/([0-9.%])([+−×÷])/g, '$1 $2 ');
  const error = raw == null
    ? (!expression ? '請先輸入數字。' : /÷−?0+(?:\.0*)?%?(?:[+−×÷]|$)/.test(expression) ? '除數唔可以係 0。' : '請檢查算式或數字大小。')
    : kind === 'rate' && (number <= 0 || number > 1_000_000) ? '匯率必須大於 0，最多 1,000,000。'
    : quote?.busy ? '請等匯率更新完成。'
    : value == null || (quote && (!Number.isFinite(converted) || Math.abs(converted) >= 1e12)) ? '請檢查金額同匯率。'
    : kind === 'amount' && (number < 0 || Number(value) > 1_000_000_000) ? '金額要喺 0 至 1,000,000,000 之間。'
    : number !== 0 && Number(value) === 0 ? `金額不足 0.01 ${currency}。` : '';

  function press(key: string) {
    if (key === '=') {
      if (value == null || error) setShowError(true);
      else if (!confirmed) {
        // Review the exact target value before the arrow writes to any field.
        setConfirmed(true);
        setFresh(true);
        setShowError(false);
      } else {
        if (quote?.rate) exchange?.onRate?.(quote.rate);
        onApply(value);
      }
      return;
    }
    setShowError(false);
    const base = confirmed || viewingConversion ? main ?? '' : expression;
    setExpression(pressCalculatorKey(fresh && /^[0-9.]$/.test(key) ? '' : base, key));
    setConfirmed(false);
    setEditingOther(swapped);
    setFresh(false);
  }

  function handleKey(event: KeyboardEvent<HTMLDialogElement>) {
    // Keep Escape, Tab and Enter away from the receipt form and its own modal shortcuts.
    event.stopPropagation();
    if (event.key === 'Escape') { event.preventDefault(); onClose(); return; }
    if (event.key === 'Tab') {
      const buttons = event.currentTarget.querySelectorAll<HTMLElement>('button:enabled, select:enabled');
      const first = buttons[0], last = buttons[buttons.length - 1];
      if (event.shiftKey && (event.target === first || event.target === event.currentTarget)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && event.target === last) { event.preventDefault(); first.focus(); }
      return;
    }
    if (event.target instanceof HTMLSelectElement || event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' && event.target instanceof HTMLButtonElement && event.target.matches(':focus-visible')) return;
    const key = calculatorShortcut(event.key);
    if (key) {
      event.preventDefault();
      if (event.repeat && key === '=') return;
      event.currentTarget.focus({ preventScroll: true });
      press(key);
    }
  }

  return createPortal(
    <dialog ref={dialog} className="modal-backdrop amount-calc-layer" aria-labelledby={title} aria-describedby={hint}
      onKeyDown={handleKey} onCancel={event => { event.stopPropagation(); event.preventDefault(); onClose(); }}
      onClick={event => { event.stopPropagation(); if (event.target === event.currentTarget) onClose(); }}>
      <div className="modal sheet amount-calc-sheet">
        <div className="amount-calc-head">
          <h2 id={title}>{label}計數機</h2>
          <output ref={line} aria-label="算式" data-confirmed={confirmed}>{calculation}</output>
          <button type="button" className="icon-btn" aria-label="關閉計數機" onClick={onClose}><X size={20} aria-hidden="true" /></button>
        </div>
        <div className="amount-calc-screen" data-confirmed={confirmed}>
          {quote && <button type="button" className="amount-swap" aria-label={`切換至 ${secondaryCode} 計算`}
            disabled={quote.busy || (!!expression && (raw == null || other == null))}
            onClick={() => { setConfirmed(false); setSwapped(!swapped); setFresh(true); setShowError(false); }}>
            <ArrowUpDown size={21} aria-hidden="true" />
          </button>}
          <div className="amount-readout" aria-live="polite" aria-atomic="true">
            <div className="amount-primary">
              <span>{displayCode}</span>
              <strong data-long={display.length > 9}>{display}</strong>
            </div>
            {quote && <div className="amount-secondary">
              {confirmed && swapped ? '填入' : '≈'}
              <small className="amount-counterpart">{secondaryCode} {confirmed && swapped ? value
                : small != null ? formatReceiptAmount(small) : expression ? '—' : '0'}</small>
            </div>}
          </div>
        </div>
        {quote?.control}
        <p id={hint} hidden={!((showError && error) || quote?.failure)} role="alert">
          {showError && error || quote?.failure || (confirmed
            ? `按 → 填入${label}：${currency} ${value}。`
            : '按 ＝ 查看合計。')}
        </p>
        <CalculatorKeys press={press} confirm={confirmed} />
      </div>
    </dialog>,
    document.body,
  );
}
