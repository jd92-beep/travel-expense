import { Compass } from 'lucide-react';
import { WelcomeGuide } from '../../../contracts/ui/WelcomeGuide';
import { createGuideProfile, type GuideResult } from '../../../contracts/trip-guide';
import { createTripProfile, normalizeItinerary } from '../domain/trip/normalize';
import { parseNewTripParagraph } from '../lib/ai';
import { SUPPORTED_CURRENCIES } from '../lib/currency';
import type { AppState, TripProfile } from '../lib/types';

export type WelcomeGuideResult = GuideResult<TripProfile>;

export function WelcomeGuidePopup({ state, authenticated, onSave, onDismiss }: {
  state: AppState; authenticated: boolean; onSave: (result: WelcomeGuideResult) => void; onDismiss: () => void;
}) {
  return <WelcomeGuide<TripProfile> icon={<Compass />} existing={!!state.trips?.length} authenticated={authenticated}
    currencies={SUPPORTED_CURRENCIES} weights analyze={(text, current) => parseNewTripParagraph(text, state, current)}
    create={input => createGuideProfile(input, createTripProfile, normalizeItinerary)}
    onSave={onSave} onDismiss={onDismiss} />;
}
