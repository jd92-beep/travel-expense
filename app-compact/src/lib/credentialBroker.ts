import { snapshotBlocked } from '../../../contracts/device-clearance';
import { AI_MODELS, ALLOWED_CREDENTIAL_BROKER_URLS, DEFAULT_CREDENTIAL_BROKER_URL } from './constants';
import { loadCredentialSession, saveCredentialSession } from './storage';
import { readAiResponse } from '../../../contracts/ai-failure';
import { boundedAi, createPersonalAiClient, type AiRun, type AiRequest, type TravelTask } from '../../../contracts/personal-ai';
import { getSupabaseClient, currentSupabaseAccessToken } from './supabase';
import type { AppState } from './types';

export type CredentialProvider = 'notion' | 'kimi' | 'google' | 'weatherapi' | 'mimo' | 'volcano' | 'openrouter' | 'opencode';

export interface BrokerSession {
  credentialSession: string;
  credentialSessionExpiresAt: number;
  device?: TrustedBrokerDevice;
}

export interface TrustedBrokerDevice {
  deviceId: string;
  deviceName?: string;
  createdAt?: number;
  expiresAt: number;
}

export interface ProviderStatus {
  provider: CredentialProvider;
  status: 'connected' | 'invalid' | 'expired' | 'missing' | 'unknown';
  updatedAt?: number;
  lastTestedAt?: number;
  message?: string;
  models?: string[];
}

export interface ConnectionStatus {
  broker: 'online' | 'offline' | 'unknown';
  providers: ProviderStatus[];
}

export interface PersonalNotionStatus {
  provider: 'notion';
  status: 'connected' | 'disconnected' | 'expired' | 'error' | 'missing' | 'unknown';
  databaseId?: string;
  updatedAt?: number;
  lastTestedAt?: number;
}

const SESSION_HEADER = 'X-Travel-Session';
const SUPABASE_AUTH_HEADER = 'X-Supabase-Auth';

function trimSlash(value: string) {
  return value.replace(/\/+$/, '');
}

export function isAllowedCredentialBrokerUrl(value: unknown): boolean {
  const url = trimSlash(String(value || '').trim());
  return ALLOWED_CREDENTIAL_BROKER_URLS.includes(url as typeof ALLOWED_CREDENTIAL_BROKER_URLS[number]);
}

export function redactedError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error || 'Unknown error');
  return message
    .replace(/sk-[A-Za-z0-9_-]+/g, '[redacted-key]')
    .replace(/ntn_[A-Za-z0-9]+/g, '[redacted-token]')
    .replace(/secret_[A-Za-z0-9]+/g, '[redacted-token]')
    .replace(/AIza[0-9A-Za-z_-]+/g, '[redacted-key]')
    .replace(/([?&]key=)[^&\s]+/gi, '$1[redacted-key]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]');
}

export function brokerUrl(state?: Pick<AppState, 'credentialBrokerUrl'>): string {
  const candidate = trimSlash((state?.credentialBrokerUrl || DEFAULT_CREDENTIAL_BROKER_URL).trim());
  return isAllowedCredentialBrokerUrl(candidate) ? candidate : DEFAULT_CREDENTIAL_BROKER_URL;
}

export function currentBrokerSession(state?: Pick<AppState, 'credentialSession' | 'credentialSessionExpiresAt'>): BrokerSession | null {
  // Always consider the persisted session as a fallback so in-memory AppState
  // without a token does not disable broker-backed Notion/AI paths.
  //
  // Token and expiry MUST come from the same source: mixing an expired
  // in-memory token with a renewed stored expiry (or vice versa) both rejects a
  // perfectly valid session and sends the wrong credential to the broker.
  const now = Date.now();
  const stored = loadCredentialSession();
  const stateToken = String(state?.credentialSession || '');
  const stateExp = Number(state?.credentialSessionExpiresAt || 0);
  if (stateToken && stateExp > now) {
    return { credentialSession: stateToken, credentialSessionExpiresAt: stateExp };
  }
  const storedToken = String(stored.credentialSession || '');
  const storedExp = Number(stored.credentialSessionExpiresAt || 0);
  if (storedToken && storedExp > now) {
    return { credentialSession: storedToken, credentialSessionExpiresAt: storedExp };
  }
  return null;
}

export function hasCredentialBrokerSession(state: Pick<AppState, 'credentialSession' | 'credentialSessionExpiresAt'>): boolean {
  return currentBrokerSession(state) !== null;
}

async function parseBrokerResponse<T>(response: Response): Promise<T> {
  const text = await response.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    const err = new Error(redactedError(`${response.status} ${response.statusText}`)) as Error & { status?: number };
    err.status = response.status;
    throw err;
  }
  if (!response.ok || data?.ok === false) {
    const detail = redactedError(data?.error || data?.message || `${response.status} ${response.statusText}`);
    // Attach the HTTP status so callers can treat 429/quota responses as hard stops.
    const err = new Error(/\b\d{3}\b/.test(detail) ? detail : `${response.status} ${detail}`) as Error & { status?: number };
    err.status = response.status;
    throw err;
  }
  return data as T;
}

async function brokerFetch<T>(
  state: Pick<AppState, 'credentialBrokerUrl' | 'credentialSession' | 'credentialSessionExpiresAt'>,
  path: string,
  body?: unknown,
  requireSession = true,
): Promise<T> {
  const session = currentBrokerSession(state);
  const supabaseToken = await currentSupabaseAccessToken();
  if (requireSession && !session && !supabaseToken) {
    throw new Error('Credential Broker 或 Supabase session 未連線');
  }
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (session) headers[SESSION_HEADER] = session.credentialSession;
  if (supabaseToken) headers[SUPABASE_AUTH_HEADER] = `Bearer ${supabaseToken}`;
  try {
    const response = await fetch(`${brokerUrl(state)}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return parseBrokerResponse<T>(response);
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error(`Network error: ${error.message}`);
    }
    throw error;
  }
}

export { aiSessionScope, clearAccountAiData, type AiProvider, type TravelTask } from '../../../contracts/personal-ai';
export const {currentAiSession,personalTask,generateTripPostcard,prepareGoogleAiSession,hasPersonalKey,savePersonalKey,forgetPersonalKey} = createPersonalAiClient(
  async () => (await getSupabaseClient()?.auth.getSession())?.data.session ?? null, brokerUrl, response => readAiResponse(response, redactedError),
  snapshotBlocked,
);

export async function googleReceiptOcr(
  state: Pick<AppState, 'credentialBrokerUrl'>,
  accountId: string,
  image: string,
  signal: AbortSignal,
): Promise<{ text: string; remaining: number }> {
  const token = accountId ? await currentSupabaseAccessToken(accountId) : '';
  if (!token) throw Object.assign(new Error('請登入後再用 Google OCR。'), { status: 401 });
  if (signal.aborted) throw signal.reason;
  const response = await fetch(brokerUrl(state) + '/receipt-ocr', {
    method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal,
    headers: { 'Content-Type': 'application/json', [SUPABASE_AUTH_HEADER]: 'Bearer ' + token },
    body: JSON.stringify({ image }),
  });
  const data = await parseBrokerResponse<{ text: string; remaining: number }>(response);
  if (signal.aborted) throw signal.reason;
  if (!await currentSupabaseAccessToken(accountId)) {
    throw Object.assign(new Error('帳戶已切換，已清除 OCR 結果。'), { status: 401 });
  }
  if (typeof data.text !== 'string' || !Number.isInteger(data.remaining) || data.remaining < 0 || data.remaining > 199) {
    throw new Error('OCR 回覆格式有誤。');
  }
  return data;
}

// One non-retrying, account-bound request per consented lookup. Keep cancellation
// from navigation/account changes and add a deadline for a stalled connection.
async function mapsRequest<T>(
  state: Pick<AppState, 'credentialBrokerUrl'>, accountId: string,
  path: '/receipt-place-match' | '/itinerary-route-times', payload: Record<string, string>, signal: AbortSignal,
): Promise<T> {
  const token = accountId ? await currentSupabaseAccessToken(accountId) : '';
  const authError = () => Object.assign(new Error('Maps account changed'), { status: 401 });
  if (!token) throw authError();
  signal.throwIfAborted();
  const request = new AbortController();
  const abort = () => request.abort();
  const timeout = setTimeout(abort, 15_000);
  signal.addEventListener('abort', abort, { once: true });
  try {
    const response = await fetch(brokerUrl(state) + path, {
      method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: request.signal,
      headers: { 'Content-Type': 'application/json', [SUPABASE_AUTH_HEADER]: 'Bearer ' + token },
      body: JSON.stringify(payload),
    });
    const data = await parseBrokerResponse<T>(response);
    request.signal.throwIfAborted();
    if (!await currentSupabaseAccessToken(accountId)) throw authError();
    request.signal.throwIfAborted();
    return data;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
}

export async function googleReceiptPlaceMatch(
  state: Pick<AppState, 'credentialBrokerUrl'>,
  accountId: string,
  query: { merchant: string; locality: string },
  signal: AbortSignal,
): Promise<string | null> {
  const result = await mapsRequest<{ placeId: unknown }>(state, accountId, '/receipt-place-match',
    { merchant: query.merchant, locality: query.locality }, signal);
  if (result.placeId === null) return null;
  if (typeof result.placeId !== 'string' || !/^[A-Za-z0-9_-]{3,512}$/.test(result.placeId)) throw new Error('Invalid Maps result');
  return result.placeId;
}

export type ItineraryRouteEstimate = {seconds:number;sourceUrl:string|null};
export async function googleItineraryRouteTimes(
  state: Pick<AppState,'credentialBrokerUrl'>, accountId:string,
  query:{origin:string;destination:string;departureTime?:string}, signal:AbortSignal,
) {
  const { origin, destination, departureTime } = query;
  const data = await mapsRequest<{ drive: unknown; transit: unknown }>(state, accountId, '/itinerary-route-times',
    { origin, destination, ...(departureTime ? { departureTime } : {}) }, signal);
  const estimate=(value:unknown):ItineraryRouteEstimate|null=>{
    if (value===null) return null;
    const item=value as Partial<ItineraryRouteEstimate>|undefined;
    if (!item || !Number.isInteger(item.seconds) || item.seconds!<0 || item.seconds!>604800) throw new Error('Invalid Maps duration');
    let sourceUrl:string|null=null;
    if (typeof item.sourceUrl==='string') {
      try {
        const url=new URL(item.sourceUrl);
        if (url.protocol==='https:' && !url.port && !url.username && !url.password &&
            (['maps.google.com','maps.app.goo.gl'].includes(url.hostname) || url.hostname==='www.google.com' && /^\/maps(?:\/|$)/.test(url.pathname))) sourceUrl=url.href;
      } catch {/* link fallback */}
    }
    return {seconds:item.seconds!,sourceUrl};
  };
  return {drive:estimate(data.drive),transit:estimate(data.transit)};
}

async function brokerNotionFetch<T>(
  state: Pick<AppState, 'credentialBrokerUrl' | 'credentialSession' | 'credentialSessionExpiresAt'>,
  path: string,
  body?: unknown,
): Promise<T> {
  const session = currentBrokerSession(state);
  const supabaseToken = await currentSupabaseAccessToken();
  if (!session && !supabaseToken) throw new Error('Credential Broker 或 Supabase session 未連線');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (session) headers[SESSION_HEADER] = session.credentialSession;
  if (supabaseToken) headers[SUPABASE_AUTH_HEADER] = `Bearer ${supabaseToken}`;
  const request = new AbortController();
  const timer = setTimeout(() => request.abort(), 30_000);
  try {
    const response = await fetch(`${brokerUrl(state)}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers, signal: request.signal, cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return await parseBrokerResponse<T>(response);
  } catch (error) {
    if (request.signal.aborted) throw new Error('Notion request timeout，未能確認操作結果。');
    if (error instanceof TypeError) {
      throw new Error(`Network error: ${error.message}`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function unlockCredentialBroker(
  password: string,
  state?: Pick<AppState, 'credentialBrokerUrl'>,
  trustedDevice?: { devicePublicKey: JsonWebKey; deviceName?: string },
  options: { persist?: boolean } = {},
): Promise<BrokerSession> {
  const data = await brokerFetch<{ ok: boolean; session: string; expiresAt: number; device?: TrustedBrokerDevice }>(
    state || {},
    '/session/unlock',
    {
      password,
      ...(trustedDevice ? {
        trustDevice: true,
        devicePublicKey: trustedDevice.devicePublicKey,
        deviceName: trustedDevice.deviceName,
      } : {}),
    },
    false,
  );
  const session = { credentialSession: data.session, credentialSessionExpiresAt: Number(data.expiresAt) || 0, device: data.device };
  if (options.persist !== false) saveCredentialSession(session);
  return session;
}

export async function requestBrokerSessionChallenge(
  state: Pick<AppState, 'credentialBrokerUrl'>,
  deviceId: string,
): Promise<{ challenge: string; expiresAt: number }> {
  const data = await brokerFetch<{ ok: boolean; challenge: string; expiresAt: number }>(
    state,
    '/session/challenge',
    { deviceId },
    false,
  );
  return { challenge: data.challenge, expiresAt: Number(data.expiresAt) || 0 };
}

export async function refreshCredentialBrokerSession(
  state: Pick<AppState, 'credentialBrokerUrl'>,
  deviceId: string,
  challenge: string,
  signature: string,
): Promise<BrokerSession> {
  const data = await brokerFetch<{ ok: boolean; session: string; expiresAt: number }>(
    state,
    '/session/refresh',
    { deviceId, challenge, signature },
    false,
  );
  const session = { credentialSession: data.session, credentialSessionExpiresAt: Number(data.expiresAt) || 0 };
  saveCredentialSession(session);
  return session;
}

export async function brokerHealth(state: Pick<AppState, 'credentialBrokerUrl'>): Promise<string> {
  const data = await brokerFetch<{ ok: boolean; service: string; version: string }>(state, '/health', undefined, false);
  return `${data.service || 'Credential Broker'} ${data.version || ''}`.trim();
}

export async function getConnectionStatus(
  state: Pick<AppState, 'credentialBrokerUrl' | 'credentialSession' | 'credentialSessionExpiresAt'>,
): Promise<ConnectionStatus> {
  const data = await brokerFetch<{ ok: boolean; broker: ConnectionStatus['broker']; providers: ProviderStatus[] }>(state, '/credentials/status');
  return { broker: data.broker || 'unknown', providers: data.providers || [] };
}

export async function testProviderConnection(state: AppState, provider: CredentialProvider): Promise<string> {
  const data = await brokerFetch<{ ok: boolean; status: ProviderStatus }>(state, '/credentials/test', { provider });
  return `${provider} ${data.status?.status || 'unknown'}`;
}

export async function rotateProviderCredential(
  state: AppState,
  provider: CredentialProvider,
  secret: string,
  adminPassphrase: string,
  extra?: Record<string, unknown>,
): Promise<ProviderStatus> {
  if (!import.meta.env.DEV || !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
    throw new Error('Credential maintenance is not available in this build');
  }
  const data = await brokerFetch<{ ok: boolean; status: ProviderStatus }>(state, '/credentials/rotate', {
    provider,
    secret,
    adminPassphrase,
    extra: extra || {},
  });
  return data.status;
}

export async function brokerNotionRequest<T>(state: AppState, path: string, init: RequestInit = {}): Promise<T> {
  let body: unknown;
  if (init.body) {
    try {
      body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    } catch {
      throw new Error('Notion request body 必須係 JSON');
    }
  }
  const data = await brokerNotionFetch<{ ok: boolean; data: T }>(state, '/notion/request', {
    path,
    method: init.method || 'GET',
    body,
    databaseId: state.notionDb || undefined,
  });
  return data.data;
}

export async function brokerWeatherForecast(
  state: Pick<AppState, 'credentialBrokerUrl' | 'credentialSession' | 'credentialSessionExpiresAt'>,
  payload: { lat: number; lon: number; days?: number },
): Promise<unknown> {
  const stored = state.credentialSession ? {} : loadCredentialSession();
  const data = await brokerFetch<{ ok: boolean; data: unknown }>({ ...state, ...stored }, '/weather/forecast', payload);
  return data.data;
}

export async function getPersonalNotionIntegration(state: AppState): Promise<PersonalNotionStatus> {
  const data = await brokerNotionFetch<{ ok: boolean; status: PersonalNotionStatus }>(state, '/integrations/notion/status');
  return data.status;
}

export async function registerPersonalNotionIntegration(
  state: AppState,
  secret: string,
  databaseId: string,
): Promise<PersonalNotionStatus> {
  const data = await brokerNotionFetch<{ ok: boolean; status: PersonalNotionStatus }>(state, '/integrations/notion/connect', {
    secret,
    databaseId,
  });
  return data.status;
}

export async function disconnectPersonalNotionIntegration(state: AppState): Promise<PersonalNotionStatus> {
  const data = await brokerNotionFetch<{ ok: boolean; status: PersonalNotionStatus }>(state, '/integrations/notion/disconnect', {});
  return data.status;
}

export async function brokerAiJson(
  state: AppState,
  provider: 'kimi' | 'google' | 'mimo' | 'volcano' | 'openrouter' | 'opencode',
  input: TravelTask,
  kind: 'scan' | 'voice' | 'email' | 'trip' | 'test',
  image?: { base64: string; mime: string },
  model?: string,
  isCurrent?: (userId: string) => boolean,
  request?: AiRequest,
): Promise<unknown> {
  const data = await personalTask<{ ok: boolean; data: unknown }>(state, `/${provider}/json`, provider, {
    input,
    kind,
    outputLanguage: state.aiTranslationLanguage || 'yue-HK',
    image,
    model: model || (provider === 'kimi' ? 'kimi-code' : provider === 'mimo' ? 'mimo-v2.5' : provider === 'volcano' ? 'doubao-seed-2.0-lite' : state.googleBackupModel),
  }, isCurrent, request);
  return data.data;
}

export async function testAiModel(state: AppState, modelId: string, current?: (userId: string) => boolean, run?: AiRun, parent?: AbortSignal): Promise<string> {
  const selected = AI_MODELS.find((model) => model.id === modelId);
  if (!selected) throw new Error('AI model 不在 app allowlist');
  const separator = selected.id.indexOf('/');
  const provider = selected.id.slice(0, separator) as Exclude<CredentialProvider, 'notion' | 'weatherapi'>;
  const model = selected.id.slice(separator + 1);
  const result = await boundedAi(signal => brokerAiJson(state, provider, { task: 'test' }, 'test', undefined, model,
    current, { signal, run }), 25_000, selected.name, parent);
  if (!result || typeof result !== 'object' || (result as { ok?: unknown }).ok !== true) {
    throw new Error('Model 未有返回有效測試結果');
  }
  return selected.name;
}

export async function brokerNotionUploadFile(
  state: AppState,
  base64: string,
  mime: string,
  filename: string,
): Promise<{ fileUploadId: string }> {
  return brokerNotionFetch<{ fileUploadId: string }>(state, '/notion/upload-file', {
    base64,
    mime,
    filename,
  });
}
