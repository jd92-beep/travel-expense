import { mirrorPages } from './ledger-mirror';

// These clients use the Notion 2022-06-28 contract. Keep a margin below
// 2,000 UTF-16 units, 100 rich_text elements, and the full request byte cap.
// A field marked complete must not become a valid-looking partial document.
export function mirrorText(value: string, complete = false) {
  const parts: { text: { content: string } }[] = [];
  const max = complete ? 100 : 80;
  let start = 0;
  do {
    let end = Math.min(value.length, start + 1800);
    if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1])) end--;
    parts.push({ text: { content: value.slice(start, end) } });
    start = end;
  } while (start < value.length && parts.length < max);
  if (complete && start < value.length) throw new Error('Notion 文件過大 (limit exceeded)，未有寫入。請先匯出本機備份。');
  return parts;
}

export function assertMirrorSize(value: unknown) {
  // Include the JSON envelope, escape expansion and rich-text wrappers.
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 500_000) {
    throw new Error('Notion 文件過大 (limit exceeded)，未有寫入。請先匯出本機備份。');
  }
}


type TextPart = { plain_text?: string; text?: { content?: string } };
type Column = { rich_text?: TextPart[]; select?: { name?: string } };
type Page = {
  id: string; parent?: { database_id?: string }; last_edited_time?: string;
  archived?: boolean; in_trash?: boolean; properties?: Record<string, Column>;
};
type Block = {
  type?: string; id: string; code?: { rich_text?: TextPart[] };
  archived?: boolean; in_trash?: boolean; parent?: { page_id?: string };
};
type Result<T> = { results?: T[]; has_more?: boolean; next_cursor?: string | null };

export type MirrorRequest = <T>(path: string, init: RequestInit) => Promise<T>;
export type MirrorTarget = {
  db: string; scope?: string;
  columns: { source: string; trip: string; kind: string; store: string; note: string; updated: string };
  request: MirrorRequest;
  legacyPage: (source: string) => Promise<string | null>;
  legacyNote: (props: Record<string, Column>) => string;
};
const SETTINGS = '__meta_settings__';
export const BACKUP_META_SOURCE_ID = '__meta_backup__';
const invalid = '未能確認 Notion 文件所屬嘅旅程，已停止操作。';

function content(field?: { rich_text?: TextPart[] }) {
  return (field?.rich_text || []).map(t => t.plain_text ?? t.text?.content ?? '').join('');
}

export function checkedMirrorId(id: string | undefined): string {
  if (!id || typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('Notion 未有回傳有效頁面識別碼');
  return id;
}

function sourceId(t: MirrorTarget, key: string) {
  if (t.scope === '') throw new Error(invalid);
  return t.scope ? key + ':' + t.scope : key;
}

function match(t: MirrorTarget, page: Page, source: string) {
  const { columns, db, scope } = t;
  const props = page.properties || {};
  const tidy = (id?: string) => id?.replace(/-/g, '').toLowerCase();
  if (page.archived || page.in_trash || tidy(page.parent?.database_id) !== tidy(db)
    || content(props[columns.source]) !== source || content(props[columns.trip]) !== scope
    || props[columns.kind]?.select?.name !== 'settings') throw new Error(invalid);
  return checkedMirrorId(page.id);
}

async function lookup(t: MirrorTarget, source: string) {
  if (!t.scope) {
    const id = await t.legacyPage(source);
    return id == null ? null : checkedMirrorId(id);
  }
  const result = await t.request<Result<Page>>('/databases/' + checkedMirrorId(t.db) + '/query', {
    method: 'POST', body: JSON.stringify({ page_size: 2, filter: { and: [
      { property: t.columns.source, rich_text: { equals: source } },
      { property: t.columns.trip, rich_text: { equals: t.scope } },
    ] } }),
  });
  if (!Array.isArray(result.results) || result.has_more !== false || result.next_cursor != null || result.results.length > 1) throw new Error(invalid);
  return result.results.length ? match(t, result.results[0], source) : null;
}

function decode(text: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* Non-app code is not ours to edit. */ }
}

// A notebook is editable by its owner. Locate the managed block, not simply
// the first code sample, and never DELETE old blocks before a replacement.
async function documentBlock(t: MirrorTarget, pageId: string, key: string) {
  let found: { id: string; data: Record<string, unknown> } | undefined;
  for await (const batch of mirrorPages<Block>(cursor => t.request<Result<Block>>(
    '/blocks/' + pageId + '/children?page_size=100' + (cursor ? '&start_cursor=' + encodeURIComponent(cursor) : ''),
    { method: 'GET' },
  ))) {
    for (const block of batch) {
      if (block.type !== 'code' || block.archived || block.in_trash) continue;
      const data = decode(content(block.code));
      if (!data) continue;
      const ours = key === SETTINGS
        ? data.kind === 'travel-expense-settings'
          || (!data.kind && 'settingsUpdatedAt' in data && ('trips' in data || 'budget' in data || 'rate' in data))
        : data.kind === 'travel-expense-backup' && !!data.payload;
      if (!ours) continue;
      if (found || (block.parent && block.parent.page_id !== pageId)
        || (t.scope && (key === SETTINGS ? data.activeTripId : data.tripId) !== t.scope)) throw new Error(invalid);
      found = { id: checkedMirrorId(block.id), data };
    }
  }
  return found;
}

export async function readSettingsDocument(t: MirrorTarget) {
  const source = sourceId(t, SETTINGS);
  const pageId = await lookup(t, source);
  if (!pageId) return null;
  const page = await t.request<Page>('/pages/' + pageId, { method: 'GET' });
  if (t.scope && match(t, page, source) !== pageId) throw new Error(invalid);
  const block = await documentBlock(t, pageId, SETTINGS);
  // Only legacy notebooks can recover from a note-only row. A failed block
  // read is NOT an empty result and cannot authorize applying a stale note.
  const data = block?.data || (!t.scope && decode(t.legacyNote(page.properties || {})));
  return data ? { data, timestamp: Date.parse(page.last_edited_time || '') } : null;
}

export async function writeMirrorDocument(t: MirrorTarget, json: string, backupSummary?: string) {
  const key = backupSummary ? BACKUP_META_SOURCE_ID : SETTINGS;
  const source = sourceId(t, key);
  const code = { language: 'json', rich_text: mirrorText(json, true) };
  const children = [{ object: 'block', type: 'code', code }];
  const c = t.columns;
  const properties = {
    [c.kind]: { select: { name: 'settings' } },
    [c.store]: { title: mirrorText(key) },
    [c.source]: { rich_text: mirrorText(source, true) },
    ...(t.scope ? { [c.trip]: { rich_text: mirrorText(t.scope, true) } } : {}),
    [c.note]: { rich_text: mirrorText(backupSummary || (json.length <= 1800 ? json : 'Travel Expense · JSON ↓')) },
    [c.updated]: { date: { start: new Date().toISOString() } },
  };
  const create = { parent: { database_id: t.db }, properties, children };
  assertMirrorSize(create);
  const pageId = await lookup(t, source);
  if (!pageId) {
    // Create the page and its complete first copy in one request.
    const created = await t.request<Page>('/pages', { method: 'POST', body: JSON.stringify(create) });
    return checkedMirrorId(created?.id);
  }
  const current = await documentBlock(t, pageId, key);
  await t.request(current ? '/blocks/' + current.id : '/blocks/' + pageId + '/children', {
    method: 'PATCH', body: JSON.stringify(current ? { code } : { children }),
  });
  // Only advertise the new revision after the canonical write succeeds.
  await t.request('/pages/' + pageId, { method: 'PATCH', body: JSON.stringify({ properties }) });
  return pageId;
}
