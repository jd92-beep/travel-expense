import { snapshotBlocked } from './device-clearance';

const DB_NAME = 'travel-expense-react';
const DB_VERSION = 1;
const STATE_STORE = 'state';
const SNAPSHOT_KEY = 'app-state';

// A browser can suspend a database open without dispatching "blocked".
// A deadline is a read failure, never proof of an empty database. Do not
// let a late open continue a stale write or leak a connection into the next login.
function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    let settled = false;
    const finish = () => {
      if (settled) return false;
      settled = true;
      clearTimeout(deadline);
      clearTimeout(blocked);
      return true;
    };
    const timeout = () => {
      if (finish()) reject(new Error('IndexedDB open timed out'));
    };
    let blocked: ReturnType<typeof setTimeout> | undefined;
    const deadline = setTimeout(timeout, 8_000);
    req.onupgradeneeded = () => {
      if (settled) { req.transaction?.abort(); return; }
      const db = req.result;
      if (!db.objectStoreNames.contains(STATE_STORE)) db.createObjectStore(STATE_STORE);
    };
    req.onblocked = () => {
      if (!settled && blocked === undefined) blocked = setTimeout(timeout, 3_000);
    };
    req.onsuccess = () => {
      if (finish()) resolve(req.result);
      else req.result.close();
    };
    req.onerror = () => {
      if (finish()) reject(req.error || new Error('IndexedDB open failed'));
    };
  });
}

function scopedSnapshotKey(scope?: string): string {
  return scope && scope !== 'local' ? `${SNAPSHOT_KEY}:${scope}` : SNAPSHOT_KEY;
}

// Both onerror and onabort must settle the promise: quota exhaustion and version-change
// aborts fire `abort` without a request `error`, and a hanging write freezes persistScope.
function runTx<T>(db: IDBDatabase, mode: IDBTransactionMode, exec: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let result: T;
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      fn();
    };
    const tx = db.transaction(STATE_STORE, mode);
    const req = exec(tx.objectStore(STATE_STORE));
    const deadline = setTimeout(() => {
      // Never release the write queue with an abandoned live transaction.
      try { tx.abort(); } catch { /* Already committed or aborted. */ }
      settle(() => reject(new Error('IndexedDB transaction timed out')));
    }, 12_000);
    req.onsuccess = () => { result = req.result as T; };
    req.onerror = () => settle(() => reject(req.error || new Error('IndexedDB request failed')));
    // Resolve on oncomplete (not req.onsuccess): writes must reach commit, and a late
    // abort (quota at commit) still rejects below.
    tx.oncomplete = () => settle(() => resolve(result as T));
    tx.onabort = () => settle(() => reject(tx.error || new Error('IndexedDB transaction aborted')));
    tx.onerror = () => settle(() => reject(tx.error || new Error('IndexedDB transaction failed')));
  });
}

export async function readIndexedSnapshot<T>(scope?: string): Promise<Partial<T> | null> {
  if (!window.indexedDB) return null;
  const db = await openDb();
  try {
    const result = await runTx<unknown>(db, 'readonly', (store) => store.get(scopedSnapshotKey(scope)));
    if (result != null && (typeof result !== 'object' || Array.isArray(result))) throw new Error('Invalid IndexedDB snapshot');
    return (result ?? null) as Partial<T> | null;
  } finally {
    db.close();
  }
}

// Serialize writes through one chain: each saveIndexedState opens its own connection, so two
// overlapping writes (debounced persist vs pagehide flushPersist) can commit out of order and
// let an OLDER snapshot overwrite a NEWER one. A mutex preserves call order.
let writeChain: Promise<unknown> = Promise.resolve();

async function saveIndexedStateUnqueued(state: object, scope?: string): Promise<void> {
  if (!window.indexedDB) throw new Error('IndexedDB unavailable');
  const db = await openDb();
  try {
    // A second tab may have opened this DB before the device wipe.
    if (snapshotBlocked(scope)) return;
    await runTx<void>(db, 'readwrite', (store) => store.put(state, scopedSnapshotKey(scope)));
  } finally {
    db.close();
  }
}

export function writeIndexedSnapshot(state: object, scope?: string): Promise<void> {
  if (snapshotBlocked(scope)) return Promise.resolve();
  const task = writeChain.then(() => saveIndexedStateUnqueued(state, scope));
  writeChain = task.catch(() => undefined);
  return task;
}

async function clearIndexedStateUnqueued(scope?: string, current?: () => boolean): Promise<void> {
  if (!('indexedDB' in window)) return;
  if (!window.indexedDB) throw new Error('IndexedDB unavailable');
  const db = await openDb();
  try {
    if (current && !current()) throw new Error('Device reset changed');
    await runTx<void>(db, 'readwrite', (store) => store.delete(scopedSnapshotKey(scope)));
  } finally {
    db.close();
  }
}

export function clearIndexedState(scope?: string, current?: () => boolean): Promise<void> {
  const task = writeChain.then(() => clearIndexedStateUnqueued(scope, current));
  writeChain = task.catch(() => undefined);
  return task;
}
