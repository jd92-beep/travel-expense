import { clearDeviceCopies, removeDeviceEntry, snapshotBlocked } from './device-clearance';
import { portableLedger } from './portable-ledger';
import { restoreJournal } from './ledger-journal';
import { stripSensitiveState } from './ledger-snapshot';
import type { AppCredentials, AppState } from './ledger-types';

const STALE_BROKER_URLS = new Set(['https://travel-expense-credential-broker.jd92-beep.workers.dev']);

type LegacySecretFields = {
  notionToken?: unknown;
  apiKey?: unknown;
  googleKey?: unknown;
  zaiKey?: unknown;
  minimaxKey?: unknown;
  openrouterKey?: unknown;
  kimiKey?: unknown;
  kimiProxy?: unknown;
  credentialSession?: unknown;
  credentialSessionExpiresAt?: unknown;
};

function stripLegacyProviderSecrets<S extends AppState>(state: S): S {
  const {
    notionToken: _notionToken,
    apiKey: _apiKey,
    googleKey: _googleKey,
    zaiKey: _zaiKey,
    minimaxKey: _minimaxKey,
    openrouterKey: _openrouterKey,
    kimiKey: _kimiKey,
    kimiProxy: _kimiProxy,
    ...safe
  } = state as AppState & LegacySecretFields;
  return safe as S;
}

function cleanSecretValue(value: unknown): string {
  const s = value == null ? '' : String(value).trim();
  return /^__[\w-]+__$/.test(s) ? '' : s;
}

function trimSlash(value: string) {
  return value.replace(/\/+$/, '');
}

function safeLocalStorageSet(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (error) {
    console.warn('[storage] localStorage write skipped:', error instanceof Error ? error.name : 'unknown');
    return false;
  }
}

// Prototype-pollution-safe parse: drop dangerous keys so a tampered localStorage/import blob
// can never inject __proto__/constructor/prototype into app state.
export function safeJsonParse(raw: string): unknown {
  return JSON.parse(raw, (key, value) =>
    key === '__proto__' || key === 'constructor' || key === 'prototype' ? undefined : value);
}

type StorageConfig<S extends AppState> = {
  DEFAULT_STATE: S;
  STORAGE_KEY: string;
  DEFAULT_NOTION_DB: string;
  DEFAULT_CREDENTIAL_BROKER_URL: string;
  ALLOWED_CREDENTIAL_BROKER_URLS: readonly string[];
  migrateAppState: (value: unknown) => S;
  normalizeAiModelSettings: (state: S) => S;
};

// Keys and scrubbing are common. Client-specific defaults and migration
// rules are provided by the app, never imported from another app's build.
export function createLedgerStorage<S extends AppState>({
  DEFAULT_STATE, STORAGE_KEY, DEFAULT_NOTION_DB, DEFAULT_CREDENTIAL_BROKER_URL,
  ALLOWED_CREDENTIAL_BROKER_URLS, migrateAppState, normalizeAiModelSettings,
}: StorageConfig<S>) {
  const CREDENTIALS_KEY = `${STORAGE_KEY}:react-credentials`;
  const BROKER_SESSION_KEY = `${STORAGE_KEY}:credential-session:v1`;
  const DIRECT_NOTION_TOKEN_KEY = `${STORAGE_KEY}:direct-notion-token`;

  function scopedStateKey(scope?: string): string {
    return scope && scope !== 'local' ? `${STORAGE_KEY}:state:${scope}` : STORAGE_KEY;
  }

  function normalizeCredentialBrokerUrl(value: unknown): string {
    const url = trimSlash(cleanSecretValue(value));
    return url && !STALE_BROKER_URLS.has(url) && ALLOWED_CREDENTIAL_BROKER_URLS.includes(url)
      ? url
      : DEFAULT_CREDENTIAL_BROKER_URL;
  }

  function normalizeState(input: unknown): S {
    const parsed: Partial<S> = input && typeof input === 'object' ? input as Partial<S> : {};
    const state: S = migrateAppState({
      ...parsed,
      receipts: Array.isArray(parsed.receipts) ? parsed.receipts.filter((r) => r && r.id && r.store !== undefined) : [],
      notionDeletedIds: Array.isArray(parsed.notionDeletedIds) ? parsed.notionDeletedIds : [],
      notionDeletedSourceIds: Array.isArray(parsed.notionDeletedSourceIds) ? parsed.notionDeletedSourceIds : [],
    });

    state.notionDb = cleanSecretValue(state.notionDb) || DEFAULT_NOTION_DB;
    state.personalNotionConnected = state.personalNotionConnected === true;
    state.credentialBrokerUrl = normalizeCredentialBrokerUrl(state.credentialBrokerUrl);
    Object.assign(state, normalizeAiModelSettings(state));
    state.credentialSession = cleanSecretValue(state.credentialSession);
    state.credentialSessionExpiresAt = Number(state.credentialSessionExpiresAt) || 0;
    // Imported or shared trips can legitimately use a different first payer.
    // Never add a phantom participant to the split on each reload.
    if (!Array.isArray(state.persons) || !state.persons.length) state.persons = [...DEFAULT_STATE.persons];
    state.receipts = state.receipts.filter((r) => !(typeof r.id === 'string' && r.id.startsWith('__meta_')));
    // A malformed private row still belongs only to its owner. Do not change
    // its audience during hydration: settlement ignores it, the mirror skips it,
    // and cloud writes must wait for the owner to correct the invalid split.
    const journal = restoreJournal(state.syncQueue);
    state.syncQueue = journal.queue;
    // A failed pull can leave no change jobs at all. Retain its diagnostic
    // until an explicit retry; a requeued mutation must instead look pending,
    // and terminal rows (including conflicts) own the actionable error text.
    const failedRead = !journal.queue.length && (state.globalSyncStatus === 'error' || state.globalSyncStatus === 'offline');
    const offlineFailure = journal.failedCount > 0 && state.globalSyncStatus === 'offline';
    if (!(typeof state.syncError === 'string' && state.syncError && (failedRead || offlineFailure))) {
      state.globalSyncStatus = journal.status;
      state.syncError = journal.error;
    }
    delete state.syncPurgedTripCount;
    delete state.syncPurgedTripNames;
    return stripLegacyProviderSecrets(state);
  }

  function loadStoredSnapshot(scope?: string): unknown | null {
    const raw = localStorage.getItem(scopedStateKey(scope));
    if (raw === null) return null;
    const parsed = safeJsonParse(raw);
    if (parsed === null) throw new Error('Invalid snapshot');
    return parsed;
  }

  function saveStoredSnapshot(state: S, scope?: string): void {
    if (snapshotBlocked(scope)) throw new Error('Device writes paused');
    if (!scope || scope === 'local') saveCredentials(state);
    const body = JSON.stringify(stripSensitiveState(state));
    const key = scopedStateKey(scope);
    if (!safeLocalStorageSet(key, body) || localStorage.getItem(key) !== body) {
      throw new Error('localStorage write failed');
    }
  }

  function loadState(scope?: string): S {
    try {
      const credentials = scope && scope !== 'local' ? {} : loadCredentials();
      const snapshot = loadStoredSnapshot(scope);
      return normalizeState({ ...(snapshot as object | null), ...credentials });
    } catch {
      return normalizeState({ ...DEFAULT_STATE, ...(scope && scope !== 'local' ? {} : loadCredentials()) });
    }
  }

  function clearStoredState(scope?: string): void {
    removeDeviceEntry(scopedStateKey(scope));
  }

  function stripPortableBackupState(state: S): Partial<S> {
    return portableLedger(state) as Partial<S>;
  }

  function loadCredentials(): AppCredentials {
    // Retire the old dev-only browser token without ever reading its contents.
    try { localStorage.removeItem(DIRECT_NOTION_TOKEN_KEY); } catch { /* Storage may be disabled. */ }
    try {
      const raw = localStorage.getItem(CREDENTIALS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      const session = loadCredentialSession();
      if (!parsed || typeof parsed !== 'object') return session;
      const credentials = {
        credentialBrokerUrl: normalizeCredentialBrokerUrl((parsed as AppCredentials).credentialBrokerUrl),
      };
      safeLocalStorageSet(CREDENTIALS_KEY, JSON.stringify(credentials));
      return {
        ...credentials,
        credentialSession: session.credentialSession,
        credentialSessionExpiresAt: session.credentialSessionExpiresAt,
      };
    } catch {
      return loadCredentialSession();
    }
  }

  function saveCredentials(state: Partial<AppCredentials>): void {
    const credentials: AppCredentials = {
      credentialBrokerUrl: normalizeCredentialBrokerUrl(state.credentialBrokerUrl),
    };
    safeLocalStorageSet(CREDENTIALS_KEY, JSON.stringify(credentials));
  }

  function loadCredentialSession(): AppCredentials {
    try {
      const raw = localStorage.getItem(BROKER_SESSION_KEY);
      if (!raw) return {};
      // Prototype-pollution-safe parse (same guard as app state snapshots).
      const parsed = safeJsonParse(raw) as AppCredentials | null;
      if (!parsed || typeof parsed !== 'object') return {};
      if (!parsed.credentialSession || Number(parsed.credentialSessionExpiresAt) <= Date.now()) {
        localStorage.removeItem(BROKER_SESSION_KEY);
        return {};
      }
      return {
        credentialSession: cleanSecretValue(parsed.credentialSession),
        credentialSessionExpiresAt: Number(parsed.credentialSessionExpiresAt) || 0,
      };
    } catch {
      return {};
    }
  }

  function saveCredentialSession(session: AppCredentials): void {
    const token = cleanSecretValue(session.credentialSession);
    const exp = Number(session.credentialSessionExpiresAt) || 0;
    if (!token || exp <= Date.now()) {
      localStorage.removeItem(BROKER_SESSION_KEY);
      return;
    }
    localStorage.setItem(BROKER_SESSION_KEY, JSON.stringify({ credentialSession: token, credentialSessionExpiresAt: exp }));
  }

  function clearCredentialSession(strict = false): void {
    removeDeviceEntry(BROKER_SESSION_KEY, strict);
  }

  async function clearStoredCredentials(): Promise<void> {
    await clearDeviceCopies([() => removeDeviceEntry(CREDENTIALS_KEY), () => removeDeviceEntry(DIRECT_NOTION_TOKEN_KEY),
      () => clearCredentialSession(true)]);
  }

  return {
    normalizeState, loadStoredSnapshot, saveStoredSnapshot, loadState, clearStoredState,
    stripPortableBackupState, loadCredentials, saveCredentials, loadCredentialSession,
    saveCredentialSession, clearCredentialSession, clearStoredCredentials,
  };
}
