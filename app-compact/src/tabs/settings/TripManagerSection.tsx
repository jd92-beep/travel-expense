import { MapPin } from 'lucide-react';
import { insertTrip, switchTrip } from '../../../../contracts/trip-selection';
import { discardLocalTrip } from '../../../../contracts/trip-lifecycle';
import { editTrip } from '../../../../contracts/trip-management';
import { TripManager } from '../../../../contracts/ui/TripManager';
import { AccordionCard } from '../../components/AccordionCard';
import { createTripProfile, migrateAppState, normalizeTripIntelligence } from '../../domain/trip/normalize';
import { canonicalizeItineraryRange } from '../../domain/trip/itineraryContract';
import { DEFAULT_STATE } from '../../lib/constants';
import { SUPPORTED_CURRENCIES } from '../../lib/currency';
import { getItinerary } from '../../lib/domain';
import type { TripDraft, TripProfile } from '../../lib/types';
import type { SettingsContext } from './shared';

export function TripManagerSection({ ctx, scope, openTripDraft }: {
  ctx: SettingsContext; scope: string; openTripDraft: (draft: TripDraft) => void;
}) {
  const { state, setState, updateState, setStatus, currentTrip, trips } = ctx;
  const itinerary = getItinerary(state);
  return (
    <AccordionCard id="settings-trip" eyebrow="旅程" title="旅程管理器" defaultOpen={false}
      meta={<span className="pill">{trips.length} 個旅程</span>}>
      <TripManager state={state} scope={scope} trips={trips} current={currentTrip} currencies={SUPPORTED_CURRENCIES}
        select={id => {
          const patch = switchTrip({ ...state, trips }, id);
          if (patch) updateState(patch);
        }}
        create={data => {
          const trip = createTripProfile(data);
          setState(prev => migrateAppState({ ...prev, ...insertTrip(prev, trip) }));
          setStatus('已建立並切換到新旅程：' + trip.name);
        }}
        edit={change => setState(prev => {
          const next = editTrip(prev, change, (trip: TripProfile, currency, datesChanged) => ({
            ...trip,
            intelligence: normalizeTripIntelligence({
              ...trip.intelligence, primaryCurrency: currency, source: 'manual', updatedAt: trip.updatedAt,
            }, trip.destinationSummary, currency, trip.intelligence?.timezone || trip.timezones?.[0]),
            itinerary: datesChanged ? canonicalizeItineraryRange({
              tripId: trip.id, startDate: trip.startDate, endDate: trip.endDate, itinerary: trip.itinerary,
              fallbackCurrency: currency, fallbackRegion: trip.destinationSummary, fallbackTimezone: trip.timezones?.[0],
            }).itinerary : trip.itinerary,
          }));
          return next === prev ? prev : migrateAppState(next);
        })}
        discard={(impact, typed) => setState(prev => discardLocalTrip(prev, impact, typed, DEFAULT_STATE.persons))}
        itinerary={itinerary.length > 0 && <div className="settings-trip-itinerary-quick">
          <p>{itinerary.length} 日 · {itinerary.reduce((sum, day) => sum + (day.spots?.length || 0), 0)} 景點</p>
          <button type="button" className="secondary" onClick={() => openTripDraft({
            trip: { ...currentTrip, itinerary },
            summary: '目前行程：' + currentTrip.name + '，共 ' + itinerary.length + ' 日',
            warnings: [], changes: [],
          })}><MapPin size={16} /> 查看 / 編輯行程詳情</button>
        </div>}
      />
      <details className="settings-stats-panel" style={{ marginTop: '0.75rem' }}>
        <summary style={{ cursor: 'pointer', fontWeight: 700, fontSize: '0.95rem' }}>統計口徑</summary>
        <div className="settings-trip-panel settings-trip-panel--compact" style={{ marginTop: '0.5rem' }}>
        <label className="check-row">
          <input type="checkbox" checked={state.statsIncludeTransportLodging} onChange={(e) => updateState({ statsIncludeTransportLodging: e.target.checked })} />
          反轉首頁統計：總消費排除機票/住宿，今日/日均包括全部
        </label>
        <label className="check-row">
          <input type="checkbox" checked={state.top10IncludeBigItems} onChange={(e) => updateState({ top10IncludeBigItems: e.target.checked })} />
          TOP 10 包括機票/住宿/大型交通
        </label>
        </div>
      </details>
    </AccordionCard>
  );
}
