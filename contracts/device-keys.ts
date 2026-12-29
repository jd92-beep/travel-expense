// Stable, delimited namespaces: never match a second user or a similar trip ID.
export function checklistStorageKey(scope: string, tripId: string) {
  return 'travel-ledger:checklist:v1:' + encodeURIComponent(scope) + ':' + encodeURIComponent(tripId);
}
export const heartbeatPrefix = (id: string) => 'travel-expense:heartbeat:' + id + ':';
export const REPAIR_RECEIPT_INTENT_KEY = 'travel-expense-compact:repair-receipt-id';
