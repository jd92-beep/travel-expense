// Public weather endpoints only. Coalesce in-flight requests, including StrictMode
// mounts and Dashboard/Weather callers. Never memoize a rejected request.
const pending = new Map<string, Promise<unknown>>();
const recent = new Map<string, { at: number; value: unknown }>();
export class WeatherRateLimit extends Error {
  constructor() { super('氣象服務已達查詢上限，請稍後再試。'); }
}

export async function weatherRequest<T>(url: string, options: { text?: boolean; force?: boolean; ttl?: number; cache?: boolean } = {}): Promise<T> {
  const key = `${options.cache === false ? 'ephemeral:' : ''}${options.text ? 'text' : 'json'}:${url}`;
  const inflight = pending.get(key);
  if (inflight) return inflight as Promise<T>;
  const cached = recent.get(key);
  if (options.cache !== false && !options.force && cached && Date.now() - cached.at < (options.ttl ?? 60_000)) return cached.value as T;
  const request = (async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      // The app owns expiry. In particular, precise device coordinates must not
      // create a browser disk cache entry or send unrelated cross-site cookies.
      const response = await fetch(url, { signal: controller.signal, cache: 'no-store', credentials: 'omit' });
      if (response.status === 429) throw new WeatherRateLimit();
      if (!response.ok) throw new Error(`氣象服務 HTTP ${response.status}`);
      const value = options.text ? await response.text() : await response.json();
      if (options.cache !== false) {
        if (recent.size >= 100) recent.delete(recent.keys().next().value!);
        recent.set(key, { at: Date.now(), value });
      }
      return value;
    } finally {
      clearTimeout(timeout);
      pending.delete(key);
    }
  })();
  pending.set(key, request);
  return request as Promise<T>;
}

/** A cancelled itinerary or a rate limit must not fan out more requests. In-flight
 * requests can be shared by other views, so stop scheduling rather than aborting them. */
export async function weatherBatch<T>(items: T[], work: (item: T, index: number) => Promise<void>, active = () => true) {
  let next = 0, limited = false;
  async function run() {
    while (active() && !limited && next < items.length) {
      const index = next++;
      try { await work(items[index], index); }
      catch (error) {
        // One unreachable city should not prevent unrelated cities from loading.
        if (error instanceof WeatherRateLimit) limited = true;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, items.length) }, run));
  return { limited };
}
