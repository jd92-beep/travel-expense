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

// A reset affects both clients, not just the tab that initiated it. A durable
// epoch fences a sleeping peer even if it misses its storage event. An epoch
// can only pause writes; it is never authorization to erase anything.
const observations = new Map<string, string>();
const retired = new Set<string>();
export const resetKey = (scope: string) => 'travel-expense:local-reset:v1:' + encodeURIComponent(scope);

function readEpoch(scope: string) {
  try { return localStorage.getItem(resetKey(scope)) || ''; }
  catch { return undefined; }
}

export function watchDeviceScope(scope: string) {
  if (!observations.has(scope)) observations.set(scope, readEpoch(scope) ?? '');
}

export function resetStatus(scope: string) {
  if (retired.has(scope)) return 'changed';
  const observed = observations.get(scope);
  const value = readEpoch(scope);
  if (value == null) return observed?.startsWith('clearing:') ? 'interrupted' : null;
  if (observed !== undefined && observed !== value) {
    retired.add(scope);
    return 'changed';
  }
  if (value.startsWith('clearing:')) return 'interrupted';
  return null;
}

function writeEpoch(scope: string, value: string) {
  localStorage.setItem(resetKey(scope), value);
  if (readEpoch(scope) !== value) throw new Error('Device reset not recorded');
}

export function startDeviceReset(scope: string) {
  // If the browser cannot record the write barrier, delete nothing.
  if (resetStatus(scope) === 'changed') throw new Error('Stale ledger');
  const token = crypto.getRandomValues(new Uint32Array(4)).join('-');
  const pending = 'clearing:' + token;
  writeEpoch(scope, pending);
  observations.set(scope, pending);
  return async (clear: (current: () => boolean) => Promise<void>) => {
    // A blocked database open may resolve after timeout, a subsequent reset
    // or a new ledger. Recheck before opening each destructive transaction.
    let active = true;
    const current = () => active && readEpoch(scope) === pending;
    try {
      if (!current()) throw new Error('Device reset changed');
      await withTimeout(clear(current), 18_000);
      if (!current()) throw new Error('Device reset changed');
      writeEpoch(scope, 'cleared:' + token);
      retired.add(scope);
    } finally {
      active = false;
    }
  };
}

export function snapshotBlocked(scope?: string) {
  if (resetStatus(scope || 'local')) return true;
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
  await clearScopeSidecars('supabase:' + owner, current, heartbeatPrefix(owner));
}

export async function clearScopeSidecars(scope: string, current = true, heartbeat = '') {
  const checks = checklistStorageKey(scope, '');
  const removeTransient = (key: string) => {
    sessionStorage.removeItem(key);
    if (sessionStorage.getItem(key) !== null) throw new Error('Device clearance incomplete');
  };
  await clearDeviceCopies([
    async () => {
      // Includes checklists for journeys no longer visible to this account.
      const keys = Object.keys(localStorage).filter(k => k.startsWith(checks) || (heartbeat && k.startsWith(heartbeat)));
      await clearDeviceCopies(keys.map(key => () => removeDeviceEntry(key)));
    },
    ...(current ? [
      () => removeDeviceEntry(LEGACY_INVITE),
      () => removeTransient(PENDING_INVITE),
      () => removeTransient(REPAIR_RECEIPT_INTENT_KEY),
    ] : []),
  ]);
}

export async function clearTrustKey(open: () => Promise<IDBDatabase>, store: string, key: string, current?: () => boolean) {
  if (!('indexedDB' in window)) return;
  const db = await open();
  try {
    if (current && !current()) throw new Error('Device reset changed');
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
