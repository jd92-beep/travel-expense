import { currencyPrefix, SUPPORTED_CURRENCIES } from './currency';
import type { ReceiptLineItem } from './types';

// Mirror and older local rows may carry only itemsText. The editor uses currency
// symbols while OCR uses ISO codes. Match longer markers first (e.g. NZ$ and $).
const markers = [...new Set(['$', ...SUPPORTED_CURRENCIES, ...SUPPORTED_CURRENCIES.map(code => currencyPrefix(code).trim())])]
  .sort((a, b) => b.length - a.length)
  .map(value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|');
const markedAmount = new RegExp(String.raw`^-?\s*(.+?)(?:\s+[x×]\s*(\d+))?\s*[:：]?\s*(?:${markers})\s*([\d,]+(?:\.\d+)?)\s*$`, 'iu');
const bareAmount = /^-?\s*(.+?)(?:\s+[x×]\s*(\d+))?\s*[:：]\s*([\d,]+(?:\.\d+)?)\s*$/;
const storedAmount = new Intl.NumberFormat('en-US', { maximumFractionDigits: 20 });

export function serializeLineItems(items: ReceiptLineItem[], prefix: string): string {
  return items.map(item => {
    const quantity = item.qty && item.qty > 1 ? ` x ${item.qty}` : '';
    return `- ${item.desc}${quantity}: ${prefix}${storedAmount.format(item.amount)}`;
  }).join('\n');
}

export function parseItemsText(text: string): ReceiptLineItem[] {
  return text.split('\n').map(line => line.trim()).filter(Boolean).map((line, i) => {
    const id = `li_parsed_${i}`;
    const match = markedAmount.exec(line) ?? bareAmount.exec(line);
    if (!match) return { id, desc: line.replace(/^-\s*/, ''), amount: 0 };
    return { id, desc: match[1].trim(), qty: match[2] ? Number(match[2]) : undefined, amount: Number(match[3].replace(/,/g, '')) };
  });
}
