import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  accountingRate, confirmLiveRate, fixedRatePatch, isValidFixedRate, parseFixedRate, rateChoiceKey, rateCurrency, rateText,
} from '../rate-mode';
import type { RateState } from '../market-rates';

type Basis = 'live' | 'fixed';
type Ledger = RateState & { activeTripId?: string };

// Mount a separate draft for each trip and currency. The optional cash-lot
// memory stays device-local; both clients commit the same quote to the ledger.
export function useRateDraft<T extends Ledger, L = never>(
  state: T,
  update: (change: (current: T) => Partial<T> | null) => void,
  busy: boolean,
  memory?: {
    prior: (state: T, code: string) => number | undefined;
    save: (state: T, code: string, rate?: number, lots?: L[]) => Partial<T>;
  },
) {
  const code = rateCurrency(state);
  const confirmedMode: Basis = state.rateMode === 'fixed' ? 'fixed' : 'live';
  const committedRate = accountingRate(state, code);
  const currentValue = rateText(committedRate);
  const [draftMode, setDraftMode] = useState<Basis>(confirmedMode);
  const [draftRate, setDraftRate] = useState(currentValue);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const dirty = useRef(false);
  const active = useRef(false);
  const latest = useRef(state);
  useLayoutEffect(() => { latest.current = state; }, [state]);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  useEffect(() => {
    if (dirty.current) return;
    setDraftMode(confirmedMode);
    setDraftRate(currentValue);
  }, [confirmedMode, currentValue]);

  function clearFeedback() {
    setMessage('');
    setError('');
  }

  function cancelDraft() {
    dirty.current = false;
    setDraftMode(confirmedMode);
    setDraftRate(currentValue);
    clearFeedback();
  }

  function chooseMode(mode: Basis) {
    const prior = memory?.prior(state, code);
    if (mode === 'fixed' && prior && !dirty.current && confirmedMode === 'live') setDraftRate(rateText(prior));
    dirty.current = true;
    setDraftMode(mode);
    clearFeedback();
  }

  function edit(value: string) {
    dirty.current = true;
    setDraftRate(value);
    clearFeedback();
  }

  async function confirmRate(average?: number, lots?: L[]) {
    if (saving || busy) return;
    clearFeedback();
    const value = code === 'HKD' ? 1 : average ?? parseFixedRate(draftRate);
    if (draftMode === 'fixed' && !isValidFixedRate(value)) {
      setError('固定匯率必須大於 0，並且不超過 1,000,000。');
      return;
    }
    const key = rateChoiceKey(state);
    setSaving(true);
    try {
      const live = draftMode === 'live' ? await confirmLiveRate(code) : null;
      if (!active.current) return;
      if (key !== rateChoiceKey(latest.current)) {
        setError('旅程、貨幣或記帳匯率已變更，請重新確認。');
        return;
      }
      const rate = live?.rate ?? value;
      const patch = live?.patch ?? fixedRatePatch(latest.current, code, value);
      update(current => {
        if (key !== rateChoiceKey(current)) return null;
        const saved = memory?.save(current, code, live ? undefined : rate, lots);
        return { ...patch, ...saved } as Partial<T>;
      });
      dirty.current = false;
      setDraftRate(rateText(rate));
      setMessage(`已確認：新記錄採用${live ? '即時' : '固定'}匯率，1 HKD = ${rateText(rate)} ${code}。`);
    } catch {
      if (active.current) setError(`未能取得有效嘅 ${code} 匯率，已保留原設定。請檢查網絡再試。`);
    } finally {
      if (active.current) setSaving(false);
    }
  }

  const modeLabel = draftMode === 'fixed' ? '固定匯率' : '即時匯率';
  const changed = draftMode !== confirmedMode || (draftMode === 'fixed' && draftRate !== currentValue);
  return { confirmedMode, committedRate, code, draftMode, draftRate, saving, message, error,
    cancelDraft, confirmRate, chooseMode, edit, clearFeedback, modeLabel, changed };
}
