import { reviewBlock, reviewKey } from '../../../../contracts/trip-review';
import { Plane, RotateCcw, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { AccordionCard } from '../../components/AccordionCard';
import { hasUsefulTripItinerary, parseTripParagraph } from '../../lib/ai';
import { DEFAULT_TRIP_UPDATE_MODEL_ID } from '../../lib/constants';
import { activeTrip } from '../../domain/trip/normalize';
import { applyItineraryEdit, bakeItineraryOverrides } from '../../lib/domain';
import {
  redactedError,
} from '../../lib/credentialBroker';
import {
  pushTripPage,
} from '../../lib/notion';
import type { TripDraft, TripProfile } from '../../lib/types';
import { currenciesForTrip, type SettingsContext } from './shared';
import { tripDraftPreviewStats } from './tripReview';
import { aiModelLabel } from './aiModels';

export function TripUpdateSection({ ctx, tripDraft, setTripDraft, setTripDraftModalOpen, applyTripDraft, requireNotionMirror }: { ctx: SettingsContext; tripDraft: TripDraft | null; setTripDraft: (draft: TripDraft | null) => void; setTripDraftModalOpen: (open: boolean) => void; applyTripDraft: (draft: TripDraft, linkedPage?: string) => void; requireNotionMirror: (label: string) => boolean }) {
  const { state, setState, busy, setStatus, run, currentTrip, isTripCurrent } = ctx;
  const block = reviewBlock(state, currentTrip);
  const readOnly = !!block;
  const currenciesForTripLocal = (trip: Partial<TripProfile> | undefined) => currenciesForTrip(state, trip);
  const [tripParagraph, setTripParagraph] = useState('');
  const tripUpdateModelId = state.tripUpdateModel || DEFAULT_TRIP_UPDATE_MODEL_ID;
  const tripUpdateModelName = aiModelLabel(tripUpdateModelId);
  const tripPreviewStats = tripDraft ? tripDraftPreviewStats(tripDraft) : null;

  return (
    <>
    <AccordionCard id="settings-trip-update" eyebrow="AI" title="AI 行程更新" icon={<Sparkles />} defaultOpen={false}>
      <p className="muted">貼上行程或預訂，由 {tripUpdateModelName} 整理。確認後先更新，固定清單不變。</p>
      {block && <p className="muted">{block}</p>}
      <textarea
        aria-label="行程及預訂原文"
        readOnly={readOnly || !!busy}
        rows={4}
        value={tripParagraph}
        onChange={(e) => { setTripParagraph(e.target.value); if (tripDraft) setTripDraft(null); }}
        placeholder={`例：7 月 10 日抵達首爾，住弘大。翌日去景福宮。`}
      />
      <div className="action-row wrap">
        <button
          className="primary"
          type="button"
          disabled={readOnly || !tripParagraph.trim() || !!busy}
          onClick={() => run('分析行程', async () => {
            try {
              setTripDraft(null);
              const baked = bakeItineraryOverrides(state);
              const source = baked ? { ...state, trips: (state.trips || [currentTrip]).map(t =>
                t.id === currentTrip.id ? { ...t, itinerary: baked } : t) } : state;
              const draft = await parseTripParagraph(tripParagraph, source, isTripCurrent);
              if (!isTripCurrent()) throw new Error('旅程已更新，請重新分析。');
              const hasSpots = hasUsefulTripItinerary(draft);
              if (!hasSpots) {
                const warningMsg = (draft && draft.warnings && draft.warnings.join(' | ')) || '';
                throw new Error(warningMsg || '未搵到行程，請補上日期同地點。');
              }
              const stats = tripDraftPreviewStats(draft);
              setTripDraft(draft);
              setTripDraftModalOpen(true);
              return `已分析：${draft.trip.name} · ${stats.dayCount} 日 · ${stats.spotCount} 景點 · ${stats.lodgingCount} 酒店 · ${stats.foodCount} 餐飲 · ${stats.transportCount} 交通 · ${stats.detailCount} 重要細節`;
            } catch (err) {
              // Keep the user's pasted paragraph intact — surface the error via run()'s
              // status handler instead of overwriting their input with a debug dump.
              throw new Error(redactedError(err));
            }
          })}
        >
          {busy === '分析行程' ? <RotateCcw size={18} className="spin" /> : <Plane size={18} />} 用已選模型分析
        </button>
        {tripDraft && <button className="secondary" type="button" disabled={!!busy} onClick={() => setTripDraftModalOpen(true)}>開啟確認視窗</button>}
        {tripDraft && <button className="secondary" type="button" disabled={!!busy} onClick={() => { setTripDraft(null); setTripDraftModalOpen(false); }}>清除 preview</button>}
      </div>
      <div style={{ marginTop: '0.75rem', paddingTop: '0.75rem', borderTop: '1px dashed rgba(0,0,0,.12)' }}>
        <p className="muted" style={{ margin: '0 0 0.4rem' }}>不可逆操作</p>
        <div className="action-row wrap">
          <button
            className="danger"
            type="button"
            disabled={!!busy || readOnly || !currentTrip.id}
            onClick={() => {
              if (!isTripCurrent() || !window.confirm('清空 AI 行程？其他設定會保留。')) return;
              setState(prev => {
                const active = activeTrip(prev);
                if (reviewBlock(prev, active) || reviewKey(prev, active) !== reviewKey(state, currentTrip)) return prev;
                return { ...applyItineraryEdit(prev, []), itineraryOverrides: {} };
              });
              setTripDraft(null);
              setTripDraftModalOpen(false);
              setStatus('已清空，可重新匯入或手動編輯。');
            }}
          >
            <RotateCcw size={18} /> 清除 AI 行程
          </button>
        </div>
      </div>
      {tripDraft && tripPreviewStats && (
        <div className="trip-preview">
          <div className="trip-preview-head">
            <div>
              <h3>{tripDraft.trip.name}</h3>
              <p className="muted">{tripDraft.summary}</p>
            </div>
            <span className="pill">Primary · {tripUpdateModelName} · {tripPreviewStats.sourceQuality}</span>
          </div>
          <div className="trip-preview-stats">
            <span><b>{tripPreviewStats.dayCount}</b><small>日程</small></span>
            <span><b>{tripPreviewStats.spotCount}</b><small>景點</small></span>
            <span><b>{tripPreviewStats.lodgingCount}</b><small>酒店</small></span>
            <span><b>{tripPreviewStats.foodCount}</b><small>餐飲</small></span>
            <span><b>{tripPreviewStats.transportCount}</b><small>交通</small></span>
            <span><b>{tripPreviewStats.detailCount}</b><small>重要細節</small></span>
          </div>
          <div className="mini-list">
            <span>{tripDraft.trip.startDate} → {tripDraft.trip.endDate}</span>
            <span>{tripDraft.trip.destinationSummary}</span>
            <span>{tripDraft.trip.itinerary.length} 日 · {currenciesForTripLocal(tripDraft.trip).join(', ')}</span>
            {!!tripPreviewStats.lodgingNames.length && <span>酒店：{tripPreviewStats.lodgingNames.join('、')}</span>}
            {!!tripPreviewStats.foodNames.length && <span>餐飲：{tripPreviewStats.foodNames.join('、')}</span>}
            <span>請逐日核對，確認前不會更新。</span>
          </div>
          <div className="trip-preview-days">
            {tripPreviewStats.days.map((day) => (
              <article key={day.key}>
                <header>
                  <strong>{day.title}</strong>
                  <span>{day.region || '未命名地區'}</span>
                </header>
                {day.highlight && <p>{day.highlight}</p>}
                {day.note && <p style={{ fontSize: '0.82em', opacity: 0.8, marginTop: 4 }}>💡 {day.note}</p>}
                {day.lodging && <small>酒店 · {day.lodging}</small>}
                <div>
                  {day.spots.map((spot) => <span key={`${day.key}-${spot.time}-${spot.name}`}>{spot.time ? `${spot.time} ` : ''}{spot.name}</span>)}
                </div>
              </article>
            ))}
          </div>
          <div className="action-row wrap">
            <button className="primary" type="button" disabled={!!busy} onClick={() => setTripDraftModalOpen(true)}>確認 / 編輯前檢查</button>
            <button className="secondary" type="button" disabled={!!busy || readOnly} onClick={() => {
              if (!isTripCurrent() || readOnly || !requireNotionMirror('建立 Notion Trip')) return;
              void run('建立 Notion Trip', async () => {
              const synced = await pushTripPage(state, tripDraft.trip);
              if (!isTripCurrent()) throw new Error('旅程已更新，未套用 Notion 結果。');
              applyTripDraft(tripDraft, synced.notionPageId);
              return `Notion trip note 已更新：${synced.name}`;
              });
            }}>套用並同步 Notion</button>
          </div>
        </div>
      )}
    </AccordionCard>
    </>
  );
}
