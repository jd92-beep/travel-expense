import { validPaymentDate } from './repayment';

function addYmdDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  if (!y || !m || !d) return ymd;
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/** Resolve Cantonese/Mandarin relative day words into absolute YYYY-MM-DD. */
export function resolveRelativeYmd(text: string, todayYmdValue: string): string | '' {
  if (!validPaymentDate(todayYmdValue)) return '';
  const raw = String(text || '');
  if (/大後天|大后天/.test(raw)) return addYmdDays(todayYmdValue, 3);
  if (/後天|后天/.test(raw)) return addYmdDays(todayYmdValue, 2);
  if (/明天|聽日|听日|明日/.test(raw)) return addYmdDays(todayYmdValue, 1);
  if (/昨天|尋日|寻日|昨日/.test(raw)) return addYmdDays(todayYmdValue, -1);
  if (/今天|今日|今朝|今晚/.test(raw)) return todayYmdValue;
  const nextWeek = raw.match(/(?:下個?星期|下个?星期|下週|下周)\s*([一二三四五六日天])/);
  if (nextWeek) {
    const map: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };
    const target = map[nextWeek[1]] ?? 0;
    const [y, m, d] = todayYmdValue.split('-').map(Number);
    const now = new Date(Date.UTC(y, m - 1, d));
    const nowDow = now.getUTCDay();
    const deltaToMonday = ((1 - nowDow) + 7) % 7 || 7;
    const monday = new Date(now.getTime() + deltaToMonday * 86400000);
    const offset = target === 0 ? 6 : target - 1;
    return new Date(monday.getTime() + offset * 86400000).toISOString().slice(0, 10);
  }
  return '';
}

// A date missing from an import stays blank for review, never the trip's
// first day. A dated booking outranks "today" in an email introduction.
export function receiptDateFromText(raw: string, today: string, range: { start?: string; end?: string } = {}) {
  const text = raw.normalize('NFKC');
  const date = (year: string, month: string, day: string) => {
    const value = year + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0');
    return validPaymentDate(value) ? value : '';
  };
  const explicit = text.match(/\b(20\d{2})\s*[年./-]\s*(\d{1,2})\s*[月./-]\s*(\d{1,2})(?!\d)/);
  if (explicit) return date(explicit[1], explicit[2], explicit[3]);

  const short = text.match(/(?:^|\D)(\d{1,2})\s*([月/])\s*(\d{1,2})(?!\d)/);
  if (!short) return resolveRelativeYmd(text, today);

  const [, a, delim, b] = short;
  const start = range.start || '', end = range.end || '';
  const year = validPaymentDate(start) ? start.slice(0, 4) : today.slice(0, 4);
  const years = new Set([year]);
  if (validPaymentDate(end)) years.add(end.slice(0, 4));
  const inside = new Set<string>();
  for (const y of years) {
    const md = date(y, a, b), dm = delim === '/' ? date(y, b, a) : '';
    for (const candidate of [md, dm]) {
      if (candidate && start && end && candidate >= start && candidate <= end) inside.add(candidate);
    }
  }
  if (inside.size === 1) return [...inside][0];
  // Do not guess between two valid interpretations inside the same trip.
  if (inside.size > 1 || years.size !== 1) return '';
  const md = date(year, a, b), dm = delim === '/' ? date(year, b, a) : '';
  return md && dm && md !== dm ? '' : md || dm;
}
