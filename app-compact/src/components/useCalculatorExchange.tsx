import { RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { fetchLiveCurrencySnapshot, perHkdForCurrency } from '../lib/currency';
import { rememberedRate } from '../lib/exchangeLots';
import { formatRate, isValidFixedRate, knownLiveRate, rateCurrency, settingsFixedRate } from '../lib/rateMode';
import type { AppState } from '../lib/types';

export interface CalculatorExchange {
  state: AppState;
  perHkd?: number;
  historical?: boolean;
  otherCurrency?: string;
  onRate?: (rate: number) => void;
}

// Freeze the opening quote while typing. Only a deliberate selection may replace
// it, and the receipt receives the new rate only together with a valid result.
export function useCalculatorExchange(currency: string, exchange: CalculatorExchange | undefined, onChange: () => void) {
  const [quotes] = useState(() => {
    if (!exchange) return;
    const { state, historical } = exchange;
    const code = currency === 'HKD' ? exchange.otherCurrency || rateCurrency(state) : currency;
    if (code === 'HKD') return;
    const entry = exchange.perHkd ?? perHkdForCurrency(state, code);
    const fixed = settingsFixedRate(state, code) ?? rememberedRate(state, code);
    const live = knownLiveRate(state, code);
    const freshForNewReceipt = exchange.onRate && state.rateMode !== 'fixed' && live != null;
    const initial = historical ? 'entry' : entry === fixed && state.rateMode === 'fixed' ? 'fixed'
      : entry === live || freshForNewReceipt ? 'live' : 'entry';
    return { code, entry, fixed, live, initial, historical };
  });
  const [basis, setBasis] = useState(quotes?.initial);
  const [live, setLive] = useState(quotes?.live);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, []);
  if (!quotes) return;
  const { code, entry, fixed, initial, historical } = quotes;
  const rate = basis === 'live' ? live : basis === 'fixed' ? fixed : entry;

  async function select(next: string, refresh = false) {
    onChange();
    const id = ++request.current;
    setFailure('');
    if (next !== 'live' || (live && !refresh)) {
      setBusy(false);
      setBasis(next);
      return;
    }
    setBusy(true);
    try {
      const snapshot = await fetchLiveCurrencySnapshot();
      if (id !== request.current) return;
      const value = snapshot.rates[code];
      if (!isValidFixedRate(value)) throw new Error();
      setLive(value);
      setBasis('live');
    } catch {
      if (id === request.current) setFailure('更新失敗，已保留原匯率。');
    } finally {
      if (id === request.current) setBusy(false);
    }
  }

  const entryLabel = historical ? '此單匯率' : '參考匯率';
  const control = (
    <div className="amount-quote" aria-busy={busy}>
      {exchange?.onRate ? (
        <select aria-label="計算用匯率" value={basis} onChange={event => void select(event.target.value)}>
          {initial === 'entry' && <option value="entry">{entryLabel}</option>}
          {fixed != null && <option value="fixed">固定匯率</option>}
          <option value="live">最新參考</option>
        </select>
      ) : <span>{basis === 'fixed' ? '固定匯率' : basis === 'live' ? '最新參考' : entryLabel}</span>}
      <span>{busy ? '更新中…' : <>1 HKD = <b>{formatRate(rate)}</b> {code}</>}</span>
      {exchange?.onRate && (basis === 'live' || (basis === 'entry' && !historical)) &&
        <button type="button" className="icon-btn" aria-label="更新參考匯率" disabled={busy} onClick={() => void select('live', true)}>
          <RefreshCw size={17} className={busy ? 'spin' : ''} aria-hidden="true" />
        </button>}
    </div>
  );
  return { code, rate, control, busy, failure };
}
