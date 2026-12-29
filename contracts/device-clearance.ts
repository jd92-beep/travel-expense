import { withTimeout } from './ledger-request';
import { checklistStorageKey, heartbeatPrefix, REPAIR_RECEIPT_INTENT_KEY } from './device-keys';
import { LEGACY_INVITE, PENDING_INVITE } from './trip-invitation';

export type ClearanceStage = 'clear' | 'logout';
export const exitKey = (id: string) => 'travel-expense:finish-device-exit:v1:' + id;

export function exitStage(owner: string): ClearanceStage | null {
  if (owner) {
    try {
      const action = localStorage.getItem(exitKey(owner));
      if (action === 'clear' || action === 'logout') return action;
    } catch { /* IndexedDB may still work in a restricted browser. */ }
  }
  return null;
}

export function snapshotBlocked(scope?: string) {
  return !!scope?.startsWith('supabase:') && !!exitStage(scope.slice('supabase:'.length));
}

// Silent failures are fine when retiring an obsolete key at startup, never
// when a user explicitly asked to remove their copy from a shared device.
export function removeDeviceEntry(key: string, strict = true) {
  try {
    localStorage.removeItem(key);
    if (strict && localStorage.getItem(key) !== null) throw new Error('Local copy retained');
  } catch {
    if (strict) throw new Error('Device clearance incomplete');
  }
}

export async function clearDeviceCopies(tasks: Array<() => unknown>) {
  const outcomes = await Promise.allSettled(tasks.map(async task => task()));
  if (outcomes.some(result => result.status !== 'fulfilled')) throw new Error('Device clearance incomplete');
}

export async function clearAccountSidecars(owner: string, current: boolean) {
  if (!owner || owner.includes(':')) throw new Error('Missing account');
  const checks = checklistStorageKey('supabase:' + owner, '');
  const heartbeat = heartbeatPrefix(owner);
  const removeTransient = (key: string) => {
    sessionStorage.removeItem(key);
    if (sessionStorage.getItem(key) !== null) throw new Error('Device clearance incomplete');
  };
  await clearDeviceCopies([
    async () => {
      // Includes checklists for journeys no longer visible to this account.
      const keys = Object.keys(localStorage).filter(k => k.startsWith(checks) || k.startsWith(heartbeat));
      await clearDeviceCopies(keys.map(key => () => removeDeviceEntry(key)));
    },
    ...(current ? [
      () => removeDeviceEntry(LEGACY_INVITE),
      () => removeTransient(PENDING_INVITE),
      () => removeTransient(REPAIR_RECEIPT_INTENT_KEY),
    ] : []),
  ]);
}

export async function clearTrustKey(open: () => Promise<IDBDatabase>, store: string, key: string) {
  if (!('indexedDB' in window)) return;
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(new Error('Device clearance incomplete'));
    });
  } finally { db.close(); }
}

export async function clearTrust(tasks: Array<() => unknown>) {
  try {
    await withTimeout(clearDeviceCopies(tasks), 15_000);
    return true;
  } catch { return false; }
}
