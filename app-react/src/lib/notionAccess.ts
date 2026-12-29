import { connectedDatabase, personalDatabase } from '../../../contracts/ledger-mirror';
import { activeTrip } from '../domain/trip/normalize';
import { DEFAULT_NOTION_DB, isBoss } from './constants';
import { hasCredentialBrokerSession, currentBrokerSession } from './credentialBroker';
import type { AppState } from './types';

export function configuredNotionDatabaseId(state: AppState): string {
  const appDb = String(state.notionDb || '').trim();
  const trip = activeTrip(state);
  if (state.personalNotionConnected === true) return connectedDatabase(state, trip, DEFAULT_NOTION_DB);
  return String(trip.notionDb || appDb || '').trim();
}

export function hasUserScopedNotionDatabase(state: AppState): boolean {
  const db = configuredNotionDatabaseId(state);
  return !!personalDatabase(db, DEFAULT_NOTION_DB);
}

export function canUseNotionMirror(state: AppState, cloudSyncAvailable = false, userEmail: string | null = null): boolean {
  if (isBoss(userEmail)) {
    return true;
  }
  if (cloudSyncAvailable) {
    return hasUserScopedNotionDatabase(state) && state.personalNotionConnected === true;
  }
  return hasCredentialBrokerSession(state);
}

export function notionMirrorGuardMessage(state: AppState, cloudSyncAvailable = false, userEmail: string | null = null): string {
  if (isBoss(userEmail)) return '';
  if (cloudSyncAvailable && !hasUserScopedNotionDatabase(state)) {
    return 'Supabase public 帳號需要先設定自己嘅 Notion database ID；系統唔會使用預設共享 Notion notebook。';
  }
  if (cloudSyncAvailable && state.personalNotionConnected !== true) {
    return '請先喺 Settings 連接你自己嘅 Personal Notion notebook。';
  }
  if (!cloudSyncAvailable && !hasCredentialBrokerSession(state)) {
    return 'Credential Broker session 未連線；Notion token 未送出。';
  }
  return '';
}
