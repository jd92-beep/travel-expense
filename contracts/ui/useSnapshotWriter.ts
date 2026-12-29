import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppState } from '../ledger-types';
import type { PersistResult, ReadBarrier, SnapshotCursor } from '../device-ledger';
import { snapshotBlocked } from '../device-clearance';

export type DeviceScope = { scope: string; userEmail: string | null };
export type SaveProblem = 'failed' | 'degraded' | 'protected';
export type SaveOutcome = SaveProblem | 'succeeded' | 'changed';
export type WriteAdapter<S extends AppState> = {
  prepareSnapshot: (state: S, scope: string, email: string | null, cursor: SnapshotCursor) => S;
  saveStoredSnapshot: (state: S, scope: string) => void;
  persistScope: (scope: string, email: string | null, state: S,
    options: { barrier: ReadBarrier; localWritten: boolean }) => Promise<PersistResult>;
};
type Pending<S> = {
  identity: DeviceScope;
  generation: number;
  snapshot: S;
  barrier: ReadBarrier;
  localWritten: boolean;
};

const PERSIST_DEBOUNCE_MS = 300;

// One writer per mounted account. Its lifecycle is independent of the sync
// engine: a successful remote pull says nothing about offline durability.
export function useSnapshotWriter<S extends AppState>(
  identity: DeviceScope, state: S, ready: boolean, adapter: WriteAdapter<S>,
) {
  const active = useRef(identity);
  active.current = identity;
  const [issue, setIssue] = useState<{ identity: DeviceScope; problem: SaveProblem } | null>(null);
  const problem = issue?.identity === identity ? issue.problem : null;
  const pending = useRef<Pending<S> | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const generation = useRef(0);
  const clearing = useRef<DeviceScope | null>(null);
  const context = useRef<{ identity: DeviceScope; barrier: ReadBarrier; parents: string[]; writer: string } | null>(null);

  const startWriter = useCallback((barrier: ReadBarrier, parents: string[]) => {
    if (active.current !== identity) return;
    context.current = { identity, barrier, parents, writer: crypto.getRandomValues(new Uint32Array(4)).join('-') };
  }, [identity]);

  const flushPersist = useCallback(async (): Promise<SaveOutcome> => {
    window.clearTimeout(timer.current);
    const job = pending.current;
    pending.current = null;
    if (!job || snapshotBlocked(job.identity.scope)) return 'changed';
    const { identity: owner, generation: version, barrier, localWritten, snapshot } = job;
    let status: PersistResult['status'];
    try {
      const result = await adapter.persistScope(owner.scope, owner.userEmail, snapshot, { barrier, localWritten });
      status = result.status;
    } catch {
      status = localWritten ? 'degraded' : 'failed';
    }
    // Explicit Save must not claim an older operation covered a more recent edit.
    if (active.current !== owner || generation.current !== version || clearing.current === owner ||
        snapshotBlocked(owner.scope)) return 'changed';
    if (status === 'succeeded') {
      setIssue(null);
      return status;
    }
    const next = status === 'degraded' && (barrier.localStorage || barrier.indexedDb)
      ? 'protected' : status;
    setIssue(previous => previous?.identity === owner && previous.problem === next
      ? previous : { identity: owner, problem: next });
    return next;
  }, [adapter]);

  const setClearingDevice = useCallback((value: boolean) => {
    if (active.current !== identity) return;
    clearing.current = value ? identity : null;
    if (!value) return;
    generation.current++;
    window.clearTimeout(timer.current);
    pending.current = null;
    setIssue(null);
  }, [identity]);

  const schedule = useCallback((immediate: boolean): Promise<SaveOutcome> | undefined => {
    if (!ready || active.current !== identity || clearing.current === identity || snapshotBlocked(identity.scope)) return;
    const current = context.current;
    if (!current || current.identity !== identity) return;
    const { writer, parents, barrier } = current;
    const sequence = ++generation.current;
    window.clearTimeout(timer.current);
    pending.current = null;
    let snapshot: S;
    try {
      snapshot = adapter.prepareSnapshot(state, identity.scope, identity.userEmail, { writer, parents, sequence });
    } catch {
      setIssue({ identity, problem: 'failed' });
      return Promise.resolve('failed');
    }
    let localWritten = false;
    if (!barrier.localStorage) {
      try {
        adapter.saveStoredSnapshot(snapshot, identity.scope);
        localWritten = true;
      } catch { /* Try the other mirror immediately. */ }
    }
    pending.current = { identity, generation: sequence, snapshot, barrier, localWritten };
    if (immediate || !localWritten) return flushPersist();
    timer.current = window.setTimeout(flushPersist, PERSIST_DEBOUNCE_MS);
  }, [identity, state, ready, flushPersist, adapter]);

  useEffect(() => { void schedule(false); }, [schedule]);
  useEffect(() => {
    const onHidden = () => { if (document.visibilityState === 'hidden') void flushPersist(); };
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', flushPersist);
    return () => {
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', flushPersist);
      void flushPersist();
    };
  }, [flushPersist, identity]);

  useEffect(() => {
    // Log a transition, never a serialized snapshot, raw exception or user data.
    if (problem) console.warn('[useAppState] Persist ' + problem + ': device copy unavailable');
    if (problem !== 'failed') return;
    const warn = (event: BeforeUnloadEvent) => {
      if (clearing.current === identity || snapshotBlocked(identity.scope)) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [identity, problem]);

  const saveNow = useCallback(async (): Promise<SaveOutcome> => schedule(true) ?? 'changed', [schedule]);
  return { startWriter, flushPersist, setClearingDevice, saveProblem: problem, retrySave: saveNow, saveNow };
}
