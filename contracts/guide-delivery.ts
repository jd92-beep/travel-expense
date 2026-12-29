import { isTransientSyncErrorMessage, isVersionConflictError } from './ledger-recovery';
import { withTimeout } from './ledger-request';
import type { GuideParty } from './trip-guide';

export type Invitation = {
  id: string; email: string; displayName?: string; token?: string; role: 'editor' | 'viewer';
  status: 'pending' | 'accepted' | 'expired' | 'revoked'; expiresAt: string; createdAt: string;
};
export type Sharing = {
  role: 'owner' | 'admin' | 'editor' | 'viewer'; isShared: boolean; memberCount: number;
  pendingInviteCount: number; invites?: Invitation[];
  members?: Array<{
    userId: string; email?: string; displayName?: string; role: Sharing['role'];
    status: 'active' | 'invited' | 'removed';
  }>;
  backendHealth?: { status: string };
};
type Trip = {
  id: string; supabaseId?: string; sharing?: Sharing; updatedAt: number; createdAt: number;
  notionPageId?: string; sourceId?: string; active: boolean; archived?: boolean;
};
type Ledger<T> = GuideParty & {
  trips?: T[]; activeTripId?: string; peopleByTripId?: Record<string, GuideParty['persons']>;
  shareRatiosByTripId?: Record<string, GuideParty['shareRatios']>;
};
type Item = { payload?: { updatedAt?: number } };

export function guideParty<T extends Trip>(state: Ledger<T>, synced: T): GuideParty | undefined {
  const local = state.trips?.find(t => t.id === synced.id);
  if (!local || local.archived || !synced.supabaseId || (local.supabaseId && local.supabaseId !== synced.supabaseId)
    || (local.sharing && local.sharing.role !== 'owner') || (synced.sharing && synced.sharing.role !== 'owner')) return;
  if (state.activeTripId === synced.id) return { persons: state.persons, shareRatios: state.shareRatios };
  const persons = state.peopleByTripId?.[synced.id];
  if (persons?.length) return { persons, shareRatios: state.shareRatiosByTripId?.[synced.id] || {} };
}

// Acknowledgement of a past push is not permission to change which trip is
// active, replace an intervening local edit, or roll a membership back.
export function mergePushedTrip<T extends Trip>(candidate: T, item: Item, synced: T): T {
  if (candidate.id !== synced.id) return candidate;
  const at = Number(item.payload?.updatedAt || synced.updatedAt || synced.createdAt || 0);
  const changed = at && Number(candidate.updatedAt || candidate.createdAt || 0) > at;
  if (changed) {
    return {
      ...candidate, supabaseId: synced.supabaseId || candidate.supabaseId,
      notionPageId: synced.notionPageId || candidate.notionPageId, sourceId: synced.sourceId || candidate.sourceId,
    };
  }
  return { ...candidate, ...synced, active: candidate.active, sharing: candidate.sharing || synced.sharing };
}

export function mergeInviteDrafts<T extends Trip>(local: T | undefined, remote: T): T {
  const sharing = remote.sharing;
  if (!local?.sharing || !sharing || sharing.role !== local.sharing.role
    || (sharing.role !== 'owner' && sharing.role !== 'admin')
    || !remote.supabaseId || (local.supabaseId && local.supabaseId !== remote.supabaseId)) return remote;
  const prior = local.sharing.invites || [];
  if (!prior.length) return remote;
  // A fresh pull omits bearer tokens by design. Keep the in-memory link
  // only if the same authorized row and validity period are still present.
  const rows = (sharing.invites || []).map(row => {
    const previous = prior.find(p => p.id === row.id && p.role === row.role && p.email === row.email
      && p.status === 'pending' && p.expiresAt === row.expiresAt);
    if (!previous || row.status !== 'pending' || Date.parse(row.expiresAt) <= Date.now()
      || !Number.isFinite(Date.parse(row.expiresAt))) return row;
    return { ...row, displayName: previous.displayName, token: previous.token };
  });
  const drafts = prior.filter(row => row.id.startsWith('local_') && row.status === 'pending'
    && !rows.some(r => r.status === 'pending' && r.email.toLowerCase() === row.email.toLowerCase()));
  return { ...remote, sharing: { ...sharing, invites: [...rows, ...drafts] } };
}

export function acknowledgeInvite<T extends Trip>(trip: T, cloudId: string, draft: Invitation, saved: Invitation): T {
  const sharing = trip.sharing;
  if (!sharing || trip.supabaseId !== cloudId || sharing.role !== 'owner'
    || draft.email !== saved.email || saved.role !== draft.role || !sharing.invites?.some(r => r.id === draft.id)) return trip;
  const invites = sharing.invites.map(row => row.id === draft.id ? { ...saved, displayName: draft.displayName } : row);
  return { ...trip, sharing: { ...sharing, invites, isShared: true,
    pendingInviteCount: invites.filter(r => !r.id.startsWith('local_') && r.status === 'pending').length } };
}

// The invite RPC rotates its token, so a timeout is NOT permission to retry.
// Only drafts captured in the submit event are eligible, never passive sync.
export async function sendGuideInvites<T extends Trip>(
  trip: T, current: () => T | undefined,
  create: (row: Invitation) => Promise<Invitation>, acknowledge: (draft: Invitation, saved: Invitation) => void,
) {
  const drafts = trip.sharing?.invites?.filter(row => row.id.startsWith('local_') && row.status === 'pending') || [];
  if (!drafts.length || !trip.supabaseId) return '';
  let succeeded = 0;
  for (const draft of drafts.slice(0, 8)) {
    const latest = current();
    if (!latest || latest.archived || latest.sharing?.role !== 'owner'
      || (latest.supabaseId && latest.supabaseId !== trip.supabaseId)) break;
    if (!latest.sharing.invites?.some(row => row.id === draft.id)) continue;
    try {
      const saved = await withTimeout(create(draft), 15_000);
      if (draft.email !== saved.email || draft.role !== saved.role || !saved.token) continue;
      acknowledge(draft, saved);
      succeeded++;
    } catch (error) {
      if (isTransientSyncErrorMessage(error)) break;
    }
  }
  return succeeded < drafts.length
    ? '有 ' + (drafts.length - succeeded) + ' 個邀請未能確認。請到「設定 → 旅程共享」檢查或重建連結。'
    : '邀請連結已建立。請到「設定 → 旅程共享」複製畀旅伴，系統唔會寄出電郵。';
}

// Do not persist raw database/provider errors (may include identifiers or row contents).
export function guideFailure(error: unknown) {
  const e = error as { code?: string; status?: number; message?: string; backendError?: string } | undefined;
  const detail = [e?.code, e?.status, e?.message, e?.backendError].join(' ');
  if (isVersionConflictError(detail)) return '旅程版本衝突：本機資料仍在，請先同步雲端版本。';
  if (/row.level security|42501|permission denied|403|存取權/i.test(detail)) return '旅程存取權不足：資料保留喺本機，請核對登入帳戶同權限。';
  if (/401|unauthorized|session|expired/i.test(detail)) return '登入已過期：資料保留喺本機，請重新登入再同步。';
  if (isTransientSyncErrorMessage(detail)) return '網絡暫時中斷，旅程等待同步。';
  return '未能同步新旅程或分帳名單。資料已保留，請到設定檢查同步。';
}

// Persist the trip ID before secondary calls. A stalled invite must not
// strand the trip or repeat a successful server insert on the next launch.
export async function deliverGuide<T extends Trip>(trip: T, requested: boolean, ops: {
  state: () => Ledger<T> | undefined;
  seed: (party: GuideParty) => Promise<void>;
  create: (draft: Invitation) => Promise<Invitation>;
  update: (merge: (candidate: T) => T) => void;
  notice?: (message: string) => void;
}) {
  const state = ops.state();
  if (!state) return;
  const party = guideParty(state, trip);
  if (!party || !trip.supabaseId) throw new Error('旅程存取權已變更');
  const cloudId = trip.supabaseId;
  await ops.seed(party);
  if (!requested) return;
  const message = await sendGuideInvites(trip,
    () => ops.state()?.trips?.find(t => t.id === trip.id), ops.create,
    (draft, saved) => {
      if (ops.state()) ops.update(t => t.id === trip.id ? acknowledgeInvite(t, cloudId, draft, saved) : t);
    });
  if (message && ops.state()?.activeTripId === trip.id) ops.notice?.(message);
}
