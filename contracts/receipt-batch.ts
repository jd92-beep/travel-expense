import { FALLBACK_PER_HKD } from './ledger-currency';
import { rawReceiptSourceId } from './ledger-merge';
import { opaqueId } from './trip-draft';
import { amountEntry, validPaymentDate } from './repayment';
import { currencyDigits, majorUnits, minorUnits, moneyText } from './ledger-money';

export type Capture = {
  id: string; source?: string; store: string; total: number; currency?: string; originalCurrency?: string;
  payment?: string; time?: string; category?: string; personId?: string; address?: string; itemsText?: string;
  tripId?: string; date: string; note?: string; sourceId?: string; bookingRef?: string; selected?: boolean;
  photoThumb?: string; exchangeRate?: number; originalAmount?: number; hkdAmount?: number;
};
export type ReviewRow<R extends Capture> = R & {
  input?: string;
  selected?: boolean;
  acceptDuplicate?: string;
  issue?: string;
};

export function pendingLabel(text: string) {
  return text.trim().replace(/^(?:⏳\s*)+/, '').trim();
}

export function batchDraft<R extends Capture>(receipt: R, tripId: string, fallback: string): ReviewRow<R> {
  const store = pendingLabel(receipt.store);
  const missing = !store || store.startsWith('截圖解析失敗') || store === '文字匯入';
  const issue = !/^(?:Error:|OCR 未完成)/i.test(receipt.note || '') ? ''
    : receipt.total || store || receipt.date ? '雲端辨識未完成，已用裝置讀字預填，請對照原圖核對。'
    : '未能辨識，請對照原圖手動填寫。';
  return {
    ...receipt, tripId, tripLinkSource: 'explicit', store: missing ? '' : receipt.source?.startsWith('react-ocr') ? store : '⏳ ' + store,
    issue, note: issue ? '' : receipt.note,
    currency: receipt.currency || receipt.originalCurrency || fallback, selected: true,
    input: receipt.total ? String(receipt.total) : '',
  };
}

// One expense per line: [date] merchant amount [ISO]. An invalid suffix stays
// in the draft for correction. No AI, inferred prose or locale-dependent dates.
export function offlineLines(raw: string, date: string, primary: (date: string) => string, personId: string, tripId: string) {
  const now = Date.now();
  const lines = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (!lines.length) throw new Error('每行輸入一筆開支。');
  if (lines.length > 100 || raw.length > 40000) throw new Error('每次最多 100 筆、40,000 字，請分批核對。');
  return lines.map(line => {
    const dated = line.match(/^(\d{4}-\d{2}-\d{2})\s+(.+)$/);
    const day = dated ? dated[1] : date;
    const rest = dated ? dated[2] : line;
    const fields = rest.match(/^(.+?)\s+([-−－]?[\d０-９.,，．]+)(?:\s+([a-zA-Z]{3}))?$/);
    const currency = fields?.[3]?.toUpperCase() || primary(day);
    const input = fields?.[2] || '';
    return {
      id: 'quick_' + opaqueId(), tripId, tripLinkSource: 'explicit' as const, store: fields?.[1] || rest,
      input, total: amountEntry(input, currency) ?? 0, currency, date: day,
      category: 'other' as const, payment: '' as const, personId, splitMode: 'shared' as const,
      source: 'quick-lines', createdAt: now, selected: true,
    };
  });
}
// Preserve signs. Never turn a refund into a charge or join two numbers
// separated by prose. Currency precision is checked against the selected ISO
// code during review, not silently rounded during extraction.
export function capturedAmount(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) && Math.abs(value) <= 1e9 ? value : 0;
  if (typeof value !== 'string') return 0;
  const text = value.normalize('NFKC').trim().replace(/−/g, '-');
  const labels = text.match(/[a-z]{3,}/gi) || [];
  if (labels.some(label => !Object.prototype.hasOwnProperty.call(FALLBACK_PER_HKD, label.toUpperCase()))) return 0;
  const fields = text.match(/^([+-]?)\s*(?:[A-Z]{3}|(?:HK|US|NZ|AU|CA|SG|NT)?[$¥€£₩₹฿])?\s*([+-]?)\s*((?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)\s*(?:[A-Z]{3}|円|元|港元|日圓|美元|원)?$/i);
  if (!fields || (fields[1] && fields[2])) return 0;
  const n = Number((fields[1] || fields[2]) + fields[3].replace(/,/g, ''));
  return Number.isFinite(n) && Math.abs(n) <= 1e9 ? n : 0;
}

// Missing currency may use the itinerary. Explicit, unsupported ISO or
// contradictory labels must be corrected, not repriced in the local currency.
export function capturedMoney(total: unknown, label: unknown, supported: (code: string) => boolean) {
  const explicit = String(label || '').trim().toUpperCase();
  const printed = typeof total === 'string' ? total.normalize('NFKC').toUpperCase().match(/[A-Z]{3}/g) || [] : [];
  const code = explicit || printed[0] || '';
  const ambiguous = (code && !supported(code)) || printed.some(c => c !== code);
  const currency = code && supported(code) ? code : undefined;
  return { currency, originalCurrency: currency, total: ambiguous ? 0 : capturedAmount(total) };
}

export function extractedRows(data: unknown) {
  const rows: unknown[] = Array.isArray(data) ? data : [data];
  if (!rows.length || rows.some(row => !row || Array.isArray(row) || typeof row !== 'object' ||
      !('store' in row || 'total' in row || 'bookingRef' in row))) {
    throw new Error('AI 冇擷取到有效紀錄，請檢查原文或改用逐行記帳。');
  }
  return rows;
}


// Normalize only for matching. Keep the displayed spelling and the original
// source identity intact. Same store / price on other dates or trips is OK.
const folded = (s: string) => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
function duplicateKeys(r: Capture) {
  const store = folded(pendingLabel(r.store));
  const code = (r.currency || r.originalCurrency || '').toUpperCase();
  const keys = [JSON.stringify([store, r.date, code, r.total])];
  if (r.bookingRef?.trim()) keys.push('ref:' + folded(r.bookingRef));
  return keys;
}

const sourceKey = (r: Capture) => rawReceiptSourceId(r.sourceId || r.id, r.tripId);

export function indexCaptures(stored: Capture[], tripId: string) {
  const active = stored.filter(r => r.tripId === tripId || !r.tripId);
  return {
    ids: new Set(stored.map(r => r.id)),
    sources: new Set(active.map(sourceKey)),
    known: new Set(active.flatMap(duplicateKeys)),
  };
}

export function reviewBatch<R extends Capture>(
  rows: ReviewRow<R>[], stored: ReturnType<typeof indexCaptures>, tripId: string, supported: readonly string[],
  people: readonly { id: string }[] = [],
) {
  const ids = new Set<string>();
  const sources = new Set<string>();
  const known = new Set<string>();
  const totals = new Map<string, number>();
  const complete: R[] = [];
  const keep: ReviewRow<R>[] = [];
  let selected = 0;
  const entries = rows.map(r => {
    const input = r.input ?? String(r.total || '');
    const currency = r.currency || '';
    const value = amountEntry(input, currency);
    const store = pendingLabel(r.store);
    const validDate = validPaymentDate(r.date);
    const source = sourceKey(r);
    const error = r.tripId !== tripId || !tripId ? '所屬旅程已變更，請重新核對。'
      : !r.id || !source || ids.has(r.id) || sources.has(source)
        || stored.ids.has(r.id) || stored.sources.has(source) ? '已儲存或重複嘅紀錄，未有覆蓋。'
      : !store ? '請補上店名或項目。'
      : !supported.includes(currency) ? '請揀選支援嘅幣種。'
      : !value ? '請輸入大於零嘅 ' + currency + ' 金額' +
        (currencyDigits(currency) ? '（最多 ' + currencyDigits(currency) + ' 位小數）。' : '（整數）。')
      : !validDate ? '請補上有效日期。'
      : people.length && !people.some(p => p.id === r.personId) ? '付款人已變更，請重新選擇。' : '';
    const keys = duplicateKeys({ ...r, total: value || 0 });
    const duplicate = !error && keys.some(k => known.has(k) || stored.known.has(k));
    const match = JSON.stringify(keys);
    const ready = !error && (!duplicate || r.acceptDuplicate === match);
    const included = r.selected !== false;
    if (included) selected++;
    if (ready && included && value) {
      const { selected: _selected, input: _input, acceptDuplicate: _confirmed, issue: _issue, ...rest } = r;
      const pending = r.source !== 'quick-lines' && !r.source?.startsWith('react-ocr');
      const saved = {
        ...rest, tripId, tripLinkSource: 'explicit', store: (pending ? '⏳ ' : '') + store,
        total: value, currency, originalCurrency: currency, originalAmount: value,
        hkdAmount: undefined, exchangeRate: undefined, exchangeRatePinned: undefined,
      };
      complete.push(saved as unknown as R);
      totals.set(currency, (totals.get(currency) || 0) + minorUnits(value, currency));
    } else keep.push(r);
    ids.add(r.id);
    sources.add(source);
    if (!error && included) for (const key of keys) known.add(key);
    return { row: r, input, error, duplicate, match, ready, included };
  });
  const amounts = [...totals].map(([code, units]) => code + ' ' + moneyText(majorUnits(units, code), code));
  return { entries, complete, keep, amounts, selected, review: entries.filter(x => !x.ready).length };
}
