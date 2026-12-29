import { useCallback, useEffect, useRef, useState } from 'react';
import { persistScope, prepareSnapshot, type PersistResult, type ReadBarrier } from './scopedPersistence';
import { saveStoredSnapshot } from './storage';
import type { AppState } from './types';

export type DeviceScope = { scope: string; userEmail: string | null };
export type SaveProblem = 'failed' | 'degraded' | 'protected';
type Pending = {
  identity: DeviceScope;
  generation: number;
  snapshot: AppState;
  barrier: ReadBarrier;
  localWritten: boolean;
};

const PERSIST_DEBOUNCE_MS = 300;

// One writer per mounted account. Its lifecycle is independent of the sync
// engine: a successful remote pull says nothing about offline durability.
export function useSnapshotWriter(identity: DeviceScope, state: AppState, ready: boolean) {
  const active = useRef(identity);
  active.current = identity;
  const [issue, setIssue] = useState<{ identity: DeviceScope; problem: SaveProblem } | null>(null);
  const problem = issue?.identity === identity ? issue.problem : null;
  const pending = useRef<Pending | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const generation = useRef(0);
  const clearing = useRef<DeviceScope | null>(null);
  const context = useRef<{ identity: DeviceScope; barrier: ReadBarrier; parents: string[]; writer: string } | null>(null);

  const startWriter = useCallback((barrier: ReadBarrier, parents: string[]) => {
    if (active.current !== identity) return;
    context.current = { identity, barrier, parents, writer: crypto.randomUUID() };
  }, [identity]);

  const flushPersist = useCallback(() => {
    window.clearTimeout(timer.current);
    const job = pending.current;
    pending.current = null;
    if (!job) return;
    const { identity: owner, generation: version, barrier, localWritten, snapshot } = job;
    const report = (result: Pick<PersistResult, 'status' | 'error'>) => {
      if (active.current !== owner || generation.current !== version || clearing.current === owner) return;
      if (result.status === 'succeeded') {
        setIssue(null);
        return;
      }
      console.warn('[useAppState] Persist ' + result.status + ':', result.error);
      const next = result.status === 'degraded' && (barrier.localStorage || barrier.indexedDb)
        ? 'protected' : result.status;
      setIssue(previous => previous?.identity === owner && previous.problem === next
        ? previous : { identity: owner, problem: next });
    };
    void persistScope(owner.scope, owner.userEmail, snapshot, { barrier, localWritten })
      .then(report, () => report({ status: localWritten ? 'degraded' : 'failed', error: 'snapshot unavailable' }));
  }, []);

  const setClearingDevice = useCallback((value: boolean) => {
    if (active.current !== identity) return;
    clearing.current = value ? identity : null;
    if (!value) return;
    // Invalidate in-flight callbacks as well as uncommitted timers before
    // wiping. A later pagehide must never restore the cleared snapshot.
    generation.current++;
    window.clearTimeout(timer.current);
    pending.current = null;
    setIssue(null);
  }, [identity]);

  const schedule = useCallback((immediate: boolean) => {
    if (!ready || active.current !== identity || clearing.current === identity) return;
    const current = context.current;
    if (!current || current.identity !== identity) return;
    const { writer, parents, barrier } = current;
    const sequence = ++generation.current;
    window.clearTimeout(timer.current);
    pending.current = null;
    let snapshot: AppState;
    try {
      snapshot = prepareSnapshot(state, identity.scope, identity.userEmail, { writer, parents, sequence });
    } catch {
      setIssue({ identity, problem: 'failed' });
      return;
    }
    let localWritten = false;
    if (!barrier.localStorage) {
      try {
        saveStoredSnapshot(snapshot, identity.scope);
        localWritten = true;
      } catch { /* Try the other mirror immediately, before reporting failure. */ }
    }
    pending.current = { identity, generation: sequence, snapshot, barrier, localWritten };
    if (immediate || !localWritten) flushPersist();
    else timer.current = window.setTimeout(flushPersist, PERSIST_DEBOUNCE_MS);
  }, [identity, state, ready, flushPersist]);

  useEffect(() => { schedule(false); }, [schedule]);
  useEffect(() => {
    const onHidden = () => { if (document.visibilityState === 'hidden') flushPersist(); };
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', flushPersist);
    return () => {
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', flushPersist);
      flushPersist();
    };
  }, [flushPersist, identity]);

  useEffect(() => {
    if (problem !== 'failed') return;
    const warn = (event: BeforeUnloadEvent) => {
      if (clearing.current === identity) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [identity, problem]);

  return { startWriter, flushPersist, setClearingDevice, saveProblem: problem, retrySave: () => schedule(true) };
}
