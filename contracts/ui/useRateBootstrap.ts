import { useEffect, type Dispatch, type SetStateAction } from 'react';
import {
  appRatePatchFromSnapshot, fetchLiveCurrencySnapshot, loadCurrencySnapshot, usableSnapshot, validQuote, type RateState,
} from '../market-rates';

type Ledger = RateState & { activeTripId?: string };

// A fixed choice must survive account hydration, slow requests, a remote
// settings pull and an A → B → A trip switch while the public request runs.
export function useRateBootstrap<T extends Ledger>(ready: boolean, state: T, setState: Dispatch<SetStateAction<T>>) {
  const { rateMode, activeTripId, tripCurrency } = state;
  useEffect(() => {
    if (!ready || rateMode === 'fixed') return;
    let active = true;
    const code = (tripCurrency || 'JPY').toUpperCase();
    const local = usableSnapshot(loadCurrencySnapshot());
    const cached = local && validQuote(local.rates[code]) ? local : null;
    void (cached ? Promise.resolve(cached) : fetchLiveCurrencySnapshot()).then(snapshot => {
      if (!active || !validQuote(snapshot.rates[code]) || !usableSnapshot(snapshot)) return;
      const patch = appRatePatchFromSnapshot(snapshot);
      setState(current => {
        if (!active || current.rateMode === 'fixed' || current.activeTripId !== activeTripId ||
            current.tripCurrency !== tripCurrency) return current;
        const quote = current.rateTable?.[code];
        if (quote && quote.source !== 'manual' && quote.fetchedAt > snapshot.fetchedAt && quote.fetchedAt <= Date.now()) return current;
        return { ...current, ...patch };
      });
    }).catch(() => {
      // The calculator and Settings show explicit errors on user-initiated refresh.
      // Silent boot failures never clear an accounting rate.
    });
    return () => { active = false; };
  }, [activeTripId, ready, rateMode, setState, tripCurrency]);
}
