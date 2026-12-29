export type AiProvider = 'openrouter' | 'opencode' | 'google' | 'kimi' | 'mimo' | 'volcano';
export type TravelTask =
  | { task: 'scan'; range?: {start:string;end:string} }
  | { task: 'receipts'; source: string; range?: {start:string;end:string}; localDay?: string }
  | { task: 'organize' | 'extract'; source: string; trip: object; intent: string }
  | { task: 'merchants'; names: string[] }
  | { task: 'test' };
// One scope per user action, never serialized. All automatic attempts must
// stay with the initiating login and the current revision of its device keys.
export type AiRun = { login?: string; envelopes?: Map<AiProvider, string> };
export type AiRequest = { signal?: AbortSignal; run?: AiRun };

export async function boundedAi<T>(start: (signal: AbortSignal) => Promise<T>, milliseconds: number, label: string, parent?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (parent?.aborted) throw new Error('AI 要求已取消。');
  let cancel: () => void;
  const timeout = new Promise<never>((_, reject) => {
    cancel = () => {
      reject(new Error('AI 要求已取消。'));
      controller.abort();
    };
    parent?.addEventListener('abort', cancel, { once: true });
    timer = setTimeout(() => {
      reject(new Error(label + ' timed out after ' + Math.ceil(milliseconds / 1000) + 's'));
      controller.abort();
    }, milliseconds);
  });
  try {
    return await Promise.race([start(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener('abort', cancel!);
  }
}

type Envelope = { version: 1; iv: string; ciphertext: string };
type BrokerTarget = {credentialBrokerUrl?:string};
type Session = {access_token:string; provider_token?:string|null; user:{ id:string; identities?:{provider:string}[] }};
function sessionClaims(session: Session) {
  return JSON.parse(atob(session.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
}
function devicePrefix(issuer: string, userId: string) {
  return 'travel-expense:personal-ai:v1:' + encodeURIComponent(issuer) + ':' + encodeURIComponent(userId) + ':';
}
// These claims select device storage and control the display. The broker verifies them independently.
export function aiSessionScope(session: Session | null) {
  if (!session) return null;
  try {
    const claims = sessionClaims(session);
    if (claims.sub !== session.user.id || typeof claims.iss !== 'string' || !claims.iss
        || typeof claims.session_id !== 'string' || !claims.session_id || !(claims.exp * 1000 > Date.now())
        || !claims.amr?.some((item: {method: string}) => item.method === 'oauth')
        || !session.user.identities?.some(i => i.provider === 'google')) return null;
    return {prefix: devicePrefix(claims.iss,session.user.id), sessionId: claims.session_id as string};
  } catch { return null; }
}
// Invalidate delayed grant/key writes as soon as device erasure starts.
const deviceRevisions = new Map<string, number>();
export function clearAccountAiData(session: Session) {
  // Device erasure also works when this account most recently signed in with email.
  let claims;
  try { claims = sessionClaims(session); }
  catch { return; }
  if (claims?.sub !== session.user.id || typeof claims.iss !== 'string' || !claims.iss) return;
  const prefix = devicePrefix(claims.iss, session.user.id);
  deviceRevisions.set(prefix, (deviceRevisions.get(prefix) || 0) + 1);
  let incomplete = false;
  for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) {
    try {
      localStorage.removeItem(key);
      if (localStorage.getItem(key) !== null) incomplete = true;
    } catch { incomplete = true; }
  }
  if (incomplete) throw new Error('Device clearance incomplete');
}
function envelopeFrom(value: unknown): Envelope {
  const e = value as Envelope | null;
  if (e?.version !== 1 || typeof e.iv !== 'string' || e.iv.length !== 16 || typeof e.ciphertext !== 'string' || !e.ciphertext || e.ciphertext.length > 8192) throw new Error('加密封套無效，請重新設定。');
  return { version: 1, iv: e.iv, ciphertext: e.ciphertext };
}
export function createPersonalAiClient<TSession extends Session>(
  getSession: () => Promise<TSession | null>,
  brokerUrl: (state: BrokerTarget) => string,
  parseBrokerResponse: <T>(response: Response) => Promise<T>,
  snapshotBlocked: (scope: string) => boolean,
) {
  async function currentAiSession() {
    const session = await getSession();
    return session && aiSessionScope(session) ? session : null;
  }
  async function personalPost<T>(state: BrokerTarget, path: string, session: TSession, body: object, signal?: AbortSignal): Promise<T> {
    if (!signal) {
      const timeout = path === '/ai/postcard' ? 120_000 : path.endsWith('/json') ? 90_000 : 25_000;
      return boundedAi(s => personalPost<T>(state, path, session, body, s), timeout, 'AI');
    }
    if (signal.aborted || snapshotBlocked('supabase:' + session.user.id)) throw new Error('AI 要求已取消。');
    const base = brokerUrl(state);
    if (new URL(base).protocol !== 'https:') throw new Error('個人 AI 需要 HTTPS。');
    const result = await fetch(base + path, { signal, method: 'POST', mode:'cors', redirect:'error', cache:'no-store', credentials:'omit',
      headers: { 'Content-Type':'application/json', ['X-Supabase-Auth']:'Bearer ' + session.access_token }, body:JSON.stringify(body) });
    return parseBrokerResponse<T>(result);
  }
  function sameLogin(session: TSession) {
    const initial = aiSessionScope(session)!;
    const revision = deviceRevisions.get(initial.prefix);
    return async () => {
      const now = aiSessionScope(await currentAiSession());
      if (snapshotBlocked('supabase:' + session.user.id) || !now || initial.prefix !== now.prefix || initial.sessionId !== now.sessionId
          || revision !== deviceRevisions.get(initial.prefix)) throw new Error('登入已變更，請再試。');
    };
  }
  const pendingGrants = new Map<string, Promise<Envelope>>();
  async function prepareGoogleAiSession(state: BrokerTarget, session: TSession) {
    const scope = aiSessionScope(session);
    if (!scope) throw new Error('請先用 Google 帳戶登入。');
    const key = scope.prefix + 'session';
    const saved = localStorage.getItem(key);
    if (saved) {
      try {
        const stored = JSON.parse(saved);
        if (stored.id === scope.sessionId) return envelopeFrom(stored.grant);
      } catch { /* Replace an unreadable session proof on the next Google sign-in. */ }
    }
    if (!session.provider_token) throw new Error('請重新用 Google 登入，以啟用呢次登入嘅 AI 功能。');
    const requestId = key + scope.sessionId;
    const pending = pendingGrants.get(requestId);
    if (pending) return pending;
    const check = sameLogin(session);
    const request = personalPost<{grant:Envelope}>(state, '/ai/google-session', session, {providerToken:session.provider_token})
      .then(async result => {
        await check();
        const grant = envelopeFrom(result.grant);
        localStorage.setItem(key, JSON.stringify({id:scope.sessionId, grant}));
        return grant;
      }).finally(() => pendingGrants.delete(requestId));
    pendingGrants.set(requestId,request);
    return request;
  }
  function hasPersonalKey(session: TSession, provider: AiProvider) {
    const scope = aiSessionScope(session);
    if (!scope) return false;
    try {
      envelopeFrom(JSON.parse(localStorage.getItem(scope.prefix + provider) || 'null'));
      return true;
    } catch { return false; }
  }
  function forgetPersonalKey(session: TSession, provider: AiProvider) {
    const scope = aiSessionScope(session);
    if (!scope) return;
    deviceRevisions.set(scope.prefix, (deviceRevisions.get(scope.prefix) || 0) + 1);
    const key = scope.prefix + provider;
    localStorage.removeItem(key);
    if (localStorage.getItem(key) !== null) throw new Error('未能移除本機金鑰。');
  }
  async function requireAiSession(expectedId?: string) {
    const session = await currentAiSession();
    if (!session || (expectedId && session.user.id !== expectedId)) throw new Error('請先用同一個 Google 帳戶登入。');
    return session;
  }
  async function savePersonalKey(state: BrokerTarget, expectedId: string, provider: AiProvider, key: string) {
    const session = await requireAiSession(expectedId);
    const check = sameLogin(session);
    const grant = await prepareGoogleAiSession(state,session);
    await check();
    const result = await personalPost<{envelope:Envelope}>(state,'/ai/key/seal',session,{provider,key,grant});
    await check();
    const prefix = aiSessionScope(session)!.prefix;
    const sealed = JSON.stringify(envelopeFrom(result.envelope));
    localStorage.setItem(prefix + provider, sealed);
    if (localStorage.getItem(prefix + provider) !== sealed) throw new Error('未能儲存本機金鑰。');
    deviceRevisions.set(prefix, (deviceRevisions.get(prefix) || 0) + 1);
  }
  async function personalTask<T>(state: BrokerTarget, path: string, provider: AiProvider, body: object,
    isCurrent?: (userId: string) => boolean, request: AiRequest = {}) {
    const session = await requireAiSession();
    const check = sameLogin(session);
    const scope = aiSessionScope(session)!;
    const { run, signal } = request;
    const login = JSON.stringify([scope.prefix, scope.sessionId, deviceRevisions.get(scope.prefix)]);
    if (run && run.login == null) run.login = login;
    const checkScope = () => {
      if (signal?.aborted) throw new Error('AI 要求已取消。');
      if (run && run.login !== login) throw new Error('登入或本機金鑰已變更，請再試。');
      if (isCurrent && !isCurrent(session.user.id)) throw new Error('旅程已切換，請重新操作。');
    };
    checkScope();
    const key = scope.prefix + provider;
    const stored = localStorage.getItem(key);
    if (!stored) throw new Error('請到設定加入你嘅 ' + provider + ' 個人 API key。');
    if (run) {
      // A different tab may replace this provider's key between attempts.
      const keys = run.envelopes ||= new Map();
      if (keys.has(provider) && keys.get(provider) !== stored) throw new Error('本機金鑰已變更，請再試。');
      keys.set(provider, stored);
    }
    const envelope = envelopeFrom(JSON.parse(stored));
    const grant = await prepareGoogleAiSession(state,session);
    await check();
    checkScope();
    if (localStorage.getItem(key) !== stored) throw new Error('本機金鑰已變更，請再試。');
    let result: T;
    try {
      result = await personalPost<T>(state, path, session, { ...body, grant, envelope }, signal);
    } catch (error) {
      // A login or seal error must never advance a multi-model route.
      if (error instanceof Error && 'status' in error) Object.assign(error, { modelResponse: true });
      throw error;
    }
    await check();
    checkScope();
    if (localStorage.getItem(key) !== stored) throw new Error('本機金鑰已變更，請再試。');
    return result;
  }
  function generateTripPostcard(state: BrokerTarget, tripId: string, date: string) {
    return personalTask<{image:string}>(state,'/ai/postcard','openrouter',{tripId,date});
  }

  return {currentAiSession,personalTask,generateTripPostcard,prepareGoogleAiSession,hasPersonalKey,savePersonalKey,forgetPersonalKey};
}
