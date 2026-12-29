import { writeMirrorDocument } from '../../../contracts/mirror-document';
import { portableLedger, portableTripId } from '../../../contracts/portable-ledger';
import { isAwaiting } from '../../../contracts/settlement';
import { parseBackup } from '../../../contracts/portable-data';
import type { AppState, Receipt } from './types';
import { createMirrorClient } from '../../../contracts/mirror-client';
import { CATEGORIES, DEFAULT_NOTION_DB, PAYMENTS, parseThemePreference, isBoss } from './constants';
import { activeTrip, stampReceiptForTrip } from '../domain/trip/normalize';
import { brokerNotionRequest, hasCredentialBrokerSession, brokerNotionUploadFile } from './credentialBroker';
import { displayStore, getPersons, receiptRegion } from './domain';
import { isReceiptTombstoned } from './syncMerge';
import { currentSupabaseUserEmail } from './supabase';
import type { ThemePreference, TripThemeKey } from './types';

export type { ReactMappingIssueKind, ReactMappingIssue, ReactMappingDiagnostics } from '../../../contracts/mirror-columns';

const client = createMirrorClient<TripThemeKey, ThemePreference>({
  CATEGORIES, PAYMENTS, DEFAULT_NOTION_DB, isBoss, parseThemePreference, activeTrip, stampReceiptForTrip,
  brokerNotionRequest, brokerNotionUploadFile, hasCredentialBrokerSession, displayStore, getPersons,
  receiptRegion, isReceiptTombstoned, currentSupabaseUserEmail,
});

export const {
  getActiveNotionDb, notionFetch, diagnoseReactReceiptMapping, migrateNotionSchema, createNotionDatabase,
  pushReceipt, pushTripPage, pushSettingsMeta, pullSettingsMeta, archiveReceipt, pullMirrorLedger, pullAll, pullTrips,
} = client;

export { BACKUP_META_SOURCE_ID } from '../../../contracts/mirror-document';

// Preserve the original portable backup ceiling, including the wrapper.
export const NOTION_BACKUP_MAX_CHARS = 80 * 1800;

// All backups, even if called outside Settings, go through the same portable
// allowlist. Filter before deriving translations so private shops stay local.
export function buildNotionBackupPayload(portable: Partial<AppState>): Partial<AppState> {
  const receipts = (portable.receipts || []).filter(r => r.visibility !== 'private' && !isAwaiting(r) && !r.deletedAt);
  if (!portable.trips?.length) {
    // Read-only support for pre-trip, receipt-only backup previews.
    return { receipts: receipts.length
      ? parseBackup({ receipts }, { id: 'legacy', name: '', startDate: '' }).receipts as Receipt[]
      : [] };
  }
  const trip = portable.trips[0];
  if (portable.trips.length !== 1 || trip.id !== portable.activeTripId
    || receipts.some(r => r.tripId !== trip.id)) throw new Error('只可備份現有旅程');
  return portableLedger({ ...portable, receipts } as AppState) as Partial<AppState>;
}

export interface NotionBackupResult {
  pageId: string;
  chars: number;
  receipts: number;
  photosOmitted: number;
}

export async function pushBackupSnapshot(
  state: AppState,
  portable: Partial<AppState>,
): Promise<NotionBackupResult> {
  const scope = client.mirrorScope(state);
  const payload = buildNotionBackupPayload(portable);
  const photosOmitted = (portable.receipts || []).filter(r => r.visibility !== 'private' && !isAwaiting(r) && !r.deletedAt && r.photoThumb).length;
  const json = JSON.stringify({
    kind: 'travel-expense-backup', tripId: scope,
    savedAt: new Date().toISOString(), payload,
  });
  if (json.length > NOTION_BACKUP_MAX_CHARS) {
    throw new Error('備份太大，未有寫入。請改用「匯出 Backup」下載完整 JSON。');
  }
  const trip = state.trips?.find(t => t.id === state.activeTripId && !t.archived);
  if (!trip || !payload.activeTripId || payload.activeTripId !== portableTripId(trip)) {
    throw new Error('只可備份現有旅程，請重新預覽。');
  }
  const target = await client.writableDocument(state, scope);
  const count = payload.receipts?.length || 0;
  const pageId = await writeMirrorDocument(target, json, 'backup ' + new Date().toISOString() + ' · ' + count + ' receipts');
  return { pageId, chars: json.length, receipts: count, photosOmitted };
}
