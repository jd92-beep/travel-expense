import type { AppState, Receipt } from './types';

export function googleOcrDraft(text: string, state: AppState, tripId: string): Receipt {
  const normalized = text.normalize('NFKC');
  const lines = normalized.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const labelledTotal = /^(?:grand\s+total|amount\s+due|total|合計|總額|總計|합계|총액)(?![A-Za-z])/i;
  const amountLine = /^\s*[:：]?\s*(?:([A-Z]{3}|HK\$|US\$|NT\$|[$¥₩])\s*)?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)\s*([A-Z]{3}|円|원)?$/i;
  const codes = new Set(['HKD','JPY','KRW','USD','EUR','GBP','TWD','CNY','SGD','THB','MYR','AUD','CAD']);
  const aliases: Record<string, string> = { 'HK$':'HKD', 'US$':'USD', 'NT$':'TWD', '円':'JPY', '원':'KRW', '₩':'KRW' };
  const pairs = new Map<string, { amount: number; currency: string }>();
  let ambiguousTotal = false;
  for (const line of lines) {
    if (!labelledTotal.test(line)) continue;
    const match = line.replace(labelledTotal, '').match(amountLine);
    if (!match) { ambiguousTotal = true; continue; }
    const [prefix, suffix] = [match[1], match[3]].map((value) => String(value || '').toUpperCase());
    const raw = [prefix, suffix].filter(Boolean);
    if (raw.some((value) => !codes.has(value) && !aliases[value] && value !== '$' && value !== '¥')) {
      ambiguousTotal = true;
      continue;
    }
    const currencies = [...new Set(raw.map((value) => aliases[value] || value).filter((value) => codes.has(value)))];
    const amount = Number(match[2].replace(/,/g, ''));
    const currency = currencies[0];
    if (currencies.length !== 1 || !currency || !Number.isFinite(amount)
      || (raw.includes('¥') && !['JPY', 'CNY'].includes(currency))
      || (raw.includes('$') && !['HKD', 'USD', 'TWD', 'SGD', 'AUD', 'CAD'].includes(currency))) {
      ambiguousTotal = true;
      continue;
    }
    pairs.set(currency + ':' + amount, { amount, currency });
  }
  const recognized = !ambiguousTotal && pairs.size === 1 ? [...pairs.values()][0] : undefined;
  const dates = new Set<string>();
  for (const match of normalized.matchAll(/\b(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})(?!\d)/g)) {
    const ymd = [match[1], match[2].padStart(2, '0'), match[3].padStart(2, '0')].join('-');
    const ms = Date.parse(ymd);
    if (Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === ymd) dates.add(ymd);
  }
  const currency = recognized?.currency;
  const merchant = lines.slice(0, 4).map((line) => line.match(/^(?:merchant|商戶|店名|店舗名|상호)\s*[:：]\s*(.{2,80})$/i)?.[1]).find(Boolean) || '';
  return {
    id: crypto.randomUUID(), tripId, tripLinkSource: 'explicit',
    store: merchant, total: recognized?.amount ?? Number.NaN,
    date: dates.size === 1 ? [...dates][0]! : '', currency, originalCurrency: currency,
    payment: '', category: 'other', personId: state.persons?.[0]?.id || '', splitMode: 'private', visibility: 'private',
    source: 'google-cloud-ocr', note: 'Google OCR 草稿，請核對店名、日期、幣種同總額。',
    createdAt: Date.now(),
  };
}
