import { cloudDataOrigin } from '../../../contracts/cloud-data-origin';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createClient, type Session, type SupabaseClient, type User } from '@supabase/supabase-js';
import { activeTrip, normalizeItinerary, normalizeTripIntelligence, stampReceiptForTrip } from '../domain/trip/normalize';
import { canonicalizeItineraryRange, isNagoyaCanonicalRange } from '../domain/trip/itineraryContract';
import { tripIntelligenceColumns } from '../domain/trip/context';
import { DEFAULT_NOTION_DB, ITINERARY, normalizeAiModelSettings, parseThemePreference } from './constants';
import type { MirrorJob, SharedTripOutboxAdapters } from './sharedTripNotionOutbox';
import type { AppState, CategoryId, ItineraryDay, PaymentId, Person, Receipt, ReceiptPayer, ReceiptSplit, ReceiptTombstone, SplitType, TripInviteSummary, TripMemberRole, TripMemberSummary, TripProfile, TripSharingInviteDraft, TripSharingState } from './types';

const VALID_CATEGORIES = new Set(['flight', 'transport', 'food', 'shopping', 'lodging', 'ticket', 'localtour', 'medicine', 'other']);
const VALID_PAYMENTS = new Set(['cash', 'credit', 'paypay', 'suica']);
const RECEIPT_PHOTO_SIGNED_URL_TTL_SECONDS = 15 * 60;

// Contested trip ids already re-homed this session (contested id → re-homed id).
// Lets subsequent upserts in the same sweep skip the doomed RLS-denied attempt
// and go straight to the user's own row.
const rehomedTripIds = new Map<string, string>();

// Receipts whose photo has already been mirrored to Notion this session.
const notionPhotoMirroredReceipts = new Set<string>();

async function withTimeout<T>(promise: PromiseLike<T>, ms = 30000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([
    Promise.resolve(promise),
    new Promise<never>((_, reject) =>
      timer = setTimeout(() => reject(new Error(`Request timeout after ${ms}ms`)), ms)
    ),
  ]); } finally { clearTimeout(timer); }
}

// PostgREST/Supabase silently caps unpaginated `select('*')` (default max-rows = 1000).
// Long-lived accounts would lose rows on pull, so every bulk pull walks pages until exhausted.
const SUPABASE_PULL_PAGE_SIZE = 1000;
const SUPABASE_PULL_MAX_ROWS = 20000;

async function selectAllPaged<T>(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message?: string } | null }>,
  label: string,
): Promise<T[]> {
  const rows: T[] = [];
  let from = 0;
  for (;;) {
    const { data, error } = await withTimeout(fetchPage(from, from + SUPABASE_PULL_PAGE_SIZE - 1));
    if (error) {
      const wrapped = error as Error & { code?: string };
      if (!wrapped.message) wrapped.message = `${label} pull failed`;
      throw wrapped;
    }
    const chunk = data || [];
    rows.push(...chunk);
    if (chunk.length < SUPABASE_PULL_PAGE_SIZE) break;
    if (rows.length >= SUPABASE_PULL_MAX_ROWS) {
      throw new Error(`${label} pull reached ${SUPABASE_PULL_MAX_ROWS} rows; refusing an incomplete authoritative snapshot`);
    }
    from += SUPABASE_PULL_PAGE_SIZE;
  }
  return rows;
}

function safeCategoryId(value: unknown): CategoryId {
  const v = String(value || 'other').toLowerCase();
  return VALID_CATEGORIES.has(v) ? v as CategoryId : 'other';
}

function safePaymentId(value: unknown): PaymentId {
  const v = String(value || '').toLowerCase();
  return VALID_PAYMENTS.has(v) ? v as PaymentId : '';
}

function safeSplitType(value: unknown): SplitType | undefined {
  const v = String(value || '');
  return ['equal', 'shares', 'exact', 'percent', 'adjustment', 'itemized'].includes(v) ? v as SplitType : undefined;
}

function safeReceiptSplits(value: unknown): ReceiptSplit[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rows = value.map((raw) => {
    const row = raw as Record<string, unknown>;
    return {
      personId: String(row.personId || ''),
      weight: Number.isFinite(Number(row.weight)) ? Number(row.weight) : undefined,
      amount: Number.isFinite(Number(row.amount)) ? Number(row.amount) : undefined,
      pct: Number.isFinite(Number(row.pct)) ? Number(row.pct) : undefined,
      adjust: Number.isFinite(Number(row.adjust)) ? Number(row.adjust) : undefined,
    };
  }).filter((row) => row.personId);
  return rows.length ? rows : undefined;
}

function safeReceiptPayers(value: unknown): ReceiptPayer[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rows = value.map((raw) => {
    const row = raw as Record<string, unknown>;
    return { personId: String(row.personId || ''), amount: Number(row.amount) || 0 };
  }).filter((row) => row.personId && row.amount >= 0);
  return rows.length ? rows : undefined;
}

type SupabaseTripRow = {
  id: string;
  owner_id: string;
  name: string;
  destination_summary: string | null;
  start_date: string | null;
  end_date: string | null;
  home_currency: string;
  trip_currency: string;
  timezones: string[];
  budget_amount: number | null;
  budget_currency: string;
  active: boolean;
  legacy_source_id: string | null;
  itinerary?: unknown;
  app_metadata?: unknown;
  version?: number | null;
  itinerary_version?: number | null;
  archived?: boolean | null;
  notion_page_id?: string | null;
  notion_database_id?: string | null;
  country_code?: string | null;
  theme_key?: string | null;
  locale?: string | null;
  weather_region?: string | null;
  trip_intelligence?: unknown;
  created_at: string;
  updated_at: string;
};

type SupabaseProfileRow = {
  app_settings?: unknown;
};

type SupabaseReceiptRow = {
  id: string;
  trip_id: string;
  owner_id: string;
  store: string;
  record_date: string;
  record_time: string | null;
  category: string | null;
  record_kind?: string | null;
  payment_method: string | null;
  amount: number;
  currency: string;
  home_amount: number | null;
  home_currency: string;
  original_amount: number | null;
  original_currency: string | null;
  exchange_rate: number | null;
  items_text: string | null;
  note: string | null;
  address: string | null;
  booking_ref: string | null;
  source_id: string | null;
  status: string;
  confidence: string | null;
  map_url: string | null;
  split_mode?: string | null;
  split_type?: string | null;
  splits?: unknown;
  payers?: unknown;
  person_id?: string | null;
  beneficiary_id?: string | null;
  visibility?: string | null;
  notion_page_id: string | null;
  notion_database_id: string | null;
  notion_sync_status?: string | null;
  notion_sync_error?: string | null;
  notion_sync_attempts?: number | null;
  notion_last_synced_at?: string | null;
  notion_last_queued_at?: string | null;
  version?: number | null;
  sync_revision?: number | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

type SupabaseTripMemberRow = {
  trip_id: string;
  user_id: string;
  role: string;
  status: string;
  created_at?: string | null;
  updated_at?: string | null;
};

type SupabaseTripInviteRow = {
  id: string;
  trip_id: string;
  email_normalized: string;
  role: string;
  status: string;
  expires_at: string;
  created_at: string;
};

type SupabaseTripBackendLinkRow = {
  trip_id: string;
  sync_mode: string;
  status: string;
  last_health_at: string | null;
  last_error: string | null;
};

type SupabaseAccountingPersonRow = {
  trip_id: string;
  person_id: string;
  name: string;
  emoji: string | null;
  color: string | null;
  share_ratio: number | null;
  archived: boolean | null;
};

export type SupabasePullResult = {
  trips: TripProfile[];
  receipts: Receipt[];
  tombstones: ReceiptTombstone[];
  settings?: Partial<AppState>;
  photoMetadataAvailable?: boolean;
};

const rawUrl = String(import.meta.env.VITE_SUPABASE_URL || '').trim();
const rawKey = String(import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();
const configuredPublicUrl = String(import.meta.env.VITE_COMPACT_PUBLIC_URL || '').trim();

let client: SupabaseClient | null = null;
const resolvedDataOrigin = () => cloudDataOrigin(import.meta.env.VITE_CLOUD_DATA_ORIGIN, rawUrl);

function normalizedConfiguredUrl(value: string): string {
  try {
    const url = new URL(value);
    if (!url.pathname) url.pathname = '/';
    return url.toString();
  } catch {
    return value;
  }
}

function isoFromMs(value: unknown, fallback = Date.now()): string {
  const n = Number(value) || fallback;
  return new Date(n).toISOString();
}

function msFromIso(value: unknown): number {
  const n = Date.parse(String(value || ''));
  return Number.isFinite(n) ? n : Date.now();
}

function cleanDate(value: unknown, fallback: string): string {
  const text = String(value || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : fallback;
}

function cleanTime(value: unknown): string | null {
  const text = String(value || '').trim();
  if (!text) return null;
  const match = text.match(/^(\d{1,2}):(\d{2})/);
  if (!match) return null;
  return `${match[1].padStart(2, '0')}:${match[2]}:00`;
}

// Keep finite zeroes as 0 (a real amount) — use null only when the value is absent/NaN.
function finiteNumberOrNull(value: unknown): number | null {
  const n = Number(value ?? NaN);
  return Number.isFinite(n) ? n : null;
}

function cleanUuid(value: unknown): string | null {
  const text = String(value || '').trim();
  // Version nibble accepts RFC 4122 versions 1-8 to match broker/BFF UUID_RE.
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(text) ? text : null;
}

function isMissingSharingTableError(error: unknown): boolean {
  const item = error as { code?: string; message?: string } | null | undefined;
  return item?.code === '42P01'
    || item?.code === 'PGRST205'
    || /schema cache|does not exist|Could not find the table/i.test(item?.message || '');
}

function isTripAccessError(error: { code?: string; message?: string }): boolean {
  return error.code === '42501' || /row-level security|42501|permission denied/i.test(error.message || '');
}

// Optional sharing/legacy tables may be absent on older schemas — treat 42P01 as empty.
async function selectAllPagedOptionalMissingTable<T>(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message?: string; code?: string } | null }>,
  label: string,
): Promise<T[]> {
  try {
    return await selectAllPaged(fetchPage, label);
  } catch (error) {
    if (isMissingSharingTableError(error)) return [];
    throw error;
  }
}

function isMissingItineraryContractError(error: unknown): boolean {
  const item = error as { code?: string; message?: string } | null | undefined;
  return item?.code === '42703'
    || item?.code === 'PGRST202'
    || item?.code === 'PGRST204'
    || /itinerary_version|update_trip_itinerary|schema cache|does not exist/i.test(item?.message || '');
}

function jsonMatches(left: unknown, right: unknown): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

function cleanInviteRole(value: unknown): Exclude<TripMemberRole, 'owner' | 'admin'> {
  return value === 'editor' ? 'editor' : 'viewer';
}

function cleanMemberRole(value: unknown): TripMemberRole {
  // Unknown/missing role must not grant write UI — default to viewer, not editor.
  return value === 'owner' || value === 'admin' || value === 'editor' ? value : 'viewer';
}

function canManageSharing(role?: TripMemberRole): boolean {
  return role === 'owner' || role === 'admin';
}

function publicOrigin(): string {
  if (configuredPublicUrl) {
    return normalizedConfiguredUrl(configuredPublicUrl);
  }
  if (typeof window === 'undefined') return '';
  const { origin, pathname } = window.location;
  const compactRoot = pathname.match(/^(.*?\/compact)(?:\/|$)/);
  if (compactRoot) return `${origin}${compactRoot[1]}/`;
  if (/^\/travel-expense(?:\/|$)/.test(pathname)) return `${origin}/travel-expense/`;
  return `${origin}/`;
}

function sourceIdForTrip(trip: TripProfile): string {
  return trip.id;
}

function sourceIdForReceipt(receipt: Receipt): string {
  return receipt.sourceId || receipt.id;
}


function ledgerSyncStatusForRow(row: SupabaseReceiptRow): Receipt['ledgerSyncStatus'] {
  if (row.notion_sync_status === 'pending' || row.notion_sync_status === 'syncing') return 'notion_pending';
  if (row.notion_sync_status === 'failed') return 'notion_failed';
  if (row.notion_sync_status === 'conflict') return 'conflict';
  if (row.status === 'draft') return 'queued';
  return 'synced';
}

function receiptSyncStatusForLedger(ledgerSyncStatus: Receipt['ledgerSyncStatus']): Receipt['syncStatus'] {
  if (ledgerSyncStatus === 'notion_pending' || ledgerSyncStatus === 'queued') return 'queued';
  if (ledgerSyncStatus === 'notion_failed' || ledgerSyncStatus === 'conflict') return 'failed';
  return 'synced';
}

function jsonObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function userScopedNotionDatabaseId(value: unknown): string | null {
  const db = String(value || '').trim();
  return db && db !== DEFAULT_NOTION_DB ? db : null;
}

function profileNotionDatabaseId(state: AppState): string | null {
  return userScopedNotionDatabaseId(state.notionDb)
    || (state.personalNotionConnected === true ? userScopedNotionDatabaseId(activeTrip(state).notionDb) : null);
}

function safeItinerary(value: unknown, tripId: string, fallbackCurrency: string): ItineraryDay[] {
  return Array.isArray(value) ? normalizeItinerary(value as ItineraryDay[], tripId, fallbackCurrency) : [];
}

function safePersons(value: unknown): Person[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((person): person is Person => !!(
    person &&
    typeof person === 'object' &&
    typeof (person as Person).id === 'string' &&
    typeof (person as Person).name === 'string'
  ));
}

function optionalRecord(value: unknown): Record<string, unknown> | undefined {
  const record = jsonObject(value);
  return Object.keys(record).length ? record : undefined;
}

export function buildAppSettings(state: AppState) {
  return {
    budget: state.budget,
    rate: state.rate,
    rateMode: state.rateMode,
    rateTable: state.rateTable,
    tripCurrency: state.tripCurrency,
    notionDb: profileNotionDatabaseId(state),
    autoSync: state.autoSync,
    activeTripId: state.activeTripId,
    persons: state.persons,
    shareRatios: state.shareRatios,
    itineraryOverrides: state.itineraryOverrides || {},
    statsIncludeTransportLodging: state.statsIncludeTransportLodging,
    top10IncludeBigItems: state.top10IncludeBigItems,
    scanModel: state.scanModel,
    voiceModel: state.voiceModel,
    emailModel: state.emailModel,
    tripUpdateModel: state.tripUpdateModel,
    aiTranslationLanguage: state.aiTranslationLanguage,
    googleBackupModel: state.googleBackupModel,
    hiddenAiModels: state.hiddenAiModels || [],
    themePreference: state.themePreference,
    credentialBrokerUrl: state.credentialBrokerUrl,
    personalNotionConnected: state.personalNotionConnected === true,
    notionDeletedSourceIds: state.notionDeletedSourceIds || [],
    settingsUpdatedAt: state.settingsUpdatedAt || Date.now(),
  };
}

export function rowToSettings(row?: SupabaseProfileRow | null): Partial<AppState> | undefined {
  const payload = jsonObject(row?.app_settings);
  if (!Object.keys(payload).length) return undefined;
  return normalizeAiModelSettings({
    budget: typeof payload.budget === 'number' ? payload.budget : undefined,
    rate: typeof payload.rate === 'number' ? payload.rate : undefined,
    rateMode: (payload.rateMode === 'fixed' || payload.rateMode === 'live' ? payload.rateMode : undefined) as 'fixed' | 'live' | undefined,
    rateTable: optionalRecord(payload.rateTable) as AppState['rateTable'] | undefined,
    tripCurrency: typeof payload.tripCurrency === 'string' ? payload.tripCurrency : undefined,
    notionDb: typeof payload.notionDb === 'string' ? userScopedNotionDatabaseId(payload.notionDb) || undefined : undefined,
    autoSync: typeof payload.autoSync === 'boolean' ? payload.autoSync : undefined,
    activeTripId: typeof payload.activeTripId === 'string' ? payload.activeTripId : undefined,
    persons: safePersons(payload.persons),
    shareRatios: optionalRecord(payload.shareRatios) as AppState['shareRatios'] | undefined,
    itineraryOverrides: optionalRecord(payload.itineraryOverrides) as AppState['itineraryOverrides'] | undefined,
    statsIncludeTransportLodging: typeof payload.statsIncludeTransportLodging === 'boolean' ? payload.statsIncludeTransportLodging : undefined,
    top10IncludeBigItems: typeof payload.top10IncludeBigItems === 'boolean' ? payload.top10IncludeBigItems : undefined,
    scanModel: typeof payload.scanModel === 'string' ? payload.scanModel : undefined,
    voiceModel: typeof payload.voiceModel === 'string' ? payload.voiceModel : undefined,
    emailModel: typeof payload.emailModel === 'string' ? payload.emailModel : undefined,
    tripUpdateModel: typeof payload.tripUpdateModel === 'string' ? payload.tripUpdateModel : undefined,
    aiTranslationLanguage: ['yue-HK', 'zh-TW', 'zh-CN', 'en', 'ja', 'ko'].includes(String(payload.aiTranslationLanguage)) ? payload.aiTranslationLanguage as AppState['aiTranslationLanguage'] : undefined,
    googleBackupModel: typeof payload.googleBackupModel === 'string' ? payload.googleBackupModel : undefined,
    hiddenAiModels: Array.isArray(payload.hiddenAiModels) ? payload.hiddenAiModels.filter((item): item is string => typeof item === 'string') : undefined,
    themePreference: parseThemePreference(payload.themePreference),
    credentialBrokerUrl: typeof payload.credentialBrokerUrl === 'string' ? payload.credentialBrokerUrl : undefined,
    personalNotionConnected: typeof payload.personalNotionConnected === 'boolean' ? payload.personalNotionConnected : undefined,
    notionDeletedSourceIds: Array.isArray(payload.notionDeletedSourceIds) ? payload.notionDeletedSourceIds.filter((item): item is string => typeof item === 'string') : undefined,
    settingsUpdatedAt: Number(payload.settingsUpdatedAt) || undefined,
  });
}

function sharingForTrip(
  row: SupabaseTripRow,
  userId: string,
  memberRows: SupabaseTripMemberRow[] = [],
  inviteRows: SupabaseTripInviteRow[] = [],
  backendRows: SupabaseTripBackendLinkRow[] = [],
  profileNames: Map<string, string> = new Map(),
): TripSharingState {
  const activeMembers = memberRows.filter((member) => member.trip_id === row.id && member.status === 'active');
  const ownMember = activeMembers.find((member) => member.user_id === userId);
  const isOwner = row.owner_id === userId;
  const role = isOwner ? 'owner' : cleanMemberRole(ownMember?.role);
  const pendingInvites = inviteRows.filter((invite) => invite.trip_id === row.id && invite.status === 'pending');
  const backend = backendRows.find((item) => item.trip_id === row.id);
  const resolveDisplayName = (uid: string, fallback: string) => (
    uid === userId ? 'You' : profileNames.get(uid) || fallback
  );
  const memberSummaries: TripMemberSummary[] = [
    {
      userId: row.owner_id,
      role: 'owner',
      status: 'active',
      displayName: resolveDisplayName(row.owner_id, 'Trip owner'),
    },
    ...activeMembers
      .filter((member) => member.user_id !== row.owner_id)
      .map((member) => ({
        userId: member.user_id,
        role: cleanMemberRole(member.role),
        status: 'active' as const,
        displayName: resolveDisplayName(member.user_id, 'Trip member'),
        joinedAt: member.created_at || undefined,
        lastActiveAt: member.updated_at || undefined,
      })),
  ];
  return {
    role,
    isShared: !isOwner || memberSummaries.length > 1 || pendingInvites.length > 0,
    memberCount: memberSummaries.length,
    pendingInviteCount: pendingInvites.length,
    members: canManageSharing(role) ? memberSummaries : memberSummaries.filter((member) => member.userId === userId || member.role === 'owner'),
    invites: canManageSharing(role)
      ? pendingInvites.map((invite) => ({
        id: invite.id,
        email: invite.email_normalized,
        role: cleanInviteRole(invite.role),
        status: invite.status as TripInviteSummary['status'],
        expiresAt: invite.expires_at,
        createdAt: invite.created_at,
      }))
      : undefined,
    backendHealth: backend
      ? {
        status: backend.status === 'active' || backend.status === 'pending' || backend.status === 'error' || backend.status === 'disabled' ? backend.status : 'error',
        syncMode: backend.sync_mode === 'dual_write' ? 'dual_write' : undefined,
        lastHealthAt: backend.last_health_at || undefined,
        lastError: backend.last_error || undefined,
      }
      : { status: 'missing' },
  };
}

function rowToTrip(row: SupabaseTripRow, state: AppState, sharing?: TripSharingState): TripProfile {
  const metadata = jsonObject(row.app_metadata);
  const metadataLocalTripId = typeof metadata.localTripId === 'string' ? metadata.localTripId.trim() : '';
  const appId = metadataLocalTripId || row.legacy_source_id || `supabase_${row.id}`;
  const rehomed = row.legacy_source_id === `${appId}__u_${row.owner_id?.slice(0, 8)}`;
  const current = (state.trips || []).find((trip) => trip.id === appId || trip.supabaseId === row.id);
  const tripCurrency = row.trip_currency || current?.currencies?.find((currency) => currency !== row.home_currency) || state.tripCurrency || 'JPY';
  const columnIntelligence = {
    countryCode: row.country_code || undefined,
    themeKey: row.theme_key || undefined,
    locale: row.locale || undefined,
    weatherRegion: row.weather_region || undefined,
  };
  const intelligenceInput = Object.keys(jsonObject(row.trip_intelligence)).length
    ? row.trip_intelligence
    : metadata.intelligence || columnIntelligence || current?.intelligence;
  const startDate = row.start_date || current?.startDate || state.tripDateRange.start;
  const endDate = row.end_date || current?.endDate || state.tripDateRange.end;
  const storedItinerary = safeItinerary(row.itinerary, appId, tripCurrency);
  const isNagoya = isNagoyaCanonicalRange({
    id: appId,
    name: row.name,
    destinationSummary: row.destination_summary || current?.destinationSummary,
    startDate,
    endDate,
  });
  const itineraryContract = canonicalizeItineraryRange({
    tripId: appId,
    startDate,
    endDate,
    itinerary: storedItinerary,
    fallbackItinerary: [
      ...(current?.itinerary || []),
      ...(isNagoya ? ITINERARY : []),
    ],
    fallbackCurrency: tripCurrency,
    fallbackRegion: row.destination_summary || current?.destinationSummary || row.name,
    fallbackTimezone: row.timezones?.[0] || current?.timezones?.[0],
  });
  const itinerary = itineraryContract.itinerary;
  return {
    ...(current || {}),
    id: appId,
    supabaseId: row.id,
    name: row.name,
    destinationSummary: row.destination_summary || current?.destinationSummary || '未設定目的地',
    startDate,
    endDate,
    homeCurrency: row.home_currency || 'HKD',
    currencies: Array.from(new Set([row.home_currency || 'HKD', tripCurrency])),
    timezones: Array.isArray(row.timezones) && row.timezones.length ? row.timezones : current?.timezones || ['Asia/Tokyo'],
    budget: Number(row.budget_amount ?? current?.budget ?? 0),
    active: state.activeTripId ? appId === state.activeTripId : !!current?.active,
    archived: !!row.archived,
    itinerary,
    intelligence: normalizeTripIntelligence(
      intelligenceInput,
      row.destination_summary || current?.destinationSummary || '未設定目的地',
      tripCurrency,
      Array.isArray(row.timezones) ? row.timezones[0] : current?.timezones?.[0],
    ),
    version: Number(row.version || current?.version || 1),
    itineraryVersion: Number(row.itinerary_version || row.version || current?.itineraryVersion || current?.version || 1),
    _itineraryNeedsRepair: itineraryContract.missingDates.length > 0
      || itineraryContract.duplicateDates.length > 0
      || itineraryContract.outOfRangeDates.length > 0,
    sourceId: typeof metadata.sourceId === 'string' ? metadata.sourceId : current?.sourceId || `trip_${appId}`,
    notionDb: userScopedNotionDatabaseId(current?.notionDb) || undefined,
    notionPageId: row.notion_page_id || (rehomed ? undefined : current?.notionPageId),
    sharing: sharing || current?.sharing,
    createdAt: msFromIso(row.created_at),
    updatedAt: msFromIso(row.updated_at),
  };
}

function rowToReceipt(row: SupabaseReceiptRow, state: AppState, tripBySupabaseId: Map<string, TripProfile>, localId?: string, currentUserId?: string): Receipt {
  const trip = tripBySupabaseId.get(row.trip_id) || activeTrip(state);
  return rowToReceiptForTrip(row, state, trip, localId, currentUserId);
}

function rowToPulledReceipt(row: SupabaseReceiptRow, state: AppState, tripBySupabaseId: Map<string, TripProfile>, currentUserId?: string, ownerDisplayName?: string): Receipt | null {
  const trip = tripBySupabaseId.get(row.trip_id);
  return trip ? rowToReceiptForTrip(row, state, trip, undefined, currentUserId, ownerDisplayName) : null;
}

function rowToReceiptForTrip(row: SupabaseReceiptRow, state: AppState, trip: TripProfile, localId?: string, currentUserId?: string, ownerDisplayName?: string): Receipt {
  const ledgerSyncStatus = ledgerSyncStatusForRow(row);
  const recordKind = row.record_kind === 'settlement' || String(row.category || '').toLowerCase() === 'settlement'
    ? 'settlement'
    : 'expense';
  const visibility = row.visibility === 'private' ? 'private' : 'trip';
  // A first pull resolves cloud trips before they exist in local state; never date-infer its rows.
  const receiptState = { ...state, trips: [trip] };
  return stampReceiptForTrip(receiptState, {
    id: localId || row.id,
    supabaseId: row.id,
    ownerId: row.owner_id,
    createdByLabel: row.owner_id === currentUserId ? 'You' : (ownerDisplayName || 'Trip member'),
    ledgerSyncStatus,
    tripId: trip.id,
    tripLinkSource: 'explicit',
    store: row.store,
    total: Number(row.amount) || 0,
    originalAmount: Number(row.original_amount ?? row.amount) || 0,
    originalCurrency: row.original_currency || row.currency || state.tripCurrency,
    currency: row.currency || state.tripCurrency,
    hkdAmount: Number(row.home_amount || 0),
    exchangeRate: Number(row.exchange_rate || 0) || undefined,
    date: row.record_date,
    time: row.record_time ? String(row.record_time).slice(0, 5) : undefined,
    category: safeCategoryId(recordKind === 'settlement' ? 'other' : row.category),
    recordKind,
    isSettlement: recordKind === 'settlement',
    payment: safePaymentId(row.payment_method),
    address: row.address || undefined,
    mapUrl: row.map_url || undefined,
    bookingRef: row.booking_ref || undefined,
    note: row.note || undefined,
    itemsText: row.items_text || undefined,
    personId: row.person_id || undefined,
    beneficiaryId: row.beneficiary_id || undefined,
    splitMode: row.split_mode === 'private' || visibility === 'private' ? 'private' : 'shared',
    splitType: safeSplitType(row.split_type),
    splits: safeReceiptSplits(row.splits),
    payers: safeReceiptPayers(row.payers),
    source: 'supabase',
    sourceId: row.source_id || row.id,
    visibility: visibility === 'private' ? 'private' : undefined,
    version: Number(row.version || 1),
    syncRevision: Number(row.sync_revision || 0) || undefined,
    deletedAt: row.deleted_at ? msFromIso(row.deleted_at) : undefined,
    syncStatus: receiptSyncStatusForLedger(ledgerSyncStatus),
    createdAt: msFromIso(row.created_at),
    updatedAt: msFromIso(row.updated_at),
  }, { preserveUpdatedAt: true });
}

function rowToReceiptTombstone(row: SupabaseReceiptRow, trip: TripProfile): ReceiptTombstone {
  return {
    supabaseId: row.id,
    sourceId: row.source_id || row.id,
    tripId: trip.id,
    version: Math.max(1, Number(row.version) || 1),
    syncRevision: Math.max(1, Number(row.sync_revision) || 1),
    deletedAt: msFromIso(row.deleted_at || row.updated_at),
  };
}

export function isSupabaseConfigured(): boolean {
  if (typeof window !== 'undefined' && (window as any).__disable_supabase_configured === true) {
    return false;
  }
  return /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(rawUrl) && rawKey.length > 20;
}

const sessionClients = new WeakMap<Session, SupabaseClient>();

export function getSupabaseClient(session?: Session): SupabaseClient | null {
  if (!isSupabaseConfigured()) return null;
  if (session) {
    // Data operations keep the initiating bearer token through every await. A
    // later login cannot turn account A's remaining requests into account B's writes.
    let scoped = sessionClients.get(session);
    if (!scoped) {
      const accessToken = session.access_token;
      scoped = createClient(resolvedDataOrigin(), rawKey, { accessToken: async () => accessToken });
      sessionClients.set(session, scoped);
    }
    return scoped;
  }
  client ||= createClient(rawUrl, rawKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storageKey: 'travel-expense:supabase-auth:v1',
    },
  });
  return client;
}

export function hasSupabaseSession(session?: Session | null): session is Session {
  return !!session?.user?.id;
}

export async function currentSupabaseAccessToken(expectedUserId?: string): Promise<string> {
  try {
    const raw = localStorage.getItem('travel-expense:supabase-auth:v1');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (expectedUserId && parsed?.user?.id !== expectedUserId) return '';
      // Skip expired cached tokens so broker/AI calls don't send a stale JWT.
      const expiresAt = Number(parsed?.expires_at || 0) * 1000;
      const stillValid = !expiresAt || expiresAt > Date.now() + 30_000;
      if (parsed?.access_token && stillValid) return String(parsed.access_token);
    }
  } catch {
    // Ignore
  }
  const supabase = getSupabaseClient();
  if (!supabase) return '';
  const { data, error } = await supabase.auth.getSession();
  if (!error && data.session?.access_token && (!expectedUserId || data.session.user?.id === expectedUserId)) {
    return data.session.access_token;
  }
  return '';
}

export async function currentSupabaseUserEmail(): Promise<string | null> {
  try {
    const raw = localStorage.getItem('travel-expense:supabase-auth:v1');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.user?.email) return String(parsed.user.email);
    }
  } catch {
    // Ignore
  }
  const supabase = getSupabaseClient();
  if (!supabase) return null;
  const { data, error } = await supabase.auth.getSession();
  if (!error && data.session?.user?.email) {
    return data.session.user.email;
  }
  return null;
}

export function useSupabaseAuth() {
  const configured = isSupabaseConfigured();
  const supabase = useMemo(() => getSupabaseClient(), []);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(configured);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!supabase) {
      setLoading(false);
      return undefined;
    }
    let alive = true;
    // This deadline releases the reconnect screen when getSession() neither
    // resolves nor rejects — but it must not clear the session. supabase-js
    // serializes auth behind a cross-tab Web Lock, so getSession() blocks while
    // another tab holds it, and opening the app in a second tab was enough to
    // blow the deadline and sign the user out of a perfectly valid session.
    // A slow resolve means "still checking", not "signed out": stop the
    // spinner and let onAuthStateChange deliver INITIAL_SESSION once the lock
    // clears. A genuinely unreachable Supabase still rejects into the catch
    // below, which reports the real error and does clear the session.
    const sessionCheckTimeout = window.setTimeout(() => {
      if (!alive) return;
      setError('Supabase session check is taking longer than expected — the network may be unavailable. Reload to retry.');
      setLoading(false);
    }, 5_000);
    supabase.auth.getSession().then(({ data, error: sessionError }) => {
      if (!alive) return;
      window.clearTimeout(sessionCheckTimeout);
      if (sessionError) setError(sessionError.message);
      setSession(data.session || null);
      setLoading(false);
    }).catch((sessionError: unknown) => {
      if (!alive) return;
      window.clearTimeout(sessionCheckTimeout);
      setError(sessionError instanceof Error ? sessionError.message : 'Supabase session check failed');
      setSession(null);
      setLoading(false);
    });
    const { data } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setLoading(false);
      setError('');
    });
    return () => {
      alive = false;
      window.clearTimeout(sessionCheckTimeout);
      data.subscription.unsubscribe();
    };
  }, [supabase]);

  const sendMagicLink = useCallback(async (email: string) => {
    if (!supabase) throw new Error('Supabase is not configured');
    const cleaned = email.trim().toLowerCase();
    const { error: signInError } = await supabase.auth.signInWithOtp({
      email: cleaned,
      options: {
        shouldCreateUser: true,
        emailRedirectTo: publicOrigin(),
      },
    });
    if (signInError) throw signInError;
  }, [supabase]);

  const signInWithPassword = useCallback(async (email: string, password: string) => {
    if (!supabase) throw new Error('Supabase is not configured');
    const cleaned = email.trim().toLowerCase();
    const { error: signInError } = await supabase.auth.signInWithPassword({
      email: cleaned,
      password,
    });
    if (signInError) throw signInError;
  }, [supabase]);

  const signUpWithPassword = useCallback(async (email: string, password: string) => {
    if (!supabase) throw new Error('Supabase is not configured');
    const cleaned = email.trim().toLowerCase();
    const { error: signUpError } = await supabase.auth.signUp({
      email: cleaned,
      password,
      options: {
        emailRedirectTo: publicOrigin(),
      },
    });
    if (signUpError) throw signUpError;
  }, [supabase]);

  const resendSignupConfirmation = useCallback(async (email: string) => {
    if (!supabase) throw new Error('Supabase is not configured');
    const cleaned = email.trim().toLowerCase();
    const { error: resendError } = await supabase.auth.resend({
      type: 'signup',
      email: cleaned,
      options: {
        emailRedirectTo: publicOrigin(),
      },
    });
    if (resendError) throw resendError;
  }, [supabase]);

  const updatePassword = useCallback(async (password: string) => {
    if (!supabase) throw new Error('Supabase is not configured');
    if (password.length < 6) throw new Error('密碼長度最少需要 6 個字元');
    const { error: updateError } = await supabase.auth.updateUser({
      password,
    });
    if (updateError) throw updateError;
  }, [supabase]);

  const signOut = useCallback(async () => {
    if (!supabase) return;
    const { error: signOutError } = await supabase.auth.signOut();
    if (signOutError) throw signOutError;
  }, [supabase]);

  const signInWithGoogle = useCallback(async () => {
    if (!supabase) throw new Error('Supabase is not configured');
    const { error: signInError } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: publicOrigin(),
      },
    });
    if (signInError) throw signInError;
  }, [supabase]);

  const deleteUserAccount = useCallback(async () => {
    const dataClient = session ? getSupabaseClient(session) : null;
    if (!dataClient) throw new Error('Supabase session unavailable');
    const { error: rpcError } = await dataClient.rpc('delete_own_user_account');
    if (rpcError) throw rpcError;
    // signOut is best-effort — user may already be deleted from auth
    try { await signOut(); } catch { /* ignore — auth session already invalidated */ }
  }, [session, signOut]);

  return {
    configured,
    loading,
    session,
    user: session?.user || null,
    error,
    sendMagicLink,
    signInWithPassword,
    signUpWithPassword,
    resendSignupConfirmation,
    updatePassword,
    signInWithGoogle,
    signOut,
    deleteUserAccount,
  };
}

// One profile check per user per page load: every pull/push/upsert used to re-SELECT
// the row, and concurrent first syncs raced two INSERTs into a duplicate-key failure.
const ensuredProfiles = new Map<string, Promise<void>>();

function ensureSupabaseProfile(session: Session): Promise<void> {
  const userId = session.user.id;
  let pending = ensuredProfiles.get(userId);
  if (!pending) {
    pending = ensureSupabaseProfileOnce(session).catch((error) => {
      ensuredProfiles.delete(userId);
      throw error;
    });
    ensuredProfiles.set(userId, pending);
  }
  return pending;
}

async function ensureSupabaseProfileOnce(session: Session): Promise<void> {
  const supabase = getSupabaseClient(session);
  if (!supabase) return;
  const user = session.user as User;
  const displayName = user.user_metadata?.full_name || user.user_metadata?.name || user.email?.split('@')[0] || 'Travel user';
  // Never clobber user-edited profile fields on every sync: insert when the row is
  // missing, and otherwise only fill fields that are still null/empty.
  const { data: existing, error: lookupError } = await supabase
    .from('profiles')
    .select('id,display_name,avatar_url,home_currency,locale')
    .eq('id', user.id)
    .maybeSingle();
  if (lookupError) throw lookupError;
  if (existing) {
    const patch: Record<string, unknown> = {};
    if (!String(existing.display_name || '').trim()) patch.display_name = displayName;
    if (!existing.avatar_url) patch.avatar_url = user.user_metadata?.avatar_url || null;
    if (!String(existing.home_currency || '').trim()) patch.home_currency = 'HKD';
    if (!String(existing.locale || '').trim()) patch.locale = navigator.language || 'zh-HK';
    if (!Object.keys(patch).length) return;
    const { error } = await supabase.from('profiles').update(patch).eq('id', user.id);
    if (error) throw error;
    return;
  }
  const { error } = await supabase.from('profiles').insert({
    id: user.id,
    display_name: displayName,
    avatar_url: user.user_metadata?.avatar_url || null,
    home_currency: 'HKD',
    locale: navigator.language || 'zh-HK',
  });
  if (error) throw error;
}

// Persist party/split data into the trip-scoped table so shared-trip members
// (who cannot read the owner's private profiles.app_settings blob) can see the
// participants and ratios. RLS restricts writes to owners/admins; we mirror
// that guard client-side and tolerate DBs that predate the table.
async function upsertSupabaseAccountingPeople(
  supabase: SupabaseClient,
  state: AppState,
  trip: TripProfile,
): Promise<void> {
  const tripUuid = cleanUuid(trip.supabaseId);
  if (!tripUuid) return;
  const role = trip.sharing?.role;
  if (role && role !== 'owner' && role !== 'admin') return;
  const persons = (state.persons || []).filter((person) => person.id);
  if (!persons.length) return;
  const nowIso = new Date().toISOString();
  const rows = persons.map((person) => ({
    trip_id: tripUuid,
    person_id: person.id,
    name: person.name || person.id,
    emoji: person.emoji || null,
    color: person.color || null,
    share_ratio: Number(state.shareRatios?.[person.id] ?? 1),
    archived: false,
    updated_at: nowIso,
  }));
  const { error } = await withTimeout(
    supabase
      .from('trip_accounting_people')
      .upsert(rows, { onConflict: 'trip_id,person_id' })
  );
  if (error) {
    if (isMissingSharingTableError(error)) return;
    throw error;
  }
  const activeIds = persons.map((person) => JSON.stringify(person.id)).join(',');
  const { error: archiveError } = await withTimeout(
    supabase
      .from('trip_accounting_people')
      .update({ archived: true, updated_at: nowIso })
      .eq('trip_id', tripUuid)
      .eq('archived', false)
      .not('person_id', 'in', `(${activeIds})`)
  );
  if (archiveError && !isMissingSharingTableError(archiveError)) throw archiveError;
}

export async function pushSupabaseSettings(session: Session, state: AppState): Promise<void> {
  const supabase = getSupabaseClient(session);
  if (!supabase) return;
  await ensureSupabaseProfile(session);
  const { error } = await withTimeout(
    supabase
      .from('profiles')
      .update({ app_settings: buildAppSettings(state) })
      .eq('id', session.user.id)
  );
  if (error) throw error;
  // Mirror party/split data to the trip-scoped table for shared-trip members.
  await upsertSupabaseAccountingPeople(supabase, state, activeTrip(state));
}

async function findTripUuid(supabase: SupabaseClient, userId: string, trip: TripProfile): Promise<string> {
  const explicit = cleanUuid(trip.supabaseId);
  if (explicit) return explicit;
  const source = sourceIdForTrip(trip);
  const { data, error } = await supabase
    .from('trips')
    .select('id')
    .eq('owner_id', userId)
    .eq('legacy_source_id', source)
    .maybeSingle();
  if (error) throw error;
  return cleanUuid(data?.id) || crypto.randomUUID();
}

async function existingTripUuid(supabase: SupabaseClient, userId: string, trip?: TripProfile): Promise<string | null> {
  const explicit = cleanUuid(trip?.supabaseId);
  if (explicit) return explicit;
  if (!trip) return null;
  const { data, error } = await supabase
    .from('trips')
    .select('id')
    .eq('owner_id', userId)
    .eq('legacy_source_id', sourceIdForTrip(trip))
    .maybeSingle();
  if (error) throw error;
  return cleanUuid(data?.id);
}

export async function upsertSupabaseTrip(session: Session, state: AppState, trip: TripProfile): Promise<TripProfile> {
  const supabase = getSupabaseClient(session);
  if (!supabase) return trip;
  await ensureSupabaseProfile(session);
  const userId = session.user.id;
  let id = await findTripUuid(supabase, userId, trip);
  const rehomedId = rehomedTripIds.get(`${userId}:${id}`);
  if (rehomedId) id = rehomedId;
  const scopedSourceId = `${sourceIdForTrip(trip)}__u_${userId.slice(0, 8)}`;
  const explicitSharedTrip = !!cleanUuid(trip.supabaseId) && !!trip.sharing && trip.sharing.role !== 'owner';
  const normalizedIntelligence = normalizeTripIntelligence(
    trip.intelligence,
    trip.destinationSummary,
    trip.currencies?.find((currency) => currency !== (trip.homeCurrency || 'HKD')) || state.tripCurrency || 'JPY',
    trip.timezones?.[0],
  );
  const startDate = cleanDate(trip.startDate, state.tripDateRange.start);
  const endDate = cleanDate(trip.endDate, state.tripDateRange.end);
  const isNagoya = isNagoyaCanonicalRange({
    id: trip.id,
    name: trip.name,
    destinationSummary: trip.destinationSummary,
    startDate,
    endDate,
  });
  const canonicalItinerary = canonicalizeItineraryRange({
    tripId: trip.id,
    startDate,
    endDate,
    itinerary: trip.itinerary || [],
    fallbackItinerary: [
      // customItinerary is the active trip's compatibility mirror only.
      ...(activeTrip(state).id === trip.id ? state.customItinerary || [] : []),
      ...(isNagoya ? ITINERARY : []),
    ],
    fallbackCurrency: trip.currencies?.find((currency) => currency !== (trip.homeCurrency || 'HKD')) || state.tripCurrency || 'JPY',
    fallbackRegion: trip.destinationSummary || trip.name,
    fallbackTimezone: trip.timezones?.[0],
  });
  const row = {
    id,
    owner_id: userId,
    name: trip.name || '新旅程',
    destination_summary: trip.destinationSummary || null,
    start_date: startDate,
    end_date: endDate,
    home_currency: trip.homeCurrency || 'HKD',
    trip_currency: trip.currencies?.find((currency) => currency !== (trip.homeCurrency || 'HKD')) || state.tripCurrency || 'JPY',
    timezones: trip.timezones?.length ? trip.timezones : ['Asia/Tokyo'],
    budget_amount: Number(trip.budget || 0),
    budget_currency: trip.homeCurrency || 'HKD',
    // Active-trip selection is a per-user profile preference, never shared trip state.
    active: false,
    legacy_source_id: rehomedId ? scopedSourceId : sourceIdForTrip(trip),
    itinerary: canonicalItinerary.itinerary,
    app_metadata: {
      sourceId: trip.sourceId || `trip_${trip.id}`,
      localTripId: trip.id,
      intelligence: normalizedIntelligence,
    },
    ...tripIntelligenceColumns(normalizedIntelligence),
    version: Math.max(1, Number(trip.version) || 1),
    archived: !!trip.archived,
    notion_page_id: rehomedId ? null : trip.notionPageId || null,
    notion_database_id: userScopedNotionDatabaseId(trip.notionDb) || null,
    created_at: isoFromMs(trip.createdAt),
    updated_at: isoFromMs(trip.updatedAt),
  };
  const { owner_id: _ownerId, id: _rowId, created_at: _createdAt, ...sharedTripUpdate } = row;
  let activeRow: Record<string, any> = row;
  const contractLookup = await withTimeout(supabase
    .from('trips')
    .select('id,itinerary_version,version,itinerary,start_date,end_date,legacy_source_id,notion_page_id')
    .eq('id', id)
    .maybeSingle());
  if (contractLookup.error && !isMissingItineraryContractError(contractLookup.error)) {
    if (isTripAccessError(contractLookup.error)) {
      throw new Error(`旅程「${trip.name || ''}」存取權失效。接受擁有者嘅新邀請後即可同步。`);
    }
    throw contractLookup.error;
  }

  let data: Record<string, any> | null = null;
  let error: { message?: string } | null = null;
  const contractRow = !contractLookup.error ? contractLookup.data as Record<string, any> | null : null;
  if (contractRow?.legacy_source_id === scopedSourceId) {
    row.legacy_source_id = scopedSourceId;
    if (rehomedId) row.notion_page_id = contractRow.notion_page_id || null;
  }
  const isNewOwnedTrip = !contractLookup.error && !contractRow && !explicitSharedTrip;
  if (isNewOwnedTrip) {
    const insertResult = await withTimeout(supabase.from('trips').insert(row));
    data = insertResult.error ? null : row;
    error = insertResult.error;
  } else if (contractRow && Number.isFinite(Number(contractRow.itinerary_version))) {
    const serverItineraryVersion = Math.max(1, Number(contractRow.itinerary_version));
    const localItineraryVersion = Math.max(1, Number(trip.itineraryVersion ?? trip.version) || 1);
    if (localItineraryVersion < serverItineraryVersion || localItineraryVersion > serverItineraryVersion + 1) {
      throw new Error(`40001 ITINERARY_VERSION_CONFLICT expected ${serverItineraryVersion}, received ${localItineraryVersion}`);
    }

    const itineraryChanged = contractRow.start_date !== startDate
      || contractRow.end_date !== endDate
      || !jsonMatches(contractRow.itinerary, canonicalItinerary.itinerary);
    let itineraryResult: Record<string, any> | null = null;
    if (itineraryChanged || localItineraryVersion === serverItineraryVersion + 1) {
      const rpcResult = await withTimeout(supabase.rpc('update_trip_itinerary', {
        p_trip_id: id,
        p_expected_version: serverItineraryVersion,
        p_start_date: startDate,
        p_end_date: endDate,
        p_itinerary: canonicalItinerary.itinerary,
        p_source: 'compact',
      }));
      if (rpcResult.error) {
        if (/row-level security|42501|permission denied/i.test(rpcResult.error.message || '')) {
          throw new Error(`旅程「${trip.name || ''}」存取權失效。接受擁有者嘅新邀請後即可同步。`);
        }
        throw rpcResult.error;
      }
      itineraryResult = rpcResult.data as Record<string, any> | null;
    }

    const {
      id: _metadataId,
      owner_id: _metadataOwnerId,
      created_at: _metadataCreatedAt,
      itinerary: _metadataItinerary,
      start_date: _metadataStartDate,
      end_date: _metadataEndDate,
      ...metadataUpdate
    } = row;
    metadataUpdate.version = Math.max(
      Number(metadataUpdate.version) || 1,
      Number(itineraryResult?.version) || 1,
      Number(contractRow?.version) || 1,
    );
    let metadataResult = await withTimeout(supabase
      .from('trips')
      .update(metadataUpdate)
      .eq('id', id)
      .select('*')
      .single());
    if (metadataResult.error && /country_code|theme_key|weather_region|trip_intelligence|schema cache|column/i.test(metadataResult.error.message || '')) {
      const {
        country_code: _countryCode,
        theme_key: _themeKey,
        locale: _locale,
        weather_region: _weatherRegion,
        trip_intelligence: _tripIntelligence,
        ...legacyMetadataUpdate
      } = metadataUpdate;
      metadataResult = await withTimeout(supabase
        .from('trips')
        .update(legacyMetadataUpdate)
        .eq('id', id)
        .select('*')
        .single());
    }
    data = metadataResult.data as Record<string, any> | null;
    error = metadataResult.error;
  } else {
    const directResult = explicitSharedTrip
      ? await withTimeout(supabase
        .from('trips')
        .update(sharedTripUpdate)
        .eq('id', id)
        .select('*')
        .single())
      : await withTimeout(supabase
        .from('trips')
        .upsert(row, { onConflict: 'id' })
        .select('*')
        .single());
    data = directResult.data as Record<string, any> | null;
    error = directResult.error;
  }
  if (error && /country_code|theme_key|weather_region|trip_intelligence|schema cache|column/i.test(error.message || '')) {
    const {
      country_code: _countryCode,
      theme_key: _themeKey,
      locale: _locale,
      weather_region: _weatherRegion,
      trip_intelligence: _tripIntelligence,
      ...legacyRow
    } = row;
    activeRow = legacyRow;
    const {
      owner_id: _legacyOwnerId,
      id: _legacyRowId,
      created_at: _legacyCreatedAt,
      ...legacySharedUpdate
    } = legacyRow;
    const fallback = isNewOwnedTrip
      ? await withTimeout(supabase.from('trips').insert(legacyRow))
      : explicitSharedTrip
      ? await withTimeout(supabase
        .from('trips')
        .update(legacySharedUpdate)
        .eq('id', id)
        .select('*')
        .single())
      : await withTimeout(supabase
        .from('trips')
        .upsert(legacyRow, { onConflict: 'id' })
        .select('*')
        .single());
    data = fallback.data || (isNewOwnedTrip ? legacyRow : null);
    error = fallback.error;
  }
  if (error) {
    // An upsert whose id collides with a row this user cannot UPDATE (e.g. a shared trip
    // whose membership was revoked, or local sharing metadata was lost so the client took
    // the owner path on someone else's trip) surfaces as an RLS violation. Raw Postgres
    // wording ("new row violates row-level security policy") reads as gibberish in the sync
    // banner and — worse — looks retryable. Translate it into an actionable, permanent error.
    // A timeout, schema error or version conflict is not a revoked trip. Preserve
    // the real error so the queue does not block all of this trip's siblings.
    if (!isTripAccessError(error)) throw error;
    if (!explicitSharedTrip) {
      // Contested identity: this id/legacy-source collides with a row owned by ANOTHER
      // account (real-world case: the trip was created while a different account's session
      // was logged in during device setup). The local client has no sharing metadata saying
      // it's merely an editor of someone else's trip, so it believes it OWNS this trip —
      // fighting over the contested row is wrong. Re-home it once: create a brand-new row
      // under this user's own account instead. The legacy_source_id is suffixed with this
      // user's id so it can never collide with the other account's row again, and so future
      // findTripUuid lookups (owner_id + legacy_source_id) resolve straight to THIS row.
      // Idempotent: a previous attempt (this session or an earlier one) may already have
      // re-homed this trip. Without this lookup every queued receipt re-runs the trip
      // upsert, hits the same RLS denial, and would insert yet another duplicate row —
      // a 61-receipt queue would scatter across 61 trips.
      const existingRehome = await withTimeout(supabase
        .from('trips')
        .select('id')
        .eq('owner_id', userId)
        .eq('legacy_source_id', scopedSourceId)
        .maybeSingle());
      if (existingRehome.error) throw existingRehome.error;
      const newId = cleanUuid(existingRehome.data?.id) || crypto.randomUUID();
      const rehomeRow = {
        ...activeRow,
        id: newId,
        owner_id: userId,
        legacy_source_id: scopedSourceId,
        notion_page_id: null,
        version: 1,
      };
      const rehome = await withTimeout(supabase
        .from('trips')
        .upsert(rehomeRow, { onConflict: 'id' })
        .select('*')
        .single());
      if (rehome.error && !isTripAccessError(rehome.error)) throw rehome.error;
      if (!rehome.error) {
        rehomedTripIds.set(`${userId}:${activeRow.id}`, newId);
        id = newId;
        data = rehome.data;
        error = null;
      }
    }
    if (error) {
      const accessError = new Error(`旅程「${trip.name || ''}」存取權失效。接受擁有者嘅新邀請後即可同步。`);
      (accessError as Error & { backendError?: string }).backendError = error.message || '';
      throw accessError;
    }
  }
  // Belt-and-suspenders: ensure the trip creator always has a trip_members row with role='owner'.
  // can_edit_trip() checks trips.owner_id first, but if that path fails (e.g. the id was rehomed,
  // or a stale session produced a different owner_id), having an explicit trip_members entry
  // provides a second RLS path so receipts can still sync. Fire-and-forget — tolerate missing
  // table (pre-sharing schema) or RLS restrictions.
  if (!explicitSharedTrip) {
    supabase.from('trip_members').upsert(
      { trip_id: id, user_id: userId, role: 'owner', status: 'active' },
      { onConflict: 'trip_id,user_id' },
    ).then(({ error: memberError }) => {
      if (memberError && !isMissingSharingTableError(memberError)) {
        console.warn('[supabase] trip_members auto-seed failed:', memberError.message);
      }
    });
  }
  if (row.active && !explicitSharedTrip) {
    const { error: deactivateError } = await withTimeout(supabase
      .from('trips')
      .update({ active: false, updated_at: row.updated_at })
      .eq('owner_id', userId)
      .neq('id', id)
      .eq('active', true));
    if (deactivateError) throw deactivateError;
  }
  return rowToTrip(data as SupabaseTripRow, state, trip.sharing);
}


export async function upsertSupabaseReceipt(session: Session, state: AppState, receipt: Receipt): Promise<Receipt> {
  const supabase = getSupabaseClient(session);
  if (!supabase) return receipt;
  // The current receipt RPC clamps negatives to zero. Never acknowledge a
  // corrupted refund, or overwrite the local signed amount with its response.
  if ([receipt.total, receipt.originalAmount, receipt.hkdAmount].some((amount) => Number(amount) < 0)) {
    throw new Error('雲端暫不支援負數退款，已保留本機金額，未有上載。');
  }
  const trip = receipt.tripId ? state.trips?.find((candidate) => candidate.id === receipt.tripId) : activeTrip(state);
  if (!trip) throw new Error('Receipt trip is unavailable; select or restore its original trip before syncing');
  await ensureSupabaseProfile(session);
  const syncedTrip = cleanUuid(trip.supabaseId)
    ? trip
    : await upsertSupabaseTrip(session, state, trip);
  const tripUuid = cleanUuid(syncedTrip.supabaseId);
  if (!tripUuid) throw new Error('Supabase trip id missing');
  const userId = session.user.id;
  const recordKind = receipt.recordKind === 'settlement' || receipt.isSettlement || String(receipt.category) === 'settlement'
    ? 'settlement'
    : 'expense';
  const visibility = receipt.visibility === 'private' ? 'private' : 'trip';
  const row = {
    store: receipt.store || '未命名',
    record_date: cleanDate(receipt.date, syncedTrip.startDate),
    record_time: cleanTime(receipt.time),
    category: recordKind === 'settlement' ? null : receipt.category || 'other',
    record_kind: recordKind,
    payment_method: receipt.payment || null,
    amount: Number(receipt.total || 0),
    currency: receipt.currency || receipt.originalCurrency || state.tripCurrency || 'JPY',
    home_amount: finiteNumberOrNull(receipt.hkdAmount),
    home_currency: 'HKD',
    original_amount: finiteNumberOrNull(receipt.originalAmount ?? receipt.total),
    original_currency: receipt.originalCurrency || receipt.currency || state.tripCurrency || 'JPY',
    exchange_rate: finiteNumberOrNull(receipt.exchangeRate),
    items_text: receipt.itemsText || null,
    note: receipt.note || null,
    address: receipt.address || null,
    booking_ref: receipt.bookingRef || null,
    source_id: sourceIdForReceipt(receipt),
    visibility,
    split_mode: visibility === 'private' || receipt.splitMode === 'private' ? 'private' : 'shared',
    split_type: receipt.splitType || null,
    splits: receipt.splits?.length ? receipt.splits : null,
    payers: receipt.payers?.length ? receipt.payers : null,
    person_id: receipt.personId || null,
    beneficiary_id: receipt.beneficiaryId || null,
    confidence: null,
    map_url: receipt.mapUrl || null,
    version: Math.max(1, Number(receipt.version) || 1),
  };
  // A server revision identifies a base version, not a user's edit. Two devices
  // editing that version must not share an idempotency key and silently lose one edit.
  const mutation = JSON.stringify({ updatedAt: receipt.updatedAt || receipt.createdAt || 0, row });
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(mutation));
  const mutationKey = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const { data, error } = await withTimeout(supabase.rpc('upsert_shared_trip_receipt', {
    p_trip_id: tripUuid,
    p_receipt: row,
    p_receipt_id: cleanUuid(receipt.supabaseId),
    p_source_id: row.source_id,
    p_idempotency_key: `${tripUuid}:${row.source_id}:upsert:${mutationKey}`,
  }).single());
  if (error) throw error;
  const tripBySupabaseId = new Map([[tripUuid, syncedTrip]]);
  return rowToReceipt(data as SupabaseReceiptRow, { ...state, trips: (state.trips || []).map((item) => item.id === syncedTrip.id ? syncedTrip : item) }, tripBySupabaseId, receipt.id, userId);
}

export async function uploadReceiptPhoto(
  session: Session,
  receiptId: string,
  base64: string,
  mime = 'image/jpeg',
  existingPath?: string,
): Promise<{ storagePath: string; publicUrl: string }> {
  const supabase = getSupabaseClient(session);
  if (!supabase) throw new Error('Supabase not configured');
  const encoded = base64.slice(base64.indexOf(',') + 1);
  // Bound allocation before decoding a full-resolution photo.
  if (encoded.length > 8_000_000) throw new Error('Receipt photo too large to upload');
  const bin = atob(encoded);
  if (!bin.length) throw new Error('Receipt photo is empty');
  if (bin.length > 6_000_000) throw new Error('Receipt photo too large to upload');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const cloudStorage = resolvedDataOrigin() !== rawUrl;
  const file = cloudStorage ? bytes.buffer : new Blob([bytes], { type: mime });
  // Keep the `${userId}/` folder for Storage RLS and reuse the existing path on
  // retries so edits do not orphan objects. The random suffix also prevents
  // predictable object names from leaking through logs or support exports.
  const suffix = cloudStorage
    ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).subarray(0, 12), (byte) =>
      byte.toString(16).padStart(2, '0')).join('')
    : crypto.randomUUID().slice(0, 12);
  const storagePath = existingPath && existingPath.startsWith(`${session.user.id}/`)
    ? existingPath
    : `${session.user.id}/${receiptId}-${suffix}.jpg`;
  const { error: uploadError } = await withTimeout(supabase.storage
    .from('receipt-photos')
    .upload(storagePath, file, { upsert: true, contentType: mime }));
  if (uploadError) throw uploadError;
  const { error: metadataError } = await withTimeout(supabase.from('receipt_photos').upsert(
    { receipt_id: receiptId, owner_id: session.user.id, storage_bucket: 'receipt-photos', storage_path: storagePath, mime_type: mime, file_size: bytes.length },
    { onConflict: 'receipt_id' },
  ));
  if (metadataError) throw metadataError;
  // Metadata and bytes are durable. A temporary preview signing outage must
  // not create another object or rewrite the receipt. The next pull re-signs.
  const preview = await withTimeout(supabase.storage
    .from('receipt-photos')
    .createSignedUrl(storagePath, RECEIPT_PHOTO_SIGNED_URL_TTL_SECONDS)).catch(() => null);
  return { storagePath, publicUrl: preview?.data?.signedUrl || '' };
}

function rowToMirrorJob(row: Record<string, unknown>): MirrorJob {
  const payload = row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
    ? row.payload as Record<string, unknown>
    : {};
  return {
    id: String(row.id || ''),
    tripId: String(row.trip_id || ''),
    receiptId: String(row.receipt_id || ''),
    operation: row.operation === 'delete' ? 'delete' : 'update',
    payload: typeof payload.sourceId === 'string' ? { sourceId: payload.sourceId } : {},
  };
}

async function loadMirrorReceipt(
  supabase: SupabaseClient,
  session: Session,
  state: AppState,
  job: MirrorJob,
): Promise<Receipt | null> {
  if (!job.receiptId) return null;
  const trip = (state.trips || []).find((candidate) =>
    candidate.supabaseId === job.tripId || candidate.id === job.tripId);
  if (!trip) return null;
  const { data, error } = await withTimeout(
    supabase.from('receipts').select('*').eq('id', job.receiptId).is('deleted_at', null).maybeSingle(),
  );
  if (error) throw error;
  return data ? rowToReceiptForTrip(data as SupabaseReceiptRow, state, trip, undefined, session.user.id) : null;
}

async function loadMirrorPhotoDataUrl(supabase: SupabaseClient, receiptId: string): Promise<string | null> {
  if (!receiptId || notionPhotoMirroredReceipts.has(receiptId)) return null;
  try {
    const { data: photoRow } = await withTimeout(
      supabase.from('receipt_photos').select('storage_path').eq('receipt_id', receiptId).maybeSingle(),
    );
    const storagePath = String((photoRow as { storage_path?: string } | null)?.storage_path || '');
    if (!storagePath) return null;
    const { data: signed } = await withTimeout(
      supabase.storage.from('receipt-photos').createSignedUrl(storagePath, RECEIPT_PHOTO_SIGNED_URL_TTL_SECONDS),
    );
    if (!signed?.signedUrl) return null;
    const response = await fetch(signed.signedUrl);
    if (!response.ok) return null;
    const blob = await response.blob();
    if (blob.size <= 0 || blob.size > 6_000_000) return null;
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

export function createSharedTripOutboxSupabaseAdapter(
  session: Session,
  state: AppState,
): SharedTripOutboxAdapters['supabase'] {
  const supabase = getSupabaseClient(session);
  if (!supabase) throw new Error('Supabase client unavailable');
  return {
    async listBackends(tripIds) {
      const { data, error } = await withTimeout(
        supabase.from('trip_backend_links').select('trip_id,notion_database_ref').in('trip_id', tripIds),
      );
      if (error) throw error;
      return new Map((data || [])
        .filter((row) => row.notion_database_ref)
        .map((row) => [row.trip_id, row.notion_database_ref]));
    },
    async claim(tripIds, workerId, limit) {
      const { data, error } = await withTimeout(supabase.rpc('claim_receipt_sync_jobs', {
        p_trip_ids: tripIds,
        p_provider: 'notion',
        p_worker: workerId,
        p_limit: limit,
      }));
      if (error) throw error;
      return (data || []).map(rowToMirrorJob);
    },
    loadReceipt: (job) => loadMirrorReceipt(supabase, session, state, job),
    loadPhoto: (receiptId) => loadMirrorPhotoDataUrl(supabase, receiptId),
    markPhotoMirrored(receiptId) {
      notionPhotoMirroredReceipts.add(receiptId);
    },
    async finish(jobId, status, error) {
      const result = await withTimeout(supabase.rpc('finish_receipt_sync_job', {
        p_job_id: jobId,
        p_status: status,
        p_error: status === 'failed' ? error || 'Notion sync failed' : null,
      }));
      if (result.error) throw result.error;
    },
  };
}

export async function archiveSupabaseReceipt(session: Session, state: AppState, receipt: Receipt, tripSupabaseId?: string): Promise<void> {
  const supabase = getSupabaseClient(session);
  if (!supabase) return;
  const trip = receipt.tripId ? state.trips?.find((candidate) => candidate.id === receipt.tripId) : activeTrip(state);
  let tripUuid = cleanUuid(tripSupabaseId) || cleanUuid(trip?.supabaseId)
    || (trip ? await existingTripUuid(supabase, session.user.id, trip) : null);
  // An in-flight create can finish after its trip was removed locally. Resolve only
  // that returned row's trip; never substitute the currently selected trip.
  if (!tripUuid && cleanUuid(receipt.supabaseId)) {
    const { data, error } = await supabase.from('receipts').select('trip_id').eq('id', receipt.supabaseId!).maybeSingle();
    if (error) throw error;
    tripUuid = cleanUuid(data?.trip_id);
  }
  if (!tripUuid) throw new Error('Supabase trip id missing for receipt delete');
  let receiptId = cleanUuid(receipt.supabaseId);
  if (!receiptId) {
    const { data, error } = await supabase.from('receipts').select('id').eq('trip_id', tripUuid)
      .eq('owner_id', session.user.id).eq('source_id', sourceIdForReceipt(receipt)).maybeSingle();
    if (error) throw error;
    receiptId = cleanUuid(data?.id);
    if (!receiptId) return;
  }
  const expectedVersion = Number(receipt.version);
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) throw new Error('Receipt version missing; pull before deleting');
  const { error } = await supabase.rpc('delete_receipt_v2', {
    p_trip_id: tripUuid,
    p_receipt_id: receiptId,
    p_expected_version: expectedVersion,
    p_idempotency_key: `${tripUuid}:${sourceIdForReceipt(receipt)}:delete:${expectedVersion}`,
  });
  if (error) throw error;
}

export async function pullSupabaseData(session: Session, state: AppState): Promise<SupabasePullResult> {
  const supabase = getSupabaseClient(session);
  if (!supabase) return { trips: [], receipts: [], tombstones: [] };
  await ensureSupabaseProfile(session);
  // Page every bulk table: PostgREST silently truncates unpaginated selects at max-rows (1000).
  const [profileResult, tripRows] = await withTimeout(Promise.all([
    supabase.from('profiles').select('app_settings').eq('id', session.user.id).maybeSingle(),
    selectAllPaged<SupabaseTripRow>(
      (from, to) => supabase.from('trips').select('*').order('start_date', { ascending: true }).order('id', { ascending: true }).range(from, to),
      'trips',
    ),
  ]));
  if (profileResult.error) throw profileResult.error;
  const tripIds = tripRows.map((row) => row.id).filter(Boolean);
  const emptyRows = async <T,>() => [] as T[];
  const [receiptRows, memberRowsRaw, inviteRowsRaw, backendRowsRaw, peopleRowsRaw, profilesRaw] = await withTimeout(Promise.all([
    tripIds.length
      ? selectAllPaged<SupabaseReceiptRow>(
        (from, to) => supabase.from('receipts').select('*').in('trip_id', tripIds).order('record_date', { ascending: false }).order('id', { ascending: true }).range(from, to),
        'receipts',
      )
      : emptyRows<SupabaseReceiptRow>(),
    tripIds.length
      ? selectAllPagedOptionalMissingTable<SupabaseTripMemberRow>(
        (from, to) => supabase.from('trip_members').select('trip_id,user_id,role,status,created_at,updated_at')
          .in('trip_id', tripIds).order('trip_id', { ascending: true }).order('user_id', { ascending: true }).range(from, to),
        'trip_members',
      )
      : emptyRows<SupabaseTripMemberRow>(),
    tripIds.length
      ? selectAllPagedOptionalMissingTable<SupabaseTripInviteRow>(
        (from, to) => supabase.from('trip_invites').select('id,trip_id,email_normalized,role,status,expires_at,created_at')
          .in('trip_id', tripIds).eq('status', 'pending').order('created_at', { ascending: true }).range(from, to),
        'trip_invites',
      )
      : emptyRows<SupabaseTripInviteRow>(),
    tripIds.length
      ? selectAllPagedOptionalMissingTable<SupabaseTripBackendLinkRow>(
        (from, to) => supabase.from('trip_backend_links').select('trip_id,sync_mode,status,last_health_at,last_error')
          .in('trip_id', tripIds).order('trip_id', { ascending: true }).range(from, to),
        'trip_backend_links',
      )
      : emptyRows<SupabaseTripBackendLinkRow>(),
    tripIds.length
      ? selectAllPagedOptionalMissingTable<SupabaseAccountingPersonRow>(
        (from, to) => supabase.from('trip_accounting_people').select('trip_id,person_id,name,emoji,color,share_ratio,archived')
          .in('trip_id', tripIds).eq('archived', false).order('trip_id', { ascending: true }).order('person_id', { ascending: true }).range(from, to),
        'trip_accounting_people',
      )
      : emptyRows<SupabaseAccountingPersonRow>(),
    tripIds.length
      ? selectAllPaged<{ id: string; display_name: string }>(
        (from, to) => supabase.from('profiles').select('id,display_name')
          .in('id', [...new Set(tripRows.flatMap((row) => [row.owner_id]))]).order('id', { ascending: true }).range(from, to),
        'profiles',
      )
      : emptyRows<{ id: string; display_name: string }>(),
  ]));
  const memberRows = memberRowsRaw as SupabaseTripMemberRow[];
  const inviteRows = inviteRowsRaw as SupabaseTripInviteRow[];
  const backendRows = backendRowsRaw as SupabaseTripBackendLinkRow[];
  const allMemberUserIds = [...new Set(memberRows.map((m) => m.user_id))];
  const memberProfilesResult = allMemberUserIds.length
    ? await withTimeout(selectAllPaged<{ id: string; display_name: string }>(
      (from, to) => supabase.from('profiles').select('id,display_name').in('id', allMemberUserIds).order('id', { ascending: true }).range(from, to),
      'member_profiles',
    ))
    : [];
  const profileNames = new Map<string, string>();
  for (const row of profilesRaw as { id: string; display_name: string }[]) {
    if (row.display_name) profileNames.set(row.id, row.display_name);
  }
  for (const row of memberProfilesResult) {
    if (row.display_name) profileNames.set(row.id, row.display_name);
  }
  // Co-member names: profiles RLS only returns the caller's own row, so fetch the rest via a
  // security-definer RPC scoped to trips the caller can access (so members see each other's names).
  const memberTripIds = [...new Set(memberRows.map((m) => m.trip_id))];
  if (memberTripIds.length) {
    try {
      const { data: nameRows } = await withTimeout(supabase.rpc('trip_member_display_names', { p_trip_ids: memberTripIds }));
      for (const row of (nameRows || []) as { user_id: string; display_name: string }[]) {
        if (row.display_name) profileNames.set(row.user_id, row.display_name);
      }
    } catch { /* non-critical — fall back to generic member labels */ }
  }
  const peopleRows = peopleRowsRaw as SupabaseAccountingPersonRow[];
  const trips = tripRows.map((row) => rowToTrip(row, state, sharingForTrip(row, session.user.id, memberRows, inviteRows, backendRows, profileNames)));
  const tripBySupabaseId = new Map<string, TripProfile>();
  for (const trip of trips) {
    if (trip.supabaseId) tripBySupabaseId.set(trip.supabaseId, trip);
  }
  const activeReceiptRows = receiptRows.filter((row) => !row.deleted_at);
  const deletedReceiptRows = receiptRows.filter((row) => !!row.deleted_at);
  const receiptIds = activeReceiptRows.map((row) => row.id).filter(Boolean);
  const photoMap = new Map<string, string>();
  const signedPhotoUrlByPath = new Map<string, string>();
  let photoMetadataAvailable = true;
  if (receiptIds.length) {
    // Keep each PostgREST GET below common proxy URL limits, even on a multi-year ledger.
    // Batch sequentially so a large account cannot flood Storage or the database.
    for (let offset = 0; offset < receiptIds.length; offset += 100) {
      const batch = receiptIds.slice(offset, offset + 100);
      const photoRows = await selectAllPaged<{ receipt_id: string; storage_path: string }>(
        (from, to) => supabase.from('receipt_photos').select('receipt_id,storage_path')
          .in('receipt_id', batch).order('receipt_id', { ascending: true }).range(from, to),
        'receipt_photos',
      ).catch((error) => {
        if (!isMissingSharingTableError(error)) throw error;
        photoMetadataAvailable = false;
        return [];
      });
      if (!photoMetadataAvailable) break;
      for (const row of photoRows) {
        if (row.receipt_id && row.storage_path) photoMap.set(row.receipt_id, row.storage_path);
      }
    }
    const storagePaths = [...new Set(photoMap.values())];
    for (let offset = 0; offset < storagePaths.length; offset += 100) {
      try {
        const { data: signedRows, error: signedUrlError } = await withTimeout(
          supabase.storage.from('receipt-photos').createSignedUrls(
            storagePaths.slice(offset, offset + 100),
            RECEIPT_PHOTO_SIGNED_URL_TTL_SECONDS,
          ),
        );
        if (signedUrlError) throw signedUrlError;
        for (const signedRow of signedRows || []) {
          if (!signedRow.error && signedRow.path && signedRow.signedUrl) {
            signedPhotoUrlByPath.set(signedRow.path, signedRow.signedUrl);
          }
        }
      } catch {
        // Receipt data remains usable if Storage is temporarily unavailable.
        // The next cloud pull refreshes the short-lived URLs.
        console.warn('[Supabase] receipt photo signed URL refresh failed');
      }
    }
  }
  const receipts = activeReceiptRows
    .map((row) => {
      const receipt = rowToPulledReceipt(row, state, tripBySupabaseId, session.user.id, profileNames.get(row.owner_id));
      if (!receipt) return null;
      const storagePath = photoMap.get(row.id);
      if (storagePath) {
        receipt.photoUrl = signedPhotoUrlByPath.get(storagePath);
        receipt._photoSyncedToSupabase = true;
        receipt.supabasePhotoPath = storagePath;
      }
      return receipt;
    })
    .filter((receipt): receipt is Receipt => !!receipt);
  const tombstones = deletedReceiptRows.flatMap((row) => {
    const trip = tripBySupabaseId.get(row.trip_id);
    return trip ? [rowToReceiptTombstone(row, trip)] : [];
  });
  let settings = rowToSettings(profileResult.data as SupabaseProfileRow | null);
  if (peopleRows.length) {
    const peopleByTripId: Record<string, Person[]> = {};
    const shareRatiosByTripId: Record<string, Record<string, number>> = {};
    for (const trip of trips) {
      if (!trip.supabaseId) continue;
      const tripPeople = peopleRows.filter((row) => row.trip_id === trip.supabaseId && !row.archived);
      if (tripPeople.length) {
        peopleByTripId[trip.id] = tripPeople.map((person) => ({
          id: person.person_id,
          name: person.name,
          emoji: person.emoji || '👤',
          color: person.color || '#1E4D6B',
        }));
        shareRatiosByTripId[trip.id] = Object.fromEntries(tripPeople.map((person) => [person.person_id, Number(person.share_ratio ?? 1)]));
      }
    }
    if (Object.keys(peopleByTripId).length) {
      settings ||= {};
      settings.peopleByTripId = peopleByTripId;
      settings.shareRatiosByTripId = shareRatiosByTripId;
      // Also project active trip into compatibility fields.
      const activeTripId = settings?.activeTripId || state.activeTripId;
      if (activeTripId && peopleByTripId[activeTripId]) {
        settings.persons = peopleByTripId[activeTripId];
        settings.shareRatios = shareRatiosByTripId[activeTripId];
      }
    }
  }
  if (!photoMetadataAvailable) return { trips, receipts, tombstones, settings, photoMetadataAvailable: false };
  return { trips, receipts, tombstones, settings };
}

export function inviteLinkForToken(token: string): string {
  return `${publicOrigin()}#accept-invite?token=${encodeURIComponent(token)}`;
}

export async function createSupabaseTripInvite(
  session: Session,
  state: AppState,
  trip: TripProfile,
  invite: TripSharingInviteDraft,
): Promise<{ invite: TripInviteSummary; trip: TripProfile }> {
  const supabase = getSupabaseClient(session);
  if (!supabase) throw new Error('Supabase is not configured');
  const syncedTrip = cleanUuid(trip.supabaseId) ? trip : await upsertSupabaseTrip(session, state, trip);
  const tripUuid = cleanUuid(syncedTrip.supabaseId);
  if (!tripUuid) throw new Error('Supabase trip id missing');
  const { data, error } = await supabase.rpc('create_trip_invite', {
    p_trip_id: tripUuid,
    p_email: invite.email,
    p_role: cleanInviteRole(invite.role),
    p_expires_days: 14,
  });
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  if (!row?.invite_id || !row?.token) throw new Error('Invite token was not returned');
  return {
    trip: syncedTrip,
    invite: {
      id: String(row.invite_id),
      email: String(row.email_normalized || invite.email).trim().toLowerCase(),
      role: cleanInviteRole(row.role),
      status: 'pending',
      expiresAt: String(row.expires_at || ''),
      createdAt: new Date().toISOString(),
      token: String(row.token),
      displayName: invite.displayName,
    },
  };
}

export async function acceptSupabaseTripInvite(session: Session, token: string): Promise<{ tripId: string; role: TripMemberRole; status: string }> {
  const supabase = getSupabaseClient(session);
  if (!supabase) throw new Error('Supabase is not configured');
  if (!hasSupabaseSession(session)) throw new Error('Supabase session unavailable');
  const { data, error } = await supabase.rpc('accept_trip_invite', { p_token: token });
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  if (String(row?.status || '') !== 'accepted') throw new Error(`Invite ${String(row?.status || 'not accepted')}`);
  return { tripId: String(row?.trip_id || ''), role: cleanMemberRole(row?.role), status: String(row?.status || 'accepted') };
}

export async function revokeSupabaseTripInvite(session: Session, inviteId: string): Promise<void> {
  const supabase = getSupabaseClient(session);
  if (!supabase) throw new Error('Supabase is not configured');
  const { error } = await supabase.rpc('revoke_trip_invite', { p_invite_id: inviteId });
  if (error) throw error;
}

export async function updateSupabaseTripMemberRole(session: Session, trip: TripProfile, userId: string, role: Exclude<TripMemberRole, 'owner'>): Promise<void> {
  const supabase = getSupabaseClient(session);
  const tripUuid = cleanUuid(trip.supabaseId);
  if (!supabase || !tripUuid) throw new Error('Supabase trip id missing');
  const { error } = await supabase.rpc('update_trip_member_role', { p_trip_id: tripUuid, p_user_id: userId, p_role: role });
  if (error) throw error;
}

export async function removeSupabaseTripMember(session: Session, trip: TripProfile, userId: string): Promise<void> {
  const supabase = getSupabaseClient(session);
  const tripUuid = cleanUuid(trip.supabaseId);
  if (!supabase || !tripUuid) throw new Error('Supabase trip id missing');
  const { error } = await supabase.rpc('remove_trip_member', { p_trip_id: tripUuid, p_user_id: userId });
  if (error) throw error;
}

export async function leaveSupabaseTrip(session: Session, trip: TripProfile): Promise<void> {
  const supabase = getSupabaseClient(session);
  const tripUuid = cleanUuid(trip.supabaseId);
  if (!supabase || !tripUuid) throw new Error('Supabase trip id missing');
  const { error } = await supabase.rpc('leave_trip', { p_trip_id: tripUuid });
  if (error) throw error;
}
