import { Compass } from 'lucide-react';
import { WelcomeGuide } from '../../../contracts/ui/WelcomeGuide';
import { createGuideProfile, type GuideResult } from '../../../contracts/trip-guide';
import { createTripProfile, normalizeItinerary } from '../domain/trip/normalize';
import { automaticNotice } from '../lib/modelPolicy';
import { parseNewTripParagraph } from '../lib/ai';
import { SUPPORTED_CURRENCIES } from '../lib/currency';
import type { AppState, TripProfile } from '../lib/types';
import { itineraryQuestions, tripPacking } from '../lib/journeyActivities';
import { aiChecklistItems } from '../lib/journeyTools';

export type WelcomeGuideResult = GuideResult<TripProfile>;

export function WelcomeGuidePopup({ state, authenticated, onSave, onDismiss }: {
  state: AppState; authenticated: boolean; onSave: (result: WelcomeGuideResult) => void; onDismiss: () => void;
}) {
  return <WelcomeGuide<TripProfile> icon={<Compass />} existing={!!state.trips?.length} authenticated={authenticated}
    aiNotice={automaticNotice(state.tripUpdateModel)} currencies={SUPPORTED_CURRENCIES} analyze={(text, current) => parseNewTripParagraph(text, state, current)}
    create={input => createGuideProfile(input, createTripProfile, normalizeItinerary)}
    describe={trip => <span>{trip.itinerary.filter(d => d.lodging?.name).length} 酒店 · AI 額外用品建議 {aiChecklistItems(tripPacking(trip.itinerary)).length} 項 · {itineraryQuestions(trip.itinerary).length} 道題目</span>}
    onSave={onSave} onDismiss={onDismiss} />;
}
