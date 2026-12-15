import { ArrowRightLeft, CheckCircle2, LoaderCircle } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { RateReference } from '../../components/RateReference';
import { AccordionCard } from '../../components/AccordionCard';
import { SegmentedControl } from '../../components/ui';
import { perHkdForCurrency } from '../../lib/currency';
import { confirmLiveRate, fixedRatePatch, isValidFixedRate, rateCurrency } from '../../lib/rateMode';
import { ExchangeLots, exchangeRateText } from '../../components/ExchangeLots';
import { rememberedRate, rememberRatePatch } from '../../lib/exchangeLots';
import type { ExchangeLot } from '../../lib/types';
import { TripRateInput } from './TripRateInput';
import type { SettingsContext } from './shared';

export function ExchangeRateSection({ ctx }: { ctx: SettingsContext }) {
  const { state, updateState, busy } = ctx;
  const code = rateCurrency(state);
  const confirmedMode = state.rateMode === 'fixed' ? 'fixed' : 'live';
  const committedRate = perHkdForCurrency(state, code);
  const [draftMode, setDraftMode] = useState<'fixed' | 'live'>(confirmedMode);
  const [draftRate, setDraftRate] = useState(String(committedRate));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const dirtyRef = useRef(false);
  const mountedRef = useRef(true);
  const stateRef = useRef(state);
  const errorId = useId();
  stateRef.current = state;

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // Background rates may update the confirmed value, but must not erase a manual draft.
  useEffect(() => {
    if (dirtyRef.current) return;
    setDraftMode(confirmedMode);
    setDraftRate(String(committedRate));
  }, [confirmedMode, committedRate]);

  useEffect(() => {
    dirtyRef.current = false;
    setDraftMode(confirmedMode);
    setDraftRate(String(committedRate));
    setError('');
    setMessage('');
  }, [state.activeTripId, code]);

  function cancelDraft() {
    dirtyRef.current = false;
    setDraftMode(confirmedMode);
    setDraftRate(String(committedRate));
    setError('');
    setMessage('');
  }

  async function confirmRate(average?: number, lots?: ExchangeLot[]) {
    if (saving || busy) return;
    setError('');
    setMessage('');
    const rate = average ?? Number(draftRate);
    if (draftMode === 'fixed' && !isValidFixedRate(rate)) {
      setError('固定匯率必須大於 0，並且不超過 1,000,000。');
      return;
    }
    const tripId = state.activeTripId;
    setSaving(true);
    try {
      if (draftMode === 'fixed') {
        updateState({ ...fixedRatePatch(stateRef.current, code, rate), ...rememberRatePatch(stateRef.current, code, rate, lots) });
        if (lots) setDraftRate(exchangeRateText(rate));
        dirtyRef.current = false;
        setMessage(`已確認：新記錄採用固定匯率，1 HKD = ${rate} ${code}。`);
      } else {
        // Obtain a valid live rate before changing the confirmed mode. Offline failure keeps
        // the prior fixed mode/rate, and a trip switch cannot receive this pending response.
        let live: Awaited<ReturnType<typeof confirmLiveRate>>;
        try {
          live = await confirmLiveRate(code);
        } catch (liveError) {
          if (!mountedRef.current) return;
          if (/有效/.test(String((liveError as Error)?.message))) {
            setError(`未取得有效嘅 ${code} 即時匯率，原設定已保留。`);
            return;
          }
          throw liveError;
        }
        if (!mountedRef.current) return;
        if (stateRef.current.activeTripId !== tripId || rateCurrency(stateRef.current) !== code) {
          setError('旅程或貨幣已變更，請重新確認匯率。');
          return;
        }
        const liveRate = live.rate;
        updateState({ ...live.patch, ...rememberRatePatch(stateRef.current, code) });
        dirtyRef.current = false;
        setMessage(`已確認：新記錄採用即時匯率，1 HKD = ${liveRate} ${code}。`);
      }
    } catch {
      if (mountedRef.current) setError('未能更新匯率，已保留原設定。請檢查網絡再試。');
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }

  const modeLabel = draftMode === 'fixed' ? '固定匯率' : '即時匯率';
  const changed = draftMode !== confirmedMode || (draftMode === 'fixed' && draftRate !== String(committedRate));
  return (
    <AccordionCard id="settings-exchange-rates" title="匯率設定" eyebrow="記帳" icon={<ArrowRightLeft />} defaultOpen={false}
      meta={<span>記錄用{confirmedMode === 'fixed' ? '固定匯率' : '即時匯率'}</span>}>
      <form className="settings-exchange-form" onSubmit={event => { event.preventDefault(); void confirmRate(); }} noValidate>
        <p className="muted">目前已確認：{confirmedMode === 'fixed' ? '固定匯率' : '即時匯率'} · 1 HKD = {committedRate} {code}</p>
        <RateReference state={state} currency={code} />
        <fieldset disabled={saving || !!busy}>
          <SegmentedControl ariaLabel="匯率模式" value={draftMode}
            options={[{ value: 'live', label: '即時匯率' }, { value: 'fixed', label: '固定匯率' }]}
            onChange={(mode) => {
              const prior = rememberedRate(state, code);
              if (mode === 'fixed' && prior && !dirtyRef.current && confirmedMode === 'live') setDraftRate(String(prior));
              dirtyRef.current = true;
              setDraftMode(mode);
              setError('');
              setMessage('');
            }} />
          <ExchangeLots key={`${state.activeTripId}:${code}:${draftMode}`} state={state} code={code}
            enabled={draftMode === 'fixed'} onApply={confirmRate} onToggle={() => { setError(''); setMessage(''); }}>
            <label>{modeLabel}（1 HKD = {code}）
              <TripRateInput value={draftMode === 'fixed' ? draftRate : confirmedMode === 'live' ? String(committedRate) : ''}
                readOnly={draftMode === 'live' || code === 'HKD'} invalid={!!error && draftMode === 'fixed'} describedBy={error ? errorId : undefined}
                onChange={(value) => { dirtyRef.current = true; setDraftRate(value); setError(''); setMessage(''); }} />
            </label>
            <div className="settings-exchange-actions">
              <button className="primary" type="submit">{saving ? <LoaderCircle size={18} className="spin" /> : <CheckCircle2 size={18} />}
                {saving ? '確認中…' : `確認採用${modeLabel}`}</button>
              {changed && <button className="secondary" type="button" onClick={cancelDraft}>取消修改</button>}
            </div>
          </ExchangeLots>
        </fieldset>
        {error && <p id={errorId} role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
      </form>
    </AccordionCard>
  );
}
