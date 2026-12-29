import { createLedgerStorage } from '../../../contracts/ledger-storage';
import { ALLOWED_CREDENTIAL_BROKER_URLS, DEFAULT_CREDENTIAL_BROKER_URL, DEFAULT_NOTION_DB, DEFAULT_STATE, STORAGE_KEY, normalizeAiModelSettings } from './constants';
import { migrateAppState } from '../domain/trip/normalize';
import type { AppState } from './types';

export { safeJsonParse } from '../../../contracts/ledger-storage';
export { stripSensitiveState } from '../../../contracts/ledger-snapshot';

export const {
  normalizeState, loadStoredSnapshot, saveStoredSnapshot, loadState, clearStoredState,
  stripPortableBackupState, loadCredentials, saveCredentials, loadCredentialSession,
  saveCredentialSession, clearCredentialSession, clearStoredCredentials,
} = createLedgerStorage<AppState>({
  DEFAULT_STATE, STORAGE_KEY, DEFAULT_NOTION_DB, DEFAULT_CREDENTIAL_BROKER_URL,
  ALLOWED_CREDENTIAL_BROKER_URLS, migrateAppState, normalizeAiModelSettings,
});
