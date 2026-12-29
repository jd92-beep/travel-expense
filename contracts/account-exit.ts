import { withTimeout } from './ledger-request';

export type ExitKind = 'clear' | 'delete';
export type ExitAction = (kind: ExitKind, confirmation: string) => Promise<void>;
type User = { id: string; email?: string };
type DeleteOps = {
  verify: () => PromiseLike<{ data: { user: User | null }; error: unknown }>;
  session: () => PromiseLike<{ data: { session: { user: User } | null }; error: unknown }>;
  active: () => boolean;
  remove: (signal: AbortSignal) => PromiseLike<{ error: unknown; status: number }>;
};

export class ExitIssue extends Error {
  constructor(readonly reason: 'identity' | 'failed' | 'unknown' | 'pending') {
    super(reason);
  }
}
export function exitMessage(issue: unknown) {
  const reason = issue instanceof ExitIssue && issue.reason;
  if (reason === 'pending') return '有另一個帳戶操作進行中，請稍候。';
  if (reason === 'failed') return '雲端未接受刪除要求。本機帳本已保留，請稍後再試或聯絡支援。';
  if (reason === 'unknown') return '未能確認雲端結果。未有清除本機資料，亦唔會自動重試。請先核對帳戶狀態。';
  return '未能核對目前帳戶。請檢查網絡同登入電郵，再試一次。';
}

export function matchesEmail(email?: string | null, confirmation = '') {
  const normalized = email?.trim().toLowerCase();
  return !!normalized && /^[^\s@]+@[^\s@]+$/.test(normalized) && normalized === confirmation.trim().toLowerCase();
}

// Only the initiating token may authorize delete_own_user_account. Check
// server identity first and the *current* SDK session again afterwards. A
// session transition or a stale cached email invalidates the confirmation.
export async function deleteConfirmedAccount(user: User, confirmation: string, ops: DeleteOps) {
  const same = (candidate?: User | null) => !!candidate && !!user.id && candidate.id === user.id
    && matchesEmail(candidate.email, confirmation);
  if (!same(user) || !ops.active()) throw new ExitIssue('identity');
  try {
    const verified = await withTimeout(ops.verify(), 12_000);
    if (verified.error || !same(verified.data.user) || !ops.active()) throw new ExitIssue('identity');
    const current = await withTimeout(ops.session(), 8_000);
    if (current.error || !same(current.data.session?.user) || !ops.active()) throw new ExitIssue('identity');
  } catch {
    throw new ExitIssue('identity');
  }

  // Notion and exports are separate copies. There is no atomic cross-service
  // delete: never archive a mirror, reset the device or sign out on rejection.
  const request = new AbortController();
  try {
    const result = await withTimeout(ops.remove(request.signal), 30_000);
    if (result.error || ![200, 204].includes(result.status)) {
      throw new ExitIssue(result.status >= 400 && result.status < 500 ? 'failed' : 'unknown');
    }
  } catch (error) {
    request.abort();
    if (error instanceof ExitIssue) throw error;
    throw new ExitIssue('unknown');
  }
}

export type Footprint = {
  trips?: Array<{ id: string; supabaseId?: string }>;
  receipts: Array<{ id: string; supabaseId?: string; syncStatus?: string; ledgerSyncStatus?: string }>;
  syncQueue?: Array<{ type: string; entityId: string; status: string }>;
};

export function accountFootprint(state: Footprint) {
  const trips = state.trips || [];
  const local = new Set<string>();
  for (const t of trips) if (!t.supabaseId) local.add('trip:' + t.id);
  for (const r of state.receipts) if (!r.supabaseId || (r.syncStatus && !['local','synced'].includes(r.syncStatus))
    || (r.ledgerSyncStatus && r.ledgerSyncStatus !== 'synced')) {
    local.add('receipt:' + r.id);
  }
  for (const item of state.syncQueue || []) if (item.status !== 'synced') {
    local.add((item.type === 'delete-receipt' ? 'receipt' : item.type) + ':' + item.entityId);
  }
  return { trips: trips.length, expenses: state.receipts.length, unconfirmed: local.size };
}
