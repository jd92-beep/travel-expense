import { opaqueId } from './trip-draft';
import { itineraryDay } from './portable-data';
import { insertTrip } from './trip-selection';
import { newMemberWeight, sharePercents } from './ledger-money';

export type GuideMember = { id: string; name: string; color: string; emoji: string };
export type GuideParty = { persons: GuideMember[]; shareRatios: Record<string, number> };
export type Invite = { email: string; role: 'editor' | 'viewer'; displayName?: string; createAccountingPerson?: boolean };
export type GuideResult<T> = GuideParty & { trip: T; sharingInvites: Invite[] };
export type GuidePerson = { name: string; ratio: string };
export type Preferences = {
  homeCity: string;
  tripStyle: 'balanced' | 'food' | 'shopping' | 'culture' | 'nature' | 'family' | 'business';
  weatherPreference: 'balanced' | 'rain' | 'heat' | 'cold' | 'wind' | 'uv';
};

const icons = ['👤', '🧳', '🗺️', '🎒', '🚆', '🍱', '📷', '🏨'];
const colors = ['#CC2929', '#BD4567', '#1E4D6B', '#2D6E48', '#967122', '#7659B4', '#0C789F', '#BA5610'];
export function resizeParty(current: GuidePerson[], size: number) {
  const weight = String(newMemberWeight(current.map(p => Number(p.ratio))));
  return Array.from({ length: Math.max(1, Math.min(8, Math.round(size) || 1)) }, (_, i) =>
    current[i] || { name: i ? '旅伴 ' + (i + 1) : '我', ratio: weight });
}

export function percentList(people: GuidePerson[]) {
  const ids = people.map((_, i) => String(i));
  return sharePercents(ids, Object.fromEntries(people.map((person, i) => [i, Number(person.ratio) || 0])));
}

export function editPercent(people: GuidePerson[], index: number, text: string) {
  const values = percentList(people);
  if (index < 0 || index >= values.length - 1) return people;
  const left = 100 - values.slice(0, -1).reduce((sum, v, i) => i === index ? sum : sum + v, 0);
  values[index] = Math.min(left, Math.max(0, Math.round(Number(text) || 0)));
  values[values.length - 1] = left - values[index];
  return people.map((p, i) => ({ ...p, ratio: String(values[i]) }));
}

export function buildParty(people: GuidePerson[]): GuideParty {
  const persons = people.map((person, i) => ({
    id: i ? 'p_trip_' + (i + 1) : 'p_boss',
    name: person.name.trim() || (i ? '旅伴 ' + (i + 1) : '我'),
    emoji: icons[i % icons.length], color: colors[i % colors.length],
  }));
  const shareRatios = Object.fromEntries(persons.map((p, i) => [p.id, Number(people[i].ratio) || 0]));
  return { persons, shareRatios };
}

// Never embed invitee emails in IDs sent to receipts, mirrors or exports.
// Names can already exist in the accounting list even without a cloud membership.
export function includeInvite(party: GuideParty, draft: Invite, id: string): GuideParty {
  if (!draft.createAccountingPerson) return party;
  const { persons, shareRatios } = party;
  const name = draft.displayName?.trim() || draft.email.split('@')[0];
  if (persons.some(person => person.name.trim().toLowerCase() === name.toLowerCase() || person.id === id)) return party;
  const weight = newMemberWeight(persons.map(p => Number(shareRatios[p.id])));
  return {
    persons: [...persons, { id, name, emoji: icons[persons.length % icons.length], color: colors[persons.length % colors.length] }],
    shareRatios: { ...shareRatios, [id]: weight },
  };
}

export type NewTripInput<T> = Preferences & {
  name: string; destinationSummary: string; startDate: string; endDate: string;
  budget: number; currency: string; suggested?: T;
};

type Suggestion = {
  id: string; currencies: string[]; itinerary: unknown[]; timezones: string[];
  intelligence?: { primaryCurrency?: string };
};

// Treat AI like an imported itinerary, not a trusted TripProfile. Rebuild
// allowed nested fields and regenerate all IDs in the newly created ledger.
export function createGuideProfile<T extends Suggestion>(
  input: NewTripInput<T>,
  create: (value: Omit<NewTripInput<T>, keyof Preferences | 'suggested'> & {
    intelligence: Preferences & { primaryCurrency: string; source: 'ai' | 'manual' };
  }) => T,
  normalize: (days: ReturnType<typeof itineraryDay>[], id: string, currency: string) => T['itinerary'],
): T {
  const { suggested, homeCity, tripStyle, weatherPreference, ...fields } = input;
  const { currency } = fields;
  const source = suggested && currency !== 'HKD' && currency === suggested.intelligence?.primaryCurrency ? 'ai' : 'manual';
  const fresh = create({ ...fields, intelligence: { primaryCurrency: currency, homeCity, tripStyle, weatherPreference, source } });
  if (!suggested) return fresh;
  const days = suggested.itinerary.map(itineraryDay);
  if (days.some(d => d.date < input.startDate || d.date > input.endDate)
    || new Set(days.map(day => day.date)).size !== days.length) throw new Error('Invalid itinerary dates');
  return {
    ...fresh,
    currencies: Array.from(new Set([...fresh.currencies, ...suggested.currencies.filter(c => /^[A-Z]{3}$/.test(c))])),
    timezones: Array.from(new Set([...days.flatMap(d => d.timezone || []), ...fresh.timezones])),
    itinerary: normalize(days, fresh.id, currency),
  };
}

type GuideTrip = Parameters<typeof insertTrip>[1] & { supabaseId?: string; sharing?: Sharing };
type Row = {
  id: string; email: string; role: Invite['role']; displayName?: string; token?: string;
  expiresAt: string; createdAt: string; status: 'pending' | 'accepted' | 'revoked' | 'expired';
};
type Sharing = {
  isShared: boolean; memberCount: number; pendingInviteCount: number;
  role: 'owner' | 'admin' | 'editor' | 'viewer'; invites?: Row[];
};

// Generate opaque IDs in the submit event, never inside a React updater.
export function prepareGuide<T extends GuideTrip>({ trip, persons, shareRatios, sharingInvites }: GuideResult<T>) {
  const invites = sharingInvites.map((draft): Row => ({
    id: 'local_' + opaqueId(), email: draft.email, role: draft.role, displayName: draft.displayName,
    createdAt: new Date(trip.updatedAt).toISOString(), expiresAt: '', status: 'pending',
  }));
  const party = sharingInvites.reduce((current, draft) =>
    includeInvite(current, draft, 'p_invite_' + opaqueId()), { persons, shareRatios });
  const sharing: Sharing = { role: 'owner', isShared: false, memberCount: 1, pendingInviteCount: 0, invites };
  return { ...party, trip: invites.length ? { ...trip, sharing } : trip };
}

export function insertGuide<T extends GuideTrip, Q extends { type: string; entityId: string; status: string }>(
  state: Parameters<typeof insertTrip<T, Q>>[0], guide: GuideParty & { trip: T },
) {
  const { trip, persons, shareRatios } = guide;
  const selected = insertTrip(state, trip, { guideParty: true });
  if (!selected) return null;
  const failed = state.syncQueue?.find(q => q.status === 'error' || q.status === 'failed');
  return {
    ...selected, persons, shareRatios,
    peopleByTripId: { ...selected.peopleByTripId, [trip.id]: persons },
    shareRatiosByTripId: { ...selected.shareRatiosByTripId, [trip.id]: shareRatios },
    ...(!failed && { globalSyncStatus: 'queued' as const, syncError: '' }),
  };
}
