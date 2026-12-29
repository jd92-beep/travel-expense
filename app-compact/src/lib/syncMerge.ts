import { switchTrip } from '../../../contracts/trip-selection';
import { mergeInviteDrafts } from '../../../contracts/guide-delivery';
import { mergeLedgerReceipts } from '../../../contracts/ledger-merge';
export { rawReceiptSourceId } from '../../../contracts/ledger-merge';
import { activeTrip, stampReceiptForTrip } from '../domain/trip/normalize';
import { canonicalizeItineraryRange } from '../domain/trip/itineraryContract';
import { canonicalReceiptKey, canonicalTombstoneWins, mergeCanonicalReceiptTombstones } from './receiptTombstones';
import type { AppState, Receipt, ReceiptTombstone, SyncQueueItem, TripProfile } from './types';

const stampForRemote = (state: AppState, receipt: Receipt) => stampReceiptForTrip(state, receipt, { preserveUpdatedAt: true });

export function receiptSourceTombstoneKey(receipt: Pick<Receipt, 'id' | 'sourceId' | 'tripId'>): string {
  return canonicalReceiptKey(receipt);
}

function tripUpdatedAt(trip: TripProfile) {
  return Number(trip.updatedAt || trip.createdAt || 0);
}

function validTripRange(trip: TripProfile, fallback?: TripProfile): { start: string; end: string } | null {
  const start = String(trip.startDate || fallback?.startDate || '');
  const end = String(trip.endDate || fallback?.endDate || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start || '') || !/^\d{4}-\d{2}-\d{2}$/.test(end || '') || end < start) return null;
  return { start, end };
}

function inTripRange(day: TripProfile['itinerary'][number], range: { start: string; end: string } | null): boolean {
  if (!range) return true;
  return day.date >= range.start && day.date <= range.end;
}

function mergeItineraryDay(remote: TripProfile['itinerary'][number] | undefined, local: TripProfile['itinerary'][number] | undefined): TripProfile['itinerary'][number] | null {
  const base = remote || local;
  if (!base) return null;
  return {
    ...local,
    ...remote,
    date: remote?.date || local?.date || base.date,
    day: Number(remote?.day || local?.day || base.day) || 1,
    region: remote?.region || local?.region || base.region,
    lodging: remote?.lodging?.name ? remote.lodging : local?.lodging,
    // Explicit empty remote spots are an intentional clear (same contract as the
    // itinerary-sync-merge test: "explicit empty remote spots delete stale local scenery").
    spots: remote ? remote.spots || [] : local?.spots || [],
  };
}

function tripItineraryVersion(trip?: TripProfile): number {
  return Math.max(0, Number(trip?.itineraryVersion ?? trip?.version) || 0);
}

export function filterSupersededTripQueue(
  queue: SyncQueueItem[],
  localTrips: TripProfile[],
  remoteTrips: TripProfile[],
): SyncQueueItem[] {
  const localById = new Map(localTrips.map((trip) => [trip.id, trip]));
  const superseded = new Set(
    remoteTrips
      .filter((remote) => tripItineraryVersion(remote) > tripItineraryVersion(localById.get(remote.id)))
      .map((remote) => remote.id),
  );
  return queue.filter((item) => item.type !== 'trip' || !!item.payload?.guideParty || item.payload?.archiveFrom !== undefined || item.status === 'error' || item.status === 'failed' || !superseded.has(item.entityId));
}

function mergeTripItinerary(
  remoteTrip: TripProfile,
  localTrip?: TripProfile,
): TripProfile['itinerary'] {
  const range = validTripRange(remoteTrip, localTrip);
  const remoteDays = (remoteTrip.itinerary || []).filter((day) => inTripRange(day, range));
  const localDays = (localTrip?.itinerary || []).filter((day) => inTripRange(day, range));
  const remoteByDate = new Map(remoteDays.map((day) => [day.date, day]));
  const localByDate = new Map(localDays.map((day) => [day.date, day]));
  const dates = Array.from(new Set([...localDays, ...remoteDays].map((day) => day.date))).sort();
  const mergedDays = dates
    .map((date, idx) => {
      const day = mergeItineraryDay(remoteByDate.get(date), localByDate.get(date));
      return day ? { ...day, day: idx + 1 } : null;
    })
    .filter((day): day is TripProfile['itinerary'][number] => !!day);
  if (!range) return mergedDays;
  return canonicalizeItineraryRange({
    tripId: remoteTrip.id,
    startDate: range.start,
    endDate: range.end,
    itinerary: mergedDays,
    fallbackCurrency: remoteTrip.currencies?.[0],
    fallbackRegion: remoteTrip.destinationSummary || remoteTrip.name,
    fallbackTimezone: remoteTrip.timezones?.[0],
  }).itinerary;
}

export function isReceiptTombstoned(
  state: Pick<AppState, 'notionDeletedIds' | 'notionDeletedSourceIds' | 'receiptTombstones' | 'trips'>,
  receipt: Pick<Receipt, 'id' | 'sourceId' | 'notionPageId' | 'tripId' | 'syncRevision'>,
) {
  const deletedSourceIds = state.notionDeletedSourceIds || [];
  const sourceId = receipt.sourceId || receipt.id;
  const canonicalDeleteWins = canonicalTombstoneWins(state.receiptTombstones, receipt);
  const hasMultipleTrips = Array.isArray(state.trips) && state.trips.length > 1;
  const rawLegacyMatchAllowed = !hasMultipleTrips || !receipt.tripId;
  return !!(
    canonicalDeleteWins
    ||
    receipt.notionPageId && state.notionDeletedIds?.includes(receipt.notionPageId)
    || deletedSourceIds.includes(receiptSourceTombstoneKey(receipt))
    || rawLegacyMatchAllowed && sourceId && deletedSourceIds.includes(sourceId)
  );
}

function mergeReceiptTombstones(
  state: AppState,
  pulledReceipts: Receipt[],
  pulledTombstones: ReceiptTombstone[],
): Record<string, ReceiptTombstone> {
  return mergeCanonicalReceiptTombstones(state.receiptTombstones, pulledReceipts, pulledTombstones);
}

export function mergePulledReceipts(state: AppState, pulledReceipts: Receipt[]): Receipt[] {
  return mergeLedgerReceipts(state, pulledReceipts,
    row => stampForRemote(state, row),
    row => isReceiptTombstoned(state, row));
}

export function mergePulledTrips(state: AppState, pulledTrips: TripProfile[]) {
  const fallbackTrips = state.trips?.length ? state.trips : (pulledTrips.length ? [activeTrip(state)] : []);
  const byId = new Map(fallbackTrips.map((trip) => [trip.id, trip]));
  const deletedTripIds = new Set(state.deletedTripIds || []);
  const activeTripId = state.activeTripId;
  const pendingStatus = new Set(state.syncQueue?.filter(q =>
    q.type === 'trip' && q.status !== 'synced' && q.payload?.archiveFrom !== undefined).map(q => q.entityId));
  for (const incoming of pulledTrips) {
    const remoteTrip = mergeInviteDrafts(byId.get(incoming.id), incoming);
    // Locally deleted trips stay deleted: with no delete_trip RPC the server still holds the
    // trip, so an unfiltered pull would resurrect it on this device.
    if (deletedTripIds.has(remoteTrip.id)) continue;
    const localTrip = byId.get(remoteTrip.id);
    if (localTrip && pendingStatus.has(localTrip.id)) {
      // The queue stores references, not draft content. Keep the edit and its
      // base version (even after a 40001), but always accept role revocation.
      byId.set(localTrip.id, {
        ...localTrip, sharing: remoteTrip.sharing || localTrip.sharing,
        supabaseId: remoteTrip.supabaseId || localTrip.supabaseId,
        notionPageId: remoteTrip.notionPageId || localTrip.notionPageId,
      });
      continue;
    }
    const remoteUpdated = tripUpdatedAt(remoteTrip);
    const localUpdated = localTrip ? tripUpdatedAt(localTrip) : 0;
    const remoteItineraryVersion = tripItineraryVersion(remoteTrip);
    const localItineraryVersion = tripItineraryVersion(localTrip);
    const remoteHasMissingLink = localTrip
      ? (!localTrip.supabaseId && !!remoteTrip.supabaseId)
        || (!localTrip.notionPageId && !!remoteTrip.notionPageId)
        || (!localTrip.sourceId && !!remoteTrip.sourceId)
      : true;
    const keepNewerLocalItinerary = !!localTrip && remoteItineraryVersion < localItineraryVersion;
    const itinerary = keepNewerLocalItinerary
      ? localTrip.itinerary || []
      : mergeTripItinerary(remoteTrip, localTrip);
    if (!localTrip || remoteUpdated > localUpdated) {
      byId.set(remoteTrip.id, {
        ...localTrip,
        ...remoteTrip,
        itinerary,
        itineraryVersion: Math.max(localItineraryVersion, remoteItineraryVersion),
        version: Math.max(localTrip?.version || 1, remoteTrip.version || 1),
        _itineraryNeedsRepair: keepNewerLocalItinerary
          ? !!(localTrip._itineraryNeedsRepair || remoteTrip._itineraryNeedsRepair)
          : remoteTrip._itineraryNeedsRepair,
      });
    } else if (remoteItineraryVersion > localItineraryVersion || remoteHasMissingLink || remoteTrip._itineraryNeedsRepair || remoteTrip.sharing) {
      byId.set(remoteTrip.id, {
        ...localTrip,
        supabaseId: remoteTrip.supabaseId || localTrip.supabaseId,
        notionPageId: remoteTrip.notionPageId || localTrip.notionPageId,
        sourceId: remoteTrip.sourceId || localTrip.sourceId,
        sharing: remoteTrip.sharing || localTrip.sharing,
        itinerary: remoteItineraryVersion > localItineraryVersion ? itinerary : localTrip.itinerary,
        itineraryVersion: Math.max(localItineraryVersion, remoteItineraryVersion),
        _itineraryNeedsRepair: remoteItineraryVersion > localItineraryVersion
          ? remoteTrip._itineraryNeedsRepair
          : !!(localTrip._itineraryNeedsRepair || remoteTrip._itineraryNeedsRepair),
        version: Math.max(localTrip.version || 1, remoteTrip.version || 1),
      });
    }
  }
  return {
    trips: [...byId.values()],
    activeTripId,
  };
}

export function mergePulledData(
  state: AppState,
  pulledReceipts: Receipt[],
  pulledTrips: TripProfile[] = [],
  pulledTombstones: ReceiptTombstone[] = [],
): AppState {
  const { trips, activeTripId } = mergePulledTrips(state, pulledTrips);
  const receiptTombstones = mergeReceiptTombstones(state, pulledReceipts, pulledTombstones);
  // Another member can archive the active trip. Move the whole set of
  // editable mirrors, not just the ID; keep every archived expense scoped.
  const fallback = trips.some(t => t.id === activeTripId && t.archived) && trips.find(t => !t.archived);
  const selected = fallback ? switchTrip({ ...state, trips }, fallback.id) : null;
  const baseState = { ...state, trips, activeTripId, receiptTombstones, ...selected };
  return {
    ...baseState,
    receipts: mergePulledReceipts(baseState, pulledReceipts)
      .filter((receipt) => !isReceiptTombstoned(baseState, receipt)),
  };
}
