import { firstInstant, nearbyOffsets, travelZone, tripZone, zoneClock, type TripCalendar } from './trip-clock';
import { ledgerDay, ledgerUnits } from './ledger-budget';
import { majorUnits, moneyText } from './ledger-money';
import { isAwaiting, isExpenseReceipt, isRepayment, type SettlementLine } from './settlement';

export type HistoryRow = SettlementLine & Parameters<typeof ledgerUnits>[0] & {
  time?: string; createdAt?: number; region?: string; regionSnapshot?: string;
  note?: string; bookingRef?: string; address?: string; itemsText?: string; lineItems?: { desc: string }[];
  originalAmount?: number; payment?: string; createdByLabel?: string;
  syncStatus?: string; photoThumb?: string; photoUrl?: string; supabasePhotoPath?: string;
};
export type HistoryFilter = {
  from: string; to: string; payer: string; payment: string; currency: string;
  kind: '' | 'expenses' | 'pending' | 'repaid' | 'refunds' | 'private' | 'photo' | 'failed';
  order: 'date' | 'ascending' | 'recent' | 'amount';
};
export const defaultFilters: HistoryFilter = {
  from: '', to: '', payer: '', payment: '', currency: '', kind: '', order: 'date',
};
export const pageSize = 60;
type Member = { id: string; name: string };
type Indexed<R extends HistoryRow> = {
  row: R; day: string; time: number; order: number; currency: string; payers: string[];
  value: number | null; home: number | null; searchable?: string;
};
type Totals = { count: number; value: number | null; home: number | null };
type Group<R extends HistoryRow> = { day: string; size: number; rows: Indexed<R>[]; totals: Totals };
const zero = (): Totals => ({ count: 0, value: 0, home: 0 });
const add = (n: number | null, amount: number | null) =>
  n == null || amount == null || !Number.isSafeInteger(n + amount) ? null : n + amount;
function include(sum: Totals, entry: Indexed<HistoryRow>) {
  if (!isExpenseReceipt(entry.row)) return;
  sum.count++;
  sum.home = add(sum.home, entry.home);
  sum.value = add(sum.value, entry.value);
}
export function historySubtotal(sum: Totals, currency: string) {
  if (!sum.count) return '不計入開支';
  const home = sum.home == null ? '港幣待換算' : 'HKD $' + moneyText(majorUnits(sum.home, 'HKD'), 'HKD');
  if (currency === 'HKD') return home;
  const prefix = currency === 'JPY' ? '¥' : currency + ' ';
  return (sum.value == null ? currency + ' 待換算' : prefix + moneyText(majorUnits(sum.value, currency), currency)) + ' · ' + home;
}
const fold = (text: string) => text.normalize('NFKC').toLowerCase().replace(/(\d),(?=\d{3}\b)/g, '$1');
function historyTime(calendar: TripCalendar) {
  const primary = tripZone(calendar);
  const zones = new Map(calendar.itinerary?.map(d => [d.date, d.timezone]));
  const days = new Map<string, { zone: string; midnight: number; offsets: number[] }>();
  return (row: HistoryRow, day: string) => {
    const unknown = Number.MIN_SAFE_INTEGER;
    if (!day) return unknown;
    let clock = days.get(day);
    if (!clock) {
      const zone = travelZone(zones.get(day), primary);
      const midnight = Date.parse(day + 'T00:00:00Z');
      clock = { zone, midnight, offsets: nearbyOffsets(zone, midnight + 43_200_000) };
      days.set(day, clock);
    }
    const { zone, midnight, offsets } = clock;
    const parts = /^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?$/.exec(row.time || '');
    if (parts && +parts[1] < 24) {
      // A printed receipt time outranks its scan/import timestamp.
      const wall = midnight + (+parts[1] * 3600 + +parts[2] * 60 + +(parts[3] || 0)) * 1000;
      return offsets.length === 1 ? wall - offsets[0] : firstInstant(zone, wall, offsets) ?? unknown;
    }
    // A later import of yesterday's expenses is not a purchase at today's
    // import time. Use creation as a sort hint only on the same local day.
    const stamp = row.createdAt;
    if (!stamp || !Number.isFinite(stamp)) return unknown;
    if (offsets.length === 1) {
      const elapsed = stamp + offsets[0] - midnight;
      return elapsed >= 0 && elapsed < 86_400_000 ? stamp : unknown;
    }
    return zoneClock(zone, stamp)?.date === day ? stamp : unknown;
  };
}

// Build this index only from active, visible rows. Never persist it, read
// image data into the search field, or render a whole long ledger at once.
export function indexHistory<R extends HistoryRow>(
  receipts: R[], rates: Parameters<typeof ledgerUnits>[1], currency: string, people: Member[],
  categories: readonly Member[], payments: readonly Member[], failed = new Map<string, unknown>(),
  calendar: TripCalendar = {},
) {
  const timeKey = historyTime(calendar);
  const members = new Map(people.map(p => [p.id, p.name]));
  const categoryNames = new Map(categories.map(p => [p.id, p.name]));
  const paymentNames = new Map(payments.map(p => [p.id, p.name]));
  const currencies = new Set<string>();
  const rows: Indexed<R>[] = [];
  receipts.forEach((row, order) => {
    if (row.deletedAt) return;
    const day = ledgerDay(row.date);
    const code = String(row.currency || row.originalCurrency || rates.tripCurrency || 'JPY').toUpperCase();
    const payers = row.payers?.length ? row.payers.map(p => p.personId) : [row.personId || people[0]?.id || ''];
    const home = ledgerUnits(row, rates, 'HKD');
    const value = currency === 'HKD' ? home : ledgerUnits(row, rates, currency);
    rows.push({ row, day, currency: code, order, payers, home, value, time: timeKey(row, day) });
    currencies.add(code);
    if (row.payment && !paymentNames.has(row.payment)) paymentNames.set(row.payment, row.payment);
  });
  function search(entry: Indexed<R>) {
    if (entry.searchable !== undefined) return entry.searchable;
    const r = entry.row;
    const text = [
      r.store, categoryNames.get(r.category || ''), r.category, r.note, r.itemsText,
      ...(Array.isArray(r.lineItems) ? r.lineItems.map(item => item?.desc) : []),
      r.region, r.regionSnapshot, r.address, r.bookingRef, r.date, r.time, r.createdByLabel,
      paymentNames.get(r.payment || ''), r.payment, ...entry.payers.map(id => members.get(id)), members.get(r.beneficiaryId || ''),
      entry.currency, r.total, moneyText(r.total, entry.currency), r.originalCurrency, r.originalAmount,
      entry.home == null ? '' : moneyText(majorUnits(entry.home, 'HKD'), 'HKD'),
      isAwaiting(r) ? '待確認' : isRepayment(r) ? '還款' : r.total < 0 ? '退款' : '',
    ];
    return entry.searchable = fold(text.join(' '));
  }
  return { rows, currency, failed, currencies: [...currencies].sort(), payments: [...paymentNames], search };
}

export function selectHistory<R extends HistoryRow>(
  index: ReturnType<typeof indexHistory<R>>, query: string, category: string, filters: HistoryFilter, limit = pageSize,
) {
  const { from, to, payer, payment, currency, kind, order } = filters;
  const tokens = fold(query.trim()).split(/\s+/).filter(Boolean);
  const invalidRange = !!from && !!to && from > to;
  const flat = order === 'recent' || order === 'amount';
  const matches = index.rows.filter(item => {
    const r = item.row;
    if (invalidRange || (category !== 'all' && r.category !== category)
      || (from && item.day < from) || (to && (!item.day || item.day > to))
      || (payer && !item.payers.includes(payer)) || (payment && r.payment !== payment)
      || (currency && item.currency !== currency)) return false;
    if (kind === 'expenses' && !isExpenseReceipt(r)) return false;
    if (kind === 'pending' && !isAwaiting(r)) return false;
    if (kind === 'repaid' && !isRepayment(r)) return false;
    if (kind === 'refunds' && (!isExpenseReceipt(r) || r.total >= 0)) return false;
    if (kind === 'private' && r.visibility !== 'private') return false;
    if (kind === 'photo' && !r.photoThumb && !r.photoUrl && !r.supabasePhotoPath) return false;
    if (kind === 'failed' && !index.failed.has(r.id) && r.syncStatus !== 'failed' && r.syncStatus !== 'error' && r.ledgerSyncStatus !== 'conflict') return false;
    return tokens.every(t => index.search(item).includes(t));
  });
  const recent = (a: Indexed<R>, b: Indexed<R>) =>
    (b.row.createdAt || 0) - (a.row.createdAt || 0) || b.order - a.order;
  matches.sort((a, b) => {
    if (order === 'recent') return recent(a, b);
    if (order === 'amount') return ((b.home ?? -Infinity) - (a.home ?? -Infinity)) || recent(a, b);
    if (!!a.day !== !!b.day) return a.day ? -1 : 1;
    return (order === 'ascending' ? 1 : -1) * (a.day.localeCompare(b.day) || a.time - b.time || -recent(a, b));
  });
  const totals = zero();
  const groups = new Map<string, Group<R>>();
  let pending = 0;
  let firstPending: R | undefined;
  matches.forEach((item, position) => {
    include(totals, item);
    if (isAwaiting(item.row)) { pending++; firstPending ??= item.row; }
    const day = flat ? '' : item.day;
    let group = groups.get(day);
    if (position < limit && !group) {
      group = { day, totals: zero(), size: 0, rows: [] };
      groups.set(day, group);
    }
    if (group) {
      group.size++;
      include(group.totals, item);
      if (position < limit) group.rows.push(item);
    }
  });
  return { groups: [...groups.values()], totals, invalidRange, flat, size: matches.length, pending, firstPending };
}
