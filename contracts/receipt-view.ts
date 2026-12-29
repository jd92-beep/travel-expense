// Old captures included bare Base64, duplicated data prefixes and line wraps.
// Never resolve an untrusted string against the current page: on HTTPS that
// turned arbitrary relative paths into authenticated same-origin requests.
function photoSource(value: unknown): string {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!raw || raw.length > 5_000_000) return '';
  if (/^https:\/\//i.test(raw)) {
    if (raw.length > 16_384 || /[\\\u0000-\u001F\u007F]/.test(raw)) return '';
    try {
      const url = new URL(raw);
      return url.hostname && !url.username && !url.password ? url.href : '';
    } catch { return ''; }
  }

  const clean = raw.replace(/\s/g, '').replace(/^(?:data:image\/(?:png|jpe?g|webp|gif);base64,)+data:image\//i, 'data:image/');
  if (/^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/]+={0,2}$/i.test(clean)) return clean;
  if (/^[a-z0-9+/]{30,}={0,2}$/i.test(clean) && !/^(?:\/\/|http)/i.test(clean)) return 'data:image/jpeg;base64,' + clean;
  return '';
}

export function safePhotoUrl(value: unknown, fallback = '') {
  return photoSource(value) || photoSource(fallback);
}

export type Size = { width: number; height: number };
export type Point = { x: number; y: number };
export type PhotoTransform = Point & { turns: number; scale: number };
export const FIT: PhotoTransform = { turns: 0, scale: 1, x: 0, y: 0 };
export const MAX_ZOOM = 8;
export type PhotoBox = { viewport: Size; image: Size };

// Offsets and gesture anchors are in CSS pixels relative to the viewport
// centre, after rotation. The user can reach every edge without losing the
// paper outside the viewport, even with very tall scans or a turned phone.
export function photoFrame({ viewport, image }: PhotoBox, turns: number) {
  const sideways = turns % 2 !== 0;
  const width = sideways ? image.height : image.width;
  const height = sideways ? image.width : image.height;
  const fit = Math.min(viewport.width / width, viewport.height / height);
  return { width: width * fit, height: height * fit, ratio: fit };
}

function clamp(value: number, limit: number) {
  return limit <= 0 ? 0 : Math.min(limit, Math.max(-limit, value));
}

export function movePhoto(box: PhotoBox, previous: PhotoTransform, zoom: number,
  from: Point = { x: 0, y: 0 }, to: Point = from): PhotoTransform {
  const frame = photoFrame(box, previous.turns);
  const scale = Math.max(1, Math.min(zoom, MAX_ZOOM));
  const ratio = scale / previous.scale;
  return {
    turns: previous.turns, scale,
    x: clamp((previous.x - from.x) * ratio + to.x, (frame.width * scale - box.viewport.width) / 2),
    y: clamp((previous.y - from.y) * ratio + to.y, (frame.height * scale - box.viewport.height) / 2),
  };
}

export function readFromTop(box: PhotoBox, turns: number) {
  const frame = photoFrame(box, turns);
  // Begin at the merchant, not halfway down a long roll.
  return movePhoto(box, { ...FIT, turns }, box.viewport.width / frame.width,
    { x: 0, y: 0 }, { x: 0, y: frame.height * MAX_ZOOM });
}
