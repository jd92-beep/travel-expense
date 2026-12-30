import { findMirrorPage } from './mirror-identity';
import { assertMirrorSize, checkedMirrorId, mirrorText, readSettingsDocument, writeMirrorDocument, type MirrorTarget } from './mirror-document';
import { mirrorTrip, settingsSnapshot, mirrorSettings } from './mirror-settings';
import { ALLOCATION_COLUMN, mirrorAllocationProperties, mirrorMember, readMirrorAllocation } from './ledger-allocation-wire';
import { mirrorPages, connectedDatabase, personalMirrorTrip, personalTripWrite } from './ledger-mirror';
import { switchTrip } from './trip-selection';
import {
  N, propName, uniqueAliases, keepKnownProps, readText, readAllText,
  readProp, readNumberProp, readUrlProp, readRichTextProp, readTitleProp, readDateProp,
  readSelectProp, receiptSkipReason, collectDuplicateIssues, columnsOf, resolveSchema,
  type SchemaMap, type ReactMappingIssue, type ReactMappingDiagnostics, type ReactMappingIssueKind,
} from './mirror-columns';
import { getReceiptHkdAmount } from './ledger-currency';
import { isSignedStorageUrl } from './ledger-snapshot';
import type { AppState as Ledger, CategoryId, PaymentId, Person, Receipt, ThemePreference, TripProfile as Trip, TripThemeKey } from './ledger-types';

type Dependencies<S extends TripThemeKey, T extends ThemePreference> = {
  CATEGORIES: readonly { id: CategoryId; name: string }[];
  PAYMENTS: readonly { id: PaymentId; name: string }[];
  DEFAULT_NOTION_DB: string;
  isBoss: (email: string | null) => boolean;
  parseThemePreference: (value: unknown) => T | undefined;
  activeTrip: (state: Ledger<S,T>) => Trip<S>;
  stampReceiptForTrip: (state: Ledger<S,T>, row: Receipt, options: { preserveUpdatedAt: boolean }) => Receipt;
  brokerNotionRequest: <R>(state: Ledger<S,T>, path: string, init: RequestInit) => Promise<R>;
  brokerNotionUploadFile: (state: Ledger<S,T>, base64: string, mime: string, name: string) => Promise<{ fileUploadId: string }>;
  hasCredentialBrokerSession: (state: Ledger<S,T>) => boolean;
  displayStore: (row: Receipt) => string;
  getPersons: (state: Ledger<S,T>) => Person[];
  receiptRegion: (state: Ledger<S,T>, row: Receipt) => string;
  isReceiptTombstoned: (state: Ledger<S,T>, row: Receipt) => boolean;
  currentSupabaseUserEmail: () => Promise<string | null>;
};

// Neither app owns the wire contract. Only theme, storage, auth and local
// ledger adapters differ; even optional original-currency and beneficiary
// columns must give identical receipts when read back by the other client.
export function createMirrorClient<S extends TripThemeKey, T extends ThemePreference>({
  CATEGORIES, PAYMENTS, DEFAULT_NOTION_DB, isBoss, parseThemePreference, activeTrip, stampReceiptForTrip,
  brokerNotionRequest, brokerNotionUploadFile, hasCredentialBrokerSession, displayStore, getPersons,
  receiptRegion, isReceiptTombstoned, currentSupabaseUserEmail,
}: Dependencies<S, T>) {
  type AppState = Ledger<S,T>;
  type TripProfile = Trip<S>;
  function getActiveNotionDb(state: AppState): string {
    const trip = activeTrip(state);
    const appDb = String(state.notionDb || '').trim();
    if (state.personalNotionConnected === true) return connectedDatabase(state, trip, DEFAULT_NOTION_DB);
    return trip?.notionDb || appDb || DEFAULT_NOTION_DB;
  }

  function stateForReceiptNotion(state: AppState, receipt: Receipt): AppState {
    const trips = state.trips || [];
    const trip = receipt.tripId
      ? trips.find(candidate => candidate.id === receipt.tripId)
      : trips.length === 1 ? trips[0] : undefined;
    if (!trip) throw new Error('未能確認收據所屬旅程。');
    const appDb = String(state.notionDb || '').trim();
    const shouldKeepPersonalAppDb = state.personalNotionConnected === true;
    return {
      ...state,
      ...(trip.id !== state.activeTripId && switchTrip(state, trip.id)),
      activeTripId: trip.id,
      notionDb: shouldKeepPersonalAppDb ? appDb : trip.notionDb || appDb || DEFAULT_NOTION_DB,
    };
  }

  let schemaCache: { db: string; map: SchemaMap } | null = null;
  let schemaPromise: { db: string; promise: Promise<SchemaMap> } | null = null;
  let lastMigratedDb: string | null = null;

  async function notionFetch<T>(state: AppState, path: string, init: RequestInit = {}): Promise<T> {
    // No direct-token or user-configured proxy fallback, including in development.
    const activeDb = getActiveNotionDb(state);
    const userEmail = await currentSupabaseUserEmail();
    const isBossUser = isBoss(userEmail);
    if (!isBossUser && !hasCredentialBrokerSession(state) && state.personalNotionConnected !== true) {
      throw new Error('Credential Broker session 未連線；請先連接 Personal Notion notebook');
    }
    if (!activeDb?.trim()) throw new Error('未設定 Notion DB ID');
    return brokerNotionRequest<T>({ ...state, notionDb: activeDb }, path, init);
  }

  async function ensureSchema(state: AppState): Promise<SchemaMap> {
    const activeDb = getActiveNotionDb(state);
    if (schemaCache?.db === activeDb) return schemaCache.map;
    if (schemaPromise?.db === activeDb) return schemaPromise.promise;
    const promise = (async () => {
      const db = await notionFetch<{ properties?: Record<string, any> }>(state, `/databases/${activeDb}`, { method: 'GET' });
      const props = db.properties || {};
      const map = resolveSchema(props);
      schemaCache = { db: activeDb, map };
      return map;
    })();
    schemaPromise = { db: activeDb, promise };
    try {
      return await promise;
    } finally {
      if (schemaPromise?.promise === promise) schemaPromise = null;
    }
  }

  function buildProps(state: AppState, receipt: Receipt, schema: SchemaMap) {
    const cat = CATEGORIES.find((c) => c.id === receipt.category);
    const pay = PAYMENTS.find((p) => p.id === receipt.payment);
    const persons = getPersons(state);
    const person = persons.find((p) => p.id === receipt.personId) || persons[0];
    const beneficiary = receipt.beneficiaryId ? persons.find((p) => p.id === receipt.beneficiaryId) : undefined;
    const tripForReceipt = (state.trips || []).find((t) => t.id === receipt.tripId) || activeTrip(state);
    const dayIdx = tripForReceipt.itinerary?.findIndex((d) => d.date === receipt.date) ?? -1;

    const photoCol = propName(schema, 'photoUrl');
    const photoType = columnsOf(schema)[photoCol];
    const photoProp = photoType === 'files'
      ? {
          files: receipt.notionFileUploadId
            ? [{ name: receipt.store || 'receipt', type: 'file_upload', file_upload: { id: receipt.notionFileUploadId } }]
            : receipt.photoUrl
            ? [{ name: receipt.store || 'receipt', type: 'external', external: { url: receipt.photoUrl } }]
            : []
        }
      : { url: receipt.photoUrl || null };

    const mapCol = propName(schema, 'mapUrl');
    const mapType = columnsOf(schema)[mapCol];
    const mapProp = mapType === 'files'
      ? {
          files: receipt.mapUrl
            ? [{ name: 'map', type: 'external', external: { url: receipt.mapUrl } }]
            : []
        }
      : { url: receipt.mapUrl || null };

    return keepKnownProps({
      [propName(schema, 'objectType')]: { select: { name: 'receipt' } },
      [propName(schema, 'store')]: { title: [{ text: { content: displayStore(receipt) || '未命名' } }] },
      [propName(schema, 'amount')]: { number: Number(receipt.total) || 0 },
      // Notion rejects `{ start: '' }` and fails the WHOLE page write. An empty
      // date must omit the property instead of poisoning the entire receipt push.
      ...(receipt.date
        ? { [propName(schema, 'date')]: { date: { start: receipt.date } } }
        : {}),
      [propName(schema, 'time')]: { rich_text: [{ text: { content: receipt.time || '' } }] },
      [propName(schema, 'cat')]: { select: { name: cat?.name || '其他' } },
      [propName(schema, 'pay')]: { select: { name: pay?.name || '現金' } },
      [propName(schema, 'region')]: { rich_text: [{ text: { content: receiptRegion(state, receipt).slice(0, 200) } }] },
      [propName(schema, 'address')]: { rich_text: [{ text: { content: (receipt.address || '').slice(0, 500) } }] },
      [propName(schema, 'bookingRef')]: { rich_text: [{ text: { content: (receipt.bookingRef || '').slice(0, 200) } }] },
      [propName(schema, 'items')]: { rich_text: [{ text: { content: (receipt.itemsText || '').slice(0, 1900) } }] },
      [propName(schema, 'note')]: { rich_text: [{ text: { content: (receipt.note || '').slice(0, 1900) } }] },
      [photoCol]: photoProp,
      [propName(schema, 'person')]: { rich_text: [{ text: { content: person ? `${person.emoji} ${person.name}` : '' } }] },
      [propName(schema, 'sourceId')]: { rich_text: [{ text: { content: receipt.sourceId || receipt.id } }] },
      [propName(schema, 'hkd')]: { number: receipt.hkdAmount ?? getReceiptHkdAmount(receipt, state) },
      ...mirrorAllocationProperties(receipt, receipt.tripId || activeTrip(state).id,
        columnsOf(schema)[ALLOCATION_COLUMN] === 'rich_text'
        && columnsOf(schema)[propName(schema, 'sourceId')] === 'rich_text'
        && columnsOf(schema)[propName(schema, 'tripId')] === 'rich_text'),
      [propName(schema, 'split')]: { select: { name: receipt.splitMode === 'private' ? '🔒 私人' : '👫 共同' } },
      [propName(schema, 'beneficiary')]: { rich_text: [{ text: { content: beneficiary ? `${beneficiary.emoji} ${beneficiary.name}` : '' } }] },
      [propName(schema, 'tripDay')]: { number: dayIdx >= 0 ? dayIdx + 1 : 0 },
      [propName(schema, 'tripId')]: { rich_text: [{ text: { content: receipt.tripId || activeTrip(state).id } }] },
      [propName(schema, 'tripVersion')]: { number: receipt.tripVersion || activeTrip(state).version },
      [propName(schema, 'currency')]: { select: { name: receipt.currency || receipt.originalCurrency || state.tripCurrency || 'JPY' } },
      [propName(schema, 'originalAmount')]: { number: Number(receipt.originalAmount ?? receipt.total) || 0 },
      [propName(schema, 'originalCurrency')]: { select: { name: receipt.originalCurrency || receipt.currency || state.tripCurrency || 'JPY' } },
      [mapCol]: mapProp,
      [propName(schema, 'exchangeRate')]: { number: Number(receipt.exchangeRate) || 0 },
    }, schema);
  }

  function writeTripId(state: AppState, receipt: Receipt): string | undefined {
    if (!state.personalNotionConnected) return receipt.tripId || state.activeTripId;
    const id = receipt.tripId || (state.trips?.length === 1 ? state.activeTripId : undefined);
    if (!id) throw new Error('未能確認收據所屬旅程。');
    return personalTripWrite(state, getActiveNotionDb(state), DEFAULT_NOTION_DB, id);
  }

  function findPageBySourceId(
    state: AppState, schema: SchemaMap, source: string, trip: string | undefined,
    type: 'receipt' | 'trip' | 'settings', cached?: string,
  ): Promise<string | null> {
    const db = getActiveNotionDb(state);
    const known = columnsOf(schema);
    const aliases = (column: 'sourceId' | 'tripId' | 'objectType') =>
      uniqueAliases(schema, column).filter(name => known?.[name] === (column === 'objectType' ? 'select' : 'rich_text'));
    if (known[propName(schema, 'sourceId')] !== 'rich_text'
      || (trip && (state.personalNotionConnected || aliases('tripId').length) && known[propName(schema, 'tripId')] !== 'rich_text')) {
      throw new Error('Notion 識別欄位格式不符，請檢查 SourceID 及 TripID。');
    }
    return findMirrorPage({
      db, source, trip, type, cached, personal: !!state.personalNotionConnected,
      request: (path, init) => notionFetch(state, path, init),
      columns: { source: aliases('sourceId'), trip: aliases('tripId'), kind: aliases('objectType') },
    });
  }

  function buildTripProps(input: TripProfile, schema: SchemaMap) {
    const trip = mirrorTrip(input);
    const title = trip.name || trip.destinationSummary || trip.id;
    const props: Record<string, any> = {
      [propName(schema, 'objectType')]: { select: { name: 'trip' } },
      [propName(schema, 'store')]: { title: [{ text: { content: title.slice(0, 120) || 'Trip' } }] },
      [propName(schema, 'sourceId')]: { rich_text: [{ text: { content: trip.sourceId || `trip_${trip.id}` } }] },
      [propName(schema, 'tripId')]: { rich_text: [{ text: { content: trip.id } }] },
      [propName(schema, 'tripName')]: { rich_text: [{ text: { content: trip.name.slice(0, 200) } }] },
      [propName(schema, 'destination')]: { rich_text: [{ text: { content: trip.destinationSummary.slice(0, 500) } }] },
      [propName(schema, 'startDate')]: { date: { start: trip.startDate } },
      [propName(schema, 'endDate')]: { date: { start: trip.endDate } },
      [propName(schema, 'homeCurrency')]: { select: { name: trip.homeCurrency || 'HKD' } },
      [propName(schema, 'tripCurrencies')]: { rich_text: [{ text: { content: trip.currencies.join(',') } }] },
      [propName(schema, 'timezones')]: { rich_text: [{ text: { content: trip.timezones.join(',') } }] },
      [propName(schema, 'tripVersion')]: { number: trip.version || 1 },
      [propName(schema, 'updatedAt')]: { date: { start: new Date(trip.updatedAt || Date.now()).toISOString() } },
      [propName(schema, 'active')]: { checkbox: !!trip.active && !trip.archived },
      [propName(schema, 'tripJson')]: { rich_text: mirrorText(JSON.stringify(trip), true) },
    };
    if (schema.tripIntelligence) {
      props[schema.tripIntelligence] = { rich_text: mirrorText(JSON.stringify(trip.intelligence || null), true) };
    }
    return keepKnownProps(props, schema);
  }

  function normalizeSelectName(value: string): string {
    return String(value || '')
      .normalize('NFKC')
      .replace(/[^\p{Letter}\p{Number}]+/gu, '')
      .toLowerCase();
  }

  function categoryIdFromName(name: string): CategoryId {
    const normalized = normalizeSelectName(name);
    const aliases: Record<string, CategoryId> = {
      food: 'food',
      dining: 'food',
      restaurant: 'food',
      餐飲: 'food',
      餐饮: 'food',
      transport: 'transport',
      transit: 'transport',
      train: 'transport',
      交通: 'transport',
      shopping: 'shopping',
      購物: 'shopping',
      购物: 'shopping',
      lodging: 'lodging',
      hotel: 'lodging',
      accommodation: 'lodging',
      住宿: 'lodging',
      ticket: 'ticket',
      tickets: 'ticket',
      門票: 'ticket',
      门票: 'ticket',
      medicine: 'medicine',
      pharmacy: 'medicine',
      藥品: 'medicine',
      药品: 'medicine',
      localtour: 'localtour',
      tour: 'localtour',
      當地旅遊: 'localtour',
      当地旅游: 'localtour',
    };
    return CATEGORIES.find((c) => normalizeSelectName(c.name) === normalized || c.id === name)?.id
      || aliases[normalized]
      || 'other';
  }

  function paymentIdFromName(name: string): PaymentId {
    const normalized = normalizeSelectName(name);
    const aliases: Record<string, PaymentId> = {
      cash: 'cash',
      現金: 'cash',
      现金: 'cash',
      card: 'credit',
      credit: 'credit',
      creditcard: 'credit',
      信用卡: 'credit',
      paypay: 'paypay',
      octopus: 'octopus', 八達通: 'octopus',
      suica: 'suica',
      iccard: 'suica',
    };
    return PAYMENTS.find((p) => normalizeSelectName(p.name) === normalized || p.id === name)?.id
      || aliases[normalized]
      || '';
  }

  function parseStructuredNoteMeta(rawNote: string) {
    const text = String(rawNote || '').replace(/<br\s*\/?>/gi, '\n');
    const firstLineEnd = text.indexOf('\n');
    const firstLine = firstLineEnd >= 0 ? text.slice(0, firstLineEnd) : text;
    const parsed = { time: '', address: '', bookingRef: '', note: text };
    if (!/[📍🔖⏰]/.test(firstLine)) return parsed;
    const compactFirstLine = firstLine.replace(/\s+/g, ' ').trim();
    for (const chunk of firstLine.split(/\s*\|\s*/)) {
      const address = chunk.match(/^📍\s*(.+)$/);
      if (address) { parsed.address = address[1].trim(); continue; }
      const booking = chunk.match(/^🔖\s*(.+)$/);
      if (booking) { parsed.bookingRef = booking[1].trim(); continue; }
      const time = chunk.match(/^⏰\s*(\d{1,2}:\d{2})/);
      if (time) { parsed.time = time[1]; continue; }
    }
    if (!parsed.bookingRef) {
      const emailStyleRef = compactFirstLine.match(/\[\s*📧[^\]]*\]\s*([A-Z0-9-]{5,16})\b/i);
      const contextualRef = compactFirstLine.match(/\b(?:booking\s*ref(?:erence)?|booking|ref(?:erence)?|reservation|confirmation|order|預訂編號|預訂號碼|訂位編號|訂單編號|訂單號碼|予約番号)\s*[:#]?\s*([A-Z0-9-]{5,16})\b/i);
      const fallbackRef = emailStyleRef?.[1] || contextualRef?.[1] || '';
      if (fallbackRef && /[A-Z]/i.test(fallbackRef) && /\d/.test(fallbackRef)) {
        parsed.bookingRef = fallbackRef.trim().toUpperCase();
      }
    }
    parsed.note = firstLineEnd >= 0 ? text.slice(firstLineEnd + 1) : '';
    return parsed;
  }

  function receiptFromPage(state: AppState, page: any, schema: SchemaMap): Receipt | null {
    if (page.archived || page.in_trash) return null;
    const props = page.properties || {};
    if (receiptSkipReason(props, schema)) return null;
    const sourceId = readRichTextProp(props, 'sourceId', schema, { allowLoose: false });
    const catName = readSelectProp(props, 'cat', schema, { allowLoose: false }) || '';
    const payName = readSelectProp(props, 'pay', schema, { allowLoose: false }) || '';
    const personText = readRichTextProp(props, 'person', schema, { allowLoose: false });
    const rawNote = readRichTextProp(props, 'note', schema, { allowLoose: false });
    const rawItems = readRichTextProp(props, 'items', schema, { allowLoose: false });
    const parsedMeta = parseStructuredNoteMeta(rawNote);
    const persons = getPersons(state);
    const tripId = readRichTextProp(props, 'tripId', schema, { allowLoose: false }) || undefined;
    const scoped = personalMirrorTrip(state, getActiveNotionDb(state), DEFAULT_NOTION_DB);
    if (scoped !== undefined && (!scoped || tripId !== scoped)) return null;
    const receipt: Receipt = {
      id: sourceId || `notion_${page.id}`,
      notionPageId: page.id,
      sourceId,
      store: readTitleProp(props, schema) || 'Notion 匯入',
      total: readNumberProp(props, 'amount', schema, { allowLoose: false }) ?? 0,
      date: readDateProp(props, 'date', schema, { allowLoose: false }) || state.tripDateRange.start,
      time: readRichTextProp(props, 'time', schema, { allowLoose: false }) || parsedMeta.time,
      category: categoryIdFromName(catName),
      payment: paymentIdFromName(payName),
      region: readRichTextProp(props, 'region', schema, { allowLoose: false }),
      address: readRichTextProp(props, 'address', schema, { allowLoose: false }) || parsedMeta.address,
      bookingRef: readRichTextProp(props, 'bookingRef', schema, { allowLoose: false }) || parsedMeta.bookingRef,
      itemsText: rawItems,
      note: parsedMeta.note,
      photoUrl: readUrlProp(props, 'photoUrl', schema, { allowLoose: false }),
      personId: mirrorMember(personText, persons, persons[0]?.id),
      beneficiaryId: mirrorMember(readRichTextProp(props, 'beneficiary', schema, { allowLoose: false }), persons),
      splitMode: String(readSelectProp(props, 'split', schema, { allowLoose: false }) || '').includes('私人') ? 'private' as const : 'shared' as const,
      ...readMirrorAllocation(readAllText(props[ALLOCATION_COLUMN], 'rich_text'), sourceId, tripId),
      source: 'notion',
      createdAt: page.created_time ? new Date(page.created_time).getTime() : Date.now(),
      updatedAt: page.last_edited_time ? new Date(page.last_edited_time).getTime() : undefined,
      tripId,
      tripVersion: readNumberProp(props, 'tripVersion', schema, { allowLoose: false }),
      originalAmount: readNumberProp(props, 'originalAmount', schema, { allowLoose: false }),
      originalCurrency: readSelectProp(props, 'originalCurrency', schema, { allowLoose: false }) || readSelectProp(props, 'currency', schema, { allowLoose: false }) || undefined,
      currency: readSelectProp(props, 'currency', schema, { allowLoose: false }) || undefined,
      hkdAmount: readNumberProp(props, 'hkd', schema, { allowLoose: false }),
      mapUrl: readUrlProp(props, 'mapUrl', schema, { allowLoose: false }),
      exchangeRate: readNumberProp(props, 'exchangeRate', schema, { allowLoose: false }),
    };
    return stampReceiptForTrip(state, receipt, { preserveUpdatedAt: true });
  }

  function tripFromPage(page: any, schema: SchemaMap): TripProfile | null {
    if (page.archived || page.in_trash) return null;
    const props = page.properties || {};
    const objectType = readProp(props, 'objectType', schema)?.select?.name || '';
    const sourceId = readText(readProp(props, 'sourceId', schema), 'rich_text');
    if (objectType !== 'trip' && !sourceId.startsWith('trip_')) return null;
    const raw = readAllText(readProp(props, 'tripJson', schema), 'rich_text');
    try {
      const parsed = JSON.parse(raw) as TripProfile;
      // tripJson is untrusted mirror data (anyone with DB access can edit the row).
      // Accept it only when the required TripProfile fields are actually present;
      // otherwise fall through to the property-based reconstruction below so a
      // corrupted snapshot cannot inject a half-empty trip into app state.
      const shapeOk = !!parsed
        && typeof parsed === 'object'
        && !Array.isArray(parsed)
        && typeof parsed.id === 'string'
        && !!parsed.id
        && typeof parsed.name === 'string'
        && typeof parsed.startDate === 'string'
        && typeof parsed.endDate === 'string'
        && Array.isArray(parsed.itinerary);
      if (shapeOk) {
        // A notebook editor is not an account administrator. Never hydrate an
        // access grant or a cloud/database pointer from editable trip JSON.
        const safeTrip = mirrorTrip(parsed);
        return {
          ...safeTrip,
          notionPageId: page.id,
          sourceId: sourceId || safeTrip.sourceId || `trip_${parsed.id}`,
          active: !!readProp(props, 'active', schema)?.checkbox,
          version: readNumberProp(props, 'tripVersion', schema) || safeTrip.version || 1,
          updatedAt: page.last_edited_time ? new Date(page.last_edited_time).getTime() : safeTrip.updatedAt,
        };
      }
    } catch {
      // Unparseable tripJson — fall through to the property-based reconstruction.
    }
    {
      const id = readText(readProp(props, 'tripId', schema), 'rich_text') || sourceId.replace(/^trip_/, '') || `trip_${page.id}`;
      return {
        id,
        name: readText(readProp(props, 'tripName', schema), 'rich_text') || readText(readProp(props, 'store', schema), 'title') || 'Notion Trip',
        destinationSummary: readText(readProp(props, 'destination', schema), 'rich_text'),
        startDate: readProp(props, 'startDate', schema)?.date?.start || '',
        endDate: readProp(props, 'endDate', schema)?.date?.start || '',
        homeCurrency: readProp(props, 'homeCurrency', schema)?.select?.name || 'HKD',
        currencies: readText(readProp(props, 'tripCurrencies', schema), 'rich_text').split(',').map((s: string) => s.trim()).filter(Boolean),
        timezones: readText(readProp(props, 'timezones', schema), 'rich_text').split(',').map((s: string) => s.trim()).filter(Boolean),
        version: readNumberProp(props, 'tripVersion', schema) || 1,
        active: !!readProp(props, 'active', schema)?.checkbox,
        intelligence: (() => {
          try {
            const raw = readAllText(readProp(props, 'tripIntelligence', schema), 'rich_text');
            return raw ? mirrorTrip<S>({
              id, name: 'Trip', itinerary: [], intelligence: JSON.parse(raw),
            }).intelligence : undefined;
          } catch {
            return undefined;
          }
        })(),
        itinerary: [],
        notionPageId: page.id,
        sourceId: sourceId || `trip_${id}`,
        createdAt: page.created_time ? new Date(page.created_time).getTime() : Date.now(),
        updatedAt: page.last_edited_time ? new Date(page.last_edited_time).getTime() : Date.now(),
      };
    }
  }

  async function diagnoseNotionSchema(state: AppState): Promise<Array<{ name: string; type: string; mapped: string | null }>> {
    const activeDb = getActiveNotionDb(state);
    const db = await notionFetch<{ properties?: Record<string, { type: string }> }>(state, `/databases/${activeDb}`, { method: 'GET' });
    const props = db.properties || {};
    const schema = await ensureSchema(state);
    const reverseMap = new Map<string, string>();
    for (const [key, name] of Object.entries(schema)) {
      reverseMap.set(name, key);
    }
    return Object.entries(props).map(([name, prop]) => ({
      name,
      type: prop.type,
      mapped: reverseMap.get(name) || null,
    }));
  }

  async function testNotion(state: AppState) {
    schemaCache = null;
    const schema = await ensureSchema(state);
    return Object.values(schema).join(', ');
  }

  async function diagnoseReactReceiptMapping(state: AppState): Promise<ReactMappingDiagnostics> {
    const scope = mirrorScope(state);
    const schema = await ensureSchema(state);
    const activeDb = getActiveNotionDb(state);
    const issues: ReactMappingIssue[] = [];
    const counts: Record<ReactMappingIssueKind, number> = {
      'duplicate-family': 0,
      'conflicting-duplicate': 0,
      'meta-fallback': 0,
      'skipped-row': 0,
    };
    let scanned = 0;
    let receiptCandidates = 0;
    let skipped = 0;
    const pages = mirrorPages(cursor => notionFetch<{ results?: any[]; has_more?: boolean; next_cursor?: string }>(state, `/databases/${activeDb}/query`, {
        method: 'POST',
        body: JSON.stringify({ page_size: 100, start_cursor: cursor,
          ...(scope && { filter: { property: propName(schema, 'tripId'), rich_text: { equals: scope } } }),
        }),
      }));
    for await (const rows of pages) {
      for (const item of rows) {
        if (item.archived || item.in_trash) continue;
        const props = item.properties || {};
        if (scope && readRichTextProp(props, 'tripId', schema, { allowLoose: false }) !== scope) continue;
        scanned += 1;
        const title = readTitleProp(props, schema) || item.id;
        const skipReason = receiptSkipReason(props, schema);
        if (skipReason) {
          skipped += 1;
          issues.push({ pageId: item.id, title, kind: 'skipped-row', field: 'row', detail: skipReason });
          counts['skipped-row'] += 1;
          continue;
        }
        receiptCandidates += 1;
        const duplicateIssues = collectDuplicateIssues(item, props, schema);
        for (const issue of duplicateIssues) {
          issues.push(issue);
          counts[issue.kind] += 1;
        }
        const rawNote = readRichTextProp(props, 'note', schema, { allowLoose: false });
        const parsedMeta = parseStructuredNoteMeta(rawNote);
        const structuredChecks: Array<{ field: 'time' | 'address' | 'bookingRef'; current: string; fallback: string }> = [
          { field: 'time', current: readRichTextProp(props, 'time', schema, { allowLoose: false }), fallback: parsedMeta.time },
          { field: 'address', current: readRichTextProp(props, 'address', schema, { allowLoose: false }), fallback: parsedMeta.address },
          { field: 'bookingRef', current: readRichTextProp(props, 'bookingRef', schema, { allowLoose: false }), fallback: parsedMeta.bookingRef },
        ];
        for (const check of structuredChecks) {
          if (check.current || !check.fallback) continue;
          issues.push({
            pageId: item.id,
            title,
            kind: 'meta-fallback',
            field: check.field,
            detail: `Recovered from note meta: ${check.fallback}`,
          });
          counts['meta-fallback'] += 1;
        }
      }
    }
    return { scanned, receiptCandidates, skipped, issues, counts };
  }

  async function migrateNotionSchema(state: AppState): Promise<string> {
    schemaCache = null;
    const activeDb = getActiveNotionDb(state);
    const db = await notionFetch<{ properties?: Record<string, unknown> }>(state, `/databases/${activeDb}`, { method: 'GET' });
    const props = db.properties || {};

    const schema = resolveSchema(props);
    schemaCache = { db: activeDb, map: schema };
    const missing: Record<string, unknown> = {};

    const specs: Record<keyof typeof N, any> = {
      amount: { number: { format: 'yen' } },
      date: { date: {} },
      time: { rich_text: {} },
      cat: { select: { options: CATEGORIES.map((c) => ({ name: c.name, color: 'default' })) } },
      pay: { select: { options: PAYMENTS.map((p) => ({ name: p.name, color: 'default' })) } },
      region: { rich_text: {} },
      address: { rich_text: {} },
      bookingRef: { rich_text: {} },
      items: { rich_text: {} },
      note: { rich_text: {} },
      photoUrl: { url: {} },
      person: { rich_text: {} },
      sourceId: { rich_text: {} },
      hkd: { number: { format: 'hong_kong_dollar' } },
      split: { select: { options: [{ name: '👫 共同', color: 'blue' }, { name: '🔒 私人', color: 'red' }] } },
      objectType: { select: { options: [{ name: 'receipt', color: 'blue' }, { name: 'trip', color: 'green' }, { name: 'settings', color: 'gray' }] } },
      tripId: { rich_text: {} },
      tripName: { rich_text: {} },
      destination: { rich_text: {} },
      startDate: { date: {} },
      endDate: { date: {} },
      homeCurrency: { select: { options: [{ name: 'HKD', color: 'green' }] } },
      tripCurrencies: { rich_text: {} },
      timezones: { rich_text: {} },
      tripVersion: { number: { format: 'number' } },
      updatedAt: { date: {} },
      active: { checkbox: {} },
      tripIntelligence: { rich_text: {} },
      allocation: { rich_text: {} },
      tripJson: { rich_text: {} },
      currency: { select: { options: ['JPY', 'HKD', 'USD', 'KRW', 'TWD', 'CNY', 'EUR', 'GBP', 'AUD', 'SGD', 'THB', 'MYR', 'VND'].map((name) => ({ name, color: 'default' })) } },
      originalAmount: { number: { format: 'number' } },
      originalCurrency: { select: { options: ['JPY', 'HKD', 'USD', 'KRW', 'TWD', 'CNY', 'EUR', 'GBP', 'AUD', 'SGD', 'THB', 'MYR', 'VND'].map((name) => ({ name, color: 'default' })) } },
      mapUrl: { url: {} },
      exchangeRate: { number: { format: 'number' } },
      beneficiary: { rich_text: {} },
      tripDay: { number: { format: 'number' } },
      store: null, // Title property cannot be created, DB always has one
    };

    for (const [key, spec] of Object.entries(specs)) {
      if (!spec) continue;
      const k = key as keyof typeof N;
      const mappedName = schema[k];
      if (!props[mappedName]) {
        missing[N[k][0]] = spec;
      }
    }

    if (!Object.keys(missing).length) {
      lastMigratedDb = activeDb;
      return 'Notion schema 已齊全';
    }
    await notionFetch(state, `/databases/${activeDb}`, { method: 'PATCH', body: JSON.stringify({ properties: missing }) });
    schemaCache = null;
    lastMigratedDb = activeDb;
    return `已新增 ${Object.keys(missing).length} 個欄位`;
  }

  async function ensureWritableSchema(state: AppState): Promise<SchemaMap> {
    const activeDb = getActiveNotionDb(state);
    if (lastMigratedDb !== activeDb) {
      await migrateNotionSchema(state).catch(() => {
        // If schema migration is not permitted, the caller will still get a clear
        // Notion error from the actual write path.
      });
      lastMigratedDb = activeDb;
    }
    return ensureSchema(state);
  }

  async function createNotionDatabase(
    state: AppState,
    tripName: string,
    parentPageId: string,
    sourceSchema: Record<string, any>
  ): Promise<string> {
    const cleanProperties: Record<string, any> = {};
    for (const [name, prop] of Object.entries(sourceSchema)) {
      if (!prop || typeof prop !== 'object') continue;
      const type = (prop as any).type;
      if (type === 'title') {
        cleanProperties[name] = { title: {} };
        continue;
      }
      if (type === 'number') {
        cleanProperties[name] = { number: { format: (prop as any).number?.format || 'number' } };
      } else if (type === 'date') {
        cleanProperties[name] = { date: {} };
      } else if (type === 'rich_text') {
        cleanProperties[name] = { rich_text: {} };
      } else if (type === 'url') {
        cleanProperties[name] = { url: {} };
      } else if (type === 'checkbox') {
        cleanProperties[name] = { checkbox: {} };
      } else if (type === 'select') {
        const options = (prop as any).select?.options?.map((opt: any) => ({
          name: opt.name,
          color: opt.color || 'default'
        })) || [];
        cleanProperties[name] = { select: { options } };
      } else if (type === 'multi_select') {
        const options = (prop as any).multi_select?.options?.map((opt: any) => ({
          name: opt.name,
          color: opt.color || 'default'
        })) || [];
        cleanProperties[name] = { multi_select: { options } };
      }
    }

    const response = await notionFetch<{ id: string }>(state, '/databases', {
      method: 'POST',
      body: JSON.stringify({
        parent: { type: 'page_id', page_id: parentPageId },
        title: [{ type: 'text', text: { content: tripName } }],
        icon: { type: 'emoji', emoji: '✈️' },
        properties: cleanProperties,
      }),
    });

    return response.id;
  }

  async function pushReceipt(state: AppState, receipt: Receipt): Promise<Receipt> {
    // Owner-only records never reach Notion: the shared trip mirror is readable by every member,
    // so mirroring a private receipt would leak exactly what the visibility flag hides. Treated as
    // a successful no-op so the sync queue doesn't retry it forever.
    if (receipt.visibility === 'private') return receipt;
    const notionState = stateForReceiptNotion(state, receipt);
    const activeDb = getActiveNotionDb(notionState);
    const tripId = writeTripId(notionState, receipt);
    if (!activeDb) return receipt;

    // Storage links are short-lived bearer capabilities, not public Notion assets.
    // Keep the local preview, but never put the link in a property or image block.
    const localPhotoUrl = receipt.photoUrl;
    receipt = { ...receipt, photoUrl: isSignedStorageUrl(localPhotoUrl) ? undefined : localPhotoUrl };
    const schema = await ensureWritableSchema(notionState);
    const sourceId = receipt.sourceId || receipt.id;
    let pageId = await findPageBySourceId(notionState, schema, sourceId, tripId, 'receipt', receipt.notionPageId);
    if (!pageId || pageId !== receipt.notionPageId) {
      // Uploaded handles and image-block markers belong to the previous target.
      receipt.notionFileUploadId = undefined;
      receipt._photoBodyBlockAdded = false;
      receipt._photoSyncedToNotion = false;
    }
    const fileColumn = columnsOf(schema)[propName(schema, 'photoUrl')] === 'files';
    // 1. Upload photo to Notion native storage first if we have a local thumb and haven't uploaded yet.
    if (fileColumn && receipt.photoThumb && !receipt.notionFileUploadId && !receipt.photoUrl) {
      try {
        const safeName = (receipt.store || 'receipt').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
        const filename = `${safeName}_${receipt.date || 'nodate'}.jpg`;
        const up = await brokerNotionUploadFile(notionState, receipt.photoThumb, 'image/jpeg', filename);
        if (up?.fileUploadId) {
          receipt.notionFileUploadId = up.fileUploadId;
          receipt._photoSyncedToNotion = true;
        }
      } catch (e: any) {
        console.warn('[notionPush] Native Notion photo upload failed:', e.message || e);
      }
    }

    const properties = buildProps(notionState, receipt, schema);
    const write = { parent: { database_id: activeDb }, properties };
    assertMirrorSize(write);
    if (pageId) {
      await notionFetch(notionState, '/pages/' + pageId, { method: 'PATCH', body: JSON.stringify({ properties }) });
    } else {
      const page = await notionFetch<{ id: string }>(notionState, '/pages', {
        method: 'POST', body: JSON.stringify(write),
      });
      pageId = checkedMirrorId(page?.id);
    }

    receipt.notionPageId = pageId;

    // 2. Append Image Block to Page Body for direct visualization in Notion App
    if (pageId && !receipt._photoBodyBlockAdded && (receipt.photoThumb || receipt.photoUrl)) {
      let alreadyHasImageBlock = false;
      try {
        const existingBlocks = await notionFetch<{ results?: Array<{ type?: string }> }>(notionState, `/blocks/${pageId}/children?page_size=100`, { method: 'GET' });
        alreadyHasImageBlock = (existingBlocks.results || []).some((block) => block.type === 'image');
      } catch {
        // If we can't query blocks, proceed with append (better duplicate than missing)
      }
      if (!alreadyHasImageBlock && receipt.photoThumb && !receipt._photoBodyBlockAdded) {
        try {
          const baseName = (receipt.store || 'receipt').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
          const fileName = `${baseName}_${receipt.date || 'nodate'}_page.jpg`;
          const bodyUp = await brokerNotionUploadFile(notionState, receipt.photoThumb, 'image/jpeg', fileName);
          if (bodyUp?.fileUploadId) {
            await notionFetch(notionState, `/blocks/${pageId}/children`, {
              method: 'PATCH',
              body: JSON.stringify({
                children: [{
                  object: 'block',
                  type: 'image',
                  image: { type: 'file_upload', file_upload: { id: bodyUp.fileUploadId } }
                }]
              })
            });
            receipt._photoBodyBlockAdded = true;
          }
        } catch (e: any) {
          console.warn('[notionPush] could not append photo block to page body:', e.message || e);
        }
      } else if (!alreadyHasImageBlock && receipt.photoUrl && !receipt._photoBodyBlockAdded) {
        try {
          await notionFetch(notionState, `/blocks/${pageId}/children`, {
            method: 'PATCH',
            body: JSON.stringify({
              children: [{
                object: 'block',
                type: 'image',
                image: { type: 'external', external: { url: receipt.photoUrl } }
              }]
            })
          });
          receipt._photoBodyBlockAdded = true;
        } catch (e: any) {
          console.warn('[notionPush] could not append external photo block to page body:', e.message || e);
        }
      }
    }

    return { ...receipt, photoUrl: localPhotoUrl };
  }

  async function pushTripPage(state: AppState, trip: TripProfile): Promise<TripProfile> {
    const activeDb = getActiveNotionDb(state);
    const scope = personalTripWrite(state, activeDb, DEFAULT_NOTION_DB, trip.id);
    if (!activeDb) return trip;

    const currentTrip = { ...trip };
    if (scope) {
      currentTrip.notionDb = activeDb;
      currentTrip.notionPageId = undefined;
    }

    // 如果該旅程沒有 Notion Database ID，則自動在 parent page 下面克隆創建一個
    if (!currentTrip.notionDb) {
      const templateDb = state.notionDb || DEFAULT_NOTION_DB;
      try {
        const dbMeta = await notionFetch<{ parent?: { page_id?: string }; properties?: Record<string, any> }>(
          state,
          `/databases/${templateDb}`,
          { method: 'GET' }
        );

        let parentPageId = dbMeta.parent?.page_id;
        if (!parentPageId) {
          const searchRes = await notionFetch<{ results: any[] }>(
            state,
            '/search',
            {
              method: 'POST',
              body: JSON.stringify({ query: 'Travel Notebooks', filter: { property: 'object', value: 'page' } })
            }
          );
          const folderPage = searchRes.results?.find((p: any) => p.properties?.title?.title?.[0]?.plain_text?.includes('Travel Notebooks'));
          if (folderPage) {
            parentPageId = folderPage.id;
          } else {
            throw new Error('無法獲取 Notion DB 的 parent page_id，且找不到備用的 ✈️ Travel Notebooks 資料夾，無法自動創表');
          }
        }

        const newDbId = await createNotionDatabase(
          state,
          currentTrip.name,
          parentPageId as string,
          dbMeta.properties || {}
        );

        currentTrip.notionDb = newDbId;
      } catch (e: any) {
        console.warn('[notion] 自動創建 Notion Database 失敗，將會 fallback 使用預設 Database:', e.message || e);
        currentTrip.notionDb = templateDb;
      }
    }

    const tripDb = currentTrip.notionDb || activeDb;
    const tempState = {
      ...state,
      activeTripId: currentTrip.id,
      notionDb: tripDb,
      trips: state.trips?.map((t) => t.id === currentTrip.id ? currentTrip : t)
    };

    const schema = await ensureWritableSchema(tempState);
    const properties = buildTripProps(currentTrip, schema);
    assertMirrorSize({ parent: { database_id: tripDb }, properties });
    const sourceId = currentTrip.sourceId || `trip_${currentTrip.id}`;
    const pageId = await findPageBySourceId(tempState, schema, sourceId, currentTrip.id, 'trip', trip.notionPageId);

    if (pageId) {
      await notionFetch(tempState, `/pages/${pageId}`, { method: 'PATCH', body: JSON.stringify({ properties }) });
      return { ...currentTrip, notionPageId: pageId };
    }

    const page = await notionFetch<{ id: string }>(tempState, '/pages', {
      method: 'POST',
      body: JSON.stringify({ parent: { database_id: tripDb }, properties }),
    });

    return { ...currentTrip, notionPageId: checkedMirrorId(page?.id) };
  }

  function mirrorScope(state: AppState) {
    const db = getActiveNotionDb(state);
    const scope = personalMirrorTrip(state, db, DEFAULT_NOTION_DB);
    if (scope === '') throw new Error('Notion 未能確認現有旅程或個人資料庫，請先檢查連線。');
    return scope;
  }

  function documentTarget(state: AppState, schema: SchemaMap, scope?: string): MirrorTarget {
    return {
      db: getActiveNotionDb(state), scope,
      columns: {
        source: propName(schema, 'sourceId'), trip: propName(schema, 'tripId'),
        kind: propName(schema, 'objectType'), store: propName(schema, 'store'),
        note: propName(schema, 'note'), updated: propName(schema, 'updatedAt'),
      },
      request: (path, init) => notionFetch(state, path, init),
      legacyPage: source => findPageBySourceId(state, schema, source, undefined, 'settings'),
      legacyNote: props => readAllText(readProp(props, 'note', schema), 'rich_text'),
    };
  }

  async function pushSettingsMeta(state: AppState): Promise<void> {
    const scope = mirrorScope(state);
    const json = JSON.stringify(settingsSnapshot(state, scope));
    const target = documentTarget(state, await ensureWritableSchema(state), scope);
    await writeMirrorDocument(target, json);
  }

  async function pullSettingsMeta(state: AppState): Promise<Partial<AppState> | null> {
    const scope = personalMirrorTrip(state, getActiveNotionDb(state), DEFAULT_NOTION_DB);
    if (scope === '') return null;
    const target = documentTarget(state, await ensureSchema(state), scope);
    const doc = await readSettingsDocument(target);
    if (!doc) return null;
    try {
      return {
        ...mirrorSettings<S>(doc.data, scope, doc.timestamp),
        ...(!scope && { themePreference: parseThemePreference(doc.data.themePreference) }),
      };
    } catch {
      // Damaged, foreign or incompatible notebook settings are not device state.
      return null;
    }
  }

  async function archiveReceipt(state: AppState, receipt: Receipt) {
    const notionState = stateForReceiptNotion(state, receipt);
    const activeDb = getActiveNotionDb(notionState);
    const tripId = writeTripId(notionState, receipt);
    if (!activeDb) return;
    const schema = await ensureSchema(notionState);
    const pageId = await findPageBySourceId(notionState, schema, receipt.sourceId || receipt.id,
      tripId, 'receipt', receipt.notionPageId);
    if (!pageId) return;
    await notionFetch(notionState, `/pages/${pageId}`, { method: 'PATCH', body: JSON.stringify({ archived: true }) });
  }

  async function pushAll(state: AppState) {
    const scope = mirrorScope(state);
    let ok = 0;
    for (const trip of state.trips || []) {
      if (!scope || trip.id === scope) await pushTripPage(state, trip);
    }
    for (const receipt of state.receipts) {
      if (receipt.visibility === 'private' || receipt.deletedAt || (scope && receipt.tripId !== scope)) continue;
      await pushReceipt(state, receipt);
      ok += 1;
    }
    await pushSettingsMeta(state);
    return ok;
  }

  async function pullMirrorLedger(state: AppState): Promise<{ trips: TripProfile[]; receipts: Receipt[] }> {
    const activeDb = getActiveNotionDb(state);
    const scoped = personalMirrorTrip(state, activeDb, DEFAULT_NOTION_DB);
    const trips: TripProfile[] = [];
    const receipts: Receipt[] = [];
    if (!activeDb || scoped === '') return { trips, receipts };
    const schema = await ensureSchema(state);
    const tripProperty = propName(schema, 'tripId');
    // One filtered scan for both entity types. Recheck every returned row, even
    // when the service/proxy ignores the filter or trip JSON disagrees with it.
    const pages = mirrorPages(cursor =>
      notionFetch<{ results?: Array<{ properties?: Record<string, unknown> }>; has_more?: boolean; next_cursor?: string }>(
        state, `/databases/${activeDb}/query`, {
          method: 'POST',
          body: JSON.stringify({
            page_size: 100,
            start_cursor: cursor,
            filter: scoped ? { property: tripProperty, rich_text: { equals: scoped } } : undefined,
          }),
        }));
    for await (const rows of pages) for (const page of rows) {
      if (scoped && readRichTextProp(page.properties || {}, 'tripId', schema, { allowLoose: false }) !== scoped) continue;
      const trip = tripFromPage(page, schema);
      if (trip) {
        if (!scoped || trip.id === scoped) trips.push(trip);
        continue;
      }
      const receipt = receiptFromPage(state, page, schema);
      if (receipt && !isReceiptTombstoned(state, receipt)) receipts.push(receipt);
    }
    return { trips, receipts };
  }

  async function pullAll(state: AppState): Promise<Receipt[]> {
    return (await pullMirrorLedger(state)).receipts;
  }

  async function pullTrips(state: AppState): Promise<TripProfile[]> {
    return (await pullMirrorLedger(state)).trips;
  }

  return {
    getActiveNotionDb, notionFetch, diagnoseReactReceiptMapping, diagnoseNotionSchema, testNotion, migrateNotionSchema,
    createNotionDatabase, pushReceipt, pushTripPage, pushSettingsMeta, pullSettingsMeta, archiveReceipt, pullMirrorLedger,
    pushAll, pullAll, pullTrips, mirrorScope,
    async writableDocument(state: AppState, scope?: string) {
      return documentTarget(state, await ensureWritableSchema(state), scope);
    },
  };
}
