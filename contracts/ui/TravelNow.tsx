import { useId } from 'react';
import { useTripMinute } from './useTripDay';
import { zoneClock } from '../trip-clock';
import './travel-now.css';

const pad = (value: number) => String(value).padStart(2, '0');
function reading(zone: string, now = Date.now()) {
  const clock = zoneClock(zone, now);
  if (!clock) return null;
  const offset = Math.round((clock.wallMs - now) / 60_000);
  const hours = Math.floor(Math.abs(offset) / 60);
  const minutes = Math.abs(offset) % 60;
  return {
    day: clock.date,
    time: pad(Math.floor(clock.minutes / 60)) + ':' + pad(clock.minutes % 60),
    offset: 'UTC' + (offset < 0 ? '−' : '+') + hours + (minutes ? ':' + pad(minutes) : ''),
  };
}

// Draft date/time never follows the clock automatically while the user edits.
export function TravelNow({ zone, onChoose }: { zone: string; onChoose: (day: string, time: string) => void }) {
  const stampId = useId();
  const clock = reading(zone, useTripMinute());
  if (!clock) return null;
  return <div className="travel-now">
    <span id={stampId}><small>旅程時間 · {clock.offset}</small>
      <time dateTime={clock.day + 'T' + clock.time}>{clock.day.slice(5).replace('-', '/')} {clock.time}</time>
    </span>
    <button type="button" aria-describedby={stampId} onClick={() => {
      const current = reading(zone);
      if (current) onChoose(current.day, current.time);
    }}>填入日期時間</button>
  </div>;
}
