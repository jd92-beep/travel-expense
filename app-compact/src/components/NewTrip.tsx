import { Compass } from 'lucide-react';
import { NewTripWizard, type NewTrip } from '../../../contracts/ui/NewTripWizard';
import { createTripProfile } from '../domain/trip/normalize';
import {
  buildFallbackItinerary, buildTripCreateParagraph, fallbackDestinationIdeas, fetchDestinationIdeas,
  hasMeaningfulItinerary, mergeAnalyzedTrip, type DestinationIdea,
} from '../domain/trip/ideas';
import { AUTOMATIC_ROUTE, automaticNotice, isExplicitModel } from '../lib/modelPolicy';
import { SUPPORTED_CURRENCIES } from '../lib/currency';
import type { AppState, TripProfile } from '../lib/types';

export default function NewTripDialog({ state, onDismiss, onCreate }: {
  state: AppState; onDismiss: () => void; onCreate: (trip: TripProfile, notice?: string) => void;
}) {
  function manual(input: NewTrip) {
    const trip = createTripProfile(input);
    if (input.details && trip.itinerary.length) trip.itinerary[0].note = input.details;
    return trip;
  }

  async function plan(input: NewTrip, ideas: DestinationIdea[], current: () => boolean) {
    const base = manual(input);
    const fallback = buildFallbackItinerary(base, ideas, input.details);
    const paragraph = buildTripCreateParagraph({
      ...input, destination: input.destinationSummary, budget: input.budget ? String(input.budget) : '', ideas,
    });
    const { parseTripParagraph, isQuotaOrRateLimitError } = await import('../lib/ai');
    try {
      // The user's other trips are not context for a new itinerary.
      const { trip } = await parseTripParagraph(paragraph, {
        ...state, trips: [base], activeTripId: base.id, tripName: base.name,
        tripDateRange: { start: base.startDate, end: base.endDate },
        tripCurrency: input.currency, budget: input.budget, itineraryOverrides: {}, customItinerary: base.itinerary,
      }, current);
      if (hasMeaningfulItinerary(trip.itinerary)) {
        return { trip: mergeAnalyzedTrip(base, trip, fallback, Date.now(), input.currency) };
      }
    } catch (error) {
      if (isQuotaOrRateLimitError(error)) {
        return { error: 'AI 用量已達上限（quota / rate limit），已停止處理。可直接建立，或稍後再試。' };
      }
      if (Number((error as { status?: number })?.status) === 422) {
        return { error: '未能辨認旅遊行程。請填寫日期同目的地，或選擇直接建立。' };
      }
      if (state.tripUpdateModel === AUTOMATIC_ROUTE) {
        return { error: '自動分析已停止，未有建立旅程。請檢查連線及金鑰，或直接建立。' };
      }
      if (isExplicitModel(state.tripUpdateModel)) {
        return { error: '所選 AI 模型未能處理行程，未有轉用其他模型。可直接建立，或稍後再試。' };
      }
    }
    return {
      trip: mergeAnalyzedTrip(base, null, fallback, Date.now(), input.currency),
      notice: fallback.some(day => day.spots.length)
        ? '未能用 AI 安排行程。已建立旅程並加入本機景點建議，請核對。'
        : '未能用 AI 安排行程。已建立旅程，可稍後再安排行程。',
    };
  }
  return <NewTripWizard icon={<Compass size={24} />} onDismiss={onDismiss} onCreate={onCreate}
    currencies={SUPPORTED_CURRENCIES} initialCurrency={state.tripCurrency} manual={manual}
    planner={{ aiNotice: automaticNotice(state.tripUpdateModel), local: fallbackDestinationIdeas, search: fetchDestinationIdeas, plan }} />;
}
