import { validToken } from './trip-invitation';
import { partyForTrip, withPartyEdit, type PartyLedger } from './ledger-people';
import { includeInvite, type Invite } from './trip-guide';
import type { Invitation, Sharing } from './guide-delivery';

export type ShareTrip = { id: string; supabaseId?: string; name: string; sharing?: Sharing; archived?: boolean };
export type ShareLedger = Omit<PartyLedger, 'trips'> & {
  autoSync?: boolean; trips?: ShareTrip[]; receipts: Array<{ id: string; tripId?: string; supabaseId?: string; syncStatus?: string }>;
};
export type Role = Sharing['role'];
export type Member = NonNullable<Sharing['members']>[number];
export const roleLabels = { owner: '擁有者', admin: '管理員', editor: '可編輯', viewer: '只讀' };
export const canManage = (role?: Role) => role === 'owner' || role === 'admin';
export const isDraft = (row: Invitation) => row.id.startsWith('local_');
export const inviteActive = (row: Invitation, now: number) =>
  !isDraft(row) && row.status === 'pending' && Date.parse(row.expiresAt) > now;
export const canCopyInvite = (row: Invitation, now: number) =>
  inviteActive(row, now) && validToken(row.token);
export const canChangeMember = (sharing: Sharing, member: Member, actor: string) =>
  canManage(sharing.role) && !!actor && member.status === 'active' && member.role !== 'owner' && member.userId !== actor;

export function sharingOf(trip: ShareTrip): Sharing {
  return trip.sharing || { role: 'owner', memberCount: 1, isShared: false, pendingInviteCount: 0 };
}

export function sharingLabel(trip: ShareTrip) {
  const { memberCount, pendingInviteCount, invites, role } = sharingOf(trip);
  const pending = canManage(role) ? (invites?.filter(r => inviteActive(r, Date.now())).length ?? pendingInviteCount) : 0;
  const drafts = canManage(role) ? invites?.filter(isDraft).length : 0;
  return (memberCount > 1 ? memberCount + ' 人' : role === 'owner' ? '只限自己' : roleLabels[role]) + (pending ? ' · ' + pending + ' 待加入' : '')
    + (drafts ? ' · ' + drafts + ' 草稿' : '');
}

export function pendingOnTrip(state: ShareLedger, id: string) {
  const local = state.receipts.filter(r => r.tripId === id);
  const ids = new Set(local.map(r => r.id));
  const work = new Set(local.filter(r => !r.supabaseId || (r.syncStatus && !['synced','local'].includes(r.syncStatus))).map(r => r.id));
  for (const q of state.syncQueue || []) {
    if (q.status !== 'synced' && (q.payload?.tripId === id || q.entityId === id || ids.has(q.entityId))) work.add(q.entityId);
  }
  return work.size;
}

function updateSharing<S extends ShareLedger>(
  state: S, original: ShareTrip, update: (current: Sharing) => Sharing,
): S {
  const found = state.trips?.find(t => t.id === original.id && t.supabaseId === original.supabaseId);
  if (!found || found.archived) return state;
  const current = sharingOf(found);
  if (!canManage(current.role) || current.role !== sharingOf(original).role) return state;
  const sharing = update(current);
  if (current === sharing) return state;
  // Membership data isn't an itinerary edit. Do not create a false newer trip version.
  return { ...state, trips: state.trips?.map(t => t === found ? { ...t, sharing } : t) };
}

function withInvites(sharing: Sharing, invites: Invitation[], now: number): Sharing {
  const pendingInviteCount = invites.filter(row => inviteActive(row, now)).length;
  return { ...sharing, invites, pendingInviteCount, isShared: sharing.memberCount > 1 || pendingInviteCount > 0 };
}

// A conditional acknowledgement: do not resurrect a revoked invitation, reuse
// an email as identity or add a payer to whichever trip happens to be visible.
export function storeInvitation<S extends ShareLedger>(
  state: S, trip: ShareTrip, draft: Invite, saved: Invitation, personId: string, now: number, replacing?: Invitation,
): S {
  if (!trip.supabaseId || saved.email !== draft.email || saved.role !== draft.role || !canCopyInvite(saved, now)) return state;
  const next = updateSharing(state, trip, sharing => {
    const rows = sharing.invites || [];
    if (replacing && !rows.some(r => r.id === replacing.id && r.email === replacing.email && r.expiresAt === replacing.expiresAt)) return sharing;
    const newer = rows.find(r => r.email === saved.email && r.id !== replacing?.id
      && (r.id !== saved.id || Date.parse(r.expiresAt) > Date.parse(saved.expiresAt)));
    if (newer) return sharing;
    const rest = rows.filter(r => r.id !== saved.id && r.id !== replacing?.id);
    return withInvites(sharing, [{ ...saved, displayName: draft.displayName }, ...rest], now);
  });
  if (next === state || !draft.createAccountingPerson) return next;
  const existing = partyForTrip(next, trip.id);
  if (!existing) return next;
  const updated = includeInvite(existing, draft, personId);
  return updated === existing ? next : withPartyEdit(next, trip.id, updated, now, true);
}

export function removeInvitation<S extends ShareLedger>(state: S, trip: ShareTrip, invitation: Invitation, now: number): S {
  return updateSharing(state, trip, sharing => {
    const invites = (sharing.invites || []).filter(row => row.id !== invitation.id || row.expiresAt !== invitation.expiresAt);
    return withInvites(sharing, invites, now);
  });
}

export function changeMembership<S extends ShareLedger>(
  state: S, trip: ShareTrip, actor: string, member: Member, nextRole: Exclude<Role, 'owner'> | null,
): S {
  return updateSharing(state, trip, sharing => {
    const latest = sharing.members?.find(m => m.userId === member.userId);
    if (!latest || latest.role !== member.role || !canChangeMember(sharing, latest, actor)) return sharing;
    const members = (sharing.members || []).flatMap(row => row.userId !== latest.userId ? [row] : nextRole ? [{ ...row, role: nextRole }] : []);
    const memberCount = nextRole ? sharing.memberCount : Math.max(1, sharing.memberCount - 1);
    return { ...sharing, members, memberCount, isShared: memberCount > 1 || sharing.pendingInviteCount > 0 };
  });
}

export function sharingError(cause: unknown) {
  const { code, message } = (cause || {}) as { code?: string; message?: string };
  const text = code + ' ' + message;
  if (/already a trip member/i.test(text)) return '對方已經係成員。請重新整理成員名單。';
  if (/own email|invalid invite email/i.test(text)) return '請用旅伴嘅有效電郵地址。';
  if (/42501|admin role|permission|not found|expired|revoked/i.test(text)) return '權限或邀請已改變。請重新整理旅程共享。';
  return '暫時未能確認結果，請先重新整理旅程共享再試。';
}
