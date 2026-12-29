import { useSyncExternalStore } from 'react';
import { todayYmd } from '../trip-clock';

// One timer per mounted client, not per tab/card. React reads a stable date
// string, so minute checks do not re-render unchanged days. Reconcile a
// backgrounded WebView and a restored browser page immediately.
const subscribers = new Set<() => void>();
let timer: number | undefined;
function tick() {
  window.clearTimeout(timer);
  if (document.visibilityState === 'hidden') return;
  for (const notify of subscribers) notify();
  if (subscribers.size) timer = window.setTimeout(tick, 60_000 - Date.now() % 60_000);
}

function subscribe(notify: () => void) {
  subscribers.add(notify);
  if (subscribers.size === 1) {
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('focus', tick);
    window.addEventListener('pageshow', tick);
    tick();
  }
  return () => {
    subscribers.delete(notify);
    if (subscribers.size) return;
    window.clearTimeout(timer);
    document.removeEventListener('visibilitychange', tick);
    window.removeEventListener('focus', tick);
    window.removeEventListener('pageshow', tick);
  };
}

export function useTripDay(zone: string) {
  const snapshot = () => todayYmd(zone);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

const minute = () => Math.floor(Date.now() / 60_000) * 60_000;
export function useTripMinute() {
  return useSyncExternalStore(subscribe, minute, minute);
}
