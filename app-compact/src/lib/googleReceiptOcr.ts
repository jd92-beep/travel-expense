import { readPrintedReceipt } from '../../../contracts/receipt-scan';
import type { AppState, Receipt } from './types';

export function googleOcrDraft(text: string, state: AppState, tripId: string): Receipt {
  const normalized = text.normalize('NFKC');
  const lines = normalized.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  // Google returns lines without geometry. Reuse the same evidence rules,
  // but retain this private import's labelled-merchant and currency checks.
  const draft = readPrintedReceipt(lines.map((text,y) => ({ text, x:0, y, height:1 })));
  const currency = draft.total ? draft.currency : undefined;
  const merchant = lines.slice(0, 4).map((line) => line.match(/^(?:merchant|商戶|店名|店舗名|상호)\s*[:：]\s*(.{2,80})$/i)?.[1]).find(Boolean) || '';
  return {
    id: crypto.randomUUID(), tripId, tripLinkSource: 'explicit',
    store: merchant, total: currency ? draft.total : Number.NaN,
    date: draft.date, time: draft.time, currency, originalCurrency: currency,
    payment: draft.payment === 'octopus' ? 'octopus' : '', category: draft.category, personId: state.persons?.[0]?.id || '', splitMode: 'private', visibility: 'private',
    source: 'google-cloud-ocr', note: 'Google OCR 草稿，請核對店名、日期、幣種同總額。',
    createdAt: Date.now(),
  };
}
