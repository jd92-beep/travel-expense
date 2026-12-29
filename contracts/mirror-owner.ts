// Scope data belongs to this mount, not to a notebook, a backup, or a
// serialized AppState. Spreading the ledger into a trip-specific request
// preserves the symbol; JSON serialization and structured clone omit it.
const owner = Symbol('mirror-owner');
type Binding = { id: string; current: () => boolean };
type Actor = { [owner]?: Binding };

export function bindMirrorOwner<T extends object>(state: T, id: string, current: () => boolean): T {
  return { ...state, [owner]: { id, current } };
}

const changed = () => new Error('登入狀態已改變，Notion 操作已暫停。');

// Choose one authorization path before any network I/O. Do not fall back to
// a stored broker session for an expired or different Supabase account.
export async function authorizeMirror(
  state: object,
  getToken: (expectedUser: string) => Promise<string>,
  getLegacy: () => string,
  requireCloud = false,
) {
  const actor = (state as Actor)[owner];
  if (requireCloud && !actor?.id) throw changed();
  const check = () => { if (actor && !actor.current()) throw changed(); };
  check();
  const cloud = actor?.id ? await getToken(actor.id) : '';
  const legacy = actor?.id ? '' : getLegacy();
  check();
  if (actor?.id && !cloud) throw changed();
  if (!cloud && !legacy) throw new Error('Credential Broker 或 Supabase session 未連線');
  return {
    cloud, legacy,
    async verify() {
      check();
      if (actor?.id ? !await getToken(actor.id) : getLegacy() !== legacy) throw changed();
      check();
    },
  };
}

export async function mirrorTransport<T>(
  state: object,
  path: string,
  body: unknown,
  auth: {
    origin: string; legacyHeader: string; cloudHeader: string;
    getToken: (expected: string) => Promise<string>;
    getLegacy: () => string;
    parse: (response: Response) => Promise<T>;
  },
): Promise<T> {
  const session = await authorizeMirror(state, auth.getToken, auth.getLegacy, path.startsWith('/integrations/'));
  const headers: Record<string,string> = { 'Content-Type': 'application/json' };
  if (session.cloud) headers[auth.cloudHeader] = 'Bearer ' + session.cloud;
  else headers[auth.legacyHeader] = session.legacy;

  const request = new AbortController();
  const timer = setTimeout(() => request.abort(), 30_000);
  try {
    const response = await fetch(auth.origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers, signal: request.signal, cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await auth.parse(response);
    await session.verify();
    return result;
  } catch (error) {
    if (request.signal.aborted) throw new Error('Notion request timeout，未能確認操作結果。');
    if (error instanceof TypeError) throw new Error('Notion network error，請檢查連線。');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
