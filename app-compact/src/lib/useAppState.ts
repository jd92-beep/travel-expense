import { flushSync } from 'react-dom';
import { useDeviceLedger, type LedgerUpdate } from '../../../contracts/ui/useDeviceLedger';
import { activeTrip, migrateAppState, stampReceiptForTrip } from '../domain/trip/normalize';
import { hasCredentialBrokerSession } from './credentialBroker';
import { hydrateScope, persistScope, prepareSnapshot, safeInitialState, sanitizePublicDemoState } from './scopedPersistence';
import { saveStoredSnapshot } from './storage';
import { isReceiptTombstoned, receiptSourceTombstoneKey } from './syncMerge';
import type { AppState } from './types';

export type SettingsUpdate = LedgerUpdate<AppState>;

const adapter = {
  flushSync, activeTrip, migrateAppState, stampReceiptForTrip, hasCredentialBrokerSession,
  hydrateScope, persistScope, prepareSnapshot, safeInitialState, sanitizePublicDemoState, saveStoredSnapshot,
  isReceiptTombstoned, receiptSourceTombstoneKey,
};

export function useAppState(syncAvailable = false, storageScope = 'local', userEmail: string | null = null, userId = '') {
  return useDeviceLedger<AppState>(adapter, syncAvailable, storageScope, userEmail, userId);
}
