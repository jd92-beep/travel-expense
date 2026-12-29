import { ArrowLeftRight, Check, LockKeyhole, RefreshCw } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import {
  convertReference, fetchLiveCurrencySnapshot, loadCurrencySnapshot, pairSnapshot, parseReferenceAmount, SUPPORTED_CURRENCIES,
} from '../lib/currency';
import { currencyDigits } from '../../../contracts/ledger-money';
import { pairLabel, rateCurrency, rateText } from '../../../contracts/rate-mode';
import { RateReference } from '../../../contracts/ui/RateReference';
import { useRateDraft } from '../../../contracts/ui/useRateDraft';
import type { SettingsUpdate } from '../lib/useAppState';
import type { AppState } from '../lib/types';
import './rates.css';

export function AccountingRate({ state, updateState, busy }: {
  state: AppState;
  updateState: (change: SettingsUpdate) => void;
  busy: boolean;
}) {
  const id = useId();
  const { code, confirmedMode, committedRate, draftMode, draftRate, saving, error, message, cancelDraft,
    confirmRate, chooseMode, edit, modeLabel, changed } = useRateDraft(state, updateState, busy);
  return (
    <form aria-label="記帳匯率" className="rate-card" onSubmit={event => { event.preventDefault(); void confirmRate(); }} noValidate>
      <div className="rate-head">
        <h3>記帳匯率</h3>
        <span>{confirmedMode === 'fixed' ? <><LockKeyhole size={15} /> 固定模式</> : '每日參考'}</span>
      </div>
      <p className="rate-hero">1 HKD = <strong>{rateText(committedRate) || '—'}</strong> {code}</p>
      <p className="rate-copy">只影響新增記錄。固定模式會暫停自動更新，直至你轉回即時匯率。</p>
      <fieldset disabled={saving || busy}>
        <div role="radiogroup" aria-label="匯率模式" className="rate-modes">
          {(['live', 'fixed'] as const).map(mode =>
            <label key={mode}>
              <input type="radio" name={id} value={mode} checked={draftMode === mode} onChange={() => chooseMode(mode)} />
              {mode === 'live' ? '即時匯率' : '固定匯率'}
            </label>)}
        </div>
        {draftMode === 'fixed' && <label>固定匯率（1 HKD = {code}）
          <input type="text" inputMode="decimal" readOnly={code === 'HKD'} value={draftRate} onChange={e => edit(e.target.value)}
            aria-invalid={!!error || undefined} aria-describedby={error ? id : undefined} />
        </label>}
        <div className="rate-actions">
          <button className="primary" type="submit">
            {saving ? <RefreshCw className="spin" size={17} /> : <Check size={17} />}
            {saving ? '確認中…' : `確認採用${modeLabel}`}
          </button>
          {changed && <button className="secondary" type="button" onClick={cancelDraft}>取消修改</button>}
        </div>
      </fieldset>
      {error && <p id={id} role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      <RateReference state={state} currency={code} />
    </form>
  );
}

// A reference conversion never applies a new accounting rate. Mount per trip
// and mode so an old fetch cannot report success in another calculator.
export function RateConverter({ state }: { state: AppState }) {
  const id = useId();
  const code = rateCurrency(state);
  const fixed = state.rateMode === 'fixed';
  const options = [...new Set([code, ...SUPPORTED_CURRENCIES])];
  const [from, setFrom] = useState(code);
  const [to, setTo] = useState(code === 'HKD' ? 'JPY' : 'HKD');
  const [amount, setAmount] = useState('1000');
  const [quote, setQuote] = useState(loadCurrencySnapshot);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useEffect(() => { if (!fixed) setQuote(loadCurrencySnapshot()); }, [state.rateTable, fixed]);
  const value = parseReferenceAmount(amount);
  const invalid = !!amount.trim() && !Number.isFinite(value);
  const result = convertReference(value, from, to, state, quote);
  const output = !amount.trim() ? '輸入金額以計算' : invalid ? '請修正金額' : !Number.isFinite(result) ? '未能換算'
    : result.toLocaleString('en-US', { maximumFractionDigits: currencyDigits(to) }) + ' ' + to;

  function clearFeedback() {
    setError('');
    setNotice('');
  }

  async function refresh() {
    if (fixed || pending) return;
    clearFeedback();
    setPending(true);
    try {
      const next = await fetchLiveCurrencySnapshot();
      if (!active.current) return;
      if (!pairSnapshot(state, next, from, to)) {
        setError('未取得完整報價，已保留原有匯率。');
        return;
      }
      setQuote(next);
      setNotice('已更新參考匯率，記帳匯率不變。');
    } catch {
      if (active.current) setError('未能更新參考匯率。請檢查網絡再試，記帳設定不變。');
    } finally {
      if (active.current) setPending(false);
    }
  }

  const pair = pairSnapshot(state, quote, from, to);
  return (
    <section className="rate-card" aria-label="貨幣換算">
      <div className="rate-head">
        <h3>貨幣換算</h3>
        {fixed ? <span><LockKeyhole size={15} /> 固定模式</span>
          : <button className="secondary" type="button" disabled={pending} onClick={refresh}>
            <RefreshCw size={16} className={pending ? 'spin' : ''} /> {pending ? '更新中…' : '更新匯率'}
          </button>}
      </div>
      <label>換算金額
        <input inputMode="decimal" value={amount} aria-invalid={invalid || undefined} aria-describedby={invalid ? id : undefined}
          onChange={event => setAmount(event.target.value)} />
      </label>
      {invalid && <p id={id} role="alert">請輸入完整數值，例如 2,480 或 24.80。</p>}
      <fieldset className="rate-pair" disabled={pending}>
        <label>由<select value={from} onChange={e => { setFrom(e.target.value); clearFeedback(); }}>
          {options.map(c => <option key={c} value={c}>{c}</option>)}
        </select></label>
        <button className="secondary" type="button" aria-label="調轉貨幣" onClick={() => { setFrom(to); setTo(from); clearFeedback(); }}>
          <ArrowLeftRight size={18} />
        </button>
        <label>至<select value={to} onChange={e => { setTo(e.target.value); clearFeedback(); }}>
          {options.map(c => <option key={c} value={c}>{c}</option>)}
        </select></label>
      </fieldset>
      <output className="rate-hero" aria-live="polite">
        {Number.isFinite(value) && <span>{value.toLocaleString('en-US', { maximumFractionDigits: 10 })} {from} = </span>}
        <strong>{output}</strong>
      </output>
      {from !== to && pair && <p className="rate-copy">參考 · {pairLabel(pair, from, to)}</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <RateReference state={state} currency={from} other={to} snapshot={quote} />
    </section>
  );
}
