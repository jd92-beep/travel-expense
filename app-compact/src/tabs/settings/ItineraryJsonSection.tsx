import { Download, Upload } from 'lucide-react';
import { useRef } from 'react';
import { AccordionCard } from '../../components/AccordionCard';
import { MAX_BACKUP_BYTES } from '../../../../contracts/portable-data';
import { reviewKey, reviewBlock } from '../../../../contracts/trip-review';
import {
  redactedError,
} from '../../lib/credentialBroker';
import { activeTrip, normalizeItinerary } from '../../domain/trip/normalize';
import { applyItineraryEdit, bakeItineraryOverrides, downloadJson, getItinerary, validateItinerary } from '../../lib/domain';
import { type SettingsContext } from './shared';

export function ItineraryJsonSection({ ctx }: { ctx: SettingsContext }) {
  const { state, setState, setStatus, currentTrip, isTripCurrent } = ctx;
  const readOnly = !currentTrip.id || !!reviewBlock(state, currentTrip);
  const itineraryInput = useRef<HTMLInputElement | null>(null);

  async function importItinerary(file?: File) {
    if (!file || readOnly) return;
    try {
      if (file.size > MAX_BACKUP_BYTES) throw new Error('檔案超過 32 MB，請分拆行程。');
      let parsed: unknown;
      try { parsed = JSON.parse(await file.text()); } catch { throw new Error('檔案唔係有效 JSON。'); }
      if (!isTripCurrent()) throw new Error('旅程已改變，請重新選擇檔案。');
      const result = validateItinerary(parsed);
      if (!result.ok) throw new Error(result.error);
      const itinerary = normalizeItinerary(result.itinerary, currentTrip.id, state.tripCurrency);
      const start = itinerary[0].date;
      const end = itinerary[itinerary.length - 1].date;
      if (!window.confirm('用 ' + start + ' 至 ' + end + ' 嘅行程取代「' + currentTrip.name + '」現有安排？')) return;
      setState(prev => {
        const trip = activeTrip(prev);
        if (reviewKey(prev, trip) !== reviewKey(state, currentTrip) || reviewBlock(prev, trip)) return prev;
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
        <button className="secondary" type="button" onClick={() => downloadJson(`${state.tripName || 'trip'}-itinerary.json`, bakeItineraryOverrides(state) || getItinerary(state))}><Download size={18} /> 匯出行程</button>
        <button className="secondary" type="button" disabled={readOnly} onClick={() => itineraryInput.current?.click()}><Upload size={18} /> 匯入行程</button>
      </div>
    </AccordionCard>
    </>
  );
}
