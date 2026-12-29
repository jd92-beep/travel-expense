import { travelWindow } from './ledger-budget';
import { amountEntry } from './repayment';
import { currencyDigits } from './ledger-money';

// Form dates are calendar dates. Never shift them through the device zone
// (particularly when crossing a DST transition).
export function localDate(now = new Date()) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join('-');
}

export function lastDay(start: string, days: number) {
  if (!travelWindow({ startDate: start, endDate: start }, start).count || !(days > 0 && Number.isInteger(days))) return '';
  const end = new Date(start + 'T00:00:00Z');
  end.setUTCDate(end.getUTCDate() + days - 1);
  return end.getUTCFullYear() <= 9999 ? end.toISOString().slice(0, 10) : '';
}

export const MAX_TRIP_DAYS = 3660;
export function calendarEntry(startDate: string, endDate: string) {
  const { count } = travelWindow({ startDate, endDate }, startDate);
  const error = !startDate || !endDate ? '請填寫出發同回程日期。'
    : endDate < startDate ? '結束日期唔可以早過開始日期。'
    : !count ? '請輸入有效日期。'
    // Each day allocates an editable itinerary record. Do not materialise
    // millions of rows from an accidental year in a date field.
    : count > MAX_TRIP_DAYS ? '每個旅程最多可建立 ' + MAX_TRIP_DAYS + ' 天行程，請分開建立。' : '';
  return { count, error };
}

export function tripBudgetEntry(text: string, currency: string) {
  const amount = text.trim() ? amountEntry(text, currency) : 0;
  const digits = currencyDigits(currency);
  return { amount, error: amount !== null ? '' : '請輸入有效的 ' + currency + ' 預算（' +
    (digits ? '最多 ' + digits + ' 位小數' : '整數') + '），或留空。' };
}

// Match short country aliases as words, not substrings ("us" in Australia
// and "kr" in Ukraine). Never guess a different denomination after a person
// has picked a currency or entered a budget.
const destinationRules: [RegExp, string][] = [
  [/日本|東京|东京|大阪|沖繩|冲绳|京都|北海道|名古屋|札幌|福岡|\b(japan|jp|tokyo|osaka|kyoto|hokkaido|okinawa|nagoya|sapporo|fukuoka)\b/i, 'JPY'],
  [/韓國|韩国|濟州|济州|釜山|首爾|首尔|\b(korea|kr|seoul|jeju|busan)\b/i, 'KRW'],
  [/港澳|香港|\b(hk|hong\s*kong)\b/i, 'HKD'],
  [/台灣|台湾|臺灣|[台臺][北中南]|高雄|\b(taiwan|taipei|kaohsiung|taichung|tainan)\b/i, 'TWD'],
  [/中國|中国|內地|上海|北京|深圳|成都|廣州|广州|\b(china|shenzhen|beijing|shanghai|guangzhou|chengdu)\b/i, 'CNY'],
  [/新加坡|\b(singapore|sg)\b/i, 'SGD'], [/泰國|泰国|清邁|曼谷|布吉|\b(thailand|phuket|bangkok|chiang mai)\b/i, 'THB'],
  [/馬來西亞|吉隆坡|檳城|\b(malaysia|kuala lumpur|penang)\b/i, 'MYR'], [/越南|河內|胡志明|峴港|\b(vietnam|hanoi|ho chi minh|da nang)\b/i, 'VND'],
  [/菲律賓|馬尼拉|\b(philippines|manila)\b/i, 'PHP'], [/印尼|印度尼西亞|峇里|巴厘|雅加達|\b(indonesia|bali|jakarta)\b/i, 'IDR'],
  [/澳洲|澳大利亞|悉尼|雪梨|墨爾本|\b(australia|sydney|melbourne|perth|brisbane)\b/i, 'AUD'],
  [/紐西蘭|新西蘭|奧克蘭|\b(new zealand|auckland|queenstown)\b/i, 'NZD'],
  [/加拿大|溫哥華|多倫多|\b(canada|vancouver|toronto|montreal)\b/i, 'CAD'],
  [/美國|美国|紐約|洛杉磯|三藩市|夏威夷|\b(usa?|united states|new york|los angeles|san francisco|hawaii)\b/i, 'USD'],
  [/英國|英国|倫敦|愛丁堡|\b(uk|united kingdom|london|england|edinburgh|scotland|wales)\b/i, 'GBP'],
  [/瑞士|蘇黎世|\b(switzerland|z[uü]rich|geneva)\b/i, 'CHF'], [/捷克|布拉格|\b(czechia|czech republic|prague)\b/i, 'CZK'],
  [/波蘭|華沙|\b(poland|warsaw)\b/i, 'PLN'], [/挪威|奧斯陸|\b(norway|oslo)\b/i, 'NOK'],
  [/丹麥|哥本哈根|\b(denmark|copenhagen)\b/i, 'DKK'], [/瑞典|斯德哥爾摩|\b(sweden|stockholm)\b/i, 'SEK'],
  [/冰島|\b(iceland|reykjavik)\b/i, 'ISK'], [/匈牙利|布達佩斯|\b(hungary|budapest)\b/i, 'HUF'],
  [/法國|巴黎|德國|意大利|義大利|奧地利|西班牙|葡萄牙|荷蘭|愛爾蘭|比利時|希臘|芬蘭|羅馬(?!尼亞)|柏林|\b(france|paris|germany|italy|austria|spain|portugal|netherlands|ireland|belgium|greece|finland|rome|berlin|vienna|amsterdam|madrid|barcelona|lisbon)\b/i, 'EUR'],
  [/印度(?!尼西亞)|德里|\b(india|delhi|mumbai)\b/i, 'INR'], [/土耳其|伊斯坦堡|\b(turkey|türkiye|istanbul)\b/i, 'TRY'],
  [/杜拜|迪拜|阿聯酋|\b(uae|dubai|abu dhabi)\b/i, 'AED'], [/埃及|開羅|\b(egypt|cairo)\b/i, 'EGP'],
  [/沙地阿拉伯|沙特|\b(saudi arabia|riyadh)\b/i, 'SAR'], [/以色列|\b(israel|tel aviv)\b/i, 'ILS'],
  [/羅馬尼亞|\b(romania|bucharest)\b/i, 'RON'],
];

export function currencySuggestion(destination: string) {
  const matches = new Set(destinationRules.filter(([rule]) => rule.test(destination)).map(([, code]) => code));
  // Mixed destinations require a deliberate choice; a late match must not
  // silently re-denominate a budget already typed.
  return matches.size === 1 ? [...matches][0] : undefined;
}

// A destination slug once displaced the unique suffix for long names. IDs
// should not encode locations, nor collide for two simultaneous offline trips.
export function opaqueId() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

export function newTripId(startDate: string) {
  const suffix = opaqueId();
  return 'trip_' + startDate.replace(/-/g, '') + '_' + suffix;
}
