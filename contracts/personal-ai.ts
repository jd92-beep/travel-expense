export type AiProvider = 'openrouter' | 'opencode' | 'google' | 'kimi' | 'mimo' | 'volcano';
export type TravelTask =
  | { task: 'scan' | 'receipts'; source?: string; range?: {start:string;end:string} }
  | { task: 'organize' | 'extract'; source: string; trip: object; intent: string }
  | { task: 'merchants'; names: string[] }
  | { task: 'test' };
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
export function clearAccountAiData(session: Session) {
  // Device erasure also works when this account most recently signed in with email.
  let claims;
  try { claims = sessionClaims(session); }
  catch { return; }
  if (claims?.sub !== session.user.id || typeof claims.iss !== 'string' || !claims.iss) return;
  const prefix = devicePrefix(claims.iss, session.user.id);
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
) {
  async function currentAiSession() {
    const session = await getSession();
    return session && aiSessionScope(session) ? session : null;
  }
  async function personalPost<T>(state: BrokerTarget, path: string, session: TSession, body: object): Promise<T> {
    const base = brokerUrl(state);
    if (new URL(base).protocol !== 'https:') throw new Error('個人 AI 需要 HTTPS。');
    const result = await fetch(base + path, { method: 'POST', mode:'cors', redirect:'error', cache:'no-store', credentials:'omit',
      headers: { 'Content-Type':'application/json', ['X-Supabase-Auth']:'Bearer ' + session.access_token }, body:JSON.stringify(body) });
    return parseBrokerResponse<T>(result);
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
    const request = personalPost<{grant:Envelope}>(state, '/ai/google-session', session, {providerToken:session.provider_token})
      .then(result => {
        const grant = envelopeFrom(result.grant);
        localStorage.setItem(key, JSON.stringify({id:scope.sessionId, grant}));
        return grant;
      }).finally(() => pendingGrants.delete(requestId));
    pendingGrants.set(requestId,request);
    return request;
  }
  function hasPersonalKey(session: TSession, provider: AiProvider) {
    const scope = aiSessionScope(session);
    return !!scope && !!localStorage.getItem(scope.prefix + provider);
  }
  function forgetPersonalKey(session: TSession, provider: AiProvider) {
    const scope = aiSessionScope(session);
    if (scope) localStorage.removeItem(scope.prefix + provider);
  }
  async function requireAiSession(expectedId?: string) {
    const session = await currentAiSession();
    if (!session || (expectedId && session.user.id !== expectedId)) throw new Error('請先用同一個 Google 帳戶登入。');
    return session;
  }
  async function savePersonalKey(state: BrokerTarget, expectedId: string, provider: AiProvider, key: string) {
    const session = await requireAiSession(expectedId);
    const grant = await prepareGoogleAiSession(state,session);
    const result = await personalPost<{envelope:Envelope}>(state,'/ai/key/seal',session,{provider,key,grant});
    await requireAiSession(expectedId);
    localStorage.setItem(aiSessionScope(session)!.prefix + provider,JSON.stringify(envelopeFrom(result.envelope)));
  }
  async function personalTask<T>(state: BrokerTarget, path: string, provider: AiProvider, body: object) {
    const session = await requireAiSession();
    const stored = localStorage.getItem(aiSessionScope(session)!.prefix + provider);
    if (!stored) throw new Error('請到設定加入你嘅 ' + provider + ' 個人 API key。');
    const grant = await prepareGoogleAiSession(state,session);
    const result = await personalPost<T>(state,path,session,{...body,grant,envelope:envelopeFrom(JSON.parse(stored))});
    await requireAiSession(session.user.id);
    return result;
  }
  function generateTripPostcard(state: BrokerTarget, tripId: string, date: string) {
    return personalTask<{image:string}>(state,'/ai/postcard','openrouter',{tripId,date});
  }

  return {currentAiSession,personalTask,generateTripPostcard,prepareGoogleAiSession,hasPersonalKey,savePersonalKey,forgetPersonalKey};
}
