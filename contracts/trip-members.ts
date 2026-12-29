import { withTimeout } from './ledger-request';
import type { Invitation, Sharing } from './guide-delivery';

export type MemberRow = {
  trip_id: string; user_id: string; role: string; status: string; created_at?: string | null; updated_at?: string | null;
};
export type InviteRow = {
  id: string; trip_id: string; email_normalized: string; role: string; status: string; expires_at: string; created_at: string;
};
export type BackendRow = { trip_id: string; sync_mode: string; status: string; last_health_at: string | null };
type TripRow = { id: string; owner_id: string };

export function cleanInviteRole(value: unknown) {
  return value === 'editor' ? 'editor' as const : 'viewer' as const;
}
export function cleanMemberRole(value: unknown): Exclude<Sharing['role'], 'owner'> {
  // Ownership comes exclusively from trips.owner_id. Missing/malformed rows
  // never grant permission to edit, even on older installations.
  return value === 'admin' || value === 'editor' ? value : 'viewer';
}

function groupByTrip<T extends { trip_id: string }>(rows: T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.trip_id);
    if (group) group.push(row);
    else groups.set(row.trip_id, [row]);
  }
  return groups;
}

function backendHealth(row?: BackendRow) {
  if (!row) return { status: 'missing' as const };
  const status = row.status === 'active' || row.status === 'pending' || row.status === 'disabled' ? row.status : 'error';
  return {
    status: status as 'active' | 'pending' | 'disabled' | 'error',
    syncMode: row.sync_mode === 'dual_write' ? 'dual_write' as const : undefined,
    lastHealthAt: row.last_health_at || undefined,
  };
}

// Project the scoped pull once, not three full table scans per trip. Profile
// RLS intentionally does not expose other accounts. The trip-scoped RPC is
// optional: unavailability cannot prevent receipt sync or revocation.
export async function prepareSharing(
  userId: string, members: MemberRow[], invites: InviteRow[], backends: BackendRow[],
  fetchLabels: (tripIds: string[]) => PromiseLike<{ data: unknown; error?: unknown }>,
) {
  const active = members.filter(row => row.status === 'active');
  const byTrip = groupByTrip(active);
  const pending = groupByTrip(invites.filter(row => row.status === 'pending'));
  const health = new Map(backends.map(b => [b.trip_id, b]));
  const names = new Map<string, string>();
  const tripIds = [...new Set(active.filter(m => m.user_id !== userId).map(m => m.trip_id))];
  if (tripIds.length) {
    const allowed = new Set(active.map(m => m.user_id));
    try {
      const { data, error } = await withTimeout(fetchLabels(tripIds), 5000);
      if (!error && Array.isArray(data)) for (const row of data) {
        if (allowed.has(row?.user_id) && typeof row.display_name === 'string' && row.display_name.trim()) {
          names.set(row.user_id, row.display_name.trim().slice(0, 96));
        }
      }
    } catch { /* use role labels */ }
  }
  const label = (id: string, fallback: string) => id === userId ? 'You' : names.get(id) || fallback;
  function sharingForTrip(row: TripRow) {
    const rows = byTrip.get(row.id) || [];
    const role = row.owner_id === userId ? 'owner' as const : cleanMemberRole(rows.find(m => m.user_id === userId)?.role);
    const manage = role === 'owner' || role === 'admin';
    const roster = [
      { userId: row.owner_id, role: 'owner' as const, status: 'active' as const, displayName: label(row.owner_id, 'Trip owner') },
      ...rows.filter(m => m.user_id !== row.owner_id).map(m => ({
        userId: m.user_id, role: cleanMemberRole(m.role), status: 'active' as const,
        displayName: label(m.user_id, 'Trip member'), joinedAt: m.created_at || undefined, lastActiveAt: m.updated_at || undefined,
      })),
    ];
    const invitations: Invitation[] | undefined = manage ? (pending.get(row.id) || []).map(i => ({
      id: i.id, email: i.email_normalized, role: cleanInviteRole(i.role), status: 'pending',
      expiresAt: i.expires_at, createdAt: i.created_at,
    })) : undefined;
    const pendingInviteCount = invitations?.filter(i => Date.parse(i.expiresAt) > Date.now()).length || 0;
    return {
      role, isShared: role !== 'owner' || roster.length > 1 || pendingInviteCount > 0,
      memberCount: roster.length, pendingInviteCount,
      members: manage ? roster : roster.filter(m => m.userId === userId || m.role === 'owner'),
      invites: invitations, backendHealth: backendHealth(health.get(row.id)),
    };
  }
  return { names, sharingForTrip };
}
