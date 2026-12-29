import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReviewRow } from '../receipt-batch';
import { receiptEditable } from '../repayment';

type Trip = Parameters<typeof receiptEditable>[1];
type Draft = {
  id: string; tripId?: string; total: number; store: string; date: string; source?: string;
};

// The account tree is keyed by user. Within it, each trip visit has its own
// capability. Returning from A to B to A never revives the first result.
export function useCaptureQueue<R extends Draft>(scope: string, trip: Trip, accountId: string) {
  const writable = receiptEditable(undefined, trip);
  const here = useMemo(() => ({ scope, id: trip.id, writable, accountId }),
    [scope, trip.id, trip.sharing?.role, writable, accountId]);
  // Only committed renders can invalidate or publish an in-flight visit.
  const visit = useRef<typeof here | undefined>(undefined);
  const [globalOcrBusy, setBusy] = useState('');
  const [status, setStatus] = useState('');
  const [batch, setBatch] = useState<ReviewRow<R>[]>([]);
  const [foreground, setEditing] = useState<R | 'calculator' | null | undefined>(undefined);
  const [drafts, setDrafts] = useState<R[]>([]);
  const editing = foreground === 'calculator' ? null : foreground !== undefined ? foreground : drafts[0];
  const closeEditor = () => {
    if (foreground !== undefined) setEditing(undefined);
    else setDrafts(rows => rows.slice(1));
  };
  useLayoutEffect(() => {
    visit.current = here;
    setEditing(undefined);
    setDrafts([]);
    setBatch([]);
    setStatus('');
    setBusy('');
    return () => { visit.current = undefined; };
  }, [here]);

  const isCurrentTrip = useCallback((owner?: string) =>
    visit.current === here && here.writable && (!owner || !here.accountId || owner === here.accountId), [here]);
  const acceptScanDraft = useCallback((receipt: R) => {
    if (!isCurrentTrip() || (receipt.tripId && receipt.tripId !== here.id)) return;
    setDrafts(rows => [...rows, { ...receipt, tripId: here.id, tripLinkSource: 'explicit' }]);
  }, [here, isCurrentTrip]);
  const acceptScanBatch = useCallback((next: Parameters<typeof setBatch>[0]) => {
    if (!isCurrentTrip()) return;
    // A delayed image/voice extraction cannot discard edits to an earlier group.
    setBatch(prev => typeof next === 'function' ? next(prev) : [...prev, ...next]);
  }, [isCurrentTrip]);
  const report = useCallback((text: string) => {
    if (visit.current === here) setStatus(text);
  }, [here]);
  const acceptScanBusy = useCallback((busy: string) => {
    if (isCurrentTrip()) setBusy(busy);
  }, [isCurrentTrip]);

  const original = foreground && foreground !== 'calculator' ? foreground : undefined;
  return {
    original, globalOcrBusy, batch, status, report, editing, foreground, closeEditor, setEditing, writable,
    isCurrentTrip, acceptScanDraft, acceptScanBatch, acceptScanBusy,
  };
}
