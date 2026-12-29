// Both backends issue a 32-byte hex value. Nothing else in a fragment (OAuth
// callbacks, tabs, etc.) is a trip link. Never send a fragment to diagnostics.
export const PENDING_INVITE = 'travel-expense:pending-invite:v2';
export const LEGACY_INVITE = 'travel-expense:pending-invite-token';
const MAX_AGE = 30 * 60_000; // local hand-off, not the server's invitation lifetime
export const validToken = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{64}$/i.test(s);

export type Handoff = { token: string; expires: number };
export function inviteFromHash(hash: string, now: number): Handoff | null {
  if (!/^#accept-invite(?:\?|$)/.test(hash)) return null;
  const tokens = new URLSearchParams(hash.slice('#accept-invite?'.length)).getAll('token');
  return { token: tokens.length === 1 && validToken(tokens[0]) ? tokens[0] : '', expires: now + MAX_AGE };
}

export function restoredInvite(record: string | null, legacy: string | null, now: number): Handoff | null {
  if (record) {
    try {
      const value = JSON.parse(record);
      if (validToken(value?.token) && Number.isFinite(value.expires) && value.expires > now && value.expires <= now + MAX_AGE) {
        return { token: value.token, expires: value.expires };
      }
    } catch { /* malformed or expired hand-off */ }
  }
  return validToken(legacy) ? { token: legacy, expires: now + MAX_AGE } : null;
}

export function rejectedInvite(error: unknown) {
  const { message, code } = (error ?? {}) as { message?: string; code?: string };
  if (code === 'P0002' || /not found|not pending|expired|invalid invite|revoked|already accepted/i.test(String(message))) {
    return { terminal: true, text: '邀請已用過、已過期或已取消。請聯絡旅程管理員。' };
  }
  if (code === '42501' || code === '28000' || /email|must be verified/i.test(String(message))) {
    return { terminal: false, text: '請確認電郵已驗證。如果登入咗其他帳號，請登出，再用受邀電郵開啟原本連結。' };
  }
  return { terminal: false, text: '暫時確認唔到結果。請檢查網絡同旅程列表，再決定要唔要重試。' };
}

export function invitedTrip<T extends { id: string; supabaseId?: string; archived?: boolean }>(trips: T[] | undefined, id: string) {
  // An app id can collide with a cloud UUID belonging to another owner.
  // Only a synced row can confirm which trip the RPC returned.
  if (!id) return undefined;
  const matches = (trips || []).filter(row => !row.archived && row.supabaseId === id);
  return matches.length === 1 ? matches[0] : undefined;
}

/** A mismatched or incomplete acknowledgement is not a usable share link. */
export function invitationResult(
  data: unknown, expected: { email: string; role: 'viewer' | 'editor'; displayName?: string }, now = Date.now(),
): import('./guide-delivery').Invitation {
  const row = (Array.isArray(data) && data.length === 1 ? data[0] : data) as Record<string, unknown> | null;
  if (!row || typeof row.invite_id !== 'string' || !row.invite_id || row.invite_id.startsWith('local_')
    || !validToken(row.token) || typeof row.email_normalized !== 'string'
    || row.email_normalized.trim().toLowerCase() !== expected.email || row.role !== expected.role
    || typeof row.expires_at !== 'string' || !(Date.parse(row.expires_at) > now)) throw new Error('Invalid invitation response');
  return {
    id: row.invite_id, email: expected.email, displayName: expected.displayName, role: expected.role,
    status: 'pending', expiresAt: row.expires_at, createdAt: new Date(now).toISOString(), token: row.token,
  };
}
