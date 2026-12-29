import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { FIT, MAX_ZOOM, movePhoto, photoFrame, readFromTop, type Point, type Size } from '../receipt-view';

function gesture(points: Map<number, Point>) {
  const [a, b] = points.values();
  if (!b) return { centre: a, span: 0 };
  return {
    centre: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    span: Math.hypot(a.x - b.x, a.y - b.y),
  };
}

function relativePoint(event: PointerEvent<HTMLDivElement>) {
  const rect = event.currentTarget.getBoundingClientRect();
  return { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 };
}

type Tap = Point & { time: number };
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

// Pointer capture is confined to the photo surface. The rest of the app
// keeps browser scrolling and accessibility gestures, including page zoom.
export function usePhotoGestures(image: Size | null) {
  const surface = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, Point>()).current;
  const start = useRef<Tap | null>(null);
  const lastTap = useRef<Tap | null>(null);
  const [viewport, setViewport] = useState<Size | null>(null);
  const [view, setView] = useState(FIT);
  const box = image && viewport ? { image, viewport } : null;
  const frame = box ? photoFrame(box, view.turns) : null;

  useLayoutEffect(() => {
    const el = surface.current;
    if (!el) return;
    let width = 0;
    let height = 0;
    function measure() {
      if (!el || (width === el.clientWidth && height === el.clientHeight)) return;
      width = el.clientWidth;
      height = el.clientHeight;
      pointers.clear();
      start.current = lastTap.current = null;
      setViewport(width > 0 && height > 0 ? { width, height } : null);
      setView(current => ({ ...FIT, turns: current.turns }));
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [pointers, image]);

  const zoom = (ratio: number) => {
    if (box) setView(current => movePhoto(box, current, current.scale * ratio));
  };
  const rotate = () => setView(current => ({ ...FIT, turns: (current.turns + 1) % 4 }));
  const reset = () => setView(FIT);
  const fitWidth = () => { if (box) setView(readFromTop(box, view.turns)); };

  function onKeyDown(event: KeyboardEvent) {
    if (!box || event.metaKey || event.ctrlKey || event.altKey) return;
    const pan = (x: number, y: number) => setView(current => movePhoto(box, current, current.scale, { x: 0, y: 0 }, { x, y }));
    switch (event.key) {
      case '=': case '+': zoom(1.5); break;
      case '-': zoom(1 / 1.5); break;
      case 'r': case 'R': rotate(); break;
      case '0': reset(); break;
      case 'ArrowUp': pan(0, 72); break;
      case 'ArrowDown': pan(0, -72); break;
      case 'ArrowLeft': pan(72, 0); break;
      case 'ArrowRight': pan(-72, 0); break;
      case 'Home': pan(0, Infinity); break;
      case 'End': pan(0, -Infinity); break;
      default: return;
    }
    event.preventDefault();
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!box || event.button !== 0 || pointers.size >= 2) return;
    const point = relativePoint(event);
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, point);
    if (pointers.size === 1) start.current = { ...point, time: event.timeStamp };
    else start.current = lastTap.current = null;
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!box || !pointers.has(event.pointerId)) return;
    const before = gesture(pointers);
    const point = relativePoint(event);
    if (start.current && distance(start.current, point) > 10) start.current = lastTap.current = null;
    pointers.set(event.pointerId, point);
    const after = gesture(pointers);
    const ratio = before.span > 1 && after.span > 1 ? after.span / before.span : 1;
    setView(current => movePhoto(box, current, current.scale * ratio, before.centre, after.centre));
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    if (!pointers.delete(event.pointerId)) return;
    const initial = start.current;
    start.current = null;
    if (event.type !== 'pointerup' || !box || !initial || event.timeStamp - initial.time > 350) {
      lastTap.current = null;
      return;
    }
    const point = relativePoint(event);
    if (distance(point, initial) > 10) return;
    const recent = lastTap.current;
    if (recent && event.timeStamp - recent.time < 320 && distance(recent, point) < 32) {
      lastTap.current = null;
      setView(current => movePhoto(box, current, current.scale > 1 ? 1 : 2.5, point));
    } else lastTap.current = { ...point, time: event.timeStamp };
  }

  return {
    surface, view, frame, zoom, rotate, reset, fitWidth, onKeyDown,
    canReadWidth: !!box && !!frame && frame.width < box.viewport.width - 0.5 && box.viewport.width / frame.width <= MAX_ZOOM,
    handlers: { onPointerDown, onPointerMove, onPointerUp: finish, onPointerCancel: finish, onLostPointerCapture: finish },
  };
}
