import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { reviewBlock, reviewKey } from '../trip-review';

// Comparing just IDs or revision numbers lets a late request from A apply
// after A → B → A. A visit token also invalidates unmounted settings panels.
export function useTripReview<D>(state: Parameters<typeof reviewKey>[0], trip: Parameters<typeof reviewKey>[1], scope: string) {
  const block = reviewBlock(state, trip);
  const base = useMemo(() => reviewKey(state, trip), [
    trip, state.activeTripId, state.itineraryOverrides, state.tripUpdateModel, state.tripAccessRevision, block,
  ]);
  const target = JSON.stringify([scope, trip.id]);
  const visit = useMemo(() => ({ target, base }), [target, base]);
  const latest = useRef<typeof visit | null>(visit);
  const [review, setReview] = useState<{ visit: typeof visit; draft: D } | null>(null);
  useLayoutEffect(() => {
    latest.current = visit;
    return () => { latest.current = null; };
  }, [visit]);
  useLayoutEffect(() => { setReview(null); }, [target]);
  const isTripCurrent = (userId?: string) => latest.current === visit &&
    (!userId || !scope.startsWith('supabase:') || scope === 'supabase:' + userId);
  const setTripDraft = (draft: D | null) => {
    if (isTripCurrent()) setReview(draft ? { visit, draft } : null);
  };
  const staleReview = !!review && review.visit !== visit;
  const blockedReason = staleReview ? '旅程已更新，請關閉並重新分析。' : block;
  const tripDraft = review?.visit.target === target ? review.draft : null;
  return { base, target, isTripCurrent, tripDraft, setTripDraft, staleReview, blockedReason };
}
