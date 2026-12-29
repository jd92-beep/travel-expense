import { currencyDigits, majorUnits, minorUnits } from './ledger-money';
import { isRepayment, type SettlementLine } from './settlement';

type Member = { id: string; name: string };
type Transfer = { from: Member; to: Member; amount: number };

// A ledger acknowledgement, never an instruction to initiate a payment.
export function receiptEditable(row: { ownerId?: string; createdByLabel?: string; tripId?: string } | null | undefined,
  trip: { id: string; archived?: boolean; sharing?: { role?: string } }, currentUserId?: string) {
  if (trip.archived || trip.sharing?.role === 'viewer' || (row?.tripId && row.tripId !== trip.id)) return false;
  if (!row?.ownerId) return true;
  if (currentUserId && row.ownerId !== currentUserId) return false;
  return row.createdByLabel ? row.createdByLabel === 'You' : !!currentUserId;
}

export function privateEligible(row: Pick<SettlementLine, 'splitMode' | 'personId' | 'beneficiaryId' | 'recordKind' | 'isSettlement' | 'category' | 'payers' | 'splits'>) {
  return row.splitMode === 'private' && !isRepayment(row)
    && (!row.beneficiaryId || row.beneficiaryId === row.personId)
    && [row.payers, row.splits].every(parts => parts == null
      || (Array.isArray(parts) && parts.every(p => !!p?.personId && p.personId === row.personId)));
}

export function validPaymentDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const time = Date.parse(date + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date;
}

export function amountEntry(input: string, currency: string): number | null {
  const text = input.trim().normalize('NFKC');
  if (!/^(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)$/.test(text)) return null;
  const fraction = (text.split('.')[1] || '').replace(/0+$/, '');
  if (fraction.length > currencyDigits(currency)) return null;
  const n = Number(text.replace(/,/g, ''));
  return Number.isFinite(n) && n >= 0 && n <= 1_000_000_000 ? n : null;
}

export function repaymentCheck(input: string, currency: string, limit?: number) {
  const n = amountEntry(input, currency);
  if (!n) return { error: '請輸入大於零的有效還款金額（' + currency + '）。' };
  const units = minorUnits(n, currency);
  const outstanding = limit == null ? 0 : minorUnits(limit, currency);
  if (limit != null && units > outstanding) return { error: '還款不可超過這筆餘額。' };
  return { amount: n, remaining: limit != null ? majorUnits(outstanding - units, currency) : undefined };
}

export function newRepayment(tripId: string, transfer: Transfer, amount: number, currency: string, date: string, note: string) {
  if (!tripId || transfer.from.id === transfer.to.id || !transfer.from.id || !transfer.to.id
    || !validPaymentDate(date) || !repaymentCheck(String(amount), currency, transfer.amount).amount) {
    throw new RangeError('還款資料不完整，請重新核對。');
  }
  const now = Date.now();
  return {
    id: 'repay_' + (globalThis.crypto?.randomUUID?.() || (now + '_' + Math.random().toString(36).slice(2))),
    tripId, tripLinkSource: 'explicit' as const,
    store: transfer.from.name + ' → ' + transfer.to.name,
    recordKind: 'settlement' as const, isSettlement: true, splitMode: 'private' as const, visibility: 'trip' as const,
    personId: transfer.from.id, beneficiaryId: transfer.to.id,
    total: amount, originalAmount: amount, currency, originalCurrency: currency,
    date, category: 'other' as const, payment: '' as const, note: note.trim(),
    createdAt: now, updatedAt: now, source: 'manual',
  };
}

export type PaymentRecord = ReturnType<typeof newRepayment>;
