import { Download, RotateCcw, Upload } from 'lucide-react';
import { useRef } from 'react';
import { AccordionCard } from '../../components/AccordionCard';
import { ITINERARY } from '../../lib/constants';
import {
  redactedError,
} from '../../lib/credentialBroker';
import { activeTrip, normalizeItinerary } from '../../domain/trip/normalize';
import { applyItineraryEdit, downloadJson, getItinerary, validateItinerary } from '../../lib/domain';
import { tripReviewScope } from './tripReview';
import { type SettingsContext } from './shared';

export function ItineraryJsonSection({ ctx }: { ctx: SettingsContext }) {
  const { state, updateState, setState, setStatus, currentTrip, isTripCurrent } = ctx;
  const readOnly = !currentTrip.id || currentTrip.sharing?.role === 'viewer';
  const itineraryInput = useRef<HTMLInputElement | null>(null);

  async function importItinerary(file?: File) {
    if (!file || readOnly) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!isTripCurrent()) throw new Error('旅程已改變，請重新選擇檔案。');
      const result = validateItinerary(parsed);
      if (!result.ok) throw new Error(result.error);
      const itinerary = normalizeItinerary(result.itinerary, currentTrip.id, state.tripCurrency);
      const start = itinerary[0].date;
      const end = itinerary[itinerary.length - 1].date;
      if (!window.confirm('用 ' + start + ' 至 ' + end + ' 嘅行程取代「' + currentTrip.name + '」現有安排？')) return;
      setState(prev => {
        const trip = activeTrip(prev);
        if (tripReviewScope(trip) !== tripReviewScope(currentTrip) || trip.sharing?.role === 'viewer') return prev;
        const edited = applyItineraryEdit(prev, itinerary);
        return {
          ...edited,
          trips: edited.trips?.map(item => item.id === trip.id ? { ...item, startDate: start, endDate: end } : item),
          itineraryOverrides: {},
          tripDateRange: { start, end },
        };
      });
      setStatus(`已匯入 ${result.itinerary.length} 日行程`);
    } catch (error) {
      setStatus(`行程匯入失敗：${redactedError(error)}`);
    } finally {
      if (itineraryInput.current) itineraryInput.current.value = '';
    }
  }

  return (
    <>
    <AccordionCard id="settings-itinerary-json" title="行程 JSON" defaultOpen={false} meta={<span className="pill">{getItinerary(state).length} 日</span>}>
      <input ref={itineraryInput} hidden type="file" accept="application/json,.json" onChange={(e) => importItinerary(e.target.files?.[0])} />
      <div className="action-row wrap">
        <button className="secondary" type="button" onClick={() => downloadJson(`${state.tripName || 'trip'}-itinerary.json`, getItinerary(state))}><Download size={18} /> 匯出行程</button>
        <button className="secondary" type="button" disabled={readOnly} onClick={() => itineraryInput.current?.click()}><Upload size={18} /> 匯入行程</button>
        <button className="danger" type="button" disabled={readOnly} onClick={() => updateState({ customItinerary: null, itineraryOverrides: {}, tripDateRange: { start: ITINERARY[0].date, end: ITINERARY[ITINERARY.length - 1].date } })}><RotateCcw size={18} /> 還原預設</button>
      </div>
    </AccordionCard>
    </>
  );
}
