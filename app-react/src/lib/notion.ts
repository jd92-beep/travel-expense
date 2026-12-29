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
  getActiveNotionDb, notionFetch, diagnoseReactReceiptMapping, diagnoseNotionSchema, testNotion, pushAll,
  migrateNotionSchema, createNotionDatabase,
  pushReceipt, pushTripPage, pushSettingsMeta, pullSettingsMeta, archiveReceipt, pullMirrorLedger, pullAll, pullTrips,
} = client;
