import type { AppState } from '../lib/types';
import { stripSensitiveState } from '../../../contracts/ledger-snapshot';
import { readIndexedSnapshot, writeIndexedSnapshot } from '../../../contracts/indexed-snapshot';

export { clearIndexedState } from '../../../contracts/indexed-snapshot';

export async function loadIndexedState(scope?: string): Promise<Partial<AppState> | null> {
  const state = await readIndexedSnapshot<AppState>(scope);
  return state && stripSensitiveState(state);
}

export function saveIndexedState(state: AppState, scope?: string) {
  return writeIndexedSnapshot(stripSensitiveState(state), scope);
}
