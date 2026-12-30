import { capturedAmount } from './receipt-batch';
import { isCurrencyCode } from './market-rates';
import { validPaymentDate } from './repayment';

const original = (v: unknown) => typeof v === 'string' ? v.trim() : '';
const clean = (v: unknown) => typeof v === 'string' ? v.normalize('NFKC').trim() : '';
const currencies: [RegExp, string][] = [
  [/HK\s*\$|港幣|港币|港元|港紙/i, 'HKD'], [/US\$|美元/i, 'USD'], [/NT\$|新台幣|台幣/i, 'TWD'],
  [/€|歐元|欧元/, 'EUR'], [/£|英鎊/, 'GBP'], [/円|日圓|日元/, 'JPY'], [/人民幣|人民币/, 'CNY'],
  [/₩|韓元|원/, 'KRW'], [/฿/, 'THB'], [/₹/, 'INR'], [/Kč/i, 'CZK'], [/zł/i, 'PLN'],
  [/CA\$|C\$/i, 'CAD'], [/瑞士法郎/, 'CHF'], [/₺/, 'TRY'], [/福林/, 'HUF'], [/AU\$|A\$/i, 'AUD'], [/NZ\$/i, 'NZD'], [/(?:SG|S)\$/i, 'SGD'],
];
function printedCodes(text: string) {
  const codes = text.toUpperCase().match(/(?:^|[^A-Z])([A-Z]{3})(?![A-Z])/g)
    ?.map(s => s.slice(-3)).filter(isCurrencyCode) || [];
  for (const [pattern, code] of currencies) {
    if (pattern.test(text) && isCurrencyCode(code)) {
      codes.push(code);
      text = text.replace(pattern, '');
    }
  }
  return [...new Set(codes)];
}

// Normalise only a single price, never join different numbers in a line of OCR.
export function scanAmount(raw: unknown) {
  if (typeof raw === 'number') return capturedAmount(raw);
  let s = clean(raw).replace(/−/g, '-');
  for (const [pattern] of currencies) {
    const match = pattern.exec(s);
    if (!match) continue;
    if (/\d/.test(s.slice(0,match.index)) && /\d/.test(s.slice(match.index + match[0].length))) return 0;
    s = s.replace(pattern, '');
  }
  if ((s.match(/[a-z]{3,}/gi) || []).some(code => !isCurrencyCode(code.toUpperCase()))) return 0;
  s = s.trim().replace(/^([+-]?)\s*(?:[A-Za-z]{3}|[$¥])\s*/, '$1').replace(/\s*(?:[A-Za-z]{3}|[$¥]|元)$/, '').trim();
  if (/^[+-]?(?:\d+|\d{1,3}(?:\.\d{3})+),\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  if (/^[+-]?\d{1,3}(?:[ '’]\d{3})+(?:[,.]\d{1,2})?$/.test(s)) s = s.replace(/[ '’]/g, '').replace(',', '.');
  return capturedAmount(s);
}

function dateOf(text: string, dayFirst = false) {
  const parts = text.match(/\b(\d{1,4})[-./年](\d{1,2})[-./月](\d{1,4})\b/);
  if (!parts) return '';
  const [, a, b, c] = parts;
  const iso = a.length === 4 ? [a,b,c] : c.length === 4 && (dayFirst || +a > 12 || a === b) ? [c,b,a]
    : c.length === 4 && +b > 12 ? [c,a,b] : [];
  const date = iso.map(n => n.padStart(2, '0')).join('-');
  return validPaymentDate(date) ? date : '';
}

export function scanFields(row: Record<string, unknown>, evidence = '') {
  const price = row.total ?? row.totalAmount ?? row.amount;
  const label = clean(row.currency || row.currencyCode);
  const raw = [row.address, row.payment, row.store, evidence].map(clean).join(' ');
  const octopus = /八達通|八达通|\boctopus\b/i.test(clean(row.payment) + ' ' + evidence);
  const hk = octopus || /香港|Hong Kong|新界|九龍/i.test(raw);
  const priceText = clean(price);
  const codes = printedCodes(priceText + ' ' + label);
  const unsupported = /^[a-z]{3}$/i.test(label) && !isCurrencyCode(label.toUpperCase());
  const code = codes[0] || (hk && !priceText.includes('¥') ? 'HKD' : undefined);
  const conflict = codes.length > 1 || (code && (
    (priceText.includes('¥') && !['JPY','CNY'].includes(code)) ||
    (priceText.includes('$') && !['HKD','USD','TWD','SGD','AUD','CAD','NZD'].includes(code))));
  const currency = conflict || unsupported ? undefined : code;
  const dayFirst = hk || /^(EUR|GBP|CHF|CZK|PLN|DKK|NOK|ISK|RON|TRY)$/.test(currency || '');
  const payment = octopus ? 'octopus' : clean(row.payment);
  const time = clean(row.time || row.date).replace('T',' ').match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  return {
    ...row, currencyIssue: !!(conflict || unsupported), store: original(row.store) || original(row.merchant), total: scanAmount(price),
    currency, originalCurrency: currency, payment, date: dateOf(clean(row.date).replace('T',' '), dayFirst),
    time: time ? time[1].padStart(2,'0') + ':' + time[2] : '',
    note: [original(row.note), conflict || unsupported ? '貨幣資料不符或不支援，請核對原單。' : ''].filter(Boolean).join(' '),
  };
}

type Line = { text: string; x: number; y: number; height: number };
export function readPrintedReceipt(lines: Line[]) {
  const groups: Line[][] = [];
  for (const l of [...lines].sort((a,b) => a.y-b.y)) {
    const last = groups.at(-1);
    if (last && l.y-last[0].y < Math.min(l.height,last[0].height)*0.6) last.push(l);
    else groups.push([l]);
  }
  const rows = groups.map(group => group.sort((a,b) => a.x-b.x).map(l => clean(l.text)).join(' '));
  const evidence = rows.join('\n');
  const totalLabel = /^(?:總\s*數|總額|總\s*計|合\s*計|总计|應付|应付|합계|총액|amount due|grand total|total(?: ttc)?\b|gesamt\b|totale\b|montant total|summe\b|razem\b|celkem\b)\s*[:：]?\s*/i;
  const prices = rows.flatMap((s,i) => totalLabel.test(s) ? [s.replace(totalLabel,'') || rows[i+1] || ''] : []);
  const price = prices.length === 1 ? prices[0] : '';
  const dates = rows.filter(s => dateOf(s, true) || dateOf(s));
  const date = dates.length === 1 ? dates[0] : '';
  const time = rows.find(s => /\b\d{1,2}:\d{2}\b/.test(s)) || '';
  const name = rows.slice(0,4).find(s => /[A-Za-z\u3400-\u9fff]{2}/.test(s)
    && !/receipt|invoice|收據|外賣|發票|電話|地址|^\d/i.test(s) && !totalLabel.test(s));
  const fields = scanFields({store:name?.replace(/^[I|]\s+/,''), total:price, date, time}, evidence);
  const { currencyIssue: _issue, ...draft } = fields;
  return { ...draft, category: /外賣|堂食|restaurant|café|cafe/i.test(evidence) ? 'food' as const : 'other' as const };
}

// Native OCR runs locally, independently of the selected provider. Never pass
// device text to a second provider or persist the full OCR transcript.
export async function deviceReceipt(image: string) {
  const cap = (globalThis as typeof globalThis & { Capacitor?: {
    getPlatform?: () => string;
    nativePromise?: (plugin:string, method:string, args:{image:string}) => Promise<{lines:Line[]}>;
  } }).Capacitor;
  if (cap?.getPlatform?.() !== 'android' || !cap.nativePromise) return;
  let timer: number | undefined;
  try {
    const result = await Promise.race([cap.nativePromise('ReceiptReader','read',{image}),
      new Promise<undefined>(resolve => { timer = window.setTimeout(resolve, 9000); })]);
    if (result?.lines?.length) return readPrintedReceipt(result.lines);
  } catch { /* Web and older native shells still have normal cloud extraction. */ }
  finally { clearTimeout(timer); }
}

export function scanRow(data: unknown) {
  const envelope = data as { receipt?: unknown; receipts?: unknown };
  const value = envelope?.receipts ?? envelope?.receipt ?? data;
  const row = Array.isArray(value) ? value.length === 1 ? value[0] : null : value;
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const r = row as Record<string, unknown>;
  return clean(r.store) || clean(r.merchant) || scanAmount(r.total ?? r.totalAmount ?? r.amount) ? r : null;
}

export class ScanFailure extends Error {
  constructor(readonly reason: unknown, readonly partial?: ReturnType<typeof readPrintedReceipt>) {
    super('未能完成雲端辨識');
  }
}

export async function resolveScan(image: string, read: () => Promise<unknown>) {
  const device = deviceReceipt(image);
  try {
    const row = scanRow(await read());
    if (!row) throw new Error('請每張相只拍一張清晰收據。');
    const cloud = scanFields(row);
    const local = await device;
    if (!local) return cloud;
    const mismatch = local.currency && cloud.currency && local.currency !== cloud.currency;
    const label = clean(row.currency || row.currencyCode);
    const currency = mismatch || (!cloud.currency && (cloud.currencyIssue || (label && label !== '$')))
      ? undefined : cloud.currency || local.currency;
    return {
      ...cloud, currency, originalCurrency: currency,
      store: cloud.store || local.store, date: cloud.date || local.date, time: cloud.time || local.time,
      payment: cloud.payment || local.payment, category: row.category || local.category,
      total: cloud.total || local.total,
      note: [cloud.note, mismatch ? '裝置與雲端辨識嘅貨幣唔一致，請核對。' : '',
        cloud.total && local.total && cloud.total !== local.total ? '兩次讀取嘅總額唔一致，請核對。' : ''].filter(Boolean).join(' '),
    };
  } catch (error) {
    throw new ScanFailure(error, await device);
  }
}
