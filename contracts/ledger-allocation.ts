import { majorUnits, minorUnits, moneyText, sharePercents } from './ledger-money';
import { allocationFields } from './ledger-allocation-wire';
import { amountEntry } from './repayment';
import { settleLedger, type SettlementLine } from './settlement';

export type AllocationMember = { id: string; name: string };
export type AllocationMethod = 'group' | 'equal' | 'shares' | 'percent' | 'exact' | 'adjustment' | 'itemized';
type Amounts = Record<string, string>;
type Split = NonNullable<SettlementLine['splits']>[number];
type Payment = NonNullable<SettlementLine['payers']>[number];

export type AllocationDraft = {
  method: AllocationMethod;
  selected: string[];
  shares: Amounts;
  multiple: boolean;
  paid: Amounts;
  // Keep legacy itemized / duplicate lines intact until explicitly replaced.
  originalSplits?: Split[];
  originalPayers?: Payment[];
  unsupported?: boolean;
};

export function allocationDraft(receipt: Partial<SettlementLine> | undefined | null, people: AllocationMember[]): AllocationDraft {
  let original;
  try {
    original = allocationFields(receipt || {});
  } catch {
    return { ...allocationDraft(null, people), unsupported: true };
  }
  const splits = original.splits || [];
  const payers = original.payers || [];
  const method = receipt?.splitType || (splits.length ? 'equal' : 'group');
  const supported = ['equal', 'shares', 'percent', 'exact', 'adjustment', 'itemized', 'group'].includes(method);
  const value = (s: Split) => method === 'percent' ? s.pct : method === 'shares' ? s.weight : method === 'adjustment' ? s.adjust : s.amount;
  return {
    method: supported ? method as AllocationMethod : 'group',
    selected: splits.length ? Array.from(new Set(splits.map(s => s.personId))) : people.map(p => p.id),
    shares: Object.fromEntries(splits.map(s => [s.personId, String(value(s) ?? '')])),
    multiple: payers.length > 0,
    paid: Object.fromEntries(payers.map(p => [p.personId, String(p.amount)])),
    originalSplits: splits.length ? splits : undefined,
    originalPayers: payers.length ? payers : undefined,
    unsupported: !supported || !!receipt?.splitType && !splits.length && method !== 'equal',
  };
}

export function chooseMethod(draft: AllocationDraft, method: AllocationMethod, people: AllocationMember[]): AllocationDraft {
  const selected = people.map(p => p.id).filter(id => draft.method === 'group' || draft.selected.includes(id));
  const percent = method === 'percent' ? sharePercents(selected) : [];
  const shares = Object.fromEntries(selected.map((id, i) =>
    [id, method === 'percent' ? String(percent[i]) : method === 'shares' ? '1' : '']));
  return { ...draft, method, selected, shares, originalSplits: undefined };
}

function parseParts(text: string): number | null {
  const raw = text.trim().normalize('NFKC');
  if (!/^(?:\d+(?:\.\d{0,4})?|\.\d{1,4})$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 && value <= 1_000_000 ? value : null;
}

export function allocationRemainder(values: Amounts, except: string, ids: string[], total: number, currency: string): string {
  if (!Number.isFinite(total) || total <= 0) return '';
  const percent = currency === '%';
  let left = percent ? 1_000_000 : minorUnits(total, currency);
  for (const id of ids) {
    if (id === except || !values[id]) continue;
    const amount = percent ? parseParts(values[id]) : amountEntry(values[id], currency);
    if (amount == null) return '';
    left -= percent ? Math.round(amount * 10_000) : minorUnits(amount, currency);
  }
  return left >= 0 ? String(percent ? left / 10_000 : majorUnits(left, currency)) : '';
}

type Assignment = { splitType?: Exclude<AllocationMethod, 'group'>; splits?: Split[]; payers?: Payment[]; personId?: string; beneficiaryId?: string };
type AllocationResult = { error?: string; preview?: Record<string, number>; fields: Assignment };

function requireNumber(n: number | null, message: string): number {
  if (n == null || !Number.isFinite(n)) throw new RangeError(message);
  return n;
}

function checkTotal(values: Array<{ amount?: number }>, total: number, currency: string, label: string) {
  const units = values.reduce((sum, row) => sum + minorUnits(requireNumber(row.amount ?? null, label + '金額無效'), currency), 0);
  const delta = minorUnits(total, currency) - units;
  if (delta) throw new RangeError(label + (delta > 0 ? '尚欠 ' : '超出 ') + currency + ' ' + moneyText(majorUnits(Math.abs(delta), currency), currency));
}

// The preview and committed payload share the exact same result. A blank input
// while typing must not become zero and silently redistribute a bill.
export function resolveAllocation(
  draft: AllocationDraft, persons: AllocationMember[], ratios: Record<string, number>,
  mode: 'shared' | 'private', payer: string, total: number | null, currency: string, beneficiaryId?: string,
): AllocationResult {
  const fields: Assignment = { payers: undefined, splits: undefined, splitType: undefined, personId: payer };
  const ids = persons.map(p => p.id);
  const custom = mode === 'shared' && draft.method !== 'group';
  try {
    if (draft.unsupported) throw new RangeError('原有分攤資料不完整，請重設分攤後再輸入。');
    if (!draft.multiple && !ids.includes(payer)) throw new RangeError('請重新選擇付款人。');
    if (mode === 'private' && !ids.includes(beneficiaryId || payer)) throw new RangeError('請重新選擇受惠人。');
    if (!custom && !draft.multiple) return { fields };
    if (total == null || total <= 0 || amountEntry(String(total), currency) == null) {
      throw new RangeError('自訂分帳需要有效的正數金額，請核對幣種及小數位。');
    }
    if (draft.multiple) {
      const paid = draft.originalPayers || ids.flatMap(id => {
        if (!draft.paid[id]?.trim()) return [];
        const n = requireNumber(amountEntry(draft.paid[id], currency), '請核對每位付款人的金額及小數位。');
        return n > 0 ? [{ personId: id, amount: n }] : [];
      });
      if (!draft.originalPayers && paid.length < 2) throw new RangeError('請填寫最少兩位付款人的金額，或取消多人付款。');
      checkTotal(paid, total, currency, '多人付款合計');
      fields.payers = paid;
      fields.personId = paid.find(p => p.amount > 0)?.personId;
    }
    if (custom && draft.method !== 'group') {
      if (!draft.selected.length) throw new RangeError('請最少選一位分攤者。');
      fields.splitType = draft.method;
      fields.splits = draft.originalSplits || draft.selected.map(personId => {
        const text = draft.shares[personId] || '';
        switch (draft.method) {
          case 'percent': return { personId, pct: requireNumber(parseParts(text), '請填妥每位旅伴的百分比。') };
          case 'shares': return { personId, weight: requireNumber(parseParts(text), '請填妥每位旅伴的份數。') };
          case 'exact': return { personId, amount: requireNumber(amountEntry(text, currency), '請填妥每位旅伴的分攤金額。') };
          case 'adjustment': return { personId, adjust: requireNumber(amountEntry(text || '0', currency), '請核對額外分攤金額。') };
          case 'itemized': throw new RangeError('請保留原有品項分攤，或改用另一種分攤方式。');
          default: return { personId };
        }
      });
      if (draft.method === 'exact' || draft.method === 'itemized') checkTotal(fields.splits, total, currency, '分攤合計');
    }
    if (mode === 'private' && draft.multiple) fields.beneficiaryId = beneficiaryId || payer;
    const line = { ...fields, splitMode: mode, beneficiaryId: fields.beneficiaryId || beneficiaryId, total, currency, date: '', id: 'preview', store: '' };
    const plan = settleLedger(persons, [line], ratios, currency, r => r.total);
    if (plan.problems.length) throw new RangeError(plan.problems[0].message);
    return {
      fields,
      preview: mode === 'shared' ? Object.fromEntries(plan.balances.map(p => [p.id, p.shouldPayShared])) : undefined,
    };
  } catch (e) {
    return { fields, error: e instanceof RangeError ? e.message : '分帳資料無效，請核對後再儲存。' };
  }
}
