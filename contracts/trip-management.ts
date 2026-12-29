import { currencyOfTrip, tripEditKey } from './trip-currency';
import { calendarEntry } from './trip-draft';
import { switchTrip } from './trip-selection';
import { isVersionConflictError } from './ledger-recovery';
import { amountEntry } from './repayment';
import { canArchive, tripDisposition, type OwnedTrip, type TripLibrary, type Impact } from './trip-lifecycle';
import type { PeopleState } from './ledger-people';

export type ManagerTrip = Omit<OwnedTrip, 'itinerary'> & {
  version: number; updatedAt: number; sourceId?: string; itineraryVersion?: number;
  destinationSummary: string; timezones: string[]; active: boolean;
  itinerary: Array<{
    date: string; spots: Array<{ id?: string; spotId?: string }>; lodging?: unknown; note?: string; highlight?: string;
    packing?: unknown[]; quiz?: unknown[];
  }>;
};
export type TripForm = ReturnType<typeof tripForm>;
export function tripForm(trip: ManagerTrip) {
  return {
    id: trip.id, base: tripEditKey(trip), name: trip.name, destination: trip.destinationSummary || '',
    start: trip.startDate || '', end: trip.endDate || '', budget: String(trip.budget || 0),
    currency: currencyOfTrip(trip), archived: !!trip.archived,
  };
}

export function editError(state: TripLibrary, target: ManagerTrip, edit: TripForm) {
  if (target.id !== edit.id || tripEditKey(target) !== edit.base) return '旅程已更新。請先保留你的修改，再載入最新版本。';
  if (target.sharing?.role === 'viewer') return '你只能查看此旅程。';
  if (state.syncQueue?.some(q => q.type === 'trip' && q.entityId === edit.id &&
    (q.status === 'failed' || q.status === 'error' || isVersionConflictError(q.error) || q.attempts >= 3))) return '有未解決嘅同步問題，請先檢查同步中心。';
  if (!edit.name.trim()) return '請填寫旅程名。';
  const dates = calendarEntry(edit.start, edit.end);
  if (dates.error) return dates.error;
  if (edit.start !== target.startDate || edit.end !== target.endDate) {
    const lost = target.itinerary.find(day => (day.date < edit.start || day.date > edit.end) &&
      (day.spots?.length || day.lodging || day.note || day.highlight || day.packing?.length || day.quiz?.length));
    if (lost) return lost.date + ' 有行程資料。請先調整該日行程，或保留該日期。';
  }
  if (amountEntry(edit.budget, edit.currency) === null) return '請輸入有效的 ' + edit.currency + ' 預算。';
  if (!!target.archived !== edit.archived) {
    if (!canArchive(target)) return '只有擁有者或管理員可以封存或還原共享旅程。';
    if (edit.archived && !state.trips?.some(t => t.id !== edit.id && !t.archived)) return '至少要保留一個未封存旅程。';
  }
  return '';
}

export type TripEdit = { form: TripForm; now: number; confirmation?: Impact };

// Re-read the latest trip (including any new links/invitations) inside the
// functional update. Never copy a captured trip object over a newer ledger.
export function editTrip<T extends ManagerTrip, S extends TripLibrary & PeopleState & { trips?: T[] }>(
  state: S, { form, now, confirmation }: TripEdit, normalize: (trip: T, currency: string, datesChanged: boolean) => T,
): S {
  const trips: T[] = state.trips || [];
  const target = trips.find(t => t.id === form.id);
  if (!target || editError(state, target, form)) return state;
  const statusChange = !!target.archived !== form.archived;
  if (statusChange) {
    const check = tripDisposition(state, form.id);
    if (!check || (check.linked && !confirmation) || (confirmation && confirmation.signature !== check.signature)) return state;
  }
  const same = (item: { type: string; entityId: string }) => item.type === 'trip' && item.entityId === form.id;
  const queue = state.syncQueue || [];
  const previous = queue.find(same);
  const updatedAt = Math.max(now, (target.updatedAt || 0) + 1, (previous?.updatedAt || 0) + 1);
  const next = normalize({
    ...target,
    name: form.name.trim(), destinationSummary: form.destination.trim() || target.destinationSummary || form.name.trim(),
    startDate: form.start, endDate: form.end, budget: amountEntry(form.budget, form.currency)!,
    currencies: Array.from(new Set(['HKD', form.currency, ...(target.currencies || [])])),
    archived: form.archived, version: (target.version || 1) + 1, updatedAt,
    // The itinerary RPC has its own revision. A budget edit must not bump it.
    itineraryVersion: target.itineraryVersion ?? target.version ?? 1,
  }, form.currency, target.startDate !== form.start || target.endDate !== form.end);
  const updated = trips.map(t => t.id === next.id ? next : t);
  const destination = next.archived ? updated.find(t => !t.archived) : next;
  const selecting = state.activeTripId === form.id;
  const selection = selecting && destination ? switchTrip({ ...state, trips: updated }, destination.id) : null;
  if (selecting && !selection) return state;
  const item = {
    ...previous, type: 'trip', op: 'update', id: previous?.id || 'sync_' + next.id + '_' + updatedAt,
    entityId: next.id, status: 'queued', attempts: 0, error: undefined,
    createdAt: previous?.createdAt ?? updatedAt, updatedAt,
    payload: { ...previous?.payload, tripId: next.id, sourceId: next.sourceId || 'trip_' + next.id, updatedAt,
      ...(statusChange && { archiveFrom: previous?.payload?.archiveFrom ?? !!target.archived }) },
  };
  return {
    ...state, trips: updated, ...selection, settingsUpdatedAt: updatedAt,
    syncQueue: [...queue.filter(q => !same(q)), item],
  };
}
