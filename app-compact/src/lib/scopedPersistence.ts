import { DEFAULT_STATE, isBoss } from './constants';
import { migrateAppState } from '../domain/trip/normalize';
import { loadIndexedState, saveIndexedState } from '../storage/indexedDb';
import { loadCredentials, loadStoredSnapshot, normalizeState, saveStoredSnapshot } from './storage';
import { createDeviceLedger } from '../../../contracts/device-ledger';
import type { AppState } from './types';

export type { PersistResult, ReadBarrier, SnapshotAdapter, SnapshotCursor } from '../../../contracts/device-ledger';

export const { safeInitialState, sanitizePublicDemoState, prepareSnapshot, createScopedPersistence } =
  createDeviceLedger<AppState>({ DEFAULT_STATE, isBoss, loadCredentials, migrateAppState, normalizeState });

const browserPersistence = createScopedPersistence(
  {
    async load(scope) { return loadStoredSnapshot(scope); },
    async save(scope, state) { saveStoredSnapshot(state, scope); },
  },
  {
    load: loadIndexedState,
    async save(scope, state) { await saveIndexedState(state, scope); },
  },
);

export const hydrateScope = browserPersistence.hydrateScope;
export const persistScope = browserPersistence.persistScope;
