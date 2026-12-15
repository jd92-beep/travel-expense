import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppState } from '../types';
import { WEATHER_CACHE_TTL, cachedWeatherReport, fetchWeatherReport, weatherReportKey, type WeatherCoord, type WeatherReport } from '../weather';

export function useWeatherReport(coord: WeatherCoord | undefined, date: string, state: AppState) {
  const key = coord && !coord.missing ? weatherReportKey(coord, date) : '';
  const [revision, setRevision] = useState(0);
  const lastRefresh = useRef(0);
  const [result, setResult] = useState<{ key: string; report?: WeatherReport; busy: boolean; error: string }>({ key: '', busy: false, error: '' });
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    if (!key || !coord) return;
    let active = true;
    const force = lastRefresh.current !== revision;
    lastRefresh.current = revision;
    const cached = cachedWeatherReport(coord, date) || undefined;
    setResult({ key, report: cached, busy: true, error: '' });
    void fetchWeatherReport(coord, date, { state, force }).then(
      (report) => { if (active) setResult({ key, report, busy: false, error: '' }); },
      (error: unknown) => { if (active) setResult({ key, busy: false, error: error instanceof Error ? error.message : '天氣暫時未能載入。' }); },
    );
    return () => { active = false; };
    // Identity is based on the request, not unrelated receipt/settings mutations.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, revision, state.credentialBrokerUrl, state.credentialSession, state.credentialSessionExpiresAt]);
  useEffect(() => {
    if (!key || result.key !== key || result.busy || !result.report || result.report.stale) return;
    const { fetchedAt, rateLimited, coord } = result.report;
    const expires = fetchedAt + WEATHER_CACHE_TTL;
    const check = () => {
      if (document.hidden || Date.now() < expires) return;
      // Don't automatically share the device's last position again, retry a 429,
      // or loop after an unsuccessful refresh.
      if (!navigator.onLine || rateLimited || coord.origin === 'device-location') {
        setResult(prev => prev.key === key && prev.report?.fetchedAt === fetchedAt
          ? { ...prev, report: { ...prev.report, stale: true } } : prev);
      } else refresh();
    };
    const timer = window.setTimeout(check, Math.max(0, expires - Date.now()) + 100);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [key, result, refresh]);
  return {
    report: result.key === key ? result.report : undefined,
    busy: !!key && (result.key !== key || result.busy),
    error: result.key === key ? result.error : '', refresh,
  };
}
