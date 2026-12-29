import { enqueueChange } from './ledger-journal';
import type { AppState } from './ledger-types';
import { personalDatabase } from './ledger-mirror';

const uuid = '(?:[0-9a-f]{32}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})';
const direct = new RegExp('^' + uuid + '$', 'i');
const ending = new RegExp('(?:^|-)(' + uuid + ')$', 'i');

// The view ID (?v=...) and block anchors are not database IDs. Never pick
// the first UUID out of arbitrary text or a non-Notion URL.
export function extractNotionDatabaseId(input: string): string | null {
  const value = input?.trim();
  if (!value || /[\s\\]/.test(value)) return null;
  const normalize = (id: string) => id.toLowerCase().replace(/-/g, '');
  if (direct.test(value)) return normalize(value);
  try {
    const url = new URL(/^https:\/\//i.test(value) ? value : 'https://' + value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port
      || !/^(?:[a-z0-9-]+\.)*notion\.(?:so|site)$/i.test(url.hostname)) return null;
    const path = url.pathname.replace(/\/+$/, '').split('/').pop();
    const match = ending.exec(path || '');
    return match ? normalize(match[1]) : null;
  } catch { return null; }
}

export function notebookId(input: string, shared: string) {
  return personalDatabase(extractNotionDatabaseId(input), shared);
}

export function notebookSuffix(id: string) {
  const db = extractNotionDatabaseId(id);
  return db ? '···· ' + db.slice(-4) : '';
}

// Personal connection changes must not reassign an old trip database. The
// account profile is the only cloud settings row that should be queued here.
export function withNotebookConnection<S extends AppState>(state: S, databaseId: string): S {
  const connected = !!databaseId;
  if (connected === !!state.personalNotionConnected && (!connected || state.notionDb === databaseId)) return state;
  const now = Date.now();
  const trips = (state.trips || []).map(({ notionDb: _db, notionPageId: _page, ...trip }) => trip);
  return {
    ...state, trips, notionDb: databaseId, personalNotionConnected: connected, settingsUpdatedAt: now,
    syncQueue: enqueueChange(state.syncQueue, {
      type: 'settings', entityId: 'app-settings', op: 'upsert', payload: { updatedAt: now },
    }),
  };
}
