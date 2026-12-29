import { TripSharing } from '../../../../contracts/ui/TripSharing';
import { sharingLabel } from '../../../../contracts/trip-sharing';
import { afterLeavingTrip } from '../../../../contracts/ledger-access';
import { withTimeout } from '../../../../contracts/ledger-request';
import type { Session } from '@supabase/supabase-js';
import { Users } from 'lucide-react';
import { AccordionCard } from '../../components/AccordionCard';
import { DEFAULT_STATE } from '../../lib/constants';
import {
  createSupabaseTripInvite, inviteLinkForToken, leaveSupabaseTrip, removeSupabaseTripMember,
  revokeSupabaseTripInvite, updateSupabaseTripMemberRole,
} from '../../lib/supabase';
import type { SettingsContext } from './shared';

export function TripSharingSection({ ctx, sharingSession }: { ctx: SettingsContext; sharingSession: Session | null }) {
  const { state, setState, currentTrip, busy, onPull, onPush, cloudSyncAvailable } = ctx;
  return (
    <AccordionCard id="settings-trip-sharing" eyebrow="共享" title="旅程共享" icon={<Users />}
      meta={<span className="pill">{sharingLabel(currentTrip)}</span>}>
      <TripSharing trip={currentTrip} state={state} setState={setState} busy={!!busy} refresh={onPull} push={onPush}
        api={cloudSyncAvailable && sharingSession ? {
          account: sharingSession.user.id, email: sharingSession.user.email || '',
          link: inviteLinkForToken,
          create: draft => createSupabaseTripInvite(sharingSession, currentTrip, draft),
          revoke: id => revokeSupabaseTripInvite(sharingSession, id),
          role: (id, role) => updateSupabaseTripMemberRole(sharingSession, currentTrip, id, role),
          remove: id => removeSupabaseTripMember(sharingSession, currentTrip, id),
          leave: async () => {
            await withTimeout(leaveSupabaseTrip(sharingSession, currentTrip));
            setState(prev => afterLeavingTrip(prev, currentTrip, DEFAULT_STATE.persons));
          },
        } : undefined} />
    </AccordionCard>
  );
}
