// Official Maps Experience agent tools: a single allowlisted, stateless tool call.
// https://developers.google.com/maps/ai/maps-experience-agent-tools/resolution-api#use_the_resolution_api_with_mcp
const MCP_URL = 'https://mapstools.googleapis.com/mcp';
const PLACE_RESOURCE = /^places\/([A-Za-z0-9_-]{3,512})$/;
const MAX_REPLY_BYTES = 32_768;

function publicText(value, limit) {
  if (typeof value !== 'string' || /[\p{C}\p{Zl}\p{Zp}@]|https?:\/\//iu.test(value)) return null;
  const text = value.trim().replace(/\s+/gu, ' ');
  return text.length >= 2 && text.length <= limit ? text : null;
}

export function receiptPlaceQuery(input) {
  if (!input || Array.isArray(input) || typeof input !== 'object' ||
      Object.keys(input).length !== 2 || !Object.hasOwn(input, 'merchant') || !Object.hasOwn(input, 'locality')) return null;
  const merchant = publicText(input.merchant, 100);
  const locality = publicText(input.locality, 160);
  return merchant && locality ? `${merchant}, ${locality}` : null;
}

function toolEnvelope(text) {
  return JSON.parse(text);
}

async function readMcpReply(response, id) {
  const sse = (response.headers.get('content-type') || '').toLowerCase().startsWith('text/event-stream');
  if (!response.body) throw new Error('Empty Maps response');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let buffer = '', length = 0;
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (value) {
        length += value.byteLength;
        if (length > MAX_REPLY_BYTES) throw new Error('Maps response too large');
        buffer += decoder.decode(value, {stream:true});
      }
      if (done) buffer += decoder.decode();
      if (sse) {
        let match;
        while ((match = /\r?\n\r?\n/.exec(buffer))) {
          const data = buffer.slice(0, match.index).split(/\r?\n/).filter(line => line.startsWith('data:'))
            .map(line => line.slice(5).replace(/^ /, '')).join('\n');
          buffer = buffer.slice(match.index + match[0].length);
          if (!data) continue;
          const msg = toolEnvelope(data);
          if (msg?.id === id) return msg;
        }
      } else if (done) return toolEnvelope(buffer);
      if (done) throw new Error('Incomplete Maps response');
    }
  } finally { void reader.cancel().catch(() => {}); }
}

function resolveResult(result) {
  if (!result || result.isError === true) throw new Error('Maps tool failed');
  const structured = result.structuredContent ?? (
    Array.isArray(result.content) && result.content.length === 1 && result.content[0]?.type === 'text'
      && typeof result.content[0].text === 'string' ? toolEnvelope(result.content[0].text) : null
  );
  const item = structured?.results?.[0];
  const failure = (structured?.failedRequests ?? structured?.failed_requests)?.['0'];
  if (failure) {
    if (failure.code === 5 || failure.code === 'NOT_FOUND') return null;
    throw new Error('Maps item resolution failed');
  }
  if (!Array.isArray(structured?.results) || structured.results.length !== 1 || !item || typeof item !== 'object') {
    throw new Error('Invalid Maps result');
  }
  if (item.confidence !== 'HIGH') return null;
  const place = typeof item.entity?.place === 'string' ? PLACE_RESOURCE.exec(item.entity.place) : null;
  if (!place) throw new Error('Invalid Maps place ID');
  return place[1];
}

async function callMapsTool(apiKey, name, args, fetchImpl) {
  const id = 1;
  const response = await fetchImpl(MCP_URL, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { 'X-Goog-Api-Key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call',
      params: { name, arguments: args } }),
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw Object.assign(new Error('Maps upstream request failed'), { status: response.status });
  }
  const message = await readMcpReply(response, id);
  if (message?.jsonrpc !== '2.0' || message.id !== id || message.error) throw new Error('Invalid Maps MCP envelope');
  return message.result;
}


export async function resolveReceiptPlace(apiKey, query, fetchImpl = fetch) {
  return resolveResult(await callMapsTool(apiKey, 'resolve_names', {queries:[{text:query}]}, fetchImpl));
}

const DAY = 86400_000;
export function itineraryRouteQuery(body, now = Date.now()) {
  if (!body || Array.isArray(body) || typeof body !== 'object' ||
      Object.keys(body).some(key => !['origin','destination','departureTime'].includes(key))) return null;
  const origin = publicText(body.origin, 200);
  const destination = publicText(body.destination, 200);
  if (!origin || !destination || origin.toLowerCase() === destination.toLowerCase()) return null;
  let departureTime;
  if (Object.hasOwn(body, 'departureTime')) {
    if (typeof body.departureTime !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(body.departureTime)) return null;
    const instant = Date.parse(body.departureTime);
    if (!Number.isFinite(instant) || instant <= now || instant > now + 364*DAY || new Date(instant).toISOString() !== body.departureTime) return null;
    departureTime = body.departureTime;
  }
  return {origin,destination,departureTime,hasTransitWindow: !departureTime || Date.parse(departureTime) <= now + 99*DAY};
}

function mapsRouteAttribution(value) {
  try {
    if (typeof value !== 'string' || value.length > 2048) return null;
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      (['maps.google.com','maps.app.goo.gl'].includes(url.hostname) ||
        url.hostname === 'www.google.com' && /^\/maps(?:\/|$)/.test(url.pathname)) ? url.href : null;
  } catch { return null; }
}

export async function computeItineraryRoute(apiKey, route, mode, fetchImpl = fetch) {
  const result = await callMapsTool(apiKey, 'compute_routes', {
    origin:{address:route.origin}, destination:{address:route.destination},
    travel_mode:mode, compute_alternative_routes:true,
    ...(route.departureTime ? {departure_time:route.departureTime} : {}),
  }, fetchImpl);
  if (!result || result.isError === true) throw new Error('Maps route unavailable');
  const structured = result.structuredContent ?? (
    Array.isArray(result.content) && result.content.length === 1 &&
      result.content[0]?.type === 'text' && typeof result.content[0].text === 'string'
      ? toolEnvelope(result.content[0].text) : null
  );
  if (!Array.isArray(structured?.routes)) throw new Error('Invalid Maps routes');
  let shortest = null, best = Infinity;
  for (const item of structured.routes) {
    const duration = item?.duration;
    if (typeof duration !== 'string' || !/^\d{1,7}(?:\.\d{1,9})?s$/.test(duration)) continue;
    const seconds = Number(duration.slice(0,-1));
    if (seconds <= 604800 && seconds < best) {
      best = seconds;
      shortest = {seconds:Math.ceil(seconds),sourceUrl:mapsRouteAttribution(item.attribution?.url)};
    }
  }
  return shortest;
}
