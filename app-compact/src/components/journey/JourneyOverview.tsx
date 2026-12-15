import { CalendarDays, Plane, BedDouble, ListChecks, ArrowUpRight, MapPin, Plus, ArrowRight, UsersRound } from 'lucide-react';
import { activeTrip } from '../../domain/trip/normalize';
import { getItinerary, getPersons, getScheduleSpots, itineraryMapUrl, todayForReceipts } from '../../lib/domain';
import type { AppState, TabId } from '../../lib/types';
import { isMapStop } from '../../lib/journeyTools';
import { DayRail } from './DayRail';
import { JourneyCover } from './JourneyCover';
import type { PlannerView } from './JourneyPlanner';

export function JourneyOverview({ state, onTab, onPlanner, onManual, selectedDate, onSelectDate }: {
  selectedDate?: string; onSelectDate: (date: string) => void;
  state: AppState; onTab: (tab: TabId) => void; onPlanner?: (view: PlannerView) => void; onManual: () => void;
}) {
  const trip = activeTrip(state);
  const days = getItinerary(state);
  const today = todayForReceipts(state, days);
  const day = days.find(d => d.date === selectedDate) || days.find(d => d.date === today) || days[0];
  const spots = day ? getScheduleSpots(state, day, []) : [];
  const start = Date.parse(`${trip.startDate}T12:00:00Z`);
  const current = Date.parse(`${today}T12:00:00Z`);
  const sameYear = /^\d{4}-/.test(trip.startDate) && trip.endDate?.startsWith(trip.startDate.slice(0, 5));
  const until = Math.ceil((start - current) / 86400000);
  const status = until > 0 ? `${until} 日後出發` : today > trip.endDate ? '旅程回顧' : '旅程進行中';
  const open = (view: PlannerView) => { if (onPlanner) onPlanner(view); else onTab('timeline'); };
  return <section className="journey-overview" aria-label="旅程與下一站">
    <div className="journey-hero-heading">
      <h2>{trip.name || '下一趟旅程'}</h2>
      <span className="journey-departure">{status}</span>
      <p>
        <span><CalendarDays size={15} aria-hidden="true" /><time dateTime={trip.startDate}>{trip.startDate}</time> 至 <time dateTime={trip.endDate}>{sameYear ? trip.endDate.slice(5) : trip.endDate}</time></span>
        {days.length > 0 && <span className="journey-duration">{days.length} 日</span>}
        <span><UsersRound size={15} aria-hidden="true" />{getPersons(state).length} 位同行</span>
      </p>
    </div>
    <JourneyCover trip={trip} />
    <div className="journey-quick-links" aria-label="旅程工具">
      {([{ id: 'schedule', label: '每日行程', icon: CalendarDays }, { id: 'flights', label: '航班', icon: Plane }, { id: 'stays', label: '住宿', icon: BedDouble }, { id: 'checklist', label: '清單', icon: ListChecks }] as const).map(item =>
        <button key={item.id} type="button" onClick={() => open(item.id)}><item.icon size={20} /><span>{item.label}</span><ArrowUpRight size={14} /></button>)}
    </div>
    {days.length ? <>
      <DayRail days={days} selected={day?.date || ''} onSelect={onSelectDate} />
      <div className="journey-next-head"><div><p>第 {day?.day} 天 · {day?.date}</p><h3>{day?.region || '沿途安排'}</h3></div><button type="button" className="journey-text-action" onClick={() => open('schedule')}>完整行程 <ArrowRight size={16} /></button></div>
      <ol className="journey-next-stops">
        {spots.slice(0, 3).map((spot, i) => <li key={spot.id || `${spot.name}-${i}`}><time>{spot.time || '待定'}</time><span className="journey-stop-dot" /><div><strong>{spot.name}</strong>{spot.note && <p>{spot.note}</p>}</div>{isMapStop(spot) && <a href={itineraryMapUrl(spot, day)} target="_blank" rel="noopener noreferrer" aria-label={`在地圖查看 ${spot.name}`}><MapPin size={18} /></a>}</li>)}
        {!spots.length && <li className="journey-empty-inline"><p>今日未有行程。</p><button type="button" className="secondary" onClick={() => open('schedule')}>安排行程</button></li>}
      </ol>
    </> : <div className="journey-empty"><h3>把想去的地方，排成一段旅程</h3><p>匯入行程或新增第一站。</p><button type="button" className="primary" onClick={() => onTab('settings')}>設定旅程</button></div>}
    <div className="journey-capture-strip"><div><strong>沿途花費，隨手記低</strong></div><button type="button" className="primary" onClick={onManual}><Plus size={18} /> 記一筆</button></div>
  </section>;
}
