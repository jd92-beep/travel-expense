// Shared persisted and cloud ledger. A client can restrict theme selection
// without narrowing the rest of the schema or stripping a sibling's fields.
export type CategoryId =
  | 'flight'
  | 'transport'
  | 'food'
  | 'shopping'
  | 'lodging'
  | 'ticket'
  | 'localtour'
  | 'medicine'
  | 'other';

export type PaymentId = '' | 'cash' | 'credit' | 'paypay' | 'suica' | 'octopus';
export type SplitMode = 'shared' | 'private';
export type SplitType = 'equal' | 'shares' | 'exact' | 'percent' | 'adjustment' | 'itemized';
export type ReceiptVisibility = 'trip' | 'private';
export type ReceiptRecordKind = 'expense' | 'settlement';
export type TripPhase = 'prep' | 'trip' | 'post';
export type SyncStatus = 'local' | 'queued' | 'syncing' | 'synced' | 'error' | 'failed';
export type GlobalSyncStatus = 'idle' | 'queued' | 'pushing' | 'pulling' | 'synced' | 'error' | 'offline';
export type TripMemberRole = 'owner' | 'admin' | 'editor' | 'viewer';
export type TripInviteStatus = 'pending' | 'accepted' | 'revoked' | 'expired';
export type TripBackendStatus = 'active' | 'pending' | 'error' | 'disabled';
export type TripThemeKey =
  | 'japan_washi'
  | 'korea_editorial'
  | 'taiwan_nightmarket'
  | 'europe_rail'
  | 'global_journal'
  | 'tokyo_neon'
  | 'tropical_candy'
  | 'uk_london'
  | 'nordic_aurora'
  | 'mexico_fiesta'
  | 'india_holi'
  | 'brazil_carnival'
  | 'egypt_nile'
  | 'china_shanshui';
/** Style themes restyle layout and components, not just colour. Manual pick only; auto stays regional. */
export type StyleThemeKey =
  | 'sketch_notebook'
  | 'marshmallow_cloud'
  | 'kids_blocks'
  | 'kawaii_sticker'
  | 'cyberpunk_hud'
  | 'pixel_quest'
  | 'japan_ukiyoe'
  | 'korea_dancheong'
  | 'night_ledger'
  | 'harbor_blueprint'
  | 'sunset_terrace'
  | 'pocket_planner'
  | 'alpine_postcard';
export type AppThemeKey = TripThemeKey | StyleThemeKey;
export type ThemePreference = 'auto' | AppThemeKey;

export interface TripIntelligence<Scene extends TripThemeKey = TripThemeKey> {
  countryCode: string;
  countryName?: string;
  primaryCurrency: string;
  themeKey: Scene;
  locale?: string;
  timezone?: string;
  weatherRegion?: string;
  tripStyle?: 'balanced' | 'food' | 'shopping' | 'culture' | 'nature' | 'family' | 'business';
  homeCity?: string;
  weatherPreference?: 'balanced' | 'rain' | 'heat' | 'cold' | 'wind' | 'uv';
  confidence?: 'low' | 'medium' | 'high';
  source?: 'ai' | 'heuristic' | 'manual';
  updatedAt?: number;
}

export interface Person {
  id: string;
  name: string;
  emoji: string;
  color: string;
}

export interface ReceiptSplit {
  personId: string;
  weight?: number;
  amount?: number;
  pct?: number;
  adjust?: number;
}

export interface ReceiptPayer {
  personId: string;
  amount: number;
}

export interface ReceiptLineItem {
  id: string;
  desc: string;
  amount: number;
  qty?: number;
}

export interface Receipt {
  id: string;
  supabaseId?: string;
  ownerId?: string;
  createdByEmail?: string;
  createdByLabel?: string;
  version?: number;
  syncRevision?: number;
  deletedAt?: number;
  recordKind?: ReceiptRecordKind;
  ledgerSyncStatus?: 'synced' | 'queued' | 'notion_pending' | 'notion_failed' | 'conflict';
  store: string;
  total: number;
  originalAmount?: number;
  originalCurrency?: string;
  currency?: string;
  hkdAmount?: number;
  exchangeRate?: number;
  // 鎖定匯率：true = 呢張單嘅 exchangeRate 係用户手動釘死嘅（例如出發前唱錢價），
  // normalize/sync 唔准用而家嘅匯率覆蓋佢。Local-only flag — Supabase/Notion schema 冇對應欄位，
  // 所以 cloud pull 之後會甩，但 exchangeRate 本身會保留（仍優先於當前匯率）。
  exchangeRatePinned?: boolean;
  rateSource?: string;
  date: string;
  time?: string;
  category: CategoryId;
  payment: PaymentId;
  region?: string;
  regionSnapshot?: string;
  address?: string;
  mapUrl?: string;
  bookingRef?: string;
  note?: string;
  itemsText?: string;
  lineItems?: ReceiptLineItem[];
  photoThumb?: string;
  photoUrl?: string;
  notionFileUploadId?: string;
  _photoSyncedToNotion?: boolean;
  _photoBodyBlockAdded?: boolean;
  _photoSyncedToSupabase?: boolean;
  _photoSyncAttempts?: number;
  supabasePhotoPath?: string;
  /** Durable local intent. Never sent in a receipt RPC, mirror or backup. */
  _photoChange?: {
    kind: 'replace' | 'unlink';
    expected: string | null;
    /** Previously acknowledged upload; useful if the metadata write failed. */
    uploaded?: string;
    /** A mismatch is resolved explicitly in the receipt editor. */
    conflict?: { current: string | null };
  };
  personId?: string;
  splitMode?: SplitMode;
  splitType?: SplitType;
  splits?: ReceiptSplit[];
  payers?: ReceiptPayer[];
  beneficiaryId?: string;
  isSettlement?: boolean;
  // Per-record visibility in shared trips. 'private' = owner-only (enforced by Supabase RLS);
  // undefined/'trip' = all trip members. Only valid on splitMode 'private' records without a
  // cross-person beneficiary — hidden records must never affect another member's balance.
  visibility?: ReceiptVisibility;
  phase?: TripPhase;
  createdAt?: number;
  notionPageId?: string;
  source?: string;
  sourceId?: string;
  tripId?: string;
  tripLinkSource?: 'explicit' | 'date-auto' | 'prep-auto' | 'fallback-auto';
  tripVersion?: number;
  tripDayId?: string;
  spotId?: string;
  syncStatus?: SyncStatus;
  updatedAt?: number;
}

export interface ReceiptTombstone {
  supabaseId: string;
  sourceId: string;
  tripId: string;
  version: number;
  syncRevision: number;
  deletedAt: number;
  pending?: boolean;
}

export interface AppCredentials {
  credentialBrokerUrl?: string;
  credentialSession?: string;
  credentialSessionExpiresAt?: number;
}

export interface ItinerarySpot {
  id?: string;
  spotId?: string;
  time: string;
  timeEnd?: string;
  endDate?: string;
  endTimezone?: string;
  name: string;
  type: CategoryId | 'sightseeing';
  note?: string;
  address?: string;
  mapUrl?: string;
  lat?: number;
  lon?: number;
  timezone?: string;
  bookingRef?: string;
  sourceText?: string;
  confidence?: 'low' | 'medium' | 'high';
}

export interface PackingSuggestion {
  label: string;
  note?: string;
  suggested?: boolean;
}

export interface JourneyQuestion {
  question: string;
  options: string[];
  answer: string;
  evidence: string;
}

export interface ItineraryDay {
  packing?: PackingSuggestion[];
  quiz?: JourneyQuestion[];
  id?: string;
  dayId?: string;
  date: string;
  day: number;
  region: string;
  city?: string;
  country?: string;
  timezone?: string;
  currency?: string;
  highlight?: string;
  note?: string;
  lodging?: {
    id?: string;
    name: string;
    address?: string;
    mapUrl?: string;
    checkIn?: string;
    checkOut?: string;
    bookingRef?: string;
    lat?: number;
    lon?: number;
    sourceText?: string;
    confidence?: 'low' | 'medium' | 'high';
  };
  spots: ItinerarySpot[];
}

export interface TripProfile<Scene extends TripThemeKey = TripThemeKey> {
  id: string;
  supabaseId?: string;
  name: string;
  destinationSummary: string;
  startDate: string;
  endDate: string;
  homeCurrency: string;
  currencies: string[];
  timezones: string[];
  version: number;
  itineraryVersion?: number;
  _itineraryNeedsRepair?: boolean;
  active: boolean;
  archived?: boolean;
  budget?: number;
  intelligence?: TripIntelligence<Scene>;
  itinerary: ItineraryDay[];
  notionPageId?: string;
  sourceId?: string;
  notionDb?: string;
  sharing?: TripSharingState;
  createdAt: number;
  updatedAt: number;
}

export interface TripMemberSummary {
  userId: string;
  email?: string;
  displayName?: string;
  role: TripMemberRole;
  status: 'active' | 'invited' | 'removed';
  joinedAt?: string;
  lastActiveAt?: string;
  defaultPersonId?: string;
}

export interface TripInviteSummary {
  id: string;
  email: string;
  role: Exclude<TripMemberRole, 'owner' | 'admin'>;
  status: TripInviteStatus;
  expiresAt: string;
  createdAt: string;
  token?: string;
  displayName?: string;
}

export interface TripBackendHealth {
  status: TripBackendStatus | 'missing';
  syncMode?: 'dual_write';
  lastHealthAt?: string;
  lastError?: string;
}

export interface TripSharingState {
  role: TripMemberRole;
  isShared: boolean;
  memberCount: number;
  pendingInviteCount: number;
  members?: TripMemberSummary[];
  invites?: TripInviteSummary[];
  backendHealth?: TripBackendHealth;
}

export interface TripSharingInviteDraft {
  email: string;
  role: Exclude<TripMemberRole, 'owner' | 'admin'>;
  displayName?: string;
  createAccountingPerson?: boolean;
}

export interface TripDraft<Scene extends TripThemeKey = TripThemeKey> {
  trip: TripProfile<Scene>;
  summary: string;
  warnings: string[];
  changes: string[];
  organizedItinerary?: string;
  extractionReport?: TripExtractionReport;
}

export interface TripExtractionReport {
  daysExtracted: number;
  spotsExtracted: number;
  hotelsExtracted: number;
  restaurantsExtracted: number;
  transportsExtracted: number;
  importantDetailsExtracted: number;
  sourceQuality: 'low' | 'medium' | 'high';
  missingCriticalFields: string[];
  assumptions: string[];
  warnings: string[];
}

export interface ExchangeRateEntry {
  currency: string;
  perHkd: number;
  source: string;
  fetchedAt: number;
}

export interface ExchangeLot {
  amount: string;
  rate: string;
  foreign: boolean;
}

export interface SyncQueueItem {
  id: string;
  type: 'receipt' | 'trip' | 'settings' | 'delete-receipt';
  entityId: string;
  op: 'create' | 'update' | 'delete' | 'upsert';
  status: SyncStatus;
  attempts: number;
  error?: string;
  createdAt: number;
  updatedAt: number;
  payload?: {
    /** Original archive state for an explicit, reversible status edit. */
    archiveFrom?: boolean;
    guideParty?: boolean;
    archiveMirror?: boolean;
    party?: import('./ledger-people').PartyDelta;
    notionPageId?: string;
    supabaseId?: string;
    tripId?: string;
    tripSupabaseId?: string;
    sourceId?: string;
    tombstoneKey?: string;
    version?: number;
    syncRevision?: number;
    updatedAt?: number;
    /** Acknowledged receipt mutation; only its photo or mirror remains pending. */
    cloudSaved?: boolean;
    /** Base version for an explicit 'keep local' choice, never an automatic retry. */
    conflictVersion?: number;
  };
}

export interface SyncEngineState {
  status: GlobalSyncStatus;
  lastSyncedAt: number;
  pendingCount: number;
  failedCount: number;
  error?: string;
  purgedTripCount?: number;
  purgedTripNames?: string[];
}

export interface AppState<Scene extends TripThemeKey = TripThemeKey, Theme extends ThemePreference = ThemePreference> {
  /** Account-local invalidation of in-flight reads after leaving a trip. */
  tripAccessRevision?: number;
  schemaVersion: number;
  receipts: Receipt[];
  budget: number;
  rate: number;
  rateTable?: Record<string, ExchangeRateEntry>;
  // Account-scoped device data. Only the confirmed rate travels via rateTable.
  exchangeLotsByTripId?: Record<string, Record<string, { rate: number; lots?: ExchangeLot[] }>>;
  // Absent/'live' = today's behavior (auto-refresh from open.er-api on boot + manual refresh).
  // 'fixed' = the user pre-exchanged currency before the trip and locked in that rate; nothing
  // auto-overwrites `rate`/`rateTable[tripCurrency]` until they switch back to 'live'.
  rateMode?: 'live' | 'fixed';
  tripCurrency: string;
  autoSync: boolean;
  proxy: string;
  notionDb: string;
  personalNotionConnected?: boolean;
  credentialBrokerUrl?: string;
  credentialSession?: string;
  credentialSessionExpiresAt?: number;
  aiTranslationLanguage?: 'yue-HK' | 'zh-TW' | 'zh-CN' | 'en' | 'ja' | 'ko';
  scanModel: string;
  voiceModel: string;
  emailModel: string;
  tripUpdateModel?: string;
  googleBackupModel?: string;
  /** Models the model-scan found unreachable (failed every retry). Re-tested on each scan and
   *  restored to the list automatically when they connect again. */
  hiddenAiModels?: string[];
  /** Latest model-scan results per model id (device-local). */
  aiModelScan?: { at: number; results: Record<string, 'ok' | 'quota' | 'failed'> };
  themePreference: Theme;
  persons: Person[];
  shareRatios: Record<string, number>;
  peopleByTripId?: Record<string, Person[]>;
  shareRatiosByTripId?: Record<string, Record<string, number>>;
  tripName: string;
  tripDateRange: { start: string; end: string };
  activeTripId?: string;
  trips?: TripProfile<Scene>[];
  customItinerary: ItineraryDay[] | null;
  itineraryOverrides?: Record<string, Partial<ItinerarySpot> | null>;
  statsIncludeTransportLodging: boolean;
  top10IncludeBigItems: boolean;
  lastTab: TabId;
  notionDeletedIds?: string[];
  notionDeletedSourceIds?: string[];
  receiptTombstones?: Record<string, ReceiptTombstone>;
  // Local-only tombstones for trips deleted on this device. There is no delete_trip RPC yet,
  // so a pull would otherwise resurrect a locally deleted trip from the server copy.
  deletedTripIds?: string[];
  syncQueue?: SyncQueueItem[];
  settingsUpdatedAt?: number;
  lastSyncedAt?: number;
  globalSyncStatus?: GlobalSyncStatus;
  syncError?: string;
  syncNoticeAcknowledged?: string; // device-local; never an acknowledgement of a cloud write
  syncPurgedTripCount?: number;
  syncPurgedTripNames?: string[];
  settingsPulledAt?: number;
  displayCurrency?: string;
  // LOCAL-ONLY cache of AI-translated shop names for the Stats "TOP 10 支出" chart.
  // Keyed by the original (untranslated) store name; never synced to Supabase/Notion.
  storeTranslations?: Record<string, { t: string; at: number }>;
}

export type TabId = 'dashboard' | 'scan' | 'timeline' | 'history' | 'weather' | 'stats' | 'settings';

export type SettlementSnapshot = import('./settlement').LedgerSettlement<Person>;
export type SettlementTransfer = SettlementSnapshot['transfers'][number];
