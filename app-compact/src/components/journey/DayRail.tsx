import { motion, useReducedMotion } from 'motion/react';
import planeMarker from '../../assets/journey/pocket-flight.webp';
import railMarker from '../../assets/journey/pocket-station.webp';
import outingMarker from '../../assets/journey/pocket-car.webp';
import bagMarker from '../../assets/journey/pocket-case.webp';
import planeGif from '../../assets/journey/motion/pocket-flight.gif';
import railGif from '../../assets/journey/motion/pocket-station.gif';
import outingGif from '../../assets/journey/motion/pocket-car.gif';
import bagGif from '../../assets/journey/motion/pocket-case.gif';
import { useTripTheme } from '../../theme/tripTheme';
import { CategoryGlyph } from '../VisualIcon';
import { useEffect, useRef, useId } from 'react';
import { isFlightSpot } from '../../lib/plannerLayout';
import type { ItineraryDay } from '../../lib/types';

const markers = {
  flight: { still: planeMarker, gif: planeGif },
  shopping: { still: bagMarker, gif: bagGif },
  transport: { still: railMarker, gif: railGif },
  outing: { still: outingMarker, gif: outingGif },
};

const weekday = new Intl.DateTimeFormat('zh-HK', { weekday: 'short' });

export function DayRail({ days, selected, onSelect, pocket = false }: {
  pocket?: boolean; days: ItineraryDay[]; selected: string; onSelect: (date: string) => void;
}) {
  const markerId = useId();
  const reduced = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const rail = ref.current;
    const item = rail?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!rail || !item) return;
    // Scroll the date rail only. scrollIntoView also moves the whole page on mobile.
    if (rail.scrollHeight > rail.clientHeight + 1) {
      rail.scrollTo({ top: item.offsetTop - (rail.clientHeight - item.clientHeight) / 2, behavior: 'instant' });
      return;
    }
    rail.scrollTo({ left: item.offsetLeft - (rail.clientWidth - item.clientWidth) / 2,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }, [selected]);
  return <div className="journey-day-rail" ref={ref} role="group" aria-label="選擇行程日子">
    {days.map(day => <DayButton key={day.date} day={day} selected={selected === day.date} onSelect={onSelect}
      pocket={pocket} reduced={!!reduced} markerId={markerId} />)}
  </div>;
}

export function DayButton({ day, selected, onSelect, pocket, reduced, markerId }: {
  day: ItineraryDay; selected: boolean; onSelect: (date: string) => void; pocket: boolean; reduced: boolean; markerId: string;
}) {
  const date = new Date(`${day.date}T12:00:00`);
  const flight = selected && day.spots.some(isFlightSpot);
  const { animateArt } = useTripTheme();
  const illustration = selected && pocket && (
    flight ? markers.flight
    : day.spots.some(spot => spot.type === 'shopping') ? markers.shopping
    : day.spots.some(spot => spot.type === 'transport') ? markers.transport : markers.outing
  );
  const valid = !Number.isNaN(date.getTime());
  return <button type="button" className="journey-day" aria-pressed={selected}
    aria-label={`Day ${day.day} · ${day.date} · ${day.region}`} onClick={() => onSelect(day.date)}>
    <span className="planner-day-dot" aria-hidden="true" />
    {selected && <motion.span className="planner-day-marker" layoutId={markerId} transition={{ duration: reduced ? 0 : .24, ease: [.16, 1, .3, 1] }} aria-hidden="true">{illustration ? <img src={animateArt ? illustration.gif : illustration.still} alt="" /> : <CategoryGlyph category={flight ? 'flight' : day.spots[0]?.type} size={19} />}</motion.span>}
    <span>{valid ? weekday.format(date) : `Day ${day.day}`}</span>
    <strong>{valid ? date.getDate() : day.day}</strong>
    <small>{valid ? `${date.getMonth() + 1}月` : day.date}</small>
    <span className="journey-day-region">{day.region || '待安排'}</span>
  </button>;
}
