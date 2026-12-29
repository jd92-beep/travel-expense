import { isRepayment, type SettlementLine } from './settlement';

const methods = ['equal', 'shares', 'exact', 'percent', 'adjustment', 'itemized'] as const;
type Method = typeof methods[number];
type Source = { splitType?: unknown; splits?: unknown; payers?: unknown };
type Raw = Record<string, unknown>;
type Member = { id: string; name: string; emoji?: string };

function valid(ok: unknown): asserts ok {
  if (!ok) throw new RangeError('收據分帳明細無效，未有套用這次同步。');
}

function object(value: unknown): Raw {
  valid(!!value && typeof value === 'object' && !Array.isArray(value));
  return value as Raw;
}

function id(value: unknown): string {
  valid(typeof value === 'string' && value.trim() && value.length <= 256
    && !['__proto__', 'constructor', 'prototype'].includes(value) && !/[\u0000-\u001f]/.test(value));
  return value;
}

function number(value: unknown): number {
  valid(typeof value === 'number' || (typeof value === 'string' && /^-?(?:\d+\.?\d*|\.\d+)$/.test(value.trim())));
  const n = Number(value);
  valid(Number.isFinite(n));
  return n;
}

function lines(value: unknown) {
  if (value == null) return;
  valid(Array.isArray(value) && value.length <= 10_000);
  return value.length ? value.map(object) : undefined;
}

// Decode only named accounting fields. Never filter out an invalid participant
// or coerce null/blank to zero: that would silently change who owes whom.
// Legacy refund lines may contain signed amounts.
export function allocationFields({ splitType, splits, payers }: Source) {
  valid(splitType == null || splitType === '' || methods.includes(splitType as Method));
  return {
    splitType: (splitType || undefined) as Method | undefined,
    splits: lines(splits)?.map(s => ({
      personId: id(s.personId),
      ...(s.amount == null ? {} : { amount: number(s.amount) }),
      ...(s.pct == null ? {} : { pct: number(s.pct) }),
      ...(s.weight == null ? {} : { weight: number(s.weight) }),
      ...(s.adjust == null ? {} : { adjust: number(s.adjust) }),
    })),
    payers: lines(payers)?.map(p => ({ personId: id(p.personId), amount: number(p.amount) })),
  };
}

export const ALLOCATION_COLUMN = 'Travel Expense · Allocation';

// A dedicated receipt column, never a generic JSON field, Trip JSON or note.
// Scope it to both identity keys so a pasted value cannot change another row.
// The value is not an authority for visibility, ownership or any sync flag.
export function mirrorAllocationProperties(
  row: SettlementLine & { sourceId?: string }, tripId: string, available: boolean,
) {
  valid(row.visibility !== 'private');
  const settlement = isRepayment(row);
  const fields = allocationFields(row);
  const structured = settlement || fields.splitType || fields.splits || fields.payers
    || (row.beneficiaryId && row.beneficiaryId !== row.personId);
  if (!available) {
    if (structured) throw new Error('Notion 缺少「' + ALLOCATION_COLUMN + '」文字欄，無法安全同步分帳或還款。');
    return {};
  }
  // An explicit reset must also clear a stale structured allocation in Notion.
  if (!structured) return { [ALLOCATION_COLUMN]: { rich_text: [] } };
  const json = JSON.stringify({
    v: 1, sourceId: id(row.sourceId || row.id), tripId: id(tripId),
    recordKind: settlement ? 'settlement' : 'expense',
    splitMode: settlement || row.splitMode === 'private' ? 'private' : 'shared',
    personId: row.personId ? id(row.personId) : undefined,
    beneficiaryId: row.beneficiaryId ? id(row.beneficiaryId) : undefined,
    ...fields,
  });
  valid(json.length <= 120_000);
  const chunks = json.match(/[\s\S]{1,900}/gu) || [];
  valid(chunks.length <= 80);
  return { [ALLOCATION_COLUMN]: { rich_text: chunks.map(content => ({ text: { content } })) } };
}

export function readMirrorAllocation(raw: string, sourceId: string, tripId?: string) {
  if (!raw) return;
  valid(raw.length <= 120_000);
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new RangeError('Notion 分帳明細無法讀取，未有套用這次同步。'); }
  const data = object(value);
  valid(data.v === 1 && data.sourceId === id(sourceId) && data.tripId === id(tripId));
  valid(data.recordKind === 'settlement' || data.recordKind === 'expense');
  valid(data.splitMode === 'private' || data.splitMode === 'shared');
  const settlement = data.recordKind === 'settlement';
  const personId = data.personId == null ? undefined : id(data.personId);
  const beneficiaryId = data.beneficiaryId == null ? undefined : id(data.beneficiaryId);
  const fields = allocationFields(data);
  valid(!settlement || (personId && beneficiaryId && personId !== beneficiaryId && data.splitMode === 'private'
    && !fields.payers && !fields.splits && !fields.splitType));
  return {
    ...fields, personId, beneficiaryId, recordKind: data.recordKind as 'settlement' | 'expense',
    splitMode: data.splitMode as 'private' | 'shared', isSettlement: settlement,
  };
}

// A legacy column can have emoji prefixes and non-normalized characters. No
// substring matches ('Ann' != 'Anna') or reassignment to the first participant.
export function mirrorMember(text: string, people: Member[], fallback?: string) {
  const normalize = (s: string) => s.normalize('NFKC').trim().replace(/\s+/gu, ' ');
  const target = normalize(text);
  if (!target) return fallback;
  const matches = people.filter(p => [p.id, p.name, (p.emoji || '') + ' ' + p.name].some(v => normalize(v) === target));
  if (matches.length === 1) return matches[0].id;
  // Preserve the unresolved identity as an unselectable id; settlement will
  // request correction, instead of making the first person responsible.
  return 'unresolved-notion-member';
}
