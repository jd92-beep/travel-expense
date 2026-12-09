import { useLayoutEffect, useRef, type ReactNode } from 'react';
import type { ScheduleCursor } from '../../lib/plannerLayout';

function paintProgress(rail: HTMLDivElement, offsets: number[], cursor: ScheduleCursor | null) {
  if (!cursor?.started || !offsets.length) return;
  const { first, from, to, fraction } = cursor;
  if (first >= offsets.length || from >= offsets.length || to >= offsets.length) return;
  const start = offsets[first];
  const position = offsets[from] + (offsets[to] - offsets[from]) * fraction;
  rail.style.setProperty('--rail-start', start + 'px');
  rail.style.setProperty('--rail-distance', Math.max(0, position - start) + 'px');
}

export function ScheduleRail({ children, cursor, label, isToday, isOutsideTrip, stops }: {
  children: ReactNode; cursor: ScheduleCursor | null; label: string; isToday: boolean; isOutsideTrip: boolean; stops: readonly unknown[];
}) {
  const root = useRef<HTMLDivElement>(null);
  const cursorRef = useRef(cursor);
  const offsets = useRef<number[]>([]);
  useLayoutEffect(() => {
    cursorRef.current = cursor;
    if (root.current) paintProgress(root.current, offsets.current, cursor);
  }, [cursor]);

  useLayoutEffect(() => {
    const rail = root.current;
    if (!rail) return;
    const rows = [...rail.querySelectorAll<HTMLElement>('.planner-stop-group')];
    const nodes = rows.map(row => row.querySelector<HTMLElement>('.schedule-stop-node'));
    if (!nodes[0] || nodes.some(node => !node)) return;
    function measure() {
      if (!rail || !nodes[0]) return;
      const bounds = rail.getBoundingClientRect();
      const first = nodes[0].getBoundingClientRect();
      const left = first.left + first.width / 2 - bounds.left - rail.clientLeft;
      // A travel band sits before the destination article, so group.offsetTop is not its node.
      const centers = nodes.map(node => {
        const box = node!.getBoundingClientRect();
        return box.top + box.height / 2 - bounds.top - rail.clientTop;
      });
      offsets.current = centers;
      rail.style.setProperty('--rail-left', left + 'px');
      rail.style.setProperty('--axis-start', centers[0] + 'px');
      rail.style.setProperty('--axis-height', (centers[centers.length - 1] - centers[0]) + 'px');
      paintProgress(rail, centers, cursorRef.current);
    }
    measure();
    const observer = new ResizeObserver(measure);
    rows.forEach(row => observer.observe(row));
    observer.observe(rail);
    const theme = new MutationObserver(measure);
    theme.observe(document.documentElement,{attributes:true,attributeFilter:['data-app-theme','data-app-style','data-color-scheme']});
    return () => { observer.disconnect(); theme.disconnect(); };
  }, [stops]);
  return <div ref={root} className={`timeline-rail${isToday ? ' is-today' : ''}${isOutsideTrip ? ' is-outside-trip' : ''}`}>
    <div className="schedule-spectrum" aria-hidden="true" />
    {cursor?.started && <div className="schedule-elapsed" aria-hidden="true" />}
    {cursor?.live && <span className="schedule-clock-dot" role="img" aria-label={`當地時間 ${label} · 預定行程進度`} title={`當地時間 ${label} · 預定行程進度`}>
      <span key={cursor.from} className="schedule-clock-ripple" aria-hidden="true" />
    </span>}
    {children}
  </div>;
}
