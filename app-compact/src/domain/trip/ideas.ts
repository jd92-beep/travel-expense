import { currencyOfTrip } from '../../../../contracts/trip-currency';
import type { ItineraryDay, ItinerarySpot, TripProfile } from '../../lib/types';
import { normalizeItinerary, normalizeTripIntelligence } from './normalize';

export type DestinationIdea = {
  id: string;
  label: string;
  detail: string;
  source: 'online' | 'fallback';
};

function normalizeDestinationText(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/济/g, '濟')
    .replace(/韩国/g, '韓國');
}

function destinationLooksLikeKorea(value: string) {
  const dest = normalizeDestinationText(value);
  return /韓國|\bkorea\b|^kr$|濟州|jeju|seoul|首爾|busan|釜山/i.test(dest);
}

function stripSearchMarkup(value: unknown) {
  return String(value || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

export function fallbackDestinationIdeas(destination: string): DestinationIdea[] {
  const dest = normalizeDestinationText(destination);
  if (dest.includes('濟州') || dest.includes('jeju')) {
    return [
      {
        id: 'jeju-seongsan',
        label: '城山日出峰',
        detail: '濟州景點建議：城山日出峰睇日出，牛島踩單車/海岸線，漢拏山健行，萬丈窟熔岩洞，涉地可支海岸散步，東門市場食海鮮小食。',
        source: 'fallback',
      },
      {
        id: 'jeju-hallasan',
        label: '漢拏山 + 牛島',
        detail: '濟州自然路線：早上漢拏山或城山日出峰，中午牛島，下午涉地可支/海岸咖啡，晚上東門市場或黑豬肉晚餐。',
        source: 'fallback',
      },
      {
        id: 'jeju-waterfalls',
        label: '西歸浦瀑布線',
        detail: '濟州西歸浦路線：天地淵瀑布、正房瀑布、柱狀節理帶、Olle 小路，再加海邊 cafe 或橘子甜品。',
        source: 'fallback',
      },
    ];
  }

  if (dest.includes('名古屋') || dest.includes('nagoya')) {
    return [
      {
        id: 'nagoya-food',
        label: '名古屋城 + 大須',
        detail: '名古屋景點建議：名古屋城、大須觀音商店街、熱田神宮、榮町 Shopping，餐飲安排蓬萊軒鰻魚飯三食同矢場ton味噌豬扒。',
        source: 'fallback',
      },
    ];
  }

  return [];
}

export function uniqueDestinationIdeas(ideas: DestinationIdea[]) {
  const seen = new Set<string>();
  return ideas.filter((idea) => {
    const key = normalizeDestinationText(idea.label);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const JEJU_FALLBACK_SPOTS: Array<ItinerarySpot & { region: string; city: string; country: string }> = [
  { time: '09:00', name: '城山日出峰', type: 'sightseeing', region: '濟州東部', city: 'Jeju', country: 'South Korea', timezone: 'Asia/Seoul', lat: 33.4580, lon: 126.9425, note: '日出火山口與海岸步道' },
  { time: '12:00', name: '牛島', type: 'localtour', region: '濟州東部', city: 'Jeju', country: 'South Korea', timezone: 'Asia/Seoul', lat: 33.5066, lon: 126.9534, note: '海岸線、單車與花生雪糕' },
  { time: '16:00', name: '涉地可支', type: 'sightseeing', region: '濟州東部', city: 'Seogwipo', country: 'South Korea', timezone: 'Asia/Seoul', lat: 33.4242, lon: 126.9306, note: '海崖散步與咖啡' },
  { time: '09:30', name: '漢拏山', type: 'sightseeing', region: '濟州中部', city: 'Jeju', country: 'South Korea', timezone: 'Asia/Seoul', lat: 33.3617, lon: 126.5292, note: '自然健行，留意風雨與裝備' },
  { time: '14:30', name: '萬丈窟', type: 'ticket', region: '濟州東北', city: 'Jeju', country: 'South Korea', timezone: 'Asia/Seoul', lat: 33.5283, lon: 126.7715, note: '熔岩洞景點' },
  { time: '18:30', name: '東門市場', type: 'food', region: '濟州市區', city: 'Jeju', country: 'South Korea', timezone: 'Asia/Seoul', lat: 33.5124, lon: 126.5260, note: '晚餐、小食與手信' },
  { time: '10:00', name: '天地淵瀑布', type: 'sightseeing', region: '西歸浦', city: 'Seogwipo', country: 'South Korea', timezone: 'Asia/Seoul', lat: 33.2461, lon: 126.5544, note: '瀑布與森林步道' },
  { time: '13:30', name: '正房瀑布', type: 'sightseeing', region: '西歸浦', city: 'Seogwipo', country: 'South Korea', timezone: 'Asia/Seoul', lat: 33.2448, lon: 126.5716, note: '海邊瀑布' },
  { time: '16:30', name: '柱狀節理帶', type: 'sightseeing', region: '西歸浦', city: 'Seogwipo', country: 'South Korea', timezone: 'Asia/Seoul', lat: 33.2379, lon: 126.4260, note: '玄武岩海岸景觀' },
];

export function hasMeaningfulItinerary(itinerary?: ItineraryDay[] | null) {
  return Array.isArray(itinerary) && itinerary.some((day) => (day.spots || []).some((spot) => spot.name?.trim()));
}

export function buildFallbackItinerary(base: TripProfile, destinationIdeas: DestinationIdea[], details: string): ItineraryDay[] {
  const destinationText = base.destinationSummary || base.name;
  const isJeju = /濟州|jeju/i.test(normalizeDestinationText(destinationText));
  const ideaSpots = destinationIdeas.map((idea, index): ItinerarySpot => ({
    time: ['09:30', '13:00', '16:30'][index % 3],
    name: idea.label,
    type: 'sightseeing',
    note: idea.detail,
    timezone: destinationLooksLikeKorea(destinationText) ? 'Asia/Seoul' : base.timezones[0] || 'Asia/Hong_Kong',
  }));

  return base.itinerary.map((day, index) => {
    const sourcePool = isJeju ? JEJU_FALLBACK_SPOTS : ideaSpots;
    // Never repeat the first three sights across every remaining travel day.
    const wrappedSpots = sourcePool.slice(index * 3, index * 3 + 3);
    const firstSpot = wrappedSpots[0] as (ItinerarySpot & { region?: string; city?: string; country?: string }) | undefined;
    return {
      ...day,
      day: index + 1,
      region: firstSpot?.region || day.region || base.destinationSummary,
      city: firstSpot?.city || day.city || (isJeju ? 'Jeju' : undefined),
      country: firstSpot?.country || day.country || (destinationLooksLikeKorea(destinationText) ? 'South Korea' : undefined),
      timezone: firstSpot?.timezone || day.timezone || (destinationLooksLikeKorea(destinationText) ? 'Asia/Seoul' : base.timezones[0]),
      currency: day.currency || currencyOfTrip(base, 'JPY'),
      note: !index && details.trim() ? details.trim() : day.note,
      highlight: day.highlight || wrappedSpots.map((spot) => spot.name).slice(0, 2).join(' / '),
      spots: wrappedSpots.map((spot) => ({
        ...spot,
        timezone: spot.timezone || firstSpot?.timezone || day.timezone,
      })),
    };
  });
}

export function mergeAnalyzedTrip(base: TripProfile, analyzed: TripProfile | null, fallbackItinerary: ItineraryDay[], now: number, selectedCurrency: string): TripProfile {
  // An itinerary is a suggestion, not authority over the ledger, trip
  // identity, permissions, or the settlement currency the user chose.
  const currency = selectedCurrency;
  const analyzedDays = Array.isArray(analyzed?.itinerary) ? analyzed.itinerary : [];
  const alignedItinerary = base.itinerary.map((baseDay, index) => {
    const aiDay = analyzedDays[index];
    const fallbackDay = fallbackItinerary[index] || baseDay;
    const spots = aiDay?.spots?.length ? aiDay.spots : fallbackDay.spots;
    return {
      ...fallbackDay,
      ...aiDay,
      id: baseDay.id,
      dayId: baseDay.dayId,
      date: baseDay.date,
      day: index + 1,
      region: aiDay?.region || fallbackDay.region || baseDay.region,
      city: aiDay?.city || fallbackDay.city || baseDay.city,
      country: aiDay?.country || fallbackDay.country || baseDay.country,
      timezone: aiDay?.timezone || fallbackDay.timezone || baseDay.timezone,
      currency: aiDay?.currency || fallbackDay.currency || currency,
      spots: spots.map(spot => ({ ...spot, id: undefined, spotId: undefined })),
    };
  });
  const itinerary = normalizeItinerary(alignedItinerary, base.id, currency);
  const intelligence = normalizeTripIntelligence({
    ...(analyzed?.intelligence || base.intelligence),
    primaryCurrency: currency, source: 'manual', updatedAt: now,
  }, base.destinationSummary, currency, base.timezones[0]);
  return {
    ...base,
    updatedAt: now,
    // Union of everything the trip touches: a multi-country itinerary (Zürich CHF day +
    // Prague CZK day) contributes one entry per distinct per-day currency.
    currencies: Array.from(new Set([
      'HKD',
      currency,
      ...(analyzed?.currencies || []),
      ...itinerary.map((day) => String(day.currency || '').toUpperCase()).filter(Boolean),
    ])),
    timezones: Array.from(new Set(itinerary.map((day) => day.timezone || intelligence?.timezone || 'Asia/Hong_Kong'))),
    budget: base.budget,
    active: true,
    archived: false,
    intelligence,
    itinerary,
  };
}

export function buildTripCreateParagraph(input: {
  name: string;
  destination: string;
  startDate: string;
  endDate: string;
  budget: string;
  currency: string;
  details: string;
  ideas: DestinationIdea[];
}) {
  const ideaText = input.ideas.map((idea) => `- ${idea.label}: ${idea.detail}`).join('\n');
  return [
    `Trip name: ${input.name}`,
    `Destination: ${input.destination || '未設定目的地'}`,
    `Dates: ${input.startDate} to ${input.endDate}`,
    `Budget: ${input.budget || 'not set'} ${input.currency}`,
    `Preferred currency: ${input.currency}`,
    input.details ? `User trip details:\n${input.details}` : '',
    ideaText ? `Destination ideas already suggested to user:\n${ideaText}` : '',
    'Please create a practical day-by-day itinerary. For EVERY spot include: name, time (HH:MM), timeEnd (HH:MM), type (flight|transport|food|shopping|lodging|ticket|localtour|sightseeing|other), city, country, timezone, currency.',
    'For lodging include: name, address, checkIn time, checkOut time, lat/lon if known.',
    'For each spot include lat/lon coordinates when inferable from the place name; otherwise omit and note in missingCriticalFields.',
    'Include highlight (one-line summary) for each day.',
  ].filter(Boolean).join('\n\n');
}

function isRelevantDestinationResult(destination: string, title: string, snippet: string) {
  const haystack = normalizeDestinationText(`${title} ${snippet}`);
  const dest = normalizeDestinationText(destination);
  if (!dest) return false;
  if (/濟州|jeju/i.test(dest)) {
    return /(濟州|jeju|seogwipo|西歸浦|城山|牛島|udo|hallasan|漢拏)/i.test(haystack);
  }
  const compactDest = dest.replace(/\s+/g, '');
  return compactDest.length >= 2 && haystack.replace(/\s+/g, '').includes(compactDest.slice(0, Math.min(4, compactDest.length)));
}

export async function fetchDestinationIdeas(destination: string, signal: AbortSignal): Promise<DestinationIdea[]> {
  const query = destination.trim();
  if (query.length < 2) return [];
  const endpoints = ['https://zh.wikivoyage.org/w/api.php', 'https://en.wikivoyage.org/w/api.php'];
  const searches = [`${query} 景點`, `${query} attractions`];
  const ideas: DestinationIdea[] = [];

  for (const endpoint of endpoints) {
    for (const search of searches) {
      const url = `${endpoint}?action=query&list=search&srsearch=${encodeURIComponent(search)}&format=json&origin=*`;
      const response = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (response.status === 429) throw new Error('Too many requests');
      if (!response.ok) continue;
      const data = await response.json() as { query?: { search?: Array<{ title?: string; snippet?: string }> } };
      for (const item of data.query?.search || []) {
        const title = stripSearchMarkup(item.title);
        const snippet = stripSearchMarkup(item.snippet);
        if (!title || !isRelevantDestinationResult(query, title, snippet)) continue;
        ideas.push({
          id: `online-${title}`,
          label: title.slice(0, 32),
          detail: `${query} 景點建議：${title}${snippet ? `。${snippet.slice(0, 96)}` : ''}`,
          source: 'online',
        });
      }
      if (ideas.length >= 3) return uniqueDestinationIdeas(ideas).slice(0, 3);
    }
  }

  return uniqueDestinationIdeas(ideas).slice(0, 3);
}
