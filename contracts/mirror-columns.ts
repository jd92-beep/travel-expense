import { ALLOCATION_COLUMN } from './ledger-allocation-wire';

export const N = {
  // ── Receipt core fields (highest priority during schema resolution) ──
  store: ['店名', '🏪 店名', 'Store', 'Name'],
  amount: ['金額', '💴 金額 ¥', 'Amount', 'Price', 'Cost', '💰 金額', '💴 Amount'],
  date: ['日期', '📅 日期', 'Date', '📅 Date'],
  time: ['⏰ 時間', '時間', 'Time', '⏰ Time'],
  cat: ['類別', '🗂 類別', 'Category'],
  pay: ['支付', '💳 支付', 'Payment', 'Pay', '💳 Payment'],
  region: ['地區', '📍 地區', 'Region', 'Area', '📍 Region'],
  address: ['🗺️ 地址', '地址', 'Address', '🗺️ Address'],
  bookingRef: ['🎫 Booking Ref', 'Booking Ref', 'Booking Reference', 'Booking'],
  items: ['品項', '🧾 品項', 'Items', 'Order', '🧾 Items'],
  note: ['備註', '📝 備註', 'Note', 'Notes', 'Memo', '📝 Note'],
  photoUrl: ['📷 收據相片', '📷 相片 URL', '相片 URL', 'Photo URL', 'Photo', 'Image', '📷 Photo URL'],
  person: ['旅伴', '👥 旅伴', 'Person', 'People', 'Companion', '👥 Person'],
  sourceId: ['SourceID', '🔑 SourceID', 'Source ID'],
  hkd: ['HKD', '💵 HKD', 'HKD Amount', 'Amount (HKD)'],
  split: ['🔒 類型', 'Split', 'Sharing'],
  objectType: ['Object Type', '物件類型'],
  // ── Trip-specific fields ──
  tripId: ['TripID', 'Trip ID'],
  tripName: ['Trip Name', 'Trip'],
  destination: ['Destination Summary', 'Destination'],
  startDate: ['Start Date', 'Start', 'From'],
  endDate: ['End Date', 'End', 'To'],
  homeCurrency: ['Home Currency', 'Base Currency'],
  tripCurrencies: ['Trip Currencies', 'Currencies'],
  timezones: ['Timezone List', 'Timezones', 'Zones'],
  tripVersion: ['Trip Version', 'Version'],
  updatedAt: ['Updated At', 'Updated', 'Last Updated'],
  active: ['Active'],
  allocation: [ALLOCATION_COLUMN],
  tripJson: ['Trip JSON', 'JSON'],
  tripIntelligence: ['Trip Intelligence', 'Trip Context'],
  currency: ['Currency', '幣種'],
  originalAmount: ['Original Amount', 'Original'],
  originalCurrency: ['Original Currency', '原始幣種', 'Orig Currency'],
  mapUrl: ['Map URL', 'Map', 'Map Link'],
  exchangeRate: ['Exchange Rate', '匯率', 'Rate', 'FX Rate'],
  beneficiary: ['🎁 受惠人', '受惠人', 'Beneficiary', 'Paid For'],
  tripDay: ['行程日', 'Trip Day', 'Day'],
} as const;

export type SchemaMap = Record<keyof typeof N, string>;
type ReadOptions = { allowLoose?: boolean };
type DuplicateMode = 'number' | 'date' | 'select' | 'text';

export type ReactMappingIssueKind =
  | 'duplicate-family'
  | 'conflicting-duplicate'
  | 'meta-fallback'
  | 'skipped-row';

export interface ReactMappingIssue {
  pageId: string;
  title: string;
  kind: ReactMappingIssueKind;
  field: string;
  detail: string;
}

export interface ReactMappingDiagnostics {
  scanned: number;
  receiptCandidates: number;
  skipped: number;
  issues: ReactMappingIssue[];
  counts: Record<ReactMappingIssueKind, number>;
}

export function propName(schema: SchemaMap, key: keyof typeof N) {
  return schema[key] || N[key][0];
}

export function uniqueAliases(schema: Partial<SchemaMap> | null | undefined, key: keyof typeof N) {
  return Array.from(new Set([schema?.[key], ...N[key]].filter(Boolean) as string[]));
}

function unwrapProp(prop: any) {
  let current = prop;
  if (current?.type === 'formula' && current.formula) current = current.formula;
  if (current?.type === 'rollup' && current.rollup) {
    if (current.rollup.type === 'array' && current.rollup.array?.[0]) {
      const first = current.rollup.array[0];
      current = first.type === 'formula' ? first.formula : first;
    } else {
      current = current.rollup;
    }
  }
  return current;
}

function aliasEntries(props: Record<string, any>, key: keyof typeof N, schema?: SchemaMap) {
  return uniqueAliases(schema, key)
    .filter((name) => name in props)
    .map((name) => ({ name, prop: unwrapProp(props[name]) }));
}

const CRITICAL_NOTION_FIELDS: (keyof typeof N)[] = ['store', 'amount', 'date', 'cat', 'pay'];

// Notion rejects a PATCH that references a property the database doesn't have, which would fail the
// ENTIRE receipt push. Only send properties that actually exist; warn (don't crash) if a critical
// column is missing so users with an incomplete database still sync the rest of the fields.
export function keepKnownProps(props: Record<string, any>, schema: SchemaMap): Record<string, any> {
  const known = columnsOf(schema);
  if (!known || !Object.keys(known).length) return props; // schema unknown — can't validate, send as-is
  const out: Record<string, any> = {};
  for (const [name, value] of Object.entries(props)) {
    if (name in known) out[name] = value;
  }
  const missingCritical = CRITICAL_NOTION_FIELDS
    .map((k) => propName(schema, k))
    .filter((name) => !(name in known));
  if (missingCritical.length) {
    console.warn('[notion] DB missing columns — these fields will not sync:', missingCritical.join(', '));
  }
  return out;
}

export function readText(prop: any, type: 'title' | 'rich_text') {
  return prop?.[type]?.[0]?.plain_text || prop?.[type]?.[0]?.text?.content || '';
}

export function readAllText(prop: any, type: 'title' | 'rich_text') {
  return (prop?.[type] || []).map((item: any) => item?.plain_text || item?.text?.content || '').join('');
}

export function readProp(props: Record<string, any>, key: keyof typeof N, schema?: SchemaMap) {
  const entries = aliasEntries(props, key, schema);
  // Collect ALL matches — prefer the one that has actual content
  let firstMatch: any = undefined;
  for (const { prop } of entries) {
    if (!firstMatch) firstMatch = prop;
    if (propHasContent(prop)) return prop;
  }
  return firstMatch;
}

/** Check whether a Notion property object has non-empty / non-zero payload */
function propHasContent(prop: any): boolean {
  if (!prop) return false;
  switch (prop.type) {
    case 'number': return typeof prop.number === 'number' && prop.number !== 0;
    case 'url': return !!prop.url;
    case 'files': return Array.isArray(prop.files) && prop.files.length > 0;
    case 'select': return !!prop.select?.name;
    case 'multi_select': return Array.isArray(prop.multi_select) && prop.multi_select.length > 0;
    case 'date': return !!prop.date?.start;
    case 'checkbox': return true; // checkbox always has a value
    case 'formula':
      return typeof prop.formula?.number === 'number' || !!prop.formula?.string;
    case 'rollup':
      return typeof prop.rollup?.number === 'number';
    case 'rich_text':
      return (prop.rich_text || []).some((t: any) => (t?.plain_text || t?.text?.content || '').length > 0);
    case 'title':
      return (prop.title || []).some((t: any) => (t?.plain_text || t?.text?.content || '').length > 0);
    default: return false;
  }
}

function readNumberValue(prop: any): number | undefined {
  if (!prop) return undefined;
  if (typeof prop.number === 'number') return prop.number;
  if (prop.formula?.type === 'number' && typeof prop.formula.number === 'number') return prop.formula.number;
  if (prop.rollup?.type === 'number' && typeof prop.rollup.number === 'number') return prop.rollup.number;
  const text = readAllText(prop, 'rich_text') || readAllText(prop, 'title') || '';
  const parsed = parseFloat(text.replace(/[^0-9.-]/g, ''));
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function readNumberProp(props: Record<string, any>, key: keyof typeof N, schema?: SchemaMap, options: ReadOptions = {}): number | undefined {
  const prop = readProp(props, key, schema);
  const direct = readNumberValue(prop);
  if (direct !== undefined) return direct;
  if (options.allowLoose === false) return undefined;
  // ULTRA FALLBACK: scan ALL properties when mapped property fails
  const isAmountLike = key === 'amount' || key === 'originalAmount';
  const isHkdLike = key === 'hkd';
  const isRateLike = key === 'exchangeRate';
  const isVersionLike = key === 'tripVersion';

  if (isAmountLike) {
    // Find any number/formula property with amount-related name
    for (const [name, p] of Object.entries(props)) {
      const val = p?.number ?? p?.formula?.number ?? p?.rollup?.number;
      if (typeof val === 'number' && val > 0 && /小計|amount|金額|price|cost|total|money|¥|💰|💴/i.test(name)) return val;
    }
    // Last resort: first positive number property of any name
    for (const [, p] of Object.entries(props)) {
      const val = p?.number ?? p?.formula?.number ?? p?.rollup?.number;
      if (typeof val === 'number' && val > 0) return val;
    }
  }
  if (isHkdLike) {
    for (const [name, p] of Object.entries(props)) {
      const val = p?.number ?? p?.formula?.number ?? p?.rollup?.number;
      if (typeof val === 'number' && /hkd|港幣|hk\s*\$/i.test(name)) return val;
    }
  }
  if (isRateLike) {
    for (const [name, p] of Object.entries(props)) {
      const val = p?.number ?? p?.formula?.number ?? p?.rollup?.number;
      if (typeof val === 'number' && /exchange|rate|匯率|汇率/i.test(name)) return val;
    }
  }
  if (isVersionLike) {
    for (const [name, p] of Object.entries(props)) {
      const val = p?.number ?? p?.formula?.number ?? p?.rollup?.number;
      if (typeof val === 'number' && /version|版|trip.*ver|行程.*版/i.test(name)) return val;
    }
    for (const [, p] of Object.entries(props)) {
      const val = p?.number ?? p?.formula?.number ?? p?.rollup?.number;
      if (typeof val === 'number' && val > 0 && val < 1000) return val;
    }
  }
  return undefined;
}

export function readUrlProp(props: Record<string, any>, key: keyof typeof N, schema?: SchemaMap, options: ReadOptions = {}): string {
  const prop = readProp(props, key, schema);
  if (prop?.type === 'url' && prop.url) return prop.url;
  if (prop?.type === 'files' && prop.files?.[0]) return prop.files[0].external?.url || prop.files[0].file?.url || '';
  if (options.allowLoose === false) return '';
  // ULTRA FALLBACK
  if (key === 'photoUrl' || key === 'mapUrl') {
    for (const [name, p] of Object.entries(props)) {
      if (p?.type === 'url' && p?.url) {
        if (key === 'photoUrl' && /photo|image|pic|相片|照片|img/i.test(name)) return p.url;
        if (key === 'mapUrl' && /map|地圖|地图/i.test(name)) return p.url;
      }
    }
    if (key === 'photoUrl') {
      // Last resort: any url property
      for (const [, p] of Object.entries(props)) {
        if (p?.type === 'url' && p?.url) return p.url;
      }
      // Files property fallback
      for (const [, p] of Object.entries(props)) {
        if (p?.type === 'files' && p?.files?.[0]) {
          return p.files[0].external?.url || p.files[0].file?.url || '';
        }
      }
    }
  }
  return '';
}

function readTextValue(prop: any): string {
  return readAllText(prop, 'rich_text') || readAllText(prop, 'title') || '';
}

export function readRichTextProp(props: Record<string, any>, key: keyof typeof N, schema?: SchemaMap, options: ReadOptions = {}): string {
  const prop = readProp(props, key, schema);
  if (prop) {
    const text = readTextValue(prop);
    if (text) return text;
  }
  if (options.allowLoose === false) return '';
  const patterns: Record<string, RegExp[]> = {
    address: [/address|地址|地點|地点|location|addr|street/i],
    region: [/region|地區|地区|area|zone|district|city|城市/i],
    bookingRef: [/booking|預訂|预订|ref|reference|訂單|订单|reservation/i],
    items: [/items|品項|项目|order|details|明细|products/i],
    note: [/note|備註|备注|memo|comment|说明|remarks/i],
    person: [/person|旅伴|people|companion|partner|member|who/i],
    time: [/time|時間|时间|hour|clock/i],
    tripName: [/trip|name|名稱|名称|title/i],
    destination: [/destination|地點|地点|location|place|去哪|summary/i],
    tripCurrencies: [/currency|幣種|币种|money|currencies/i],
    timezones: [/timezone|time.*zone|時區|时区|zones/i],
  };
  if (patterns[key]) {
    for (const [name, p] of Object.entries(props)) {
      if ((p?.type === 'rich_text' || p?.type === 'title')) {
        const text = readAllText(p, p.type) || '';
        if (text) {
          for (const pattern of patterns[key]) {
            if (pattern.test(name)) return text;
          }
        }
      }
    }
  }
  return '';
}

export function readTitleProp(props: Record<string, any>, schema?: SchemaMap): string {
  const prop = readProp(props, 'store', schema);
  if (prop?.title?.[0]?.plain_text) return prop.title[0].plain_text;
  // Ultra fallback: find any title property
  for (const [, p] of Object.entries(props)) {
    if (p?.type === 'title' && p?.title?.[0]?.plain_text) {
      return p.title[0].plain_text;
    }
  }
  return '';
}

function readDateValue(prop: any): string | undefined {
  return prop?.date?.start;
}

export function readDateProp(props: Record<string, any>, key: keyof typeof N, schema?: SchemaMap, options: ReadOptions = {}): string | undefined {
  const prop = readProp(props, key, schema);
  const direct = readDateValue(prop);
  if (direct) return direct;
  if (options.allowLoose === false) return undefined;
  if (key === 'date' || key === 'startDate' || key === 'endDate' || key === 'updatedAt') {
    for (const [name, p] of Object.entries(props)) {
      if (p?.type === 'date' && p?.date?.start) {
        if (key === 'date' && /date|日期|📅/i.test(name)) return p.date.start;
        if (key === 'startDate' && /start|開始|开始|from/i.test(name)) return p.date.start;
        if (key === 'endDate' && /end|結束|结束|to/i.test(name)) return p.date.start;
        if (key === 'updatedAt' && /update|更新|modified/i.test(name)) return p.date.start;
      }
    }
    // Last resort: first date property
    for (const [, p] of Object.entries(props)) {
      if (p?.type === 'date' && p?.date?.start) return p.date.start;
    }
  }
  return undefined;
}

function readSelectValue(prop: any): string | undefined {
  return prop?.select?.name;
}

export function readSelectProp(props: Record<string, any>, key: keyof typeof N, schema?: SchemaMap, options: ReadOptions = {}): string | undefined {
  const prop = readProp(props, key, schema);
  const direct = readSelectValue(prop);
  if (direct) return direct;
  if (options.allowLoose === false) return undefined;
  const patterns: Record<string, RegExp[]> = {
    cat: [/cat|類別|类别|type|kind|分類|分类|種類|种类/i],
    pay: [/pay|支付|付款|payment|method|方式/i],
    split: [/split|類型|类型|type|sharing|share|共享/i],
    currency: [/currency|幣種|币种|money|幣别|币种/i],
    homeCurrency: [/home|base|currency|幣種|币种/i],
    objectType: [/type|類型|类型|kind|object/i],
  };
  if (patterns[key]) {
    for (const [name, p] of Object.entries(props)) {
      if (p?.type === 'select' && p?.select?.name) {
        for (const pattern of patterns[key]) {
          if (pattern.test(name)) return p.select.name;
        }
      }
    }
  }
  return undefined;
}

function normalizeDiagnosticValue(mode: DuplicateMode, value: string | number | undefined) {
  if (value == null) return '';
  if (mode === 'number') return Number(value).toString();
  return String(value).trim();
}

function readDuplicateValue(props: Record<string, any>, name: string, mode: DuplicateMode) {
  const prop = unwrapProp(props[name]);
  if (!propHasContent(prop)) return undefined;
  if (mode === 'number') return readNumberValue(prop);
  if (mode === 'date') return readDateValue(prop);
  if (mode === 'select') return readSelectValue(prop);
  return readTextValue(prop) || undefined;
}

export function receiptSkipReason(props: Record<string, any>, schema: SchemaMap) {
  const sourceId = readRichTextProp(props, 'sourceId', schema, { allowLoose: false });
  const storeTitle = readTitleProp(props, schema) || '';
  const objectType = readSelectProp(props, 'objectType', schema, { allowLoose: false }) || '';
  const cleanTitle = storeTitle.replace(/^⏳\s+/, '').trim();
  const rawItems = readRichTextProp(props, 'items', schema, { allowLoose: false });
  if (/^__meta_(settings|backup)__(:|$)/.test(sourceId) || storeTitle === '__meta_settings__' || storeTitle === '__meta_backup__' || storeTitle.includes('App Settings（請勿刪除）') || objectType === 'settings') return 'settings/meta row';
  if (objectType === 'trip') return 'trip row';
  if (cleanTitle.startsWith('🗓 行程更新：') || /\[行程更新\]/.test(rawItems) || /_iu_\d+$/.test(sourceId)) return 'itinerary update row';
  return null;
}

export function collectDuplicateIssues(page: any, props: Record<string, any>, schema: SchemaMap): ReactMappingIssue[] {
  const title = readTitleProp(props, schema) || page.id;
  const specs: Array<{ field: string; key: keyof typeof N; mode: DuplicateMode }> = [
    { field: 'sourceId', key: 'sourceId', mode: 'text' },
    { field: 'amount', key: 'amount', mode: 'number' },
    { field: 'date', key: 'date', mode: 'date' },
    { field: 'category', key: 'cat', mode: 'select' },
    { field: 'payment', key: 'pay', mode: 'select' },
    { field: 'region', key: 'region', mode: 'text' },
    { field: 'items', key: 'items', mode: 'text' },
    { field: 'note', key: 'note', mode: 'text' },
    { field: 'hkd', key: 'hkd', mode: 'number' },
    { field: 'person', key: 'person', mode: 'text' },
  ];
  const issues: ReactMappingIssue[] = [];
  for (const spec of specs) {
    const values = uniqueAliases(schema, spec.key)
      .filter((name) => name in props)
      .map((name) => ({ name, value: readDuplicateValue(props, name, spec.mode) }))
      .filter((entry) => entry.value !== undefined && normalizeDiagnosticValue(spec.mode, entry.value) !== '');
    if (values.length < 2) continue;
    const distinct = new Map<string, { name: string; value: string | number | undefined }>();
    for (const entry of values) {
      const normalized = normalizeDiagnosticValue(spec.mode, entry.value);
      if (!distinct.has(normalized)) distinct.set(normalized, entry);
    }
    if (distinct.size > 1) {
      const sample = Array.from(distinct.values()).slice(0, 2);
      issues.push({
        pageId: page.id,
        title,
        kind: 'conflicting-duplicate',
        field: spec.field,
        detail: `${sample[0].name}=${sample[0].value} vs ${sample[1].name}=${sample[1].value}`,
      });
    } else {
      issues.push({
        pageId: page.id,
        title,
        kind: 'duplicate-family',
        field: spec.field,
        detail: values.map((entry) => entry.name).join(' / '),
      });
    }
  }
  return issues;
}

// Keep the physical column types attached to the resolved schema. A later
// request for another trip must not change the fields of an in-flight write.
const resolved = new WeakMap<SchemaMap, Record<string, string>>();
export function columnsOf(schema: SchemaMap) { return resolved.get(schema) || {}; }

export function resolveSchema(props: Record<string, any>): SchemaMap {
  const map: Partial<SchemaMap> = {};
  // Track which Notion property names have already been claimed so that no
  // two logical keys resolve to the same physical column.
  const usedPropNames = new Set<string>();

  // Resolution order matters: receipt-core fields first so trip-only fields
  // can't steal columns like 地區, 類別, etc.
  const resolutionOrder: (keyof typeof N)[] = [
    // 1. Identity / dedup
    'sourceId', 'objectType',
    // 2. Receipt core — the fields Boss actually sees
    'store', 'amount', 'date', 'time', 'cat', 'pay', 'region', 'address',
    'bookingRef', 'items', 'note', 'photoUrl', 'person', 'hkd', 'split',
    // 3. Multi-currency
    'currency', 'originalAmount', 'originalCurrency', 'exchangeRate', 'mapUrl',
    // 3b. Accounting / itinerary detail (optional — only written when the column exists)
    'beneficiary', 'tripDay',
    // 4. Trip-specific
    'tripId', 'tripName', 'destination', 'startDate', 'endDate',
    'homeCurrency', 'tripCurrencies', 'timezones', 'tripVersion',
    'updatedAt', 'active', 'allocation', 'tripJson', 'tripIntelligence',
  ];

  for (const k of resolutionOrder) {
    const names = N[k];
    // 1. Exact name match — only consider names NOT already claimed
    let found: string | undefined;
    for (const name of names) {
      if (name in props && !usedPropNames.has(name)) {
        found = name;
        break;
      }
    }
    // 2. Type+pattern fallback for critical fields (only unclaimed props)
    if (!found) {
      const unclaimed = Object.entries(props).filter(([n]) => !usedPropNames.has(n));
      if (k === 'store') {
        found = unclaimed.find(([, p]) => p?.type === 'title')?.[0];
      } else if (k === 'amount') {
        found = unclaimed.find(([n, p]) =>
          (p?.type === 'number' || p?.type === 'formula') &&
          /金額|amount|price|cost|total|money|¥|💰|💴/i.test(n))?.[0];
      } else if (k === 'date') {
        found = unclaimed.find(([n, p]) =>
          p?.type === 'date' && /日期|date|📅/i.test(n))?.[0];
      } else if (k === 'hkd') {
        found = unclaimed.find(([n, p]) =>
          (p?.type === 'number' || p?.type === 'formula') &&
          /hkd|港幣|hk\s*\$/i.test(n))?.[0];
      } else if (k === 'originalAmount') {
        found = unclaimed.find(([n, p]) =>
          (p?.type === 'number' || p?.type === 'formula') &&
          /original|原價/i.test(n))?.[0];
      } else if (k === 'exchangeRate') {
        found = unclaimed.find(([n, p]) =>
          (p?.type === 'number' || p?.type === 'formula') &&
          /exchange|rate|匯率|汇率/i.test(n))?.[0];
      } else if (k === 'tripVersion') {
        found = unclaimed.find(([n, p]) =>
          (p?.type === 'number' || p?.type === 'formula') &&
          /version|版本/i.test(n))?.[0];
      } else if (k === 'active') {
        found = unclaimed.find(([n, p]) =>
          p?.type === 'checkbox' && /active|啟用|启用/i.test(n))?.[0];
      }
    }
    // 3. NO first-of-type fallback — it caused cross-contamination where
    //    cat/pay/split all resolved to the same select column, and
    //    region/items/note/person all resolved to the same rich_text column.
    //    If no match is found, use the canonical name (names[0]) which
    //    means pushes will create the column and pulls will return empty.
    map[k] = found || names[0];
    if (found) usedPropNames.add(found);
  }

  const propertyTypes: Record<string, string> = {};
  for (const [name, prop] of Object.entries(props)) {
    if (prop && (prop as any).type) {
      propertyTypes[name] = (prop as any).type;
    }
  }
  resolved.set(map as SchemaMap, propertyTypes);
  return map as SchemaMap;
}
