import { allocateUnits, groupWeights, integerWeights, majorUnits, minorUnits, moneyText } from './ledger-money';

type Person = { id: string; name: string };
type Split = { personId: string; weight?: number; pct?: number; amount?: number; adjust?: number };
type Kind = { category?: string; recordKind?: string; isSettlement?: boolean };
export type SettlementLine = Kind & {
  id: string; date: string; store: string; total: number; currency?: string; originalCurrency?: string;
  personId?: string; beneficiaryId?: string; visibility?: string; splitMode?: string;
  splitType?: string; splits?: Split[]; payers?: { personId: string; amount: number }[]; deletedAt?: number;
  ledgerSyncStatus?: string;
};

export function isRepayment(row: Kind): boolean {
  return row.recordKind === 'settlement' || row.isSettlement === true || row.category === 'settlement';
}

// Compatibility marker shared by historical imports, both editors,
// budget projections and settlements. Only approval removes the marker.
export function isAwaiting(row?: { store?: string } | null) {
  return typeof row?.store === 'string' && row.store.startsWith('⏳ ');
}
export function merchantName(store: string) {
  return String(store || '').trim().replace(/^(?:⏳(?:\s+|$))+/u, '').trim();
}

export function isExpenseReceipt(row: Kind & { store?: string; deletedAt?: number }): boolean {
  return !row.deletedAt && !isAwaiting(row) && !isRepayment(row);
}

export type LedgerSettlement<P extends Person> = {
  currency: string;
  transfers: { from: P; to: P; amount: number }[];
  balances: (P & { balance: number; paidShared: number; shouldPayShared: number; repaidNet: number })[];
  sharedTotal: number;
  sharedByPayer: number[];
  privateByOwner: number[];
  paidByPerson: number[];
  crossPrivate: { payerIdx: number; benIdx: number; amount: number; payer: P; beneficiary: P; store: string; date: string; id: string }[];
  paymentCount: number;
  problems: { id: string; message: string; store: string; date: string }[];
};

// Removing an explicitly referenced participant would silently reassign a
// purchase or break a structured split. Old rows implicitly belong to person 1.
export function refersToPerson(row: SettlementLine, id: string, firstId?: string): boolean {
  return !row.deletedAt && ((row.personId || firstId) === id || row.beneficiaryId === id
    || (Array.isArray(row.payers) && row.payers.some(p => p?.personId === id))
    || (Array.isArray(row.splits) && row.splits.some(p => p?.personId === id)));
}

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new RangeError(message);
}

function nonnegative(n: number | undefined) {
  check(typeof n === 'number' && Number.isFinite(n) && n >= 0, '分帳比例無效');
  return n;
}

// Splits, adjustments and multiple payments are recorded in receipt currency,
// not trip currency. Validate them there, then apportion the converted total
// once, so a per-person conversion cannot manufacture a cent.
function amountWeights(rows: Split[], source: number, currency: string, label: string) {
  const amounts = rows.map(s => {
    check(typeof s.amount === 'number' && Number.isFinite(s.amount), label + '金額無效');
    return minorUnits(s.amount, currency);
  });
  // Old refund rows use either signed amounts or unsigned magnitudes.
  const negative = source < 0 && amounts.some(n => n < 0);
  const positive = amounts.map(n => negative ? -n : n);
  check(positive.every(n => n >= 0) && positive.reduce((a, b) => a + b, 0) === Math.abs(source), label + '合計與收據金額不符');
  return positive.map(n => BigInt(n));
}

function splitWeights(row: SettlementLine, splits: Split[], source: number, currency: string): bigint[] {
  switch (row.splitType || 'equal') {
    case 'equal': return splits.map(() => 1n);
    case 'shares': return integerWeights(splits.map(s => nonnegative(s.weight ?? 0)));
    case 'percent': {
      const percent = splits.map(s => nonnegative(s.pct));
      check(Math.abs(percent.reduce((a, b) => a + b, 0) - 100) <= 1e-6, '分帳百分比合計須為 100%');
      return integerWeights(percent);
    }
    case 'exact':
    case 'itemized': return amountWeights(splits, source, currency, '分攤');
    case 'adjustment': {
      const extra = splits.map(s => minorUnits(nonnegative(s.adjust ?? 0), currency));
      const base = Math.abs(source) - extra.reduce((a, b) => a + b, 0);
      check(base >= 0, '額外分攤超過收據金額');
      return extra.map(n => BigInt(base) + BigInt(n) * BigInt(splits.length));
    }
    default: throw new RangeError('未支援的分帳方式');
  }
}

type Allocation = [index: number, units: number][];
function allocateRows(rows: Split[], weights: bigint[], units: number, index: Map<string, number>): Allocation {
  const byId = new Map<string, bigint>();
  rows.forEach((r, i) => {
    check(index.has(r.personId), '找不到分帳成員');
    byId.set(r.personId, (byId.get(r.personId) || 0n) + weights[i]);
  });
  const ids = Array.from(byId.keys());
  const allocations = allocateUnits(units, Array.from(byId.values()), ids);
  return ids.map((id, i) => [index.get(id)!, allocations[i]]);
}

// Match equal debts first. Then reduce at least one remaining balance to zero
// per step, without an arbitrary cap on the number of companions.
export function matchBalances<P extends Person>(persons: P[], balances: number[], currency: string) {
  check(balances.every(Number.isSafeInteger) && balances.reduce((a, b) => a + BigInt(b), 0n) === 0n, '分帳總額未平衡');
  const rows = persons.map((person, i) => ({ person, amount: balances[i] }));
  const sorted = (sign: number) => rows.filter(row => row.amount * sign > 0).sort((a, b) =>
    Math.abs(b.amount) - Math.abs(a.amount) || (a.person.id < b.person.id ? -1 : a.person.id > b.person.id ? 1 : 0));
  const debtors = sorted(-1);
  const creditors = sorted(1);
  const transfers: LedgerSettlement<P>['transfers'] = [];
  const pay = (debtor: typeof rows[number], creditor: typeof rows[number]) => {
    const amount = Math.min(-debtor.amount, creditor.amount);
    transfers.push({ from: debtor.person, to: creditor.person, amount: majorUnits(amount, currency) });
    debtor.amount += amount;
    creditor.amount -= amount;
  };
  const exact = new Map<number, typeof rows>();
  for (const row of [...creditors].reverse()) {
    if (!exact.has(row.amount)) exact.set(row.amount, []);
    exact.get(row.amount)!.push(row);
  }
  for (const debtor of debtors) {
    const same = exact.get(-debtor.amount)?.pop();
    if (same) pay(debtor, same);
  }
  let cursor = 0;
  for (const debtor of debtors) {
    while (debtor.amount < 0) {
      while (creditors[cursor]?.amount === 0) cursor++;
      check(creditors[cursor], '分帳總額未平衡');
      pay(debtor, creditors[cursor]);
    }
  }
  return transfers;
}

export function settleLedger<P extends Person, R extends SettlementLine>(
  persons: P[], receipts: R[], ratios: Record<string, number> | undefined, currency: string, converted: (r: R) => number,
): LedgerSettlement<P> {
  const ids = persons.map(p => p.id);
  const index = new Map(ids.map((id, i) => [id, i]));
  const zero = () => persons.map(() => 0);
  const shared = zero(), paid = zero(), owed = zero(), personal = zero(), repayment = zero();
  const crossPrivate: LedgerSettlement<P>['crossPrivate'] = [];
  const problems: LedgerSettlement<P>['problems'] = [];
  let sharedTotal = 0, byGroupRatio = 0, paymentCount = 0;
  const major = (n: number) => majorUnits(n, currency);
  const member = (id: string | undefined, message: string) => {
    const i = id === undefined ? undefined : index.get(id);
    check(i !== undefined, message);
    return i;
  };
  const issue = (r: R, message: string) => problems.push({ id: r.id, store: r.store, date: r.date, message });
  for (const r of receipts) {
    if (r.deletedAt || r.store?.startsWith('⏳ ')) continue;
    try {
      check(Number.isFinite(r.total), '收據金額無效');
      const amount = minorUnits(converted(r), currency);
      if (!amount && !r.total && !isRepayment(r) && !r.payers?.length && !r.splits?.length) continue;
      // Never infer group debt from a hidden record, even for a malformed
      // older row. Only its owner's private spending may change.
      if (r.visibility === 'private') {
        const owner = index.get(r.personId || ids[0]);
        if (owner !== undefined && !isRepayment(r)) {
          personal[owner] += amount;
          paid[owner] += amount;
        }
        continue;
      }
      check(r.ledgerSyncStatus !== 'conflict', '有未處理的同步衝突');
      if (isRepayment(r)) {
        const from = member(r.personId, '還款缺少付款人');
        const to = member(r.beneficiaryId, '還款缺少收款人');
        check(from !== to && amount > 0 && r.total > 0 && !r.payers?.length && !r.splits?.length, '請核對還款人及金額');
        repayment[from] += amount;
        repayment[to] -= amount;
        paymentCount++;
        continue;
      }
      const sourceCurrency = r.currency || r.originalCurrency || currency;
      const source = minorUnits(r.total, sourceCurrency);
      const payers: Allocation = r.payers?.length
        ? allocateRows(r.payers, amountWeights(r.payers, source, sourceCurrency, '付款'), amount, index)
        : [[member(r.personId || ids[0], '找不到付款人'), amount]];
      if (r.splitMode === 'private') {
        const beneficiary = member(r.beneficiaryId || r.personId || ids[0], '找不到受惠人');
        personal[beneficiary] += amount;
        for (const [payer, units] of payers) {
          paid[payer] += units;
          if (beneficiary === payer || !units) continue;
          crossPrivate.push({
            payerIdx: payer, benIdx: beneficiary, amount: major(units), payer: persons[payer],
            beneficiary: persons[beneficiary], store: r.store, date: r.date, id: r.id,
          });
        }
      } else {
        // Keep legacy rows in a single pool. Splitting ten one-cent rows
        // individually would charge the same person ten times.
        if (r.splits?.length) {
          const weights = splitWeights(r, r.splits, source, sourceCurrency);
          const distribution = allocateRows(r.splits, weights, amount, index);
          for (const [i, units] of distribution) owed[i] += units;
        } else {
          check(!r.splitType || r.splitType === 'equal', '缺少分帳明細');
          byGroupRatio += amount;
        }
        for (const [i, units] of payers) {
          shared[i] += units;
          paid[i] += units;
        }
        sharedTotal += amount;
      }
    } catch (error) {
      if (r.visibility !== 'private') issue(r, error instanceof RangeError ? error.message : '收據分帳資料無效');
    }
  }
  const transfers: LedgerSettlement<P>['transfers'] = [];
  if (persons.length) {
    try {
      check(index.size === persons.length && ids.every(Boolean), '找不到唯一成員');
      check([sharedTotal, ...paid, ...owed, ...shared, ...personal, ...repayment].every(Number.isSafeInteger), '金額過大，請核對紀錄');
      const group = allocateUnits(byGroupRatio, groupWeights(ids, ratios), ids);
      group.forEach((units, i) => { owed[i] += units; });
      const net = paid.map((units, i) => units - personal[i] - owed[i] + repayment[i]);
      // Partial results are never safe to send as instructions to pay.
      if (!problems.length) {
        const matched = matchBalances(persons, net, currency);
        const names = persons.map(p => (p.name || '').trim().normalize('NFKC').toLocaleLowerCase('en-US'));
        if (matched.length && (!names.every(Boolean) || new Set(names).size !== names.length)) {
          problems.push({ id: '', store: '', date: '', message: '請為每位旅伴設定不同的名字，以免轉錯帳' });
        } else transfers.push(...matched);
      }
    } catch {
      problems.push({ id: '', store: '', date: '', message: '分帳未能平衡，請核對金額及比例' });
    }
  }
  const balances = persons.map((p, i) => ({
    ...p, balance: major(paid[i] - personal[i] - owed[i] + repayment[i]),
    paidShared: major(shared[i]), shouldPayShared: major(owed[i]), repaidNet: major(repayment[i]),
  }));
  return {
    transfers, balances, currency, sharedTotal: major(sharedTotal), paymentCount, problems, crossPrivate,
    sharedByPayer: shared.map(major), privateByOwner: personal.map(major), paidByPerson: paid.map(major),
  };
}

// Explicit user action only. Do not include receipt titles, private costs,
// emails, dates or even the trip name in a pasteable payment plan.
export function settlementText<P extends Person>(plan: LedgerSettlement<P>): string {
  if (plan.problems.length || !plan.transfers.length) return '';
  const name = (p: P) => p.name.replace(/[\n\r\t\u202a-\u202e\u2066-\u2069]/g, ' ').trim();
  return ['分帳建議 · ' + plan.currency, ...plan.transfers.map(t =>
    name(t.from) + ' → ' + name(t.to) + '  ' + plan.currency + ' ' + moneyText(t.amount, plan.currency))].join('\n');
}
