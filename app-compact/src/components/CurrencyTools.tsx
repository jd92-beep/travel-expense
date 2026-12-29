import { ArrowUpDown, CheckCircle2, LoaderCircle, RefreshCw, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { SegmentedControl } from './ui';
import { CalculatorKeys, calculatorShortcut } from './AmountCalculator';
import { calculatorResult, evaluateExpression, pressCalculatorKey } from '../lib/calculator';
import { ExchangeLots, exchangeRateText } from './ExchangeLots';
import { rememberedRate, rememberRatePatch } from '../lib/exchangeLots';
import { RateReference } from './RateReference';
import { currencyPrefix, receiptForeign, receiptHkd, fetchLiveCurrencySnapshot, loadCurrencySnapshot, usableSnapshot, type CurrencySnapshot } from '../lib/currency';
import type { SettingsUpdate } from '../lib/useAppState';
import { accountingRate, parseFixedRate as parseRateInput, rateChoiceKey, rateText as rateInputValue, confirmLiveRate, fixedRatePatch, formatRate, isValidFixedRate, knownLiveRate, rateCurrency, settingsFixedRate } from '../lib/rateMode';
import { redactedError } from '../lib/credentialBroker';
import type { AppState, ExchangeLot } from '../lib/types';
import { useModalOpenClass } from '../lib/useModalOpenClass';

type RateBasis = 'live' | 'fixed';

/**
 * Live / fixed switch for the Scan rate sheet. Choosing 即時 confirms a fresh market rate at
 * once; 固定 asks for the rate first, so a half-typed value never becomes the trip rate.
 */
export function RateModeSwitch({ state, updateState }: { state: AppState; updateState: (change: SettingsUpdate) => void }) {
  const code = rateCurrency(state);
  const confirmedMode: RateBasis = state.rateMode === 'fixed' ? 'fixed' : 'live';
  const [draftMode, setDraftMode] = useState<RateBasis>(confirmedMode);
  const [draftRate, setDraftRate] = useState(() => rateInputValue(settingsFixedRate(state, code) ?? rememberedRate(state, code) ?? knownLiveRate(state, code)));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const mountedRef = useRef(true);
  const requestRef = useRef(0);
  const stateRef = useRef(state);
  stateRef.current = state;
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; requestRef.current += 1; }; }, []);
  useEffect(() => {
    requestRef.current += 1;
    setBusy(false);
    setMessage(null);
    setDraftMode(confirmedMode);
    setDraftRate(rateInputValue(settingsFixedRate(stateRef.current, code) ?? rememberedRate(stateRef.current, code) ?? knownLiveRate(stateRef.current, code)));
  }, [state.activeTripId, code]);
  useEffect(() => { setDraftMode(confirmedMode); }, [confirmedMode]);

  async function chooseLive() {
    const request = ++requestRef.current;
    const tripId = state.activeTripId;
    const key = rateChoiceKey(state);
    const isCurrent = () => mountedRef.current && request === requestRef.current
      && stateRef.current.activeTripId === tripId && rateCurrency(stateRef.current) === code;
    setDraftMode('live');
    setMessage(null);
    if (confirmedMode === 'live') return;
    setBusy(true);
    try {
      const live = await confirmLiveRate(code);
      if (!isCurrent()) return;
      if (key !== rateChoiceKey(stateRef.current)) {
        setDraftMode(stateRef.current.rateMode === 'fixed' ? 'fixed' : 'live');
        setMessage({ tone: 'error', text: '記帳匯率已變更，請重新確認。' });
        return;
      }
      updateState(current => key === rateChoiceKey(current) ? { ...live.patch, ...rememberRatePatch(current, code) } : null);
      setMessage({ tone: 'ok', text: `已轉用即時匯率：1 HKD = ${formatRate(live.rate)} ${code}` });
    } catch (error) {
      if (!isCurrent()) return;
      setDraftMode('fixed');
      setMessage({ tone: 'error', text: `未能取得即時匯率，保留固定匯率。${redactedError(error)}` });
    } finally {
      if (isCurrent()) setBusy(false);
    }
  }

  function saveFixed(rate = parseRateInput(draftRate), lots?: ExchangeLot[]) {
    if (!isValidFixedRate(rate)) {
      setMessage({ tone: 'error', text: '固定匯率必須大於 0，並且不超過 1,000,000。' });
      return;
    }
    requestRef.current += 1;
    setBusy(false);
    const key = rateChoiceKey(state);
    updateState(current => key === rateChoiceKey(current)
      ? { ...fixedRatePatch(current, code, rate), ...rememberRatePatch(current, code, rate, lots) } : null);
    if (lots) setDraftRate(exchangeRateText(rate));
    setMessage({ tone: 'ok', text: `已採用固定匯率：1 HKD = ${lots ? exchangeRateText(rate) : formatRate(rate)} ${code}` });
  }

  return (
    <div className="rate-mode-switch">
      <SegmentedControl ariaLabel="匯率模式" value={draftMode}
        options={[{ value: 'live', label: '即時匯率' }, { value: 'fixed', label: '固定匯率' }]}
        onChange={(mode) => { if (mode === 'live') void chooseLive(); else { requestRef.current += 1; setBusy(false); setDraftMode('fixed'); setMessage(null); } }} />
      {draftMode === 'fixed' ? (
        <ExchangeLots key={`${state.activeTripId}:${code}`} state={state} code={code}
          onApply={saveFixed} onToggle={() => setMessage(null)}>
          <div className="rate-mode-fixed">
            <label>
              <span>1 HKD =</span>
              <input aria-label={`固定匯率（1 HKD = ${code}）`} type="text" inputMode="decimal" readOnly={code === 'HKD'} value={draftRate} onChange={(e) => { setDraftRate(e.target.value); setMessage(null); }} />
              <b>{code}</b>
            </label>
            <button className="primary" type="button" onClick={() => saveFixed()}><CheckCircle2 size={16} aria-hidden="true" />{confirmedMode === 'fixed' ? '更新' : '採用'}</button>
          </div>
        </ExchangeLots>
      ) : (
        <p className="rate-mode-live" role={busy ? 'status' : undefined}>{busy ? <><LoaderCircle size={14} className="spin" aria-hidden="true" /> 取得即時匯率…</> : <>1 HKD = <b>{formatRate(accountingRate(state, code))}</b> {code} · 已確認記帳匯率</>}</p>
      )}
      {message && <p className={`rate-mode-message is-${message.tone}`} role={message.tone === 'error' ? 'alert' : 'status'}>{message.text}</p>}
    </div>
  );
}

export { evaluateExpression };

export function CurrencyCalculator({ state, onClose }: { state: AppState; onClose: () => void }) {
  const code = rateCurrency(state);
  const settingsFixed = settingsFixedRate(state, code) ?? rememberedRate(state, code);
  const [basis, setBasis] = useState<RateBasis>(state.rateMode === 'fixed' ? 'fixed' : 'live');
  const [liveRate, setLiveRate] = useState(() => knownLiveRate(state, code));
  const [liveSnapshot, setLiveSnapshot] = useState<CurrencySnapshot | null>(() => usableSnapshot(loadCurrencySnapshot()));
  const [customFixed, setCustomFixed] = useState(() => rateInputValue(settingsFixed ?? knownLiveRate(state, code)));
  const [expression, setExpression] = useState('');
  const [toHkd, setToHkd] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);
  const liveRequestRef = useRef(0);
  useEffect(() => () => { liveRequestRef.current += 1; }, []);
  useModalOpenClass(true);

  const fixedRate = settingsFixed ?? parseRateInput(customFixed);
  const rate = basis === 'live' ? liveRate : (isValidFixedRate(fixedRate) ? fixedRate : undefined);
  const input = useMemo(() => evaluateExpression(expression), [expression]);
  const result = rate && Number.isFinite(input) ? (toHkd ? receiptHkd : receiptForeign)(input, rate) : Number.NaN;
  const fromCode = toHkd ? code : 'HKD';
  const resultCode = toHkd ? 'HKD' : code;

  async function refreshLive() {
    const request = ++liveRequestRef.current;
    setRefreshing(true);
    setRefreshError('');
    try {
      const snapshot = await fetchLiveCurrencySnapshot();
      if (request !== liveRequestRef.current) return;
      const next = Number(snapshot.rates[code]);
      if (!Number.isFinite(next) || next <= 0) throw new Error(`未取得有效嘅 ${code} 即時匯率`);
      setLiveRate(next);
      setLiveSnapshot(snapshot);
    } catch (error) {
      if (request === liveRequestRef.current) setRefreshError(`更新失敗：${redactedError(error)} 你嘅記帳設定冇變。`);
    } finally {
      if (request === liveRequestRef.current) setRefreshing(false);
    }
  }

  useEffect(() => {
    if (basis === 'live' && liveRate == null) void refreshLive();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [basis]);

  const freshResult = useRef(false);
  function press(key: string) {
    const replace = freshResult.current && /^[0-9.]$/.test(key);
    freshResult.current = key === '=' && calculatorResult(expression) != null;
    setExpression(current => pressCalculatorKey(replace ? '' : current, key));
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onClose(); return; }
      if (event.key === 'Tab') {
        const focusable = [...(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), summary, [href], [tabindex="0"]') || [])]
          .filter((element) => element.getClientRects().length > 0
            && (element.tagName === 'SUMMARY' || !element.closest('details:not([open])')));
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target?.tagName === 'INPUT') return;
      // Let focused rate tabs, disclosure controls and links use native Enter activation.
      if (event.key === 'Enter' && target?.closest('[role="tab"], a, summary, .calc-swap, .calc-rate-refresh, .icon-btn')) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const key = calculatorShortcut(event.key);
      if (key) { event.preventDefault(); press(key); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, expression]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.querySelector<HTMLElement>('.calc-key')?.focus({ preventScroll: true });
    return () => previous?.focus?.();
  }, []);

  // Portal to <body>: the tab's animated wrapper would otherwise anchor position:fixed to itself.
  return createPortal(
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="calc-title" onClick={onClose}>
      <div ref={dialogRef} className="modal sheet calc-modal" onClick={(event) => event.stopPropagation()}>
        <div className="modal-head">
          <h2 id="calc-title">貨幣計數機</h2>
          <button className="icon-btn" type="button" aria-label="關閉" onClick={onClose}><X size={18} /></button>
        </div>

        <SegmentedControl ariaLabel="計算用匯率" value={basis}
          options={[{ value: 'live', label: '即時匯率' }, { value: 'fixed', label: '固定匯率' }]}
          onChange={setBasis} />
        <div className="calc-rate" aria-busy={refreshing}>
          {basis === 'live' ? (
            <>
              <span>1 HKD = <b>{formatRate(liveRate)}</b> {code}</span>
              <button type="button" className="calc-rate-refresh" onClick={() => void refreshLive()} disabled={refreshing} aria-label="更新即時匯率">
                <RefreshCw size={15} className={refreshing ? 'spin' : ''} aria-hidden="true" />{refreshing ? '更新中…' : '更新'}
              </button>
            </>
          ) : settingsFixed ? (
            <span>1 HKD = <b>{formatRate(settingsFixed)}</b> {code} · 設定固定匯率</span>
          ) : (
            <label className="calc-rate-input">
              <span>1 HKD =</span>
              <input aria-label={`計算用固定匯率（1 HKD = ${code}）`} type="text" inputMode="decimal" value={customFixed} onChange={(e) => setCustomFixed(e.target.value)} />
              <b>{code}</b>
            </label>
          )}
        </div>
        {refreshing && <p className="muted" role="status">取得參考匯率…</p>}
        {refreshError && <p className="calc-error" role="alert">{refreshError}</p>}

        <div className="calc-display" aria-live="polite">
          <div className="calc-line">
            <span>{fromCode}</span>
            <output aria-label={`輸入金額 ${fromCode}`}>{expression || '0'}</output>
          </div>
          <button type="button" className="calc-swap" aria-label="調轉換算方向" onClick={() => setToHkd((value) => !value)}>
            <ArrowUpDown size={18} aria-hidden="true" />
          </button>
          <div className="calc-line is-result">
            {resultCode !== 'HKD' && <span>{resultCode}</span>}
            <strong>{Number.isFinite(result) ? `${currencyPrefix(resultCode).trim()} ${result.toLocaleString('en-US', { maximumFractionDigits: 2 })}` : '—'}</strong>
          </div>
        </div>

        <CalculatorKeys press={press} />
        <RateReference state={state} currency={code} fixed={basis === 'fixed'} snapshot={liveSnapshot} />
      </div>
    </div>,
    document.body,
  );
}
