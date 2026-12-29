// A missing trip on a successful cloud pull revokes local access. Never publish
// the prefix of a failed, truncated or inconsistent pull as the whole ledger.
const PAGE = 1_000;
const MAX_ROWS = 20_000;
const IDS_PER_QUERY = 64; // bound URL length independently of pagination
const TIMEOUT = 30_000;

type Page<T> = {
  data: T[] | null;
  error: { message?: string; code?: string } | null;
  count?: number | null;
};
type FetchPage<T> = (from: number, to: number) => PromiseLike<Page<T>>;

export async function selectAllPaged<T>(fetchPage: FetchPage<T>, label: string, identity?: (row: T) => string): Promise<T[]> {
  const rows: T[] = [];
  const keys = new Set<string>();
  const incomplete = () => new Error(label + ' pull incomplete; retry before syncing');
  const deadline = Date.now() + TIMEOUT;
  let expected: number | undefined;
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw incomplete();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let page: Page<T>;
    try {
      page = await Promise.race([
        fetchPage(rows.length, rows.length + PAGE - 1),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(incomplete()), remaining); }),
      ]);
    } finally { clearTimeout(timer); }
    if (page.error) throw page.error;
    const chunk = page.data;
    if (!Array.isArray(chunk) || chunk.length > PAGE || rows.length + chunk.length > MAX_ROWS) throw incomplete();
    // A deployment may cap results below our requested page size. Advance
    // by rows actually received. Older proxies may omit Content-Range.
    if (page.count != null) {
      if (!Number.isSafeInteger(page.count) || page.count < 0 || page.count > MAX_ROWS
        || (expected !== undefined && expected !== page.count)) throw incomplete();
      expected = page.count;
    }
    if (identity) for (const row of chunk) {
      const key = identity(row);
      if (!key || keys.has(key)) throw incomplete();
      keys.add(key);
    }
    rows.push(...chunk);
    if (expected !== undefined) {
      if (rows.length === expected) return rows;
      if (!chunk.length || rows.length > expected) throw incomplete();
    } else if (chunk.length < PAGE) return rows;
    if (rows.length >= MAX_ROWS) throw incomplete();
  }
}

export async function selectScopedPages<T>(
  ids: string[],
  label: string,
  fetchPage: (batch: string[], from: number, to: number) => PromiseLike<Page<T>>,
  options: { identity?: (row: T) => string; optionalTable?: (error: unknown) => boolean } = {},
): Promise<T[]> {
  const unique = [...new Set(ids.filter(Boolean))];
  const seen = new Set<string>();
  const rows: T[] = [];
  for (let start = 0; start < unique.length; start += IDS_PER_QUERY) {
    const batch = unique.slice(start, start + IDS_PER_QUERY);
    try {
      const next = await selectAllPaged((from, to) => fetchPage(batch, from, to), label, options.identity);
      if (rows.length + next.length > MAX_ROWS) throw new Error(label + ' pull exceeds the ledger limit');
      if (options.identity) for (const row of next) {
        const key = options.identity(row);
        if (seen.has(key)) throw new Error(label + ' pull repeated a row across trips');
        seen.add(key);
      }
      rows.push(...next);
    } catch (error) {
      if (options.optionalTable?.(error)) return [];
      throw error;
    }
  }
  return rows;
}
