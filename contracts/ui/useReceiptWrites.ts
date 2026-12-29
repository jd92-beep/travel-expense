import { useLayoutEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { removeEntry, writeEntries, type Entry, type Ledger, type WriteOptions } from '../ledger-write';

type Job = { type: string; entityId: string; status: string };

// Explicit button events only. A void setState() does not acknowledge that a
// write landed. Compare-and-swap the snapshot and check the committed ledger
// before letting the caller close the editor or remove rows from review.
// Disk persistence and cloud delivery are separate, visible states.
export function useReceiptWrites<R extends Entry, Q extends Job, S extends Ledger<R, Q>>(
  state: S, dispatch: Dispatch<SetStateAction<S>>, flush: (callback: () => void) => void,
  options: WriteOptions<R, Q>,
) {
  const latest = useRef<S | undefined>(undefined);
  useLayoutEffect(() => {
    latest.current = state;
    return () => { latest.current = undefined; };
  }, [state]);

  function commit(patch: { receipts: R[] } | undefined) {
    if (!patch || latest.current !== state) return false;
    flush(() => dispatch(before => before === state ? { ...before, ...patch } : before));
    return latest.current?.receipts === patch.receipts;
  }
  return {
    upsertReceipt: (row: R, original?: R) => commit(writeEntries(state, options, [row], original)),
    appendReceipts: (rows: R[]) => commit(writeEntries(state, options, rows)),
    deleteReceipt: (row: R) => commit(removeEntry(state, options, row)),
  };
}
