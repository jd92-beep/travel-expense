import { useCallback, useEffect, useRef, type RefObject } from 'react';

type Change = { type: string; entityId: string; status: string; payload?: { guideParty?: boolean } };

// The submit button requests exactly one initial push, even with background
// sync disabled. No other pending ledger is opted in. Reuse the regular engine
// lock/journal; an interrupted launch never replays the invite side effects.
export function useGuideDispatch(
  queue: Change[] | undefined, requested: RefObject<Set<string>>,
  push: (options: { guideTripId: string }) => Promise<void>,
  processing: RefObject<boolean>, pulling?: RefObject<boolean>,
) {
  const mounted = useRef(false);
  const request = useCallback((tripId: string) => {
    if (navigator.onLine) requested.current.add(tripId);
  }, [requested]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    let timer: number | undefined;
    function run() {
      if (!mounted.current || !requested.current.size) return;
      if (!navigator.onLine) { requested.current.clear(); return; }
      if (processing.current || pulling?.current) {
        timer = window.setTimeout(run, 200);
        return;
      }
      const next = queue?.find(item => item.type === 'trip' && item.status === 'queued'
        && item.payload?.guideParty && requested.current.has(item.entityId));
      if (next) void push({ guideTripId: next.entityId });
      else requested.current.clear();
    }
    run();
    return () => { if (timer !== undefined) clearTimeout(timer); };
  }, [queue, requested, push, processing, pulling]);

  return request;
}
