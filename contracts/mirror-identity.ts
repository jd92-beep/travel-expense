import { checkedMirrorId, type MirrorRequest } from './mirror-document';

type Rich = { rich_text?: Array<{ plain_text?: string; text?: { content?: string } }>; select?: { name?: string } };
type Page = {
  id?: string; properties?: Record<string, Rich>; archived?: boolean; in_trash?: boolean;
  parent?: { database_id?: string };
};
type Target = {
  db: string; request: MirrorRequest; source: string; trip?: string;
  type: 'trip' | 'receipt' | 'settings'; personal: boolean; cached?: string;
  columns: { source: string[]; trip: string[]; kind: string[] };
};

const refusal = '未能確認 Notion 頁面屬於呢筆紀錄，已停止寫入。';

function identity(props: Record<string, Rich>, aliases: string[], select = false): string {
  const values = aliases.map(alias => {
    const field = props[alias];
    return select ? field?.select?.name : field?.rich_text?.map(t => t.plain_text ?? t.text?.content ?? '').join('');
  }).filter(Boolean);
  if (new Set(values).size > 1) throw new Error(refusal);
  return values[0] || '';
}

// Resolve against the chosen database on every mutation. A saved page ID is
// a hint for an old receipt without TripID, never permission to update a row.
// /query may match rich_text case-insensitively: recheck the complete identity.
export async function findMirrorPage(target: Target) {
  const { db, source, trip, columns, type, personal, request } = target;
  if (!source?.trim() || !columns.source.length || (personal && (!trip || !columns.trip.length))) throw new Error(refusal);
  if (type !== 'settings' && /^__meta_(?:settings|backup)__(?::|$)/.test(source)) throw new Error(refusal);
  const matches = new Set<string>();
  const normalize = (id: string) => id.toLowerCase().replace(/-/g, '');
  const check = (page: Page, legacy = false) => {
    const id = checkedMirrorId(page.id);
    const props = page.properties || {};
    const kind = identity(props, columns.kind, true);
    const owner = identity(props, columns.trip);
    if (page.archived || page.in_trash || normalize(page.parent?.database_id || '') !== normalize(db)
      || identity(props, columns.source) !== source || (kind && kind !== type)) throw new Error(refusal);
    if (legacy) {
      if (owner || id !== target.cached) throw new Error(refusal);
    } else if ((owner && owner !== trip) || (personal && owner !== trip)) throw new Error(refusal);
    matches.add(id);
  };
  const lookup = async (by: string, tripColumn?: string) => {
    const sourceFilter = { property: by, rich_text: { equals: source } };
    const filter = tripColumn
      ? { and: [sourceFilter, { property: tripColumn, rich_text: { equals: trip } }] }
      : sourceFilter;
    const result = await request<{ results?: Page[]; has_more?: boolean; next_cursor?: string | null }>('/databases/' + checkedMirrorId(db) + '/query', {
      method: 'POST', body: JSON.stringify({ page_size: 2, filter }),
    });
    if (!Array.isArray(result.results) || result.has_more !== false || result.next_cursor != null || result.results.length > 1) throw new Error(refusal);
    return result.results[0];
  };
  for (const by of columns.source) {
    const filters = trip && columns.trip.length ? columns.trip : [undefined];
    for (const name of filters) {
      const page = await lookup(by, name);
      if (page) check(page);
    }
  }
  if (!matches.size && !personal && target.cached && trip && columns.trip.length) {
    for (const by of columns.source) {
      const page = await lookup(by);
      if (page?.id === target.cached) check(page, true);
    }
  }
  if (matches.size > 1) throw new Error(refusal);
  return matches.values().next().value || null;
}
